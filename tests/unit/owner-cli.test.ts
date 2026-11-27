// Owner CLI (scripts/src/reserve.ts): parsing, refusal before I/O, dry-run instructions equal the SDK's. Any OS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, type AccountInfo, type TransactionInstruction } from "@solana/web3.js";
import { AccountLayout, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  DISC,
  PYTH_FEEDS,
  SIDE_SHORT,
  USDC_MINT_MAINNET,
  depositIx,
  evmBytes,
  feedIdBytes,
  initReserveIx,
  coinFeed,
  reservePda,
  setPausedIx,
  updateAlarmIx,
  updateParamsIx,
  vaultAta,
  withdrawIx,
  type ReserveParams,
} from "../../sdk/src/index.js";
import { UsageError, parseArgs, plan, run } from "../../scripts/src/reserve.js";

const HL = "0x" + "ab".repeat(20);
const owner = Keypair.generate().publicKey; // never funded, never signs
const keeper = Keypair.generate().publicKey;
const mint = USDC_MINT_MAINNET;
const reserve = reservePda(owner, HL, coinFeed("ETH"));
const ownerToken = getAssociatedTokenAddressSync(mint, owner);
const u64 = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const INIT = [
  "init",
  "--hl",
  HL,
  "--coin",
  "eth",
  "--side",
  "short",
  "--alarm",
  "3100.5",
  "--keeper",
  keeper.toBase58(),
];

/** A paused reserve with `params`, two rescues and 12.5 USDC in its vault, as getReserve reads it. */
function onChain(params: ReserveParams) {
  const body = Buffer.concat([
    owner.toBuffer(),
    evmBytes(HL),
    mint.toBuffer(),
    Buffer.from([254]),
    updateParamsIx({ owner, reserve, params }).data.subarray(8),
    Buffer.from([1]),
    u64(1n),
    u64(2n),
    u64(3n),
    u64(4n),
    Buffer.from([2, 0, 0, 0]),
    u64(30_000_000n),
    u64(0n),
    u64(0n),
  ]);
  const vault = Buffer.alloc(AccountLayout.span);
  vault.writeBigUInt64LE(12_500_000n, 64); // amount follows mint and owner
  return new Map([
    [reserve.toBase58(), Buffer.concat([Buffer.from(DISC.reserveAccount), body])],
    [vaultAta(reserve, mint).toBase58(), vault],
  ]);
}

/** `role` answers the recipient check (a string, or an Error the fetch rejects with); `mint` picks the network. */
function harness(accounts = new Map<string, Buffer>(), o: { role?: string | Error; mint?: PublicKey } = {}) {
  const calls = { reads: 0, fetches: 0, signed: [] as TransactionInstruction[][] };
  const lines: string[] = [];
  const info = (data: Buffer): AccountInfo<Buffer> => ({ data, executable: false, lamports: 0, owner, rentEpoch: 0 });
  const deps = {
    conn: {
      getAccountInfo: async (pk: PublicKey) => {
        calls.reads++;
        const d = accounts.get(pk.toBase58());
        return d ? info(d) : null;
      },
    },
    owner,
    mint: o.mint ?? mint,
    fetch: (async () => {
      calls.fetches++;
      if (o.role instanceof Error) throw o.role;
      return new Response(JSON.stringify({ role: o.role ?? "user" }));
    }) as typeof globalThis.fetch,
    sign: async (ixs: TransactionInstruction[]) => {
      calls.signed.push(ixs);
      return "fake-signature";
    },
    log: (s: string) => void lines.push(s),
  };
  return { deps, calls, lines, go: (argv: string[]) => run(argv, deps) };
}

/** Dry-runs argv, checking nothing was read or signed; returns the harness for its printed lines. */
async function dry(argv: string[]) {
  const h = harness();
  await h.go(argv);
  assert.equal(h.calls.reads, 0);
  assert.equal(h.calls.signed.length, 0);
  assert.match(h.lines[0], /^dry run/);
  return h;
}

