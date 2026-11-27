// Sign-up: the encrypted agent store, derived agents, the /agent, /register and /config routes, rate limits and the
// caller's address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { privateKeyToAccount } from "viem/accounts";
import {
  AGENT_LIFETIME_MS,
  AgentStore,
  agentName,
  decrypt,
  deriveAgent,
  encrypt,
  normalizeOwner,
  normalizeUser,
  parseStoreKey,
  validUntilFor,
  type AgentEntry,
} from "../../keeper/src/agents.js";
import { callerIp, startEvents, type KeeperEvent } from "../../keeper/src/events.js";
import { isAgentError } from "../../keeper/src/hl.js";
import { configRoute, rateLimiter, signupRoutes, type SignupDeps } from "../../keeper/src/signup.js";

const KEY = parseStoreKey("11".repeat(32));
const USER = "0x4026cbf722fb71c7ad10112377063f185f3d152b" as const;
const OWNER = Keypair.generate().publicKey.toBase58();
const NOW = 1_800_000_123_456;
const HOUR = 3_600_000;
const dir = () => mkdtempSync(join(tmpdir(), "talos-agents-"));
const upper = (a: string) => "0x" + a.slice(2).toUpperCase();

test("store key: 64 hex characters, with or without 0x", () => {
  assert.equal(parseStoreKey("0x" + "ab".repeat(32)).length, 32);
  for (const bad of [undefined, "", "ab".repeat(31), "zz".repeat(32)]) assert.throws(() => parseStoreKey(bad));
});

test("encrypt round-trips; a wrong key, a changed byte or a truncated blob fails", () => {
  const blob = encrypt(KEY, "secret");
  assert.equal(decrypt(KEY, blob), "secret");
  assert.notEqual(encrypt(KEY, "secret"), blob); // fresh IV each time
  assert.throws(() => decrypt(parseStoreKey("22".repeat(32)), blob));
  const b = Buffer.from(blob, "base64");
  b[b.length - 1] ^= 1;
  assert.throws(() => decrypt(KEY, b.toString("base64")));
  assert.throws(() => decrypt(KEY, Buffer.alloc(27).toString("base64")), /truncated/);
});

test("hlUser and owner are validated and normalized", () => {
  assert.equal(normalizeUser(upper(USER)), USER);
  for (const bad of [undefined, 5, "0x123", USER + "0"]) assert.throws(() => normalizeUser(bad), /0x \+ 40 hex/);
  assert.equal(normalizeOwner(OWNER), OWNER);
  for (const bad of [undefined, 5, "not-a-key", [1, 2]]) assert.throws(() => normalizeOwner(bad), /Solana public key/);
});

test("derived agent: same inputs, same key; any input changed, another key", () => {
  const a = deriveAgent(KEY, USER, OWNER, NOW);
  assert.deepEqual(deriveAgent(KEY, USER, OWNER, NOW), a);
  assert.equal(privateKeyToAccount(a.privateKey).address.toLowerCase(), a.address);
  const other = Keypair.generate().publicKey.toBase58();
  const variants = [
    deriveAgent(parseStoreKey("22".repeat(32)), USER, OWNER, NOW),
    deriveAgent(KEY, `0x${"ab".repeat(20)}`, OWNER, NOW),
    deriveAgent(KEY, USER, other, NOW),
    deriveAgent(KEY, USER, OWNER, NOW + HOUR),
  ];
  assert.equal(new Set([a.address, ...variants.map((v) => v.address)]).size, 5);
});

test("validUntil: 180 days ahead, on the hour, the same all hour", () => {
  const v = validUntilFor(NOW);
  assert.equal(v % HOUR, 0);
  assert.ok(v <= NOW + AGENT_LIFETIME_MS && v > NOW + AGENT_LIFETIME_MS - HOUR);
  assert.equal(validUntilFor(v - AGENT_LIFETIME_MS), v);
  assert.equal(validUntilFor(v - AGENT_LIFETIME_MS + HOUR - 1), v);
  assert.equal(agentName(123), "Talos valid_until 123");
  assert.ok(agentName(123).replace(/ valid_until \d+$/, "").length <= 16);
});

