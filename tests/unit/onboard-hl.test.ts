// F-33 onboarding, the pure parts of app/src/hl/ and app/src/onboard/flow.ts: position rows from a clearinghouseState
// fixture, the sign-up sequence with fetch and the wallet stubbed (register-only retry), plain-word errors, EIP-6963
// discovery, the page's state rules (owner change, amount) and the exact approval copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addDiscovered, safeIcon, watchWallets, type Discovered, type Eip1193 } from "../../app/src/hl/discover.js";
import { plainError } from "../../app/src/hl/errors.js";
import { positionRows, type ClearinghouseLike } from "../../app/src/hl/rows.js";
import {
  checkOffer,
  KeeperError,
  listsAgent,
  needsNewOffer,
  register,
  signUp,
  type AgentOffer,
  type SignUpStep,
} from "../../app/src/hl/signup.js";
import { APPROVAL_COPY } from "../../app/src/onboard/copy.js";
import { nextAction, parseAmount, sessionFor, stepOf, type Session } from "../../app/src/onboard/flow.js";

const STATE = JSON.parse(
  readFileSync(new URL("../fixtures/onboard/clearinghouse-state.json", import.meta.url), "utf8"),
) as ClearinghouseLike;
const MARKETS = ["SOL", "BTC", "ETH"]; // PYTH_FEEDS, as /config lists them

test("rows: one per open position, largest first, with side, leverage, size, liq price and mark", () => {
  const rows = positionRows(STATE, MARKETS);
  assert.deepEqual(
    rows.map((r) => r.coin),
    ["BTC", "SOL", "ETH", "DOGE"],
    "the zero-size HYPE entry is dropped",
  );
  const [btc, sol] = rows;
  assert.deepEqual(
    { side: sol.side, leverage: sol.leverage, margin: sol.margin, size: sol.size, sizeUsd: sol.sizeUsd },
    { side: "long", leverage: 10, margin: "isolated", size: 20.5, sizeUsd: 3860 },
  );
  assert.equal(sol.liqPx, 172.44);
  assert.ok(Math.abs(sol.mark - 3860 / 20.5) < 1e-9, "mark = positionValue / |szi|");
  assert.deepEqual(
    { side: btc.side, leverage: btc.leverage, margin: btc.margin, size: btc.size, liqPx: btc.liqPx },
    { side: "short", leverage: 3, margin: "cross", size: 0.05, liqPx: 125310.5 },
  );
});

test("rows: only /config markets with a liquidation price are protectable", () => {
  const status = Object.fromEntries(positionRows(STATE, MARKETS).map((r) => [r.coin, r.status]));
  assert.deepEqual(status, { BTC: "ok", SOL: "ok", ETH: "no-liq", DOGE: "unsupported" });
  assert.equal(positionRows(STATE, []).filter((r) => r.status === "ok").length, 0, "no markets, nothing protectable");
});

const USER = "0xAbC0000000000000000000000000000000000001";
const OWNER = "So1anaOwner1111111111111111111111111111111";
const OTHER_OWNER = "AnotherOwner111111111111111111111111111111";
const NOW = 1_795_000_000_000;
const UNTIL = Math.floor((NOW + 180 * 86_400_000) / 3_600_000) * 3_600_000;
const OFFER: AgentOffer = {
  agentAddress: "0x00000000000000000000000000000000000000a9",
  agentName: `Talos valid_until ${UNTIL}`,
  validUntil: UNTIL,
};
const API = "https://keeper.test/api";

type Answer = { status: number; body: object };
type Path = "/agent" | "/register";
const OK_REGISTER: Answer = { status: 200, body: { ok: true, agentAddress: OFFER.agentAddress, validUntil: UNTIL } };
const NOT_LISTED: Answer = {
  status: 400,
  body: { error: `agent ${OFFER.agentAddress} is not approved by ${USER.toLowerCase()} on Hyperliquid yet` },
};
const TOO_MANY: Answer = { status: 429, body: { error: "too many requests, try again in a minute" } };

