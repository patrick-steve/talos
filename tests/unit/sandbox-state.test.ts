// The /sandbox page's reducer over a recorded keeper stream (tests/fixtures/sandbox-events.json, shaped from run 3 in
// docs/rescue-log.md and "Both moves" in docs/sandbox.md): gauge, rescue moment, pending credit, cuts, reconnects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  describe,
  end,
  initial,
  links,
  LOG_MAX,
  PRICES_MAX,
  reduce,
  stops,
  type Action,
  type KeeperEvent,
} from "../../app/src/sandbox/state.js";

const EVENTS: KeeperEvent[] = JSON.parse(
  readFileSync(new URL("../fixtures/sandbox-events.json", import.meta.url), "utf8"),
);
const T = EVENTS.find((e) => e.type === "alarm")!.t;
const SIG = String(EVENTS.find((e) => e.type === "solana_confirmed")!.sig);
const HL = String(EVENTS[0].hlUser);
const ev = (e: KeeperEvent): Action => ({ kind: "event", e });
const live = (at = T) => reduce(initial(at), { kind: "open", at });
/** The stream up to and including the first event of `type` (or all of it). */
const upTo = (type?: string) => {
  const i = type ? EVENTS.findIndex((e) => e.type === type) : EVENTS.length - 1;
  return EVENTS.slice(0, i + 1)
    .map(ev)
    .reduce(reduce, live());
};

test("a tick moves the gauge: price, liq, distance and the cushion it is read against", () => {
  const s = upTo("tick");
  assert.equal(s.price, 75);
  assert.equal(s.liqPx, 60);
  assert.equal(s.distance, 0.2);
  assert.equal(s.full, 0.2);
  assert.equal(s.hlUser, HL);
  assert.equal(s.moment, null, "no alarm, no moment");
  const crashed = reduce(s, ev(EVENTS.filter((e) => e.type === "tick")[1]));
  assert.equal(crashed.price, 60.42);
  assert.equal(crashed.full, 0.2, "the cushion keeps its largest reading");
});

test("the alarm opens the moment with every stop waiting", () => {
  const m = upTo("alarm").moment!;
  assert.equal(m.t0, T);
  assert.equal(m.liqFrom, 60);
  assert.equal(m.dryRun, false);
  assert.deepEqual(stops(m), { solana: "waiting", circle: "waiting", hl: "waiting" });
  assert.equal(end(m), null);
});

test("sent and confirmed carry their seconds since the alarm, the sig and its links", () => {
  const sent = upTo("rescue_sent").moment!;
  assert.equal(sent.sent, 504);
  assert.equal(sent.amount, 10);
  assert.equal(stops(sent).solana, "sent");
  const m = upTo("solana_confirmed").moment!;
  assert.equal(m.confirmed, 1076);
  assert.equal(m.sig, SIG);
  assert.deepEqual(stops(m), { solana: "confirmed", circle: "burned", hl: "waiting" });
  assert.equal(end(m), null, "no credit and no error: still waiting, never credited");
  const l = links(m.sig, HL);
  assert.equal(l.solana, `https://explorer.solana.com/tx/${SIG}?cluster=devnet`);
  assert.equal(l.circle, `https://iris-api-sandbox.circle.com/v2/messages/5?transactionHash=${SIG}`);
  assert.match(l.hl!, new RegExp(`hyperliquid-testnet\\.xyz/explorer/address/${HL}$`));
  assert.deepEqual(links(), { solana: undefined, circle: undefined, hl: undefined });
});

test("the credit timeout gives pending (testnet issue); a retried send's error changes nothing", () => {
  const retry = reduce(upTo("solana_confirmed"), ev({ type: "error", t: T + 2000, error: "send failed", attempt: 1 }));
  assert.equal(stops(retry.moment!).hl, "waiting");
  const m = upTo("error").moment!;
  assert.equal(m.creditPending, true);
  assert.equal(m.credited, undefined);
  assert.equal(stops(m).hl, "pending");
  assert.deepEqual(end(m), { kind: "pending" });
  // The same error before any confirm is not a credit timeout.
  const early = reduce(upTo("alarm"), ev({ type: "error", t: T + 9, error: "no HyperCore credit within 120 s" }));
  assert.equal(early.moment!.creditPending, false);
});