const entry = (validUntil = NOW + HOUR): AgentEntry => ({
  ...deriveAgent(KEY, USER, OWNER, NOW),
  owner: OWNER,
  validUntil,
});

test("store: saved encrypted and synced, reloads only with the right key, expiry ends active", () => {
  const path = join(dir(), "agents.enc");
  let now = NOW;
  const s = new AgentStore(path, KEY, () => now);
  const e = entry();
  s.put(USER, e);
  assert.deepEqual(s.active(upper(USER)), e);
  const raw = readFileSync(path, "utf8");
  assert.ok(!raw.includes(e.privateKey.slice(2)) && !raw.includes(e.address.slice(2)), "nothing in the clear");
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.ok(!existsSync(`${path}.tmp`));
  assert.deepEqual(new AgentStore(path, KEY, () => now).active(USER), e);
  assert.throws(() => new AgentStore(path, parseStoreKey("22".repeat(32))));
  now = NOW + HOUR;
  assert.equal(s.active(USER), undefined);
  assert.deepEqual(s.get(USER), e);
  s.remove(USER);
  assert.equal(new AgentStore(path, KEY).get(USER), undefined);
});

test("store: a failed save leaves memory as it was", () => {
  const bad = new AgentStore(join(dir(), "missing", "agents.enc"), KEY, () => NOW); // its folder does not exist
  assert.throws(() => bad.put(USER, entry()));
  assert.equal(bad.get(USER), undefined);
});

test("rate limiter: max per window per key, then resets", () => {
  let now = 0;
  const allow = rateLimiter(2, 1000, () => now);
  assert.deepEqual([allow("a"), allow("a"), allow("a"), allow("b")], [true, true, false, true]);
  now = 1000;
  assert.equal(allow("a"), true);
});

test("caller address: Caddy's last X-Forwarded-For hop, never a client-sent one", () => {
  const req = (xff: string | undefined) =>
    ({ headers: xff === undefined ? {} : { "x-forwarded-for": xff }, socket: { remoteAddress: "127.0.0.1" } }) as never;
  assert.equal(callerIp(req("6.6.6.6, 1.2.3.4")), "1.2.3.4");
  assert.equal(callerIp(req(undefined)), "127.0.0.1");
});

test("agent errors that may mean a revocation are recognised; others are not", () => {
  assert.ok(isAgentError(new Error("User or API Wallet 0xabc does not exist.")));
  assert.ok(!isAgentError(new Error("Order must have minimum value of $10")));
});

type Listed = { address: string; validUntil: number | null }[];

function rig(o: { listed?: Listed; venue?: boolean } = {}) {
  const store = new AgentStore(join(dir(), "agents.enc"), KEY, () => NOW);
  const events: KeeperEvent[] = [];
  let registered = 0;
  let venueCalls = 0;
  const deps: SignupDeps = {
    store,
    agents: async () => {
      venueCalls++;
      return o.listed ?? [];
    },
    allow: () => true,
    allowVenue: () => o.venue ?? true,
    emit: (e) => events.push(e as KeeperEvent),
    onRegistered: () => registered++,
    now: () => NOW,
  };
  return { store, routes: signupRoutes(deps), events, registered: () => registered, venueCalls: () => venueCalls };
}
const ctx = { ip: "1.2.3.4" };
type AgentAnswer = { agentAddress: string; agentName: string; validUntil: number };

test("/agent: stateless, same inputs same agent, bound to the owner; bad inputs refused", async () => {
  const r = rig();
  const a = (await r.routes["/agent"]({ hlUser: USER, owner: OWNER }, ctx)) as AgentAnswer;
  assert.equal(a.validUntil, validUntilFor(NOW));
  assert.equal(a.agentName, `Talos valid_until ${a.validUntil}`);
  assert.equal(a.agentAddress, deriveAgent(KEY, USER, OWNER, a.validUntil).address);
  assert.deepEqual(await r.routes["/agent"]({ hlUser: upper(USER), owner: OWNER }, ctx), a);
  const other = Keypair.generate().publicKey.toBase58();
  assert.notEqual(
    ((await r.routes["/agent"]({ hlUser: USER, owner: other }, ctx)) as AgentAnswer).agentAddress,
    a.agentAddress,
  );
  assert.equal(r.store.get(USER), undefined, "nothing stored");
  await assert.rejects(r.routes["/agent"]({ hlUser: "0x12", owner: OWNER }, ctx), /0x \+ 40 hex/);
  await assert.rejects(r.routes["/agent"]({ hlUser: USER }, ctx), /Solana public key/);
});

