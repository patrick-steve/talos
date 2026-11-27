// F-37 /dashboard, the pure parts of app/src/dashboard/model.ts: the filtered event stream folded per reserve (ticks,
// backup, the rescue log in order with its seconds since the alarm, refusals and failures), "keeper online" from the
// documented /health shapes (dry run, a stale answer), fresh ticks only, the withdraw / sweep amount rules, the sweep's
// cluster pairing, and the stream query.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allOf,
  freshTick,
  HEALTH_STALE_MS,
  initialLive,
  iris,
  lines,
  onlineState,
  parseHealth,
  parseSweep,
  parseUpTo,
  reduceLive,
  reserveQuery,
  solscan,
  sweepBlocked,
  type Health,
  type Live,
  type Net,
} from "../../app/src/dashboard/model.js";
import type { KeeperEvent } from "../../app/src/sandbox/state.js";
import { BACKOFF_MIN_MS, nextBackoff } from "../../app/src/sandbox/stream.js";

const A = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const B = "So11111111111111111111111111111111111111112";
const NET: Net = { cluster: "devnet", testnetHl: true };
const SIG = "5h6xBEauJ3PK6SWCZ1PGjBvj8vDdWG3KpwATGy1ARAXFSDwt8GFXM7W5Ncn16wmqokgpiKRLuS83KUxyZyv2sUYv";
const T0 = 1_764_000_000_000;

const fold = (events: KeeperEvent[], s: Live = initialLive([A, B])) =>
  events.reduce((x, e) => reduceLive(x, e, NET), s);
const ev = (type: string, dt: number, extra: Record<string, unknown> = {}): KeeperEvent => ({
  type,
  t: T0 + dt,
  reserve: A,
  ...extra,
});

test("tick and backup fill the card; another reserve's and an unknown reserve's events stay out", () => {
  const s = fold([
    ev("tick", 0, { mark: 150, liqPx: 140, distance: 0.0667, alarm: 0.03, alarmPrice: 144.2, sigma: 0.01, warm: true }),
    ev("backup", 1, {
      vault: "40000000",
      maxPerRescue: "20000000",
      maxPerHour: "40000000",
      hourlyLeft: "20000000",
      shrinkOptIn: true,
      paused: false,
    }),
    { type: "tick", t: T0, reserve: "Unknown1111111111111111111111111111111111", mark: 1 },
  ]);
  assert.deepEqual(s[A].tick, { t: T0, mark: 150, liqPx: 140, distance: 0.0667, alarm: 0.03, alarmPrice: 144.2 });
  assert.equal(s[A].backup?.vault, 40);
  assert.equal(s[A].backup?.hourlyLeft, 20);
  assert.equal(s[A].log.length, 0, "ticks and backups are not log lines");
  assert.deepEqual(s[B], { log: [] });
  assert.equal(Object.keys(s).length, 2);
});

test("a full rescue reads alarm -> sent -> Solana -> Circle -> credited -> margin, stamped since the alarm", () => {
  const s = fold([
    ev("alarm", 0, { mark: 144, liqPx: 140, distance: 0.028, alarm: 0.03, dryRun: false }),
    ev("rescue_sent", 400, { amount: "20000000", secondsSinceAlarm: 0.4 }),
    ev("solana_confirmed", 1900, { sig: SIG, pythTxs: 1, secondsSinceAlarm: 1.9 }),
    ev("hl_credited", 21_000, { usdc: 19.99, ledgerType: "deposit", secondsSinceAlarm: 21 }),
    ev("margin_added", 22_000, { margin: "isolated", usdc: 19.99, secondsSinceAlarm: 22 }),
  ]);
  const log = s[A].log;
  assert.deepEqual(
    log.map((l) => l.k),
    ["alarm", "rescue sent", "Solana confirmed", "Circle CCTP", "credited", "margin added"],
  );
  assert.deepEqual(
    log.map((l) => l.sinceAlarm),
    [0, 400, 1900, 1900, 21_000, 22_000],
  );
  assert.equal(log[1].text, "20.00 USDC from your Solana reserve");
  assert.equal(log[2].href, solscan("tx", SIG, "devnet"));
  assert.equal(log[2].href, `https://solscan.io/tx/${SIG}?cluster=devnet`);
  assert.equal(log[3].href, iris(SIG, "devnet"));
  assert.equal(log[3].link, "circle");
  assert.equal(log[5].text, "19.99 USDC added as isolated margin");
  assert.equal(s[A].alarmT, T0);
});

