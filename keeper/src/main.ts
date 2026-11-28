// Talos keeper entry point: watch every configured position once per tick, publish events, and rescue on alarm.
//
//   DRY_RUN=1 npm run keeper    # read live data, log decisions, never act (any DRY_RUN but "0" is a dry run)
//   npm run keeper              # live: needs KEEPER_KEYPAIR_PATH (and the agent key env var for isolated positions)
//   live with TALOS_AGENT_STORE_KEY set: also sign-up and reserve discovery (docs/keeper.md#sign-up)
//
// Config: keeper/config.json or KEEPER_CONFIG (see keeper/config.example.json and docs/keeper.md).
import "dotenv/config";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, type Signer } from "@solana/web3.js";
import { forwardStatus, quoteMaxFee } from "../../sdk/src/cctp.js";
import { IRIS_TESTNET } from "../../sdk/src/sweep.js";
import { PROGRAM_ID, decodeReserve, mockPricePda, rescueIx, vaultAta } from "../../sdk/src/program.js";
import Anthropic from "@anthropic-ai/sdk";
import { adviseRoute, claudeExplainer } from "./advise.js";
import { AgentStore, parseStoreKey } from "./agents.js";
import { loadConfig, reserveOf, type WatchConfig } from "./config.js";
import { REFUSED_RETRY_MS, keeperFilters, reconcile, toPositions, type LiveView } from "./discover.js";
import { startEvents, type GetRoute, type Route } from "./events.js";
import { healthRoute } from "./health.js";
import { Agent, HlReader, isAgentError, receivable } from "./hl.js";
import { AccountBook } from "./book.js";
import { HERMES_URL, PRIORITY_MICRO_LAMPORTS, hermesPrice, postWithRescue } from "./pyth.js";
import { Rescuer, type RescueChain } from "./rescue.js";
import { Sandbox, assertDevnet, mockPriceSource, sandboxRoutes } from "./sandbox.js";
import { configRoute, rateLimiter, signupRoutes } from "./signup.js";
import { Watcher } from "./watch.js";

// Fail safe: a typo such as DRY_RUN=true must not run the keeper live.
const dryRun = !["", "0"].includes(process.env.DRY_RUN ?? "");
const startedMs = Date.now();
const cfg = loadConfig();
const hl = new HlReader(cfg.testnetHl);
const SANDBOX_RESCUE_CU = 400_000; // rescue + CCTP burn with no Pyth post; the prototype's sandbox budget
const conn = new Connection(
  cfg.rpc ??
    process.env.SOLANA_RPC_URL ??
    (cfg.cluster === "devnet" ? "https://api.devnet.solana.com" : "https://api.mainnet-beta.solana.com"),
  "confirmed",
);
// Read-only: loadConfig already demands cluster devnet for sandbox positions; this catches a mainnet RPC behind it.
if (cfg.positions.some((p) => p.sandbox)) await assertDevnet(conn);
// Dry run never loads a key, so it cannot sign even by mistake.
const keypairPath = process.env.KEEPER_KEYPAIR_PATH;
if (!dryRun && !keypairPath) throw new Error("set KEEPER_KEYPAIR_PATH (live mode)");
const keeper =
  keypairPath && !dryRun ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keypairPath, "utf8")))) : null;
const price = hermesPrice(process.env.HERMES_URL ?? HERMES_URL);
const rescueLog = cfg.rescueLog ?? fileURLToPath(new URL("../../docs/rescue-log.jsonl", import.meta.url));
mkdirSync(dirname(rescueLog), { recursive: true });
const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
const sandboxes: Sandbox[] = [];
// Sign-up needs a safe place for agent keys and a keeper that can act: no store key, no sign-up.
const storeKey = process.env.TALOS_AGENT_STORE_KEY;
if (storeKey && !keeper) throw new Error("sign-up (TALOS_AGENT_STORE_KEY) runs in live mode only");
const store = storeKey
  ? new AgentStore(
      process.env.TALOS_AGENT_STORE || fileURLToPath(new URL("../agents.enc", import.meta.url)), // empty = default
      parseStoreKey(storeKey),
    )
  : null;