test("a real credit ends the moment credited, with its timing and amount", () => {
  const s = reduce(upTo("solana_confirmed"), ev({ type: "hl_credited", t: T + 9500, usdc: 9.701729 }));
  assert.equal(s.moment!.credited, 9500);
  assert.equal(stops(s.moment!).hl, "credited");
  assert.deepEqual(end(s.moment!), { kind: "credited", usdc: 9.701729 });
});

test("refused_cap spends the reserve, then cuts take the size 1 -> 0.75 -> 0.5625 and move liq away", () => {
  const capped = upTo("refused_cap");
  assert.equal(capped.reserve, 0);
  assert.equal(capped.moment!.refused, "cap");
  const s = upTo();
  const m = s.moment!;
  assert.deepEqual(
    m.cuts.map((c) => [c.at, c.sizeBefore, c.sizeAfter, c.liqPx]),
    [
      [122_000, 1, 0.75, 59.86],
      [182_000, 0.75, 0.5625, 59.6733],
    ],
  );
  assert.equal(s.size, 0.5625);
  assert.equal(s.liqPx, 59.6733);
  assert.equal(m.liqFrom, 60);
  assert.deepEqual(end(m), { kind: "cut", size: 0.5625, liqPx: 59.6733 });
  assert.equal(stops(m).hl, "pending", "the cut never turns the missing credit into a credit");
  assert.equal(m.last, 183_000 - 1000, "the stopwatch stops at the last step");
});

test("the cap before any send shows the Solana stop refused, not waiting", () => {
  const s = reduce(live(), ev({ type: "refused_cap", t: T + 5, hourlyLeft: "0" }));
  assert.equal(stops(s.moment!).solana, "refused");
});

test("offline, then a reconnect rebuilds the same state from the server's replay instead of counting twice", () => {
  const before = upTo();
  const off = reduce(before, { kind: "offline" });
  assert.equal(off.connection, "offline");
  assert.deepEqual(off.moment, before.moment, "what was seen stays on screen");
  const back = EVENTS.filter((e) => e.type !== "tick") // the server replays all but ticks
    .map(ev)
    .reduce(reduce, reduce(off, { kind: "open", at: T + 1000 }));
  assert.equal(back.connection, "live");
  assert.deepEqual(back.moment, before.moment);
  assert.equal(back.size, before.size);
});

test("reset closes the moment for good; a replayed alarm from before it opens nothing", () => {
  const s = reduce(upTo(), { kind: "reset" });
  assert.equal(s.moment, null);
  assert.equal(s.size, 1);
  const replayed = EVENTS.map(ev).reduce(reduce, reduce(s, { kind: "open", at: T + 201_000 }));
  assert.equal(replayed.moment, null);
  assert.equal(replayed.size, 0.5625, "the replay still says what happened to the position");
});

test("old history and stray events open no moment; a tick back at the config liq means the position was reset", () => {
  const late = live(T + 10 * 60_000); // the alarm is 10 min old: history, not a moment
  const s = EVENTS.map(ev).reduce(reduce, late);
  assert.equal(s.moment, null);
  assert.equal(s.reserve, 0);
  for (const e of [
    { type: "sandbox_price", t: T, price: 75 },
    { type: "error", t: T, error: "fetch failed" },
    { type: "hl_credited", t: T, usdc: 1 },
  ])
    assert.equal(reduce(live(), ev(e)).moment, null, e.type);
  const reset = reduce(s, ev({ type: "tick", t: T + 700_000, mark: 75, liqPx: 60, distance: 0.2 }));
  assert.equal(reset.size, 1);
});

test("a second rescue after the first ended starts its own moment, timed from its alarm tick", () => {
  const s = reduce(
    upTo("error"),
    ev({ type: "rescue_sent", t: T + 125_000, secondsSinceAlarm: 0.5, amount: "9239741" }),
  );
  assert.equal(s.moment!.t0, T + 124_500);
  assert.equal(s.moment!.sent, 500);
  assert.equal(s.moment!.amount, 9.239741);
});