/** A keeper stub: each path answers its list in turn (the last answer repeats); records every call. */
function keeper(answers: Partial<Record<Path, Answer[]>>) {
  const log: string[] = [];
  const bodies: Record<string, unknown> = {};
  const seen: Record<string, number> = {};
  const fetchStub = (async (url: string, init?: RequestInit) => {
    const path = url.replace(API, "") as Path;
    log.push(`fetch ${path}`);
    bodies[path] = JSON.parse(String(init?.body));
    const list = answers[path] ?? [path === "/agent" ? { status: 200, body: OFFER } : OK_REGISTER];
    const i = (seen[path] = (seen[path] ?? -1) + 1);
    const a = list[Math.min(i, list.length - 1)];
    return Response.json(a.body, { status: a.status });
  }) as typeof fetch;
  return { log, bodies, fetch: fetchStub };
}

/** Runs signUp with a stubbed keeper and wallet; returns what happened, in order. */
async function run(answers: Partial<Record<Path, Answer[]>>, approve: () => Promise<void> = async () => {}) {
  const k = keeper(answers);
  const sleeps: number[] = [];
  const steps: SignUpStep[] = [];
  let result: unknown;
  let error: unknown;
  try {
    result = await signUp(USER, OWNER, {
      api: API,
      fetch: k.fetch,
      now: () => NOW,
      sleep: async (ms) => void sleeps.push(ms),
      onStep: (s) => steps.push(s),
      approve: async (o) => {
        k.log.push(`approve ${o.agentAddress} ${o.agentName}`);
        await approve();
      },
    });
  } catch (e) {
    error = e;
  }
  const count = (what: string) => k.log.filter((l) => l.startsWith(what)).length;
  return { log: k.log, bodies: k.bodies, steps, sleeps, result, error, count };
}

test("sign-up: /agent, then the wallet approves that agent and name, then /register with the same expiry", async () => {
  const r = await run({});
  assert.equal(r.error, undefined);
  assert.deepEqual(r.log, ["fetch /agent", `approve ${OFFER.agentAddress} ${OFFER.agentName}`, "fetch /register"]);
  assert.deepEqual(r.steps, ["agent", "approve", "register"]);
  assert.deepEqual(r.bodies["/agent"], { hlUser: USER.toLowerCase(), owner: OWNER });
  assert.deepEqual(r.bodies["/register"], { hlUser: USER.toLowerCase(), owner: OWNER, validUntil: UNTIL });
  assert.deepEqual(r.result, { agentAddress: OFFER.agentAddress, validUntil: UNTIL });
});

test("sign-up: a keeper error at /agent stops before the wallet is asked", async () => {
  const r = await run({ "/agent": [TOO_MANY] });
  assert.deepEqual(r.log, ["fetch /agent"]);
  assert.ok(r.error instanceof KeeperError && r.error.status === 429);
  assert.equal(plainError(r.error), "Too many tries. Wait a minute, then try again.");
});

test("sign-up: a refused signature stops before /register and reads as declined", async () => {
  const rejected = Object.assign(new Error("User rejected the request."), { code: 4001 });
  const wrapped = new Error("Failed to sign the typed data using the wallet", { cause: rejected });
  const r = await run({}, async () => Promise.reject(wrapped));
  assert.equal(r.count("fetch /register"), 0, "no /register after a refusal");
  assert.equal(plainError(r.error), "You declined in your wallet. Nothing was signed.");
});

test("sign-up: /register alone is retried with backoff while the venue does not list the approval yet", async () => {
  const r = await run({ "/register": [NOT_LISTED, NOT_LISTED, OK_REGISTER] });
  assert.equal(r.error, undefined);
  assert.equal(r.count("approve"), 1, "signed once");
  assert.equal(r.count("fetch /agent"), 1);
  assert.equal(r.count("fetch /register"), 3);
  assert.deepEqual(r.sleeps, [1500, 3000]);
});