const SIGNUP_PER_MIN = 10; // per caller; a trader needs about three calls
const VENUE_PER_MIN = 30; // all callers: /register calls that reach Hyperliquid
const routes: Record<string, Route> = { ...sandboxRoutes(sandboxes) }; // sandboxes filled below, before the first tick
const gets: Record<string, GetRoute> = {};
interface Live extends LiveView {
  watcher: Watcher;
  stop: () => void;
}
/** Every watched position by reserve (base58). Config positions stay; discovered ones come and go. */
const live = new Map<string, Live>();
const events = await startEvents(
  cfg.eventsPort,
  fileURLToPath(new URL("../../docs/keeper-events.jsonl", import.meta.url)),
  routes,
  gets,
  { pinned: (r) => live.has(r) }, // a watched position's history is never evicted, ticking or not
);

/** Signs with the keeper (and `extra`), sends and confirms one legacy transaction. */
async function sendTx(tx: Transaction, extra: Signer[] = []) {
  if (!keeper) throw new Error("dry run: refusing to send");
  const sig = await conn.sendTransaction(tx, [keeper, ...extra]);
  const res = await conn.confirmTransaction(sig, "confirmed");
  if (res.value.err) throw new Error(`tx failed: ${JSON.stringify(res.value.err)} ${sig}`);
  return sig;
}

function chainFor(reserve: PublicKey, sandbox: boolean): RescueChain {
  return {
    async readReserve() {
      const a = await conn.getAccountInfo(reserve);
      if (!a) throw new Error(`reserve ${reserve.toBase58()} not found`);
      return decodeReserve(Buffer.from(a.data));
    },
    async vaultBalance(mint) {
      return BigInt((await conn.getTokenAccountBalance(vaultAta(reserve, mint))).value.amount);
    },
    async sendRescue({ amount, maxFee, update, feedIdHex, mint }) {
      if (!keeper) throw new Error("dry run: refusing to send");
      const ev = Keypair.generate(); // CCTP's MessageSent account: fresh per rescue, signs the tx
      const ix = (priceUpdate: PublicKey) =>
        rescueIx({
          keeper: keeper.publicKey,
          reserve,
          priceUpdate,
          messageSentEventData: ev.publicKey,
          amount,
          maxFee,
          mint,
        });
      if (sandbox) {
        // The sandbox build reads this reserve's MockPrice where Pyth's PriceUpdateV2 would go: nothing to post.
        const tx = new Transaction().add(
          ComputeBudgetProgram.setComputeUnitLimit({ units: SANDBOX_RESCUE_CU }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }),
          ix(mockPricePda(reserve)),
        );
        return { sig: await sendTx(tx, [ev]), pythTxs: [] };
      }
      const { consumerSig, signatures } = await postWithRescue({
        connection: conn,
        payer: keeper,
        feedIdHex,
        updateData: update.data,
        programId: PROGRAM_ID,
        build: (priceUpdate) => ({ instruction: ix(priceUpdate), signers: [ev] }),
      });
      return { sig: consumerSig, pythTxs: signatures };
    },
  };
}

const BACKUP_MS = 15_000;

const book = new AccountBook(); // one per process: positions on one address share its credits and testnet cap

Object.assign(
  gets,
  healthRoute({ statuses: () => [...live.values()].map((l) => l.watcher.status()), startedMs, tickMs: cfg.tickMs }),
);

/** Starts one position: its rescuer, its backup refresh and its watcher (ticked by the loop at the bottom).
 *  `onAgentError` sees the agent's failed venue calls (discovered positions: a revocation check). */