test("a confirm without a signature (landed on a re-read) gets no links; mainnet links leave the cluster off", () => {
  const [solana, circle] = lines(ev("solana_confirmed", 0, { landed: "reread" }), NET);
  assert.equal(solana.href, undefined);
  assert.equal(circle.href, undefined);
  const [m] = lines(ev("solana_confirmed", 0, { sig: SIG }), { cluster: "mainnet", testnetHl: false });
  assert.equal(m.href, `https://solscan.io/tx/${SIG}`);
  assert.equal(iris(SIG, "mainnet"), `https://iris-api.circle.com/v2/messages/5?transactionHash=${SIG}`);
});

test("refusals and failures in plain words; a refusal repeated every tick is one line with a count", () => {
  const s = fold([
    ev("alarm", 0, { mark: 144, liqPx: 140 }),
    ev("refused_cap", 100, { hourlyLeft: "0", maxPerRescue: "20000000" }),
    ev("refused_cap", 1100, { hourlyLeft: "0", maxPerRescue: "20000000" }),
    ev("shrunk", 2000, { fraction: 0.25, readdedUsdc: 0 }),
    ev("reserve_empty", 3000, { vault: "0" }),
    ev("rescue_skipped", 4000, { priceE8: "1", alarmPriceE8: "2" }),
    ev("rescue_skipped", 5000, { reason: "fee_share", amount: "1000000" }),
    ev("rescue_failed", 6000, { error: "blockhash not found", attempts: 3 }),
  ]);
  const log = s[A].log;
  assert.deepEqual(
    log.map((l) => [l.k, l.text, l.n, l.sinceAlarm]),
    [
      ["alarm", "mark $144 crossed the alarm", undefined, 0],
      ["not sent", "the per-rescue or hourly cap leaves less than 1 USDC", 2, 1100],
      ["trimmed", "25% cut, reduce-only", undefined, 2000],
      ["not sent", "the vault holds less than 1 USDC", undefined, 3000],
      ["skipped", "the Pyth price has not crossed the on-chain alarm", undefined, 4000],
      ["skipped", "Circle's fee would be more than 5% of the amount", undefined, 5000],
      ["rescue failed", "after 3 attempts: blockhash not found", undefined, 6000],
    ],
  );
  assert.ok(log.every((l) => l.tone !== "ok"));
});

test("position_closed drops the tick; unwatched keeps the keeper's reason until watching", () => {
  let s = fold([ev("tick", 0, { mark: 1, liqPx: 1, distance: 1, alarm: 1, alarmPrice: 1 }), ev("position_closed", 5)]);
  assert.equal(s[A].tick, undefined);
  s = fold([ev("unwatched", 6, { reason: "no approved agent for this owner" })], s);
  assert.equal(s[A].unwatched, "no approved agent for this owner");
  s = fold([ev("watching", 7, { hlUser: "0xabc", coin: "SOL", dryRun: false })], s);
  assert.equal(s[A].unwatched, undefined);
});

test("alarm_cleared ends the alarm, so later unstamped steps get no seconds-since; a bad signature gets no link", () => {
  const s = fold([
    ev("alarm", 0, { mark: 144 }),
    ev("alarm_cleared", 500, { mark: 150 }),
    ev("solana_confirmed", 9000, { sig: "not-a-signature/../x" }),
  ]);
  assert.equal(s[A].alarmT, undefined);
  const last = s[A].log.at(-1);
  assert.equal(last?.sinceAlarm, undefined);
  assert.equal(last?.href, undefined);
  assert.ok(s[A].log.every((l) => l.href === undefined));
});