test("parseArgs accepts each command and returns validated values", () => {
  assert.equal(parseArgs(["deposit", "25", "--hl", HL, "--coin", "eth"]).value, 25);
  assert.equal(parseArgs(["withdraw", "0.5", "--hl", HL, "--coin", "eth", "--send"]).send, true);
  assert.equal(parseArgs(["set-alarm", "64.5", "--hl", HL, "--coin", "eth"]).value, 64.5);
  for (const cmd of ["pause", "unpause", "status"])
    assert.deepEqual(parseArgs([cmd, "--hl", HL, "--coin", "eth"]), { cmd, hl: HL, coin: "ETH", send: false });
  const p = parseArgs([...INIT, "--per-rescue", "40", "--fee-cap", "0.3", "--cooldown", "45", "--shrink"]).params!;
  assert.equal(p.side, SIDE_SHORT);
  assert.deepEqual(p.pythFeedId, feedIdBytes(PYTH_FEEDS.ETH));
  assert.equal(p.alarmPriceE8, 310_050_000_000n);
  assert.ok(p.keeper.equals(keeper));
  assert.equal(p.maxPerRescue, 40_000_000n);
  assert.equal(p.maxPerHour, 80_000_000n, "per-hour defaults to 2 x per-rescue");
  assert.equal(p.maxFeeCap, 300_000n);
  assert.equal(p.cooldownSecs, 45);
  assert.equal(p.priceToleranceBps, 50);
  assert.equal(p.shrinkOptIn, true);
});

test("bad input is refused before any key, read or send", async () => {
  const bad = [
    ["deposit", "0", "--hl", HL, "--coin", "eth"],
    ["deposit", "-5", "--hl", HL, "--coin", "eth"],
    ["deposit", "abc", "--hl", HL, "--coin", "eth"],
    ["deposit", "--hl", HL, "--coin", "eth"],
    ["deposit", "5", "--hl", "0x123"],
    ["deposit", "5"],
    ["deposit", "5", "--hl", HL, "--coin", "eth", "--bogus"],
    ["status", "--hl", HL, "--coin", "eth", "--send"],
    ["pause", "1", "--hl", HL, "--coin", "eth"],
    ["frobnicate", "--hl", HL, "--coin", "eth"],
    [],
    [...INIT.slice(0, 3), "--alarm", "60", "--keeper", keeper.toBase58(), "--coin", "DOGE"],
    [...INIT, "--side", "up"],
    [...INIT.slice(0, -1), "nope"],
    [...INIT, "--tol-bps", "1.5"],
    [...INIT, "--tol-bps", "70000"],
    [...INIT, "--cooldown", String(2 ** 32)],
    [...INIT, "--per-rescue", "0.0000001"],
    INIT.filter((a) => a !== "--side" && a !== "short"),
    INIT.filter((a) => a !== "--coin" && a !== "eth"),
    ["deposit", "0.0000001", "--hl", HL, "--coin", "eth"],
    ["deposit", "0x19", "--hl", HL, "--coin", "eth"],
    ["deposit", "1e3", "--hl", HL, "--coin", "eth"],
    ["withdraw", "1e30", "--hl", HL, "--coin", "eth"],
    ["withdraw", "100000000000000", "--hl", HL, "--coin", "eth"],
    ["set-alarm", "0.000000001", "--hl", HL, "--coin", "eth"],
    ["deposit", "5", "--hl", HL, "--coin", "eth", "--hl", "0x" + "cd".repeat(20)],
    INIT.filter((a) => a !== "--alarm" && a !== "3100.5"),
    ["set-shrink", "maybe", "--hl", HL, "--coin", "eth"],
    ["set-shrink", "1", "--hl", HL, "--coin", "eth"],
    ["set-shrink", "--hl", HL, "--coin", "eth"],
    ["set-shrink", "on"],
    ["set-shrink", "on", "--hl", "0x123"],
    ["set-shrink", "on", "--hl", HL, "--coin", "eth", "--shrink"],
    ["set-caps", "--hl", HL, "--coin", "eth"],
    ["set-caps", "--per-hour", "0", "--hl", HL, "--coin", "eth"],
    ["set-caps", "--per-hour", "40", "--alarm", "5", "--hl", HL, "--coin", "eth"],
  ];
  for (const argv of bad) {
    const h = harness();
    await assert.rejects(h.go(argv), UsageError, argv.join(" "));
    assert.equal(h.calls.reads + h.calls.signed.length, 0, argv.join(" "));
  }
});

test("--coin is required on every command, must name a market with a feed, and is given once", async () => {
  const cases: [string[], RegExp][] = [
    [["deposit", "5", "--hl", HL], /--coin must be one of SOL, BTC, ETH/],
    [["status", "--hl", HL], /--coin must be one of SOL, BTC, ETH/],
    [["deposit", "5", "--hl", HL, "--coin", "DOGE"], /--coin must be one of SOL, BTC, ETH/],
    [["deposit", "5", "--hl", HL, "--coin", "constructor"], /--coin must be one of SOL, BTC, ETH/],
    [["deposit", "5", "--hl", HL, "--coin", "eth", "--coin", "sol"], /--coin given twice/],
  ];
  for (const [argv, message] of cases) {
    const h = harness();
    await assert.rejects(h.go(argv), (e: Error) => e instanceof UsageError && message.test(e.message), argv.join(" "));
    assert.equal(h.calls.reads + h.calls.signed.length, 0, argv.join(" "));
  }
});