function start(p: WatchConfig, agentKey?: `0x${string}`, onAgentError?: (e: unknown) => void): Live {
  const reserve = reserveOf(p);
  const sb = p.sandbox
    ? new Sandbox(p, {
        reserve,
        signer: keeper?.publicKey ?? PublicKey.default, // dry run never sends, so never signs
        send: (ix) =>
          sendTx(
            new Transaction().add(
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }),
              ix,
            ),
          ),
        emit: events.emit,
        dryRun,
      })
    : null;
  if (sb) sandboxes.push(sb);
  const rescuer = new Rescuer(p, {
    book,
    chain: chainFor(reserve, !!sb),
    price: sb
      ? mockPriceSource(async () => {
          const a = await conn.getAccountInfo(mockPricePda(reserve));
          return a && a.owner.equals(PROGRAM_ID) ? Buffer.from(a.data) : null;
        }, reserve)
      : price,
    quoteFee: (amount) => quoteMaxFee(amount),
    hl,
    agent: agentKey ? new Agent(agentKey, hl, cfg.testnetHl, onAgentError) : undefined,
    emit: events.emit,
    appendLog: (line) => appendFileSync(rescueLog, toJson(line) + "\n"),
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    dryRun,
    sandbox: !!sb,
    simCut: sb?.cut,
    simCredit:
      sb && cfg.testnetHl ? { forward: (sig) => forwardStatus(sig, IRIS_TESTNET), topUp: sb.topUp } : undefined,
    testnetHl: cfg.testnetHl,
  });
  // The terminal shows the backup and its limits: read once now, then every BACKUP_MS (emitted only on change).
  void rescuer.backup(reserve.toBase58());
  const timer = setInterval(() => void rescuer.backup(reserve.toBase58()), BACKUP_MS);
  const watcher = new Watcher(p, {
    dryRun,
    sandbox: !!sb,
    emit: events.emit,
    onAlarm: rescuer.onAlarm,
    read: sb
      ? sb.read
      : async () => {
          const [{ pos, withdrawable }, mark] = await Promise.all([hl.position(p.hlUser, p.coin), hl.mark(p.coin)]);
          return { pos, withdrawable, mark };
        },
  });
  return { watcher, stop: () => clearInterval(timer), hlUser: p.hlUser, coin: p.coin };
}

// Testnet: an address with no mainnet state would burn the rescue into a silent failure, so it is not watched.
for (const p of await receivable(cfg.positions, { testnet: cfg.testnetHl, emit: events.emit })) {
  // Sandbox: no agent, the position is simulated (so no top-up, and the shrink cuts the simulation).
  const agentKey = p.agentKeyEnv && !p.sandbox ? process.env[p.agentKeyEnv] : undefined; // never logged
  live.set(reserveOf(p).toBase58(), start(p, agentKey as `0x${string}` | undefined));
}

const DISCOVER_MS = 30_000;
const RECHECK_MS = 60_000; // at most one revocation check per trader per minute
let scanning = false;
let scanAgain = false;
let capWarned = false;
const noted = new Map<string, string>(); // reserve → the reason last reported, so a scan reports only changes
const refusedUntil = new Map<string, number>(); // testnet: failed the recipient check; retried after REFUSED_RETRY_MS
const rechecked = new Map<string, number>(); // trader → last revocation check

/** An agent call failed in a way that may mean the trader revoked it: ask Hyperliquid, and forget it if so. */
async function recheck(s: AgentStore, k: Keypair, user: string, address: string) {
  if (Date.now() - (rechecked.get(user) ?? 0) < RECHECK_MS) return;
  rechecked.set(user, Date.now());
  const listed = await hl.agents(user as `0x${string}`).catch(() => null);
  if (!listed || listed.some((a) => a.address.toLowerCase() === address)) return; // unknown, or still approved
  if (s.get(user)?.address === address) s.remove(user);
  void discover(s, k); // stops every position that used it
}