test("parseHealth keeps the documented shape, stamps the local arrival time, and refuses anything else", () => {
  const h = parseHealth(
    {
      ok: true,
      now: T0,
      uptimeSecs: 5,
      tickMs: 1000,
      positions: [
        {
          reserve: A,
          coin: "SOL",
          hlUser: "0x1",
          lastTickMs: T0 - 2000,
          lastTickAgeSecs: 2,
          warm: true,
          dryRun: false,
        },
        { reserve: B, coin: "BTC", hlUser: "0x2", lastTickMs: null, lastTickAgeSecs: null, warm: false, dryRun: true },
      ],
    },
    42,
  );
  assert.equal(h?.at, 42);
  assert.deepEqual(h?.positions, [
    { reserve: A, lastTickAgeSecs: 2, warm: true, dryRun: false },
    { reserve: B, lastTickAgeSecs: null, warm: false, dryRun: true },
  ]);
  assert.equal(parseHealth({ error: "bad reserve" }, 0), null);
  assert.equal(parseHealth(null, 0), null);
});

// Local and keeper clocks deliberately differ (by 5 s), so the tests catch a mix-up of the two.
const LOCAL = T0 + 5_000;
const health = (p: Partial<Health["positions"][number]>[], at = LOCAL): Health => ({
  now: T0,
  at,
  positions: p.map((x) => ({ reserve: A, lastTickAgeSecs: 1, warm: true, dryRun: false, ...x })),
});
const tick = (age: number) => ({
  log: [],
  tick: { t: T0 - age, mark: 1, liqPx: 1, distance: 1, alarm: 1, alarmPrice: 1 },
});

test("keeper online: offline, waiting for discovery, first read, stale, live, warming, no open position", () => {
  assert.equal(onlineState(undefined, A, undefined, LOCAL).badge, "waiting");
  assert.deepEqual(onlineState(null, A, undefined, LOCAL), { badge: "offline", text: "Keeper offline" });
  const notYet = onlineState(health([]), A, { log: [] }, LOCAL);
  assert.equal(notYet.text, "Waiting for the keeper");
  assert.match(notYet.note ?? "", /every 30 seconds/);
  const unwatched = onlineState(health([]), A, { log: [], unwatched: "market not supported" }, LOCAL);
  assert.equal(unwatched.badge, "offline");
  assert.match(unwatched.note ?? "", /market not supported/);
  assert.equal(onlineState(health([{ lastTickAgeSecs: null }]), A, undefined, LOCAL).badge, "waiting");
  const stale = onlineState(health([{ lastTickAgeSecs: 12.4 }]), A, tick(12_000), LOCAL);
  assert.equal(stale.badge, "offline");
  assert.match(stale.note ?? "", /12 s ago/);
  assert.deepEqual(onlineState(health([{ lastTickAgeSecs: 0.5 }]), A, tick(800), LOCAL), {
    badge: "online",
    text: "Keeper online ✓",
  });
  // Reads succeed but no tick event: live mode still warming, or no position with a liquidation price.
  assert.match(onlineState(health([{ warm: false }]), A, { log: [] }, LOCAL).note ?? "", /Warming up/);
  const closed = onlineState(health([{ lastTickAgeSecs: 0.9 }]), A, tick(60_000), LOCAL);
  assert.equal(closed.badge, "online");
  assert.match(closed.note ?? "", /No open position/);
  assert.equal(onlineState(health([{ reserve: B }]), A, undefined, LOCAL).text, "Waiting for the keeper");
});

test("a dry-run keeper gets its own badge, even with fresh ticks", () => {
  for (const live of [{ log: [] }, tick(500)]) {
    const d = onlineState(health([{ dryRun: true, warm: false }]), A, live, LOCAL);
    assert.deepEqual(d, { badge: "dry", text: "Dry run", note: "Keeper is in dry run: it watches but will not send." });
  }
  // An unreachable or stale keeper is offline first, dry run or not.
  assert.equal(onlineState(health([{ dryRun: true, lastTickAgeSecs: 30 }]), A, tick(500), LOCAL).badge, "offline");
});

test("a /health answer older than 20 s (local clock) reads as offline; a reserve past the first 20 has no live data", () => {
  const h = health([{ lastTickAgeSecs: 0.5 }]);
  assert.equal(onlineState(h, A, tick(500), LOCAL + HEALTH_STALE_MS).badge, "online");
  const old = onlineState(h, A, tick(500), LOCAL + HEALTH_STALE_MS + 1_000);
  assert.equal(old.badge, "offline");
  assert.match(old.note ?? "", /No answer from the keeper for 21 s/);
  const beyond = onlineState(h, A, tick(500), LOCAL, false);
  assert.equal(beyond.text, "No live data");
  assert.match(beyond.note ?? "", /first 20/);
});

