// Keeper event stream: SSE delivery and replay, the JSONL log, POST routes and CORS preflight; the per-reserve
// filter, its replay and bounded history (F-34).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { PER_RESERVE_MAX, RESERVES_MAX, RESERVE_QUERY_MAX, startEvents, type Events } from "../../keeper/src/events.js";

const logFile = join(mkdtempSync(join(tmpdir(), "talos-events-")), "sub", "events.jsonl");
let ev: Events;
let base: string;
const watched = new Set<string>(); // the keeper's `live` map, as the pinned predicate sees it

before(async () => {
  ev = await startEvents(
    0,
    logFile,
    {
      "/echo": async (b) => b,
      "/boom": async () => {
        throw new Error("boom");
      },
    },
    {},
    { pinned: (r) => watched.has(r) },
  );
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

const key = () => Keypair.generate().publicKey.toBase58();
const PUBLIC_ZERO = "11111111111111111111111111111111"; // the zero key, canonical: a valid filter
type Ev = Record<string, unknown>;
const recentOf = async (q: string) => (await (await fetch(`${base}/recent?${q}`)).json()) as Ev[];

/** Every SSE event up to and including the first that `until` matches. */
async function collect(res: Response, until: (e: Ev) => boolean) {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const seen: Ev[] = [];
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error("stream ended");
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines)
      if (line.startsWith("data: ")) {
        seen.push(JSON.parse(line.slice(6)));
        if (until(seen.at(-1)!)) {
          await reader.cancel();
          return seen;
        }
      }
  }
}

test("?reserve= streams only that reserve's events, ticks included; unfiltered still gets every reserve", async () => {
  const [a, b] = [key(), key()];
  const filtered = await fetch(`${base}/events?reserve=${a}`);
  const all = await fetch(`${base}/events`);
  const gotA = collect(filtered, (e) => e.type === "alarm" && e.reserve === a);
  const gotAll = collect(all, (e) => e.type === "alarm" && e.reserve === a);
  ev.emit({ type: "alarm", reserve: b });
  ev.emit({ type: "tick", reserve: b, mark: 1 });
  ev.emit({ type: "tick", reserve: a, mark: 2 });
  ev.emit({ type: "alarm", reserve: a });
  const seenA = await gotA;
  assert.deepEqual(new Set(seenA.map((e) => e.reserve)), new Set([a]));
  assert.ok(seenA.some((e) => e.type === "tick" && e.mark === 2));
  const seenAll = await gotAll;
  assert.ok(seenAll.some((e) => e.reserve === b && e.type === "tick"));
});

test("a filtered replay is that reserve's recent events plus its latest backup and watching, never another's", async () => {
  const [a, b] = [key(), key()];
  ev.emit({ type: "watching", reserve: a, coin: "SOL" });
  ev.emit({ type: "backup", reserve: a, vault: 1n });
  ev.emit({ type: "backup", reserve: a, vault: 7n });
  for (let i = 0; i < PER_RESERVE_MAX + 50; i++) ev.emit({ type: "refused_cap", reserve: a, i });
  ev.emit({ type: "tick", reserve: a, mark: 3 }); // ticks are never replayed
  for (let i = 0; i < 1000; i++) ev.emit({ type: "refused_cap", reserve: b, i }); // noisy neighbour

  const replayA = await recentOf(`reserve=${a}`);
  assert.ok(replayA.every((e) => e.reserve === a));
  assert.deepEqual(
    replayA.slice(0, 2).map((e) => [e.type, e.vault]),
    [
      ["watching", undefined],
      ["backup", "7"],
    ],
  );
  const refusals = replayA.slice(2);
  assert.equal(refusals.length, PER_RESERVE_MAX);
  assert.deepEqual(
    refusals.map((e) => e.i),
    Array.from({ length: PER_RESERVE_MAX }, (_, k) => k + 50),
  );

  // The SSE replay is the same list.
  const sse = await collect(await fetch(`${base}/events?reserve=${a}`), (e) => e.i === PER_RESERVE_MAX + 49);
  assert.deepEqual(sse, replayA);
  // Unfiltered /recent is still the global history, which b's noise has filled.
  const global = (await (await fetch(`${base}/recent`)).json()) as Ev[];
  assert.equal(global.length, 500);
  assert.ok(global.every((e) => e.reserve === b));
});

test("several repeated ?reserve= parameters merge their histories in emission order", async () => {
  const [a, b, c] = [key(), key(), key()];
  ev.emit({ type: "alarm", reserve: a, n: 1 });
  ev.emit({ type: "alarm", reserve: c, n: 2 });
  ev.emit({ type: "alarm", reserve: b, n: 3 });
  ev.emit({ type: "alarm", reserve: a, n: 4 });
  const got = await recentOf(`reserve=${a}&reserve=${b}&reserve=${a}`);
  assert.deepEqual(
    got.map((e) => e.n),
    [1, 3, 4],
  );
  assert.deepEqual(await recentOf(`reserve=${key()}`), []); // a reserve never heard from: nothing, not an error
});