/** Watch every reserve naming this keeper whose address approved an agent for its owner; stop the ones that lost it. */
async function discover(s: AgentStore, k: Keypair) {
  if (scanning) return void (scanAgain = true);
  scanning = true;
  try {
    const accounts = await conn.getProgramAccounts(PROGRAM_ID, { filters: keeperFilters(k.publicKey) });
    const found = toPositions(
      accounts.map((a) => ({ pubkey: a.pubkey, data: Buffer.from(a.account.data) })),
      (u) => s.active(u),
    );
    const now = Date.now();
    const plan = reconcile({ live, found, noted, refusedUntil, now, maxDiscovered: cfg.maxDiscovered });
    for (const { reserve } of plan.stop) {
      live.get(reserve)?.stop();
      live.delete(reserve);
      events.forget(reserve); // its watching/backup no longer describe a watched position
      noted.delete(reserve);
    }
    const ok = await receivable(
      plan.start.map((w) => w.p),
      { testnet: cfg.testnetHl, emit: events.emit },
    );
    for (const { p, agent } of plan.start) {
      if (!ok.includes(p)) {
        refusedUntil.set(p.reserve, now + REFUSED_RETRY_MS); // receivable already reported it
        continue;
      }
      refusedUntil.delete(p.reserve);
      const onAgentError = (e: unknown) => {
        if (isAgentError(e)) void recheck(s, k, p.hlUser, agent.address);
      };
      live.set(p.reserve, { ...start(p, agent.privateKey, onAgentError), agent: agent.address });
      noted.delete(p.reserve);
    }
    for (const { reserve, reason } of plan.notes) {
      noted.set(reserve, reason);
      events.emit({ type: "unwatched", reserve, reason });
    }
    if (plan.capHit && !capWarned)
      events.emit({ type: "error", reserve: "", error: `discovery: at the cap of ${cfg.maxDiscovered} positions` });
    capWarned = plan.capHit;
  } catch (e) {
    events.emit({ type: "error", reserve: "", error: `discovery: ${(e as Error).message}`.slice(0, 300) });
  } finally {
    scanning = false;
    if (scanAgain) {
      scanAgain = false;
      void discover(s, k);
    }
  }
}

if (store && keeper) {
  const limit = rateLimiter(SIGNUP_PER_MIN, 60_000);
  const venue = rateLimiter(VENUE_PER_MIN, 60_000);
  Object.assign(
    routes,
    signupRoutes({
      store,
      agents: (u) => hl.agents(u),
      allow: limit,
      allowVenue: () => venue("all"),
      emit: events.emit,
      onRegistered: () => void discover(store, keeper),
    }),
  );
  const config = {
    keeper: keeper.publicKey.toBase58(),
    programId: PROGRAM_ID.toBase58(),
    cluster: cfg.cluster,
    testnetHl: cfg.testnetHl,
  };
  Object.assign(gets, configRoute(config, rateLimiter(60, 60_000)));
  await discover(store, keeper);
  setInterval(() => void discover(store, keeper), DISCOVER_MS);
} else if (!live.size) throw new Error("no position can receive on HyperCore (see the error events)");

// F-46: the advisor's phrasing, only with a key. It reads and phrases; it shares nothing with the rescue path.
const ADVISE_PER_MIN = 6; // per caller
const ADVISE_ALL_PER_MIN = 60; // all callers: bounds the API bill
const ADVISE_ALL_PER_DAY = 2_000;
if (process.env.ANTHROPIC_API_KEY) {
  const minute = rateLimiter(ADVISE_ALL_PER_MIN, 60_000);
  const day = rateLimiter(ADVISE_ALL_PER_DAY, 86_400_000);
  Object.assign(
    routes,
    adviseRoute({
      explain: claudeExplainer(new Anthropic()),
      allow: rateLimiter(ADVISE_PER_MIN, 60_000),
      allowAll: () => minute("all") && day("all"),
      log: (l) => console.error(l),
    }),
  );
}

console.log(`events on http://127.0.0.1:${events.port}/events`);
if (sandboxes.length) console.log(`sandbox: POST http://127.0.0.1:${events.port}/{crash,reset,price}`);
console.log(`health on http://127.0.0.1:${events.port}/health`);
if (process.env.ANTHROPIC_API_KEY) console.log("advisor: POST /advise");
if (store) console.log(`sign-up: POST /agent and /register, GET /config; discovery every ${DISCOVER_MS / 1000} s`);
console.log(`watching ${live.size} position(s), tick ${cfg.tickMs} ms${dryRun ? " (DRY RUN)" : ""}`);
if (keeper) console.log(`keeper ${keeper.publicKey.toBase58()}, rescue log ${rescueLog}`);
setInterval(() => {
  for (const l of live.values()) void l.watcher.tick();
}, cfg.tickMs);