test("dry runs build exactly the SDK instructions, owner as the only signer, and send nothing", async () => {
  const move = { owner, reserve, ownerToken, mint };
  const cases: [string[], TransactionInstruction, string][] = [
    [["deposit", "25", "--hl", HL, "--coin", "eth"], depositIx({ ...move, amount: 25_000_000n }), "deposit"],
    [["withdraw", "7.25", "--hl", HL, "--coin", "eth"], withdrawIx({ ...move, amount: 7_250_000n }), "withdraw"],
    [["pause", "--hl", HL, "--coin", "eth"], setPausedIx({ owner, reserve, paused: true }), "setPaused"],
    [["unpause", "--hl", HL, "--coin", "eth"], setPausedIx({ owner, reserve, paused: false }), "setPaused"],
    [
      ["set-alarm", "64.5", "--hl", HL, "--coin", "eth"],
      updateAlarmIx({ signer: owner, reserve, alarmPriceE8: 6_450_000_000n }),
      "updateAlarm",
    ],
    [INIT, initReserveIx({ owner, hlRecipient: HL, params: parseArgs(INIT).params!, mint }), "initReserve"],
  ];
  for (const [argv, want, name] of cases) {
    const { ixs } = plan(parseArgs(argv), owner, mint);
    assert.equal(ixs.length, 1);
    assert.deepEqual(ixs[0].keys, want.keys, name);
    assert.deepEqual(ixs[0].data, want.data, name);
    assert.ok(ixs[0].programId.equals(want.programId));
    const h = await dry(argv);
    if (name === "initReserve")
      assert.match(h.lines[0], /: ETH short, alarm 3100\.5, keeper \w+, per-rescue 50 \/ per-hour 100 .* shrink off$/);
    const got = h.lines.slice(1);
    assert.equal(got[0], `  ${name} on ${want.programId.toBase58()} (${want.data.length} data bytes)`);
    assert.deepEqual(
      got.slice(1),
      want.keys.map(
        (k) => `    ${k.pubkey.toBase58()}${k.isSigner ? " signer" : ""}${k.isWritable ? " writable" : ""}`,
      ),
    );
    assert.deepEqual(
      want.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58()),
      [owner.toBase58()],
    );
  }
});

test("--send hands exactly the planned instructions to the signer, then reads status", async () => {
  const h = harness();
  await h.go(["deposit", "25", "--hl", HL, "--coin", "eth", "--send"]);
  assert.equal(h.calls.signed.length, 1);
  const [ixs] = h.calls.signed;
  const want = depositIx({ owner, reserve, ownerToken, mint, amount: 25_000_000n });
  assert.equal(ixs.length, 1);
  assert.deepEqual(ixs[0].keys, want.keys);
  assert.deepEqual(ixs[0].data, want.data);
  assert.ok(h.lines.includes("ok fake-signature"));
  assert.ok(h.lines.includes(`no reserve yet at ${reserve.toBase58()}`));
});

test("status prints the reserve read-only, or 'no reserve' when absent", async () => {
  const h = harness(onChain(parseArgs([...INIT, "--shrink"]).params!));
  await h.go(["status", "--hl", HL, "--coin", "eth"]);
  for (const l of [
    `owner: ${owner.toBase58()}`,
    "alarm: 3100.5",
    "paused: true",
    "vaultUsdc: 12.5",
    "side: short",
    "coin: ETH",
  ])
    assert.ok(h.lines.includes(l), l);
  assert.ok(h.lines.includes("rescues: 2") && h.lines.includes("totalRescued: 30"));
  assert.equal(h.calls.signed.length, 0);

  const empty = harness();
  await empty.go(["status", "--hl", HL, "--coin", "eth"]);
  assert.deepEqual(empty.lines, [`no reserve yet at ${reserve.toBase58()}`]);
});

