// Reserve discovery: the keeper filter's offset, feed → market mapping, and which reserves become positions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { PYTH_FEEDS } from "../../sdk/src/index.js";
import {
  DISC,
  SIDE_LONG,
  USDC_MINT_DEVNET,
  decodeReserve,
  feedIdBytes,
  initReserveIx,
  type ReserveParams,
} from "../../sdk/src/program.js";
import {
  KEEPER_OFFSET,
  RESERVE_SIZE,
  coinForFeed,
  keeperFilters,
  reconcile,
  toPositions,
  type Found,
  type LiveView,
  type Watched,
} from "../../keeper/src/discover.js";
import type { AgentEntry } from "../../keeper/src/agents.js";

const KEEPER = Keypair.generate().publicKey;
const OWNER = Keypair.generate().publicKey;
const HL = "0x4026cbf722fb71c7ad10112377063f185f3d152b";

function params(feed: string): ReserveParams {
  return {
    keeper: KEEPER,
    pythFeedId: feedIdBytes(feed),
    side: SIDE_LONG,
    alarmPriceE8: 100n * 10n ** 8n,
    priceToleranceBps: 50,
    maxPriceAgeSecs: 30,
    maxPerRescue: 10_000_000n,
    maxPerHour: 10_000_000n,
    cooldownSecs: 30,
    maxFeeCap: 1_000_000n,
    keeperAlarmMoveBps: 100,
    shrinkOptIn: true,
  };
}

/** A Reserve account as the program lays it out (docs/program.md): the params bytes are the ones init_reserve
 *  sends, so this fixture follows the SDK's own encoder. */
function reserveData(feed: string, hl = HL, owner = OWNER): Buffer {
  const ix = initReserveIx({ owner, hlRecipient: hl, params: params(feed), mint: USDC_MINT_DEVNET });
  const paramBytes = ix.data.subarray(8 + 20); // discriminator, recipient, then params
  const head = Buffer.concat([
    Buffer.from(DISC.reserveAccount),
    owner.toBuffer(),
    Buffer.from(hl.slice(2), "hex"),
    USDC_MINT_DEVNET.toBuffer(),
    Buffer.from([255]),
    paramBytes,
  ]);
  return Buffer.concat([head, Buffer.alloc(RESERVE_SIZE - head.length)]);
}

test("the keeper filter points at params.keeper in a real layout", () => {
  const data = reserveData(PYTH_FEEDS.SOL);
  assert.equal(data.length, RESERVE_SIZE);
  assert.ok(new PublicKey(data.subarray(KEEPER_OFFSET, KEEPER_OFFSET + 32)).equals(KEEPER));
  assert.ok(decodeReserve(data).params.keeper.equals(KEEPER));
  assert.deepEqual(keeperFilters(KEEPER), [
    { dataSize: RESERVE_SIZE },
    { memcmp: { offset: KEEPER_OFFSET, bytes: KEEPER.toBase58() } },
  ]);
});

test("feed ids map to the supported markets and nothing else", () => {
  for (const [coin, feed] of Object.entries(PYTH_FEEDS)) assert.equal(coinForFeed(feedIdBytes(feed)), coin);
  assert.equal(coinForFeed(new Uint8Array(32).fill(9)), undefined);
});

const agentOf = (address: string, owner = OWNER): AgentEntry => ({
  privateKey: `0x${"1".repeat(64)}`,
  address: address as `0x${string}`,
  owner: owner.toBase58(),
  validUntil: 1,
});
const AGENT = agentOf("0x" + "a1".repeat(20));

test("a reserve becomes a candidate only with a supported market and an agent approved for its owner", () => {
  const [sol, btc, odd, junk, stranger] = Array.from({ length: 5 }, () => Keypair.generate().publicKey);
  const other = "0x" + "ab".repeat(20);
  const found = toPositions(
    [
      { pubkey: sol, data: reserveData(PYTH_FEEDS.SOL) },
      { pubkey: btc, data: reserveData(PYTH_FEEDS.BTC, other) },
      { pubkey: odd, data: reserveData("09".repeat(32)) },
      { pubkey: junk, data: Buffer.alloc(RESERVE_SIZE) },
      // Someone else opens a reserve crediting the trader: the trader's approval was for OWNER, not for them.
      { pubkey: stranger, data: reserveData(PYTH_FEEDS.ETH, HL, Keypair.generate().publicKey) },
    ],
    (u) => (u === HL ? AGENT : undefined),
  );
  // The reserve is the account found, not a PDA derived again: the seeds may change (F-30).
  assert.deepEqual(found.watch, [
    { p: { owner: OWNER.toBase58(), hlUser: HL, coin: "SOL", reserve: sol.toBase58() }, agent: AGENT },
  ]);
  assert.deepEqual(found.skipped, [
    { reserve: btc.toBase58(), reason: "no approved agent for its address" },
    { reserve: odd.toBase58(), reason: "price feed is not a supported market" },
    { reserve: junk.toBase58(), reason: "not a reserve account" },
    { reserve: stranger.toBase58(), reason: "owner is not the one the trader approved" },
  ]);
});

