// Recipient preflight (sdk/src/recipient.ts) and the keeper's startup filter (keeper/src/hl.ts). Fetch is injected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { HL_MAINNET_INFO, checkRecipient, coinFeed, reservePda } from "../../sdk/src/index.js";
import { receivable } from "../../keeper/src/hl.js";
import type { WatchConfig } from "../../keeper/src/config.js";
import type { EmitInput } from "../../keeper/src/events.js";

const HL = "0x" + "ab".repeat(20);
/** Answers `userRole` from `roles` (default "user"), recording each request. */
function fakeFetch(roles: Record<string, unknown> = {}) {
  const calls: { url: string; body: unknown }[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { user: string };
    calls.push({ url, body });
    return new Response(JSON.stringify({ role: roles[body.user] ?? "user" }));
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

test("testnet refuses an address missing on mainnet; mainnet accepts it with the activation-fee note", async () => {
  const f = fakeFetch({ [HL]: "missing" });
  const t = await checkRecipient(HL, { testnet: true, fetch: f.fetch });
  assert.equal(t.ok, false);
  assert.equal(t.role, "missing");
  assert.deepEqual(f.calls[0], { url: HL_MAINNET_INFO, body: { type: "userRole", user: HL } });
  const m = await checkRecipient(HL, { testnet: false, fetch: f.fetch });
  assert.equal(m.ok, true);
  assert.match(m.note, /1 USDC activation/);

  const known = fakeFetch();
  const tk = await checkRecipient(HL, { testnet: true, fetch: known.fetch });
  assert.equal(tk.ok, true);
  assert.match(tk.note, /1000/);
  assert.deepEqual(await checkRecipient(HL, { testnet: false, fetch: known.fetch }), {
    ok: true,
    role: "user",
    note: "",
  });
});

test("a failed or malformed answer throws, never a silent ok", async () => {
  const cases: [string, () => Promise<Response>][] = [
    ["network", () => Promise.reject(new Error("ECONNRESET"))],
    ["500", async () => new Response("{}", { status: 500 })],
    ["no role", async () => new Response("{}")],
    ["null body", async () => new Response("null")],
    ["role not a string", async () => new Response(JSON.stringify({ role: 1 }))],
  ];
  for (const [name, answer] of cases)
    for (const testnet of [true, false])
      await assert.rejects(checkRecipient(HL, { testnet, fetch: answer as typeof globalThis.fetch }), Error, name);
});

test("keeper startup drops a testnet position that can't receive, with an error event naming its reserve", async () => {
  const pos = (hlUser: string): WatchConfig => ({
    owner: Keypair.generate().publicKey.toBase58(),
    hlUser: hlUser as `0x${string}`,
    coin: "SOL",
  });
  const [bad, good] = [pos("0x" + "cd".repeat(20)), pos(HL)];
  const events: EmitInput[] = [];
  const f = fakeFetch({ [bad.hlUser]: "missing" });
  const kept = await receivable([bad, good], { testnet: true, emit: (e) => events.push(e), fetch: f.fetch });
  assert.deepEqual(kept, [good]);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "error");
  assert.equal(events[0].reserve, reservePda(new PublicKey(bad.owner), bad.hlUser, coinFeed(bad.coin)).toBase58());
  assert.equal(events[0].hlUser, bad.hlUser);

  const down = (() => Promise.reject(new Error("ECONNRESET"))) as typeof globalThis.fetch;
  assert.deepEqual(await receivable([good], { testnet: true, emit: (e) => events.push(e), fetch: down }), []);
  assert.match(String(events[1].error), /recipient check failed: ECONNRESET/);

  const spy = fakeFetch({ [bad.hlUser]: "missing" });
  assert.deepEqual(await receivable([bad, good], { testnet: false, emit: (e) => events.push(e), fetch: spy.fetch }), [
    bad,
    good,
  ]);
  assert.equal(spy.calls.length, 0);
});