test("tick stats only while fresh on the keeper's clock: stale, missing health or an old answer show none", () => {
  const h = health([]);
  assert.deepEqual(freshTick(tick(9_000), h, LOCAL), tick(9_000).tick);
  assert.equal(freshTick(tick(10_000), h, LOCAL), undefined);
  // 9 s old at the answer, 2 s later locally: 11 s old now.
  assert.equal(freshTick(tick(9_000), h, LOCAL + 2_000), undefined);
  assert.equal(freshTick(tick(100), undefined, LOCAL), undefined);
  assert.equal(freshTick(tick(100), null, LOCAL), undefined);
  assert.equal(freshTick({ log: [] }, h, LOCAL), undefined);
});

test("amounts: digits with at most 6 decimals, above 0, at most the balance, signed in canonical form", () => {
  assert.deepEqual(parseUpTo(" 12.5 ", 40), { ok: true, usdc: 12.5, text: "12.5" });
  assert.deepEqual(parseUpTo("012.500", 40), { ok: true, usdc: 12.5, text: "12.5" });
  assert.deepEqual(parseUpTo("40.123456", 40.123456), { ok: true, usdc: 40.123456, text: "40.123456" });
  for (const bad of ["", "abc", "1.1234567", "-1", "1e3", ".5", "1,5", "0x10"])
    assert.equal(parseUpTo(bad, 100).ok, false, bad);
  assert.deepEqual(parseUpTo("0.0000001", 1).ok, false);
  assert.deepEqual(parseUpTo("0", 1), { ok: false, why: "Enter more than 0." });
  assert.deepEqual(parseUpTo("40.000001", 40), { ok: false, why: "At most 40 USDC." });
  assert.equal(parseUpTo("0.1", 0).ok, false, "nothing to withdraw");
});

test("all is rounded down, never above the balance, and always accepted", () => {
  assert.equal(allOf(40), "40");
  assert.equal(allOf(12.3456789), "12.345678");
  assert.equal(allOf(0.5), "0.5");
  assert.equal(allOf(12.345679), "12.345679", "a 6-decimal vault survives float error");
  assert.equal(allOf(1234567 / 1e6), "1.234567");
  for (const max of [12.3456789, 40, 0.999999, 1234567 / 1e6, 0.1 + 0.2])
    assert.equal(parseUpTo(allOf(max), max).ok, true, String(max));
  assert.equal(parseUpTo("12.345679", 12.3456789).ok, false, "rounding up past the balance is refused");
});

test("a sweep needs at least 1 USDC, with its own reason", () => {
  assert.deepEqual(parseSweep("0.9", 100), {
    ok: false,
    why: "At least 1 USDC: Circle keeps about 0.5 USDC of each withdrawal.",
  });
  assert.deepEqual(parseSweep("1", 100), { ok: true, usdc: 1, text: "1" });
  assert.equal(parseSweep("2", 1.5).ok, false);
});

test("the sweep is refused unless Solana mainnet pairs with Hyperliquid mainnet, or devnet with testnet", () => {
  assert.equal(sweepBlocked({ cluster: "mainnet", testnetHl: false }), null);
  assert.equal(sweepBlocked({ cluster: "devnet", testnetHl: true }), null);
  assert.match(sweepBlocked({ cluster: "devnet", testnetHl: false }) ?? "", /devnet with Hyperliquid mainnet/);
  assert.match(sweepBlocked({ cluster: "mainnet", testnetHl: true }) ?? "", /mainnet with Hyperliquid testnet/);
});

test("the stream query repeats reserve=, at most 20", () => {
  assert.equal(reserveQuery([A, B]), `reserve=${A}&reserve=${B}`);
  const many = Array.from({ length: 25 }, () => A);
  assert.equal(reserveQuery(many).split("&").length, 20);
});

test("the stream backs off 2 s, 4 s, ... up to 30 s", () => {
  const seq = [BACKOFF_MIN_MS];
  while (seq.length < 6) seq.push(nextBackoff(seq.at(-1)!));
  assert.deepEqual(seq, [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
});