test("the CLI builds no instruction bytes itself: SDK only", () => {
  const src = readFileSync(new URL("../../scripts/src/reserve.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /new TransactionInstruction\(|TransactionInstruction\(\{/);
});

test("init on devnet refuses an address with no mainnet state unless --force-recipient", async () => {
  const devnet = Keypair.generate().publicKey; // any non-mainnet mint is testnet
  for (const role of ["missing", new Error("ECONNRESET")]) {
    const refused = harness(undefined, { role, mint: devnet });
    await assert.rejects(
      refused.go([...INIT, "--send"]),
      (e: Error) => e instanceof UsageError && /force-recipient/.test(e.message),
    );
    assert.equal(refused.calls.fetches, 1);
    assert.equal(refused.calls.signed.length + refused.calls.reads, 0);

    const forced = harness(undefined, { role, mint: devnet });
    await forced.go([...INIT, "--force-recipient"]);
    assert.ok(forced.lines.some((l) => /^warning: .*\(--force-recipient\)$/.test(l)));
    assert.ok(forced.lines.some((l) => l.startsWith("dry run")));
    assert.equal(forced.calls.signed.length, 0);
  }

  const capped = harness(undefined, { mint: devnet });
  await capped.go(INIT);
  assert.match(capped.lines[0], /^recipient user: .*1000/);

  const mainnet = harness(undefined, { role: "missing" });
  await mainnet.go(INIT);
  assert.match(mainnet.lines[0], /^recipient missing: .*1 USDC activation/);
  assert.match(mainnet.lines[1], /^dry run/);
});

test("only init checks the recipient, and only init takes --force-recipient", async () => {
  for (const argv of [
    ["deposit", "5", "--hl", HL, "--coin", "eth"],
    ["pause", "--hl", HL, "--coin", "eth"],
    ["status", "--hl", HL, "--coin", "eth"],
  ]) {
    const h = harness(undefined, { role: "missing", mint: Keypair.generate().publicKey });
    await h.go(argv);
    assert.equal(h.calls.fetches, 0, argv[0]);
  }
  assert.throws(() => parseArgs(["deposit", "5", "--hl", HL, "--coin", "eth", "--force-recipient"]), UsageError);
});

test("set-shrink rewrites the reserve's own params with only shrinkOptIn changed; dry run unless --send", async () => {
  assert.deepEqual(parseArgs(["set-shrink", "on", "--hl", HL, "--coin", "eth"]), {
    cmd: "set-shrink",
    hl: HL,
    coin: "ETH",
    send: false,
    shrink: true,
  });
  assert.equal(parseArgs(["set-shrink", "off", "--hl", HL, "--coin", "eth", "--send"]).shrink, false);

  const params = parseArgs(INIT).params!; // shrink off on chain
  const want = updateParamsIx({ owner, reserve, params: { ...params, shrinkOptIn: true } });
  const off = updateParamsIx({ owner, reserve, params }).data;
  const changed = [...want.data].flatMap((b, i) => (b === off[i] ? [] : [i]));
  assert.equal(changed.length, 1, "exactly one byte, the opt-in flag");

  const h = harness(onChain(params));
  await h.go(["set-shrink", "on", "--hl", HL, "--coin", "eth"]);
  assert.equal(h.calls.signed.length, 0);
  assert.match(h.lines[0], /^dry run .*: ETH short, alarm 3100\.5, .* shrink on$/);
  assert.equal(h.lines[1], `  updateParams on ${want.programId.toBase58()} (${want.data.length} data bytes)`);

  const sent = harness(onChain(params));
  await sent.go(["set-shrink", "on", "--hl", HL, "--coin", "eth", "--send"]);
  assert.equal(sent.calls.signed.length, 1);
  const [ixs] = sent.calls.signed;
  assert.equal(ixs.length, 1);
  assert.deepEqual(ixs[0].keys, want.keys);
  assert.deepEqual(ixs[0].data, want.data);
  assert.ok(sent.lines.includes("ok fake-signature"));
});

test("set-shrink refuses when there is no reserve, and signs nothing", async () => {
  const h = harness();
  await assert.rejects(
    h.go(["set-shrink", "on", "--hl", HL, "--coin", "eth", "--send"]),
    (e: Error) => e instanceof UsageError && e.message.includes(`no reserve at ${reserve.toBase58()}`),
  );
  assert.equal(h.calls.signed.length, 0);
});

test("set-caps rewrites the reserve's own params with only the given caps changed", async () => {
  assert.deepEqual(parseArgs(["set-caps", "--per-hour", "40", "--hl", HL, "--coin", "eth"]).caps, {
    maxPerRescue: undefined,
    maxPerHour: 40_000_000n,
    maxFeeCap: undefined,
  });
  const params = parseArgs(INIT).params!;
  const want = updateParamsIx({ owner, reserve, params: { ...params, maxPerHour: 40_000_000n } });
  const sent = harness(onChain(params));
  await sent.go(["set-caps", "--per-hour", "40", "--hl", HL, "--coin", "eth", "--send"]);
  assert.equal(sent.calls.signed.length, 1);
  assert.deepEqual(sent.calls.signed[0][0].data, want.data);
  const dry = harness(onChain(params));
  await dry.go(["set-caps", "--per-hour", "40", "--hl", HL, "--coin", "eth"]);
  assert.equal(dry.calls.signed.length, 0, "a dry run unless --send");
});