test("sign-up: once the retries run out the error is plain, and the page's retry is /register alone", async () => {
  const r = await run({ "/register": [NOT_LISTED] });
  assert.ok(r.error instanceof KeeperError);
  assert.equal(r.count("fetch /register"), 5, "1 + 4 retries");
  assert.match(plainError(r.error), /can't see your approval on Hyperliquid yet/);
  assert.equal(needsNewOffer(r.error), false, "the page keeps the signed offer");
  const k = keeper({});
  const again = await register(API, USER, OWNER, OFFER, { fetch: k.fetch });
  assert.deepEqual(again, { agentAddress: OFFER.agentAddress, validUntil: UNTIL });
  assert.deepEqual(k.log, ["fetch /register"], "no /agent, no wallet");
});

test("sign-up: a 429 at /register is not retried; only expired or out-of-range offers need a new signature", async () => {
  const r = await run({ "/register": [TOO_MANY] });
  assert.equal(r.count("fetch /register"), 1);
  assert.equal(needsNewOffer(r.error), false);
  for (const error of [
    "the approved agent has expired: call /agent for a new one",
    "validUntil is out of range: call /agent again",
    "the agent was approved without an expiry: approve the name /agent gave",
  ])
    assert.equal(needsNewOffer(new KeeperError(400, error)), true, error);
  assert.equal(needsNewOffer(new TypeError("Failed to fetch")), false, "a network error keeps the offer");
});

test("sign-up: a /register answer naming another agent than the one signed is refused", async () => {
  const other: Answer = { status: 200, body: { ok: true, agentAddress: `0x${"b".repeat(40)}`, validUntil: UNTIL } };
  const r = await run({ "/register": [other] });
  assert.match(String(r.error), /different agent/);
});

test("sign-up: an offer that is not exactly Talos's name with an on-the-hour 180-day expiry is refused unsigned", async () => {
  for (const agentName of ["Talos", `Evil valid_until ${UNTIL}`, `xTalos valid_until ${UNTIL}`]) {
    const r = await run({ "/agent": [{ status: 200, body: { ...OFFER, agentName } }] });
    assert.deepEqual(r.log, ["fetch /agent"], agentName);
    assert.match(String(r.error), /not Talos's/);
  }
  assert.throws(() => checkOffer({ ...OFFER, agentName: 42 as unknown as string }, NOW), /not Talos's/);
  const at = (validUntil: number) => () =>
    checkOffer({ ...OFFER, validUntil, agentName: `Talos valid_until ${validUntil}` }, NOW);
  assert.throws(at(UNTIL + 1), /180 days/, "not on the hour");
  assert.throws(at(UNTIL + 2 * 86_400_000), /180 days/, "182 days");
  assert.throws(at(UNTIL - 2 * 86_400_000), /180 days/, "178 days");
  assert.throws(at(NOW - (NOW % 3_600_000)), /180 days/, "now");
  assert.doesNotThrow(at(UNTIL));
  assert.throws(() => checkOffer({ ...OFFER, agentAddress: "0x12" }, NOW), /agent address/);
});

test("errors: a venue account that doesn't exist names the venue; 4100 says to reconnect", () => {
  const e = new Error("Must deposit before performing actions. User: 0xabc");
  assert.match(plainError(e, "testnet"), /no Hyperliquid testnet account/);
  assert.match(plainError(new TypeError("Failed to fetch")), /Can't reach/);
  assert.match(plainError(Object.assign(new Error("unauthorized"), { code: 4100 })), /Reload the page and connect/);
});

test("the approval copy is exactly the agreed text", () => {
  assert.equal(
    APPROVAL_COPY,
    "Talos uses this key only to add margin and trim. The key can trade on your account but can never withdraw. Expires in 180 days. Revoke any time.",
  );
});

const SESSION: Session = { owner: OWNER, hlUser: USER, offer: OFFER, signed: true, registered: true };

test("flow: a sign-up counts only for the owner and address it was made for", () => {
  assert.equal(sessionFor(SESSION, OWNER, USER.toLowerCase()), SESSION);
  assert.equal(sessionFor(SESSION, OTHER_OWNER, USER), null, "Solana owner changed");
  assert.equal(sessionFor(SESSION, OWNER, `0x${"c".repeat(40)}`), null, "EVM account changed");
  assert.equal(stepOf(OWNER, SESSION, false), 2);
  assert.equal(stepOf(OTHER_OWNER, sessionFor(SESSION, OTHER_OWNER, USER), false), 1, "back to Hyperliquid");
  assert.equal(stepOf(OTHER_OWNER, SESSION, false), 1, "even if handed the old session");
  assert.equal(stepOf(null, SESSION, false), 0);
  assert.equal(stepOf(OWNER, { ...SESSION, registered: false }, false), 1);
  assert.equal(stepOf(OWNER, SESSION, true), 3);
});

test("flow: a signed offer is only registered again, never re-signed", () => {
  assert.equal(nextAction(null), "offer");
  assert.equal(nextAction({ ...SESSION, signed: false, registered: false }), "sign");
  assert.equal(nextAction({ ...SESSION, registered: false }), "register");
});

test("flow: the backup is digits with at most 6 decimals and at least the minimum", () => {
  assert.deepEqual(parseAmount("100", 1), { ok: true, usdc: 100 });
  assert.deepEqual(parseAmount(" 25.123456 ", 1), { ok: true, usdc: 25.123456 });
  for (const bad of ["", "1e3", "0x10", "-5", "1.1234567", "1,5", ".5", "5.", "Infinity", "NaN"])
    assert.equal(parseAmount(bad, 1).ok, false, bad);
  assert.deepEqual(parseAmount("0.5", 1), { ok: false, why: "At least 1 USDC." });
});

const provider = (flags: object = {}): Eip1193 & object => ({ request: async () => null, ...flags });
const info = (uuid: string, name: string, rdns: string) => ({ uuid, name, icon: "data:image/svg+xml,", rdns });
const announce = (t: EventTarget, detail: object) =>
  t.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("discovery: one entry per uuid or provider object; a shared rdns is still two wallets", () => {
  const mm = provider();
  const a: Discovered = { info: info("u1", "MetaMask", "io.metamask"), provider: mm };
  let list = addDiscovered([], a);
  list = addDiscovered(list, a);
  list = addDiscovered(list, { info: info("u1", "MetaMask", "io.metamask"), provider: provider() });
  list = addDiscovered(list, { info: info("u3", "Other", ""), provider: mm });
  list = addDiscovered(list, { info: info("u2", "Lookalike", "io.metamask"), provider: provider() });
  assert.deepEqual(
    list.map((d) => d.info.uuid),
    ["u1", "u2"],
  );
});

test("discovery: answers are collected and deduped, and a wallet that announces late still appears", async () => {
  const target = new EventTarget();
  const mm = provider();
  const rabby = provider();
  target.addEventListener("eip6963:requestProvider", () => {
    announce(target, { info: info("u1", "MetaMask", "io.metamask"), provider: mm });
    announce(target, { info: info("u1", "MetaMask", "io.metamask"), provider: mm });
    announce(target, { info: { name: "broken" }, provider: rabby }); // no uuid: ignored
  });
  const seen: string[][] = [];
  const stop = watchWallets((w) => seen.push(w.map((d) => d.info.name)), target, 10);
  await tick(20);
  announce(target, { info: info("u2", "Rabby", "io.rabby"), provider: rabby });
  stop();
  announce(target, { info: info("u3", "After", "x.after"), provider: provider() });
  assert.deepEqual(seen, [["MetaMask"], ["MetaMask", "Rabby"]]);
});

test("discovery: without announcements window.ethereum stands in, named by its flags, until a wallet announces", async () => {
  const target = Object.assign(new EventTarget(), { ethereum: provider({ isMetaMask: true, isRabby: true }) });
  const seen: string[][] = [];
  const stop = watchWallets((w) => seen.push(w.map((d) => `${d.info.uuid}:${d.info.name}`)), target, 10);
  await tick(20);
  announce(target, { info: info("u9", "Rabby", "io.rabby"), provider: provider() });
  stop();
  assert.deepEqual(seen, [["injected:Rabby"], ["u9:Rabby"]]);
  const none: number[] = [];
  const stop2 = watchWallets((w) => none.push(w.length), new EventTarget(), 10);
  await tick(20);
  stop2();
  assert.deepEqual(none, [0], "no wallet at all");
});

test("discovery: only data:image/ icons are drawn", () => {
  assert.equal(safeIcon("data:image/png;base64,AA=="), "data:image/png;base64,AA==");
  assert.equal(safeIcon("https://evil.example/x.png"), null);
  assert.equal(safeIcon("javascript:alert(1)"), null);
  assert.equal(safeIcon(""), null);
});

test("re-approval: an agent Hyperliquid already lists, unexpired, is not signed again; its refusal reads plainly", () => {
  const agent = "0x00000000000000000000000000000000000000aA";
  const now = 1_800_000_000_000;
  assert.equal(listsAgent([{ address: agent.toLowerCase(), validUntil: now + 1 }], agent, now), true);
  assert.equal(listsAgent([{ address: agent, validUntil: now }], agent, now), false); // expired
  assert.equal(listsAgent([{ address: agent, validUntil: null }], agent, now), false); // no expiry: /register refuses it
  assert.equal(listsAgent([{ address: "0x" + "b".repeat(40), validUntil: now + 1 }], agent, now), false);
  assert.match(plainError(new Error("Extra agent already used.")), /already approved on this account/);
});