const w = (reserve: string, coin = "SOL", agent = AGENT, hlUser = HL): Watched => ({
  p: { owner: agent.owner, hlUser: hlUser as `0x${string}`, coin, reserve },
  agent,
});
const plan = (o: {
  live?: [string, LiveView][];
  found?: Partial<Found>;
  noted?: [string, string][];
  refused?: [string, number][];
  max?: number;
}) =>
  reconcile({
    live: new Map(o.live ?? []),
    found: { watch: [], skipped: [], ...o.found },
    noted: new Map(o.noted ?? []),
    refusedUntil: new Map(o.refused ?? []),
    now: 1000,
    maxDiscovered: o.max ?? 50,
  });
const watching = (agent = AGENT.address, coin = "SOL"): LiveView => ({ agent, hlUser: HL, coin });

test("reconcile: starts new candidates, keeps the unchanged, restarts on a new agent without a note", () => {
  assert.deepEqual(plan({ found: { watch: [w("R1")] } }), { stop: [], start: [w("R1")], notes: [], capHit: false });
  assert.deepEqual(plan({ live: [["R1", watching()]], found: { watch: [w("R1")] } }).start, []);
  const renewed = agentOf("0x" + "b2".repeat(20));
  const p = plan({ live: [["R1", watching()]], found: { watch: [w("R1", "SOL", renewed)] } });
  assert.deepEqual(p.stop, [{ reserve: "R1", reason: "new agent" }]);
  assert.deepEqual(p.start, [w("R1", "SOL", renewed)]);
  assert.deepEqual(p.notes, []);
});

test("reconcile: stops on expiry or a gone reserve, with exactly one note per reserve", () => {
  const p = plan({
    live: [
      ["R1", watching()],
      ["R2", watching(AGENT.address, "BTC")],
    ],
    found: { skipped: [{ reserve: "R1", reason: "no approved agent for its address" }] },
  });
  assert.deepEqual(p.stop, [
    { reserve: "R1", reason: "no approved agent for its address" },
    { reserve: "R2", reason: "reserve gone" },
  ]);
  assert.deepEqual(p.notes, p.stop); // R1 is both stopped and skipped: still one note
});

test("reconcile: a config reserve is never doubled, stopped or noted", () => {
  const p = plan({
    live: [["R1", { hlUser: HL, coin: "SOL" }]],
    found: { watch: [w("R1")], skipped: [{ reserve: "R1", reason: "no approved agent for its address" }] },
  });
  assert.deepEqual(p, { stop: [], start: [], notes: [], capHit: false });
  // and it holds its market: a second reserve for the same address and coin is not started
  const q = plan({ live: [["R1", { hlUser: HL, coin: "SOL" }]], found: { watch: [w("R2")] } });
  assert.deepEqual(
    [q.start, q.notes],
    [[], [{ reserve: "R2", reason: "another reserve already protects this market" }]],
  );
});

test("reconcile: one position per address and market, whichever reserve sorts first", () => {
  const p = plan({ found: { watch: [w("R9"), w("R1"), w("R5", "BTC")] } });
  assert.deepEqual(
    p.start.map((x) => x.p.reserve),
    ["R1", "R5"],
  );
  assert.deepEqual(p.notes, [{ reserve: "R9", reason: "another reserve already protects this market" }]);
});

test("reconcile: the total cap counts live discovered positions and reports once per change", () => {
  const p = plan({ live: [["R1", watching()]], found: { watch: [w("R1"), w("R2", "BTC"), w("R3", "ETH")] }, max: 2 });
  assert.deepEqual(
    p.start.map((x) => x.p.reserve),
    ["R2"],
  );
  assert.equal(p.capHit, true);
  const note = { reserve: "R3", reason: "keeper is at its cap of 2 discovered positions" };
  assert.deepEqual(p.notes, [note]);
  assert.deepEqual(
    plan({
      live: [["R1", watching()]],
      found: { watch: [w("R1"), w("R3", "ETH")] },
      max: 1,
      noted: [["R3", "keeper is at its cap of 1 discovered positions"]],
    }).notes,
    [],
  );
});

test("reconcile: a refused reserve waits for its retry time; a note repeats only when its reason changes", () => {
  assert.deepEqual(plan({ found: { watch: [w("R1")] }, refused: [["R1", 2000]] }).start, []);
  assert.deepEqual(plan({ found: { watch: [w("R1")] }, refused: [["R1", 1000]] }).start, [w("R1")]);
  const skipped = [{ reserve: "R2", reason: "no approved agent for its address" }];
  assert.deepEqual(plan({ found: { skipped }, noted: [["R2", skipped[0].reason]] }).notes, []);
  assert.deepEqual(plan({ found: { skipped }, noted: [["R2", "reserve gone"]] }).notes, skipped);
});
