// Keeper liveness (F-34): the watcher's last good read, and GET /health's shape, tick age and reserve filter.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEvents, type Events } from "../../keeper/src/events.js";
import { healthRoute, type Health } from "../../keeper/src/health.js";
import type { Snapshot } from "../../keeper/src/hl.js";
import { Watcher, type WatcherStatus } from "../../keeper/src/watch.js";

const HL_USER = "0x5632c831ae74093163f171e122199a244749e78e";
const T0 = 1_700_000_000_000;

function watcher(read: () => Promise<Snapshot>, owner: string, sandbox = false) {
  return new Watcher({ owner, hlUser: HL_USER, coin: "SOL" }, { dryRun: true, sandbox, emit: () => {}, read });
}
const flat = async (): Promise<Snapshot> => ({ pos: null, withdrawable: 0, mark: 75 });

test("lastTickMs is the last tick whose read succeeded, even with no position and no tick event", async () => {
  let fail = false;
  const w = watcher(async () => {
    if (fail) throw new Error("venue down");
    return flat();
  }, "11111111111111111111111111111112");
  assert.equal(w.status().lastTickMs, null);
  await w.tick(T0 + 1000);
  assert.equal(w.status().lastTickMs, T0 + 1000);
  fail = true;
  await w.tick(T0 + 2000); // a failed read is an error event, not a sign of life
  assert.equal(w.status().lastTickMs, T0 + 1000);
  const s = w.status();
  assert.deepEqual(
    { coin: s.coin, hlUser: s.hlUser, warm: s.warm, dryRun: s.dryRun, sandbox: s.sandbox },
    { coin: "SOL", hlUser: HL_USER, warm: false, dryRun: true, sandbox: false },
  );
  assert.equal(s.reserve, w.reserve);
});

const logFile = join(mkdtempSync(join(tmpdir(), "talos-health-")), "events.jsonl");
let ev: Events;
let base: string;
let now = T0 + 90_500;
const ticked = watcher(flat, "11111111111111111111111111111112");
const idle = watcher(flat, "11111111111111111111111111111113", true);

before(async () => {
  await ticked.tick(T0 + 88_000);
  ev = await startEvents(
    0,
    logFile,
    {},
    healthRoute({ statuses: () => [ticked, idle].map((w) => w.status()), startedMs: T0, tickMs: 1000, now: () => now }),
  );
  base = `http://127.0.0.1:${ev.port}`;
});
after(() => ev.close());

test("GET /health: ok, now, uptime, tick cadence, and per position its last tick and age", async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const h = (await res.json()) as Health;
  assert.deepEqual(
    { ok: h.ok, now: h.now, uptimeSecs: h.uptimeSecs, tickMs: h.tickMs },
    { ok: true, now: T0 + 90_500, uptimeSecs: 90, tickMs: 1000 },
  );
  const keys: (keyof WatcherStatus | "lastTickAgeSecs")[] = [
    "reserve",
    "coin",
    "hlUser",
    "lastTickMs",
    "lastTickAgeSecs",
    "warm",
    "dryRun",
    "sandbox",
  ];
  for (const p of h.positions) assert.deepEqual(Object.keys(p).sort(), [...keys].sort());
  const [a, b] = h.positions;
  assert.equal(a.reserve, ticked.reserve);
  assert.equal(a.lastTickMs, T0 + 88_000);
  assert.equal(a.lastTickAgeSecs, 2.5);
  assert.deepEqual([b.reserve, b.lastTickMs, b.lastTickAgeSecs, b.sandbox], [idle.reserve, null, null, true]);

  now += 10_000; // the age grows with the clock while no tick lands
  const later = (await (await fetch(`${base}/health`)).json()) as Health;
  assert.equal(later.positions[0].lastTickAgeSecs, 12.5);
});

test("GET /health?reserve= narrows the positions; a bad reserve is a 400", async () => {
  const one = (await (await fetch(`${base}/health?reserve=${idle.reserve}`)).json()) as Health;
  assert.deepEqual(
    one.positions.map((p) => p.reserve),
    [idle.reserve],
  );
  const none = (await (await fetch(`${base}/health?reserve=11111111111111111111111111111111`)).json()) as Health;
  assert.deepEqual(none.positions, []);
  const bad = await fetch(`${base}/health?reserve=nope`);
  assert.equal(bad.status, 400);
  assert.equal(typeof ((await bad.json()) as { error: unknown }).error, "string");
});