test("/register: verifies on Hyperliquid, then stores the owner and Hyperliquid's expiry", async () => {
  const listed: Listed = [];
  const r = rig({ listed });
  const a = (await r.routes["/agent"]({ hlUser: USER, owner: OWNER }, ctx)) as AgentAnswer;
  const body = { hlUser: USER, owner: OWNER, validUntil: a.validUntil };
  await assert.rejects(r.routes["/register"](body, ctx), /not approved/);
  assert.equal(r.store.get(USER), undefined);

  listed.push({ address: upper(a.agentAddress), validUntil: a.validUntil }); // the venue's casing
  assert.deepEqual(await r.routes["/register"](body, ctx), {
    ok: true,
    agentAddress: a.agentAddress,
    validUntil: a.validUntil,
  });
  assert.equal(r.store.active(USER)?.owner, OWNER);
  assert.equal(r.registered(), 1);
  assert.equal(r.events[0].type, "registered");

  // Twice is a no-op: no venue call, no event, no discovery.
  const calls = r.venueCalls();
  assert.deepEqual(await r.routes["/register"](body, ctx), {
    ok: true,
    agentAddress: a.agentAddress,
    validUntil: a.validUntil,
  });
  assert.deepEqual([r.venueCalls(), r.events.length, r.registered()], [calls, 1, 1]);
});

test("/register refuses bad expiries, an agent with no expiry, an expired one, and over the venue cap", async () => {
  const v = validUntilFor(NOW);
  const agent = deriveAgent(KEY, USER, OWNER, v);
  const body = (validUntil: unknown) => ({ hlUser: USER, owner: OWNER, validUntil });
  const r = rig();
  for (const bad of [undefined, "x", v + 1, NOW - (NOW % HOUR), v + 2 * HOUR])
    await assert.rejects(r.routes["/register"](body(bad), ctx), /validUntil/);

  const forever = rig({ listed: [{ address: agent.address, validUntil: null }] });
  await assert.rejects(forever.routes["/register"](body(v), ctx), /without an expiry/);
  const expired = rig({ listed: [{ address: agent.address, validUntil: NOW - 1 }] });
  await assert.rejects(expired.routes["/register"](body(v), ctx), /expired/);
  const capped = rig({ listed: [{ address: agent.address, validUntil: v }], venue: false });
  await assert.rejects(capped.routes["/register"](body(v), ctx), /too many/);
  assert.equal(capped.venueCalls(), 0);
});

test("through the server: the real limiter and caller address give a 429; /config is a GET with the markets", async () => {
  const store = new AgentStore(join(dir(), "agents.enc"), KEY);
  const routes = signupRoutes({
    store,
    agents: async () => [],
    allow: rateLimiter(2, 60_000),
    allowVenue: () => true,
    emit: () => {},
    onRegistered: () => {},
  });
  const cfg = configRoute({ keeper: "K", programId: "P", cluster: "devnet", testnetHl: true }, () => true);
  const ev = await startEvents(0, join(dir(), "events.jsonl"), routes, cfg);
  try {
    const base = `http://127.0.0.1:${ev.port}`;
    const post = (ip: string) =>
      fetch(base + "/agent", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ hlUser: USER, owner: OWNER }),
      }).then((res) => res.status);
    assert.deepEqual([await post("1.1.1.1"), await post("1.1.1.1"), await post("1.1.1.1")], [200, 200, 429]);
    assert.equal(await post("2.2.2.2"), 200); // another caller has its own window
    const c = (await (await fetch(base + "/config")).json()) as { markets: { coin: string }[]; keeper: string };
    assert.equal(c.keeper, "K");
    assert.deepEqual(
      c.markets.map((m) => m.coin),
      ["SOL", "BTC", "ETH"],
    );
    assert.equal((await fetch(base + "/config", { method: "POST" })).status, 404);
  } finally {
    await ev.close();
  }
});
