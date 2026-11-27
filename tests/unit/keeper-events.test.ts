// Keeper event stream: SSE delivery and replay, the JSONL log, POST routes and CORS preflight.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEvents, type Events } from "../../keeper/src/events.js";

const logFile = join(mkdtempSync(join(tmpdir(), "talos-events-")), "sub", "events.jsonl");
let ev: Events;
let base: string;

before(async () => {
  ev = await startEvents(0, logFile, {
    "/echo": async (b) => b,
    "/boom": async () => {
      throw new Error("boom");
    },
  });
  base = `http://127.0.0.1:${ev.port}`;
});
after(() => ev.close());

/** Reads SSE `data:` lines until `want` returns a match. */
async function readUntil(res: Response, want: (e: Record<string, unknown>) => boolean) {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error("stream ended");
    buf += dec.decode(value, { stream: true });
    for (const line of buf.split("\n"))
      if (line.startsWith("data: ")) {
        const e = JSON.parse(line.slice(6));
        if (want(e)) {
          await reader.cancel();
          return e;
        }
      }
  }
}

test("SSE delivers an emitted event, replays it to a later client, and /recent lists it", async () => {
  const live = await fetch(`${base}/events`);
  assert.equal(live.headers.get("content-type"), "text/event-stream");
  const got = readUntil(live, (e) => e.reserve === "sse");
  ev.emit({ type: "alarm", reserve: "sse", distance: 0.01 });
  assert.equal((await got).distance, 0.01);

  const later = await fetch(`${base}/events`);
  assert.equal((await readUntil(later, (e) => e.reserve === "sse")).type, "alarm");
  const recent = (await (await fetch(`${base}/recent`)).json()) as { reserve: string }[];
  assert.ok(recent.some((e) => e.reserve === "sse"));
});

test("non-tick events go to the log as JSON lines with bigints as strings; tick is stream-only", async () => {
  const live = await fetch(`${base}/events`);
  const tick = readUntil(live, (e) => e.type === "tick");
  const before = readFileSync(logFile, "utf8").split("\n").filter(Boolean).length;
  ev.emit({ type: "tick", reserve: "log", mark: 1 });
  ev.emit({ type: "alarm", reserve: "log", amount: 123n });
  ev.emit({ type: "error", reserve: "log", error: "x" });
  assert.equal((await tick).reserve, "log");

  const lines = readFileSync(logFile, "utf8").split("\n").filter(Boolean).slice(before);
  assert.equal(lines.length, 2);
  const [alarm, error] = lines.map((l) => JSON.parse(l));
  assert.deepEqual([alarm.type, error.type], ["alarm", "error"]);
  assert.equal(alarm.amount, "123");
  for (const e of [alarm, error]) assert.equal(typeof e.t, "number");
});

test("POST routes return the route's JSON, errors and bad JSON are 400, non-JSON 415, unknown paths 404", async () => {
  const post = (path: string, body: string) =>
    fetch(`${base}${path}`, { method: "POST", body, headers: { "content-type": "application/json" } });
  const ok = await post("/echo", JSON.stringify({ price: 42 }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { price: 42 });

  for (const res of [await post("/boom", "{}"), await post("/echo", "{not json")]) {
    assert.equal(res.status, 400);
    assert.equal(typeof ((await res.json()) as { error: unknown }).error, "string");
  }
  assert.equal((await post("/echo", "x".repeat(20_000))).status, 400);
  const plain = await fetch(`${base}/echo`, { method: "POST", body: "{}", headers: { "content-type": "text/plain" } });
  assert.equal(plain.status, 415);
  assert.equal((await fetch(`${base}/nope`)).status, 404);
});

test("OPTIONS preflight allows any origin and POST", async () => {
  const res = await fetch(`${base}/echo`, { method: "OPTIONS" });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-allow-methods") ?? "", /POST/);
});

test("the latest backup snapshot per reserve reaches a new client even after the replay has rolled past it", async () => {
  ev.emit({ type: "backup", reserve: "bk", vault: 5n });
  for (let i = 0; i < 600; i++) ev.emit({ type: "refused_cap", reserve: "bk-noise", i });
  const later = await fetch(`${base}/events`);
  assert.equal((await readUntil(later, (e) => e.reserve === "bk")).vault, "5");
});
