// Talos keeper entry point: watch every configured position once per tick, publish events, and rescue on alarm.
//
//   DRY_RUN=1 npm run keeper    # read live data, log decisions, never act (any DRY_RUN but "0" is a dry run)
//   npm run keeper              # live: needs KEEPER_KEYPAIR_PATH (and the agent key env var for isolated positions)
//
// Config: keeper/config.json or KEEPER_CONFIG (see keeper/config.example.json and docs/keeper.md).
import "dotenv/config";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, type Signer } from "@solana/web3.js";
import { forwardStatus, quoteMaxFee } from "../../sdk/src/cctp.js";
import { IRIS_TESTNET } from "../../sdk/src/sweep.js";
import {
  PROGRAM_ID,
  coinFeed,
  decodeReserve,
  mockPricePda,
  rescueIx,
  reservePda,
  vaultAta,
} from "../../sdk/src/program.js";
import { loadConfig } from "./config.js";
import { AccountBook } from "./book.js";
import { startEvents } from "./events.js";
import { Agent, HlReader, receivable } from "./hl.js";
import { HERMES_URL, PRIORITY_MICRO_LAMPORTS, hermesPrice, postWithRescue } from "./pyth.js";
import { Rescuer, type RescueChain } from "./rescue.js";
import { Sandbox, assertDevnet, mockPriceSource, sandboxRoutes } from "./sandbox.js";
import { Watcher } from "./watch.js";

// Fail safe: a typo such as DRY_RUN=true must not run the keeper live.
const dryRun = !["", "0"].includes(process.env.DRY_RUN ?? "");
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
const events = await startEvents(
  cfg.eventsPort,
  fileURLToPath(new URL("../../docs/keeper-events.jsonl", import.meta.url)),
  sandboxRoutes(sandboxes), // filled below, before the first tick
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

// Testnet: an address with no mainnet state would burn the rescue into a silent failure, so it is not watched.
const BACKUP_MS = 15_000;
const positions = await receivable(cfg.positions, { testnet: cfg.testnetHl, emit: events.emit });
if (!positions.length) throw new Error("no position can receive on HyperCore (see the error events)");
const book = new AccountBook(); // one per process: positions on one address share its credits and testnet cap
const watchers = positions.map((p) => {
  const reserve = reservePda(new PublicKey(p.owner), p.hlUser, coinFeed(p.coin));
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
  // Sandbox: no agent, the position is simulated (so no top-up, and the shrink cuts the simulation).
  const agentKey = p.agentKeyEnv && !sb ? process.env[p.agentKeyEnv] : undefined; // never logged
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
    agent: agentKey ? new Agent(agentKey as `0x${string}`, hl, cfg.testnetHl) : undefined,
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
  setInterval(() => void rescuer.backup(reserve.toBase58()), BACKUP_MS);
  return new Watcher(p, {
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
});

console.log(`events on http://127.0.0.1:${events.port}/events`);
if (sandboxes.length) console.log(`sandbox: POST http://127.0.0.1:${events.port}/{crash,reset,price}`);
console.log(`watching ${watchers.length} position(s), tick ${cfg.tickMs} ms${dryRun ? " (DRY RUN)" : ""}`);
if (keeper) console.log(`keeper ${keeper.publicKey.toBase58()}, rescue log ${rescueLog}`);
setInterval(() => {
  for (const w of watchers) void w.tick();
}, cfg.tickMs);