test("a bad reserve parameter is a 400 with { error } on /events and /recent; OPTIONS is unaffected", async () => {
  const a = key();
  const bad = [
    "reserve=",
    "reserve=not-a-key",
    "reserve=0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl",
    `reserve=${a},${key()}`, // a comma list is not the syntax
    `reserve=1${a}`, // base58, but 33 bytes
    "reserve=" + "1".repeat(33), // 33 zero bytes
    Array.from({ length: RESERVE_QUERY_MAX + 1 }, () => `reserve=${a}`).join("&"),
  ];
  for (const q of bad)
    for (const path of ["/events", "/recent"]) {
      const res = await fetch(`${base}${path}?${q}`);
      assert.equal(res.status, 400, `${path}?${q}`);
      assert.match(res.headers.get("content-type") ?? "", /json/);
      assert.equal(typeof ((await res.json()) as { error: unknown }).error, "string");
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
    }
  const pre = await fetch(`${base}/events?reserve=bad`, { method: "OPTIONS" });
  assert.equal(pre.status, 204);
  assert.equal((await fetch(`${base}/recent?reserve=${PUBLIC_ZERO}`)).status, 200);
});

test("a malformed request target gets an answer and the server stays up", async () => {
  for (const target of ["//[/events", "//:99999/events", "//[/recent?reserve=x"]) {
    const reply = await new Promise<string>((resolve, reject) => {
      const sock = connect(ev.port, "127.0.0.1", () => sock.write(`GET ${target} HTTP/1.1\r\nHost: x\r\n\r\n`));
      let got = "";
      sock.on("data", (d) => {
        got += d;
        if (!got.includes("\r\n\r\n")) return;
        sock.destroy();
        resolve(got);
      });
      sock.on("error", reject);
    });
    assert.match(reply, /^HTTP\/1\.1 (400|404)/, target);
  }
  assert.equal((await fetch(`${base}/recent`)).status, 200);
});

test("an SSE client that disconnects is removed from the clients", async () => {
  const before = ev.clientCount();
  const ctl = new AbortController();
  const res = await fetch(`${base}/events?reserve=${key()}`, { signal: ctl.signal });
  assert.equal(res.status, 200);
  for (let i = 0; i < 50 && ev.clientCount() === before; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(ev.clientCount(), before + 1);
  ctl.abort();
  for (let i = 0; i < 100 && ev.clientCount() > before; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(ev.clientCount(), before);
});

test("events with an empty reserve never reach a filtered stream or replay", async () => {
  const a = key();
  ev.emit({ type: "error", reserve: "", error: "discovery: x" });
  const live = await fetch(`${base}/events?reserve=${a}`);
  const seen = collect(live, (e) => e.type === "alarm");
  ev.emit({ type: "registered", reserve: "", hlUser: "0x0" });
  ev.emit({ type: "alarm", reserve: a });
  assert.deepEqual(
    (await seen).map((e) => e.reserve),
    [a],
  );
  assert.deepEqual(
    (await recentOf(`reserve=${a}`)).map((e) => e.type),
    ["alarm"],
  );
});

test(`history is kept for the ${RESERVES_MAX} reserves heard from last; a tick keeps a reserve's history`, async () => {
  const [quiet, ticking] = [key(), key()];
  ev.emit({ type: "alarm", reserve: quiet, n: 1 });
  ev.emit({ type: "alarm", reserve: ticking, n: 2 });
  for (let i = 0; i < RESERVES_MAX - 2; i++) ev.emit({ type: "unwatched", reserve: `other-${i}`, reason: "x" });
  ev.emit({ type: "tick", reserve: ticking, mark: 1 });
  for (let i = 0; i < 2; i++) ev.emit({ type: "unwatched", reserve: `more-${i}`, reason: "x" });

  assert.deepEqual(await recentOf(`reserve=${quiet}`), []); // the oldest, gone
  assert.deepEqual(
    (await recentOf(`reserve=${ticking}`)).map((e) => e.n),
    [2],
  );
});

test("a watched reserve that never ticks keeps its history, watching and backup past any number of others", async () => {
  const w = key();
  watched.add(w);
  ev.emit({ type: "watching", reserve: w, coin: "SOL" });
  ev.emit({ type: "backup", reserve: w, vault: 9n });
  ev.emit({ type: "alarm_cleared", reserve: w });
  for (let i = 0; i < RESERVES_MAX + 400; i++) ev.emit({ type: "unwatched", reserve: key(), reason: "spam" });

  assert.deepEqual(
    (await recentOf(`reserve=${w}`)).map((e) => e.type),
    ["watching", "backup", "alarm_cleared"],
  );
  // The global history has rolled past it; the unfiltered replay still opens with its sticky events.
  const global = (await (await fetch(`${base}/recent`)).json()) as Ev[];
  assert.ok(!global.some((e) => e.reserve === w));
  const all = await collect(await fetch(`${base}/events`), (e) => e.reserve === w && e.type === "backup");
  assert.equal(all.at(-1)!.vault, "9");

  // Stopped: forget drops the sticky pair; unpinned, the history goes the usual way.
  watched.delete(w);
  ev.forget(w);
  for (let i = 0; i < RESERVES_MAX; i++) ev.emit({ type: "unwatched", reserve: key(), reason: "spam" });
  assert.deepEqual(await recentOf(`reserve=${w}`), []);
});