test("a refusal with no cut after it ends the moment, and its repeats don't move the stopwatch", () => {
  const alarmed = upTo("alarm");
  let s = reduce(alarmed, ev({ type: "refused_cap", t: T + 400, hourlyLeft: "0" }));
  s = reduce(s, ev({ type: "refused_cap", t: T + 1400, hourlyLeft: "0" }));
  assert.deepEqual(end(s.moment!), { kind: "refused", why: "cap" });
  assert.equal(s.moment!.last, 400);
  const empty = reduce(alarmed, ev({ type: "reserve_empty", t: T + 400, vault: "0" }));
  assert.deepEqual(end(empty.moment!), { kind: "refused", why: "empty" });
  const cut = reduce(s, ev({ type: "shrunk", t: T + 2000, sizeBefore: 1, sizeAfter: 0.75, liqPx: 59.86 }));
  assert.deepEqual(end(cut.moment!), { kind: "cut", size: 0.75, liqPx: 59.86 }, "a later cut still takes over");
});

test("a paused reserve or a side mismatch ends the moment unsent; a dry-run alarm ends at once", () => {
  for (const error of ["reserve is paused", "reserve protects a long, position is short"]) {
    const s = reduce(upTo("alarm"), ev({ type: "error", t: T + 300, error }));
    assert.deepEqual(end(s.moment!), { kind: "failed", why: error });
    assert.equal(stops(s.moment!).solana, "failed");
  }
  const dry = reduce(live(), ev({ type: "alarm", t: T, liqPx: 60, dryRun: true }));
  assert.deepEqual(end(dry.moment!), { kind: "dry" });
});

test("a confirm without a sig keeps the stops honest and links to nothing", () => {
  const s = reduce(upTo("rescue_sent"), ev({ type: "solana_confirmed", t: T + 900, landed: "reread" }));
  assert.equal(stops(s.moment!).solana, "confirmed");
  assert.equal(s.moment!.sig, undefined);
  assert.equal(links(s.moment!.sig).solana, undefined);
});

test("terminal: ticks build the price history (capped) and carry the alarm price", () => {
  const s = upTo("tick");
  assert.deepEqual(s.marks, [{ t: EVENTS.find((e) => e.type === "tick")!.t, px: 75 }]);
  const tick = (i: number): Action =>
    ev({ type: "tick", t: T + i * 1000, mark: 70 + (i % 3), liqPx: 60, distance: 0.1, alarmPrice: 63 });
  const many = Array.from({ length: PRICES_MAX + 20 }, (_, i) => tick(i)).reduce(reduce, s);
  assert.equal(many.marks.length, PRICES_MAX);
  assert.equal(many.marks.at(-1)!.t, T + (PRICES_MAX + 19) * 1000, "the newest is kept, the oldest dropped");
  assert.equal(many.alarmPrice, 63);
});

test("terminal: a backup snapshot reads 6-decimal strings as USDC, and only a testnet one has a lifetime field", () => {
  const b = (extra: object) =>
    reduce(
      live(),
      ev({
        type: "backup",
        t: T,
        reserve: "R",
        vault: "10480000",
        maxPerRescue: "10000000",
        maxPerHour: "10000000",
        hourlyLeft: "0",
        shrinkOptIn: true,
        paused: false,
        ...extra,
      }),
    );
  assert.deepEqual(b({ testnetLifetimeLeft: "939520000" }).backup, {
    vault: 10.48,
    maxPerRescue: 10,
    maxPerHour: 10,
    hourlyLeft: 0,
    shrinkOptIn: true,
    paused: false,
    lifetimeLeft: 939.52,
  });
  assert.equal(b({}).backup!.lifetimeLeft, undefined);
  assert.equal(b({}).log.length, 0, "a snapshot is shown in its panel, not logged");
});

test("terminal: the log tells the rescue in order, timed from the alarm, with the explorer each step points to", () => {
  const s = upTo();
  const steps = s.log.filter((l) => l.sinceAlarm !== undefined);
  const kinds = steps.map((l) => l.k);
  assert.equal(kinds[0], "alarm");
  assert.ok(kinds.indexOf("rescue sent") < kinds.indexOf("Solana confirmed"));
  assert.equal(steps[0].sinceAlarm, 0);
  assert.equal(s.log.find((l) => l.k === "Solana confirmed")!.link, "solana");
  assert.equal(s.log.find((l) => l.k === "Solana confirmed")!.href, links(SIG).solana, "its own signature");
  assert.ok(!s.log.some((l) => l.k === "tick"), "ticks are the chart, not the log");
  assert.ok(s.log.length <= LOG_MAX);
});

test("terminal: the lifetime refusal and the credit timeout read as what they are", () => {
  assert.equal(
    describe({ type: "refused_cap", t: T, testnetLifetimeLeft: "0" })!.text,
    "testnet address at its lifetime deposit limit",
  );
  assert.equal(describe({ type: "refused_cap", t: T, hourlyLeft: "0" })!.text, "the hour's cap is spent");
  const pending = describe({ type: "error", t: T, error: "no HyperCore credit within 120 s" })!;
  assert.deepEqual([pending.k, pending.link], ["credit pending", "circle"]);
  assert.equal(describe({ type: "tick", t: T }), null);
});

test("terminal: a refusal repeated every tick is one log line with a count", () => {
  const refuse = (i: number): Action => ev({ type: "refused_cap", t: T + i * 1000, hourlyLeft: "0" });
  const s = [0, 1, 2, 3].map(refuse).reduce(reduce, live());
  assert.equal(s.log.length, 1);
  assert.deepEqual([s.log[0].n, s.log[0].t], [4, T + 3000]);
});

test("terminal: a keeper reset in the stream closes the moment, so a reload's replay stays reset", () => {
  const replay = [...EVENTS.slice(0, EVENTS.findIndex((e) => e.type === "solana_confirmed") + 1)];
  const last = replay.at(-1)!.t;
  const s = [...replay, { type: "sandbox_price", t: last + 5000, price: 75, reset: true }]
    .map(ev)
    .reduce(reduce, live());
  assert.equal(s.moment, null);
  assert.equal(s.log.at(-1)!.k, "reset");
  const later = reduce(s, ev({ type: "error", t: last + 120_000, error: "no HyperCore credit within 120 s" }));
  assert.equal(later.moment, null, "the old rescue's late credit timeout opens nothing");
  const crash = reduce(s, ev({ type: "sandbox_price", t: last + 9000, price: 60.42 }));
  assert.equal(crash.log.at(-1)!.k, "test price", "a crash is not a reset");
});

test("F-29: a simulated credit ends the moment credited, says so, moves the line, and the next tick is no reset", () => {
  const s0 = upTo("solana_confirmed");
  const t = s0.seen + 5000;
  const s = reduce(s0, ev({ type: "hl_credited", t, usdc: 9.2, simulated: true, forwardTxHash: "0xF", liqPx: 46.2 }));
  assert.deepEqual([s.moment!.simulated, s.moment!.forwardTx, s.liqPx], [true, "0xF", 46.2]);
  assert.deepEqual(end(s.moment!), { kind: "credited", usdc: 9.2 });
  assert.equal(s.log.at(-1)!.k, "credited (simulated)");
  const next = reduce({ ...s, size: 0.75 }, ev({ type: "tick", t: t + 1000, mark: 70, liqPx: 46.2, distance: 0.3 }));
  assert.equal(next.size, 0.75, "the credit's own line is not read as a reset");
});

test("F-29: the simulated path's timeout ends pending and its FAILED forward ends failed", () => {
  const s0 = upTo("solana_confirmed");
  const t = s0.seen + 1000;
  const late = reduce(
    s0,
    ev({ type: "error", t, error: "no HyperCore credit within 120 s: Circle's forward did not complete" }),
  );
  assert.equal(end(late.moment!)!.kind, "pending");
  const failed = reduce(s0, ev({ type: "error", t, error: "Circle's forward to HyperCore FAILED" }));
  assert.equal(end(failed.moment!)!.kind, "failed");
});
