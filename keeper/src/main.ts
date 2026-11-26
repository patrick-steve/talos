// Talos keeper entry point: watch every configured position once per tick, publish events, and rescue on alarm.
//
//   DRY_RUN=1 npm run keeper    # read live data, log decisions, never act
//   npm run keeper              # live: needs KEEPER_KEYPAIR_PATH (and the agent key env var for isolated positions)
//
// Config: keeper/config.json or KEEPER_CONFIG (see keeper/config.example.json and docs/keeper.md).
import "dotenv/config";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { quoteMaxFee } from "../../sdk/src/cctp.js";
import {
  PROGRAM_ID,
  decodeReserve,
  rescueIx,
  reservePda,
  vaultAta,
  type ReserveAccount,
} from "../../sdk/src/program.js";
import { loadConfig } from "./config.js";
import { startEvents } from "./events.js";
import { Agent, HlReader } from "./hl.js";
import { HERMES_URL, hermesPrice, postWithRescue } from "./pyth.js";
import { Rescuer, type RescueChain } from "./rescue.js";
import { Watcher } from "./watch.js";

const dryRun = process.env.DRY_RUN === "1";
const cfg = loadConfig();
const hl = new HlReader(cfg.testnetHl);
const conn = new Connection(
  cfg.rpc ?? process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
  "confirmed",
);
// Dry run never loads a key, so it cannot sign even by mistake.
const keeper = dryRun
  ? null
  : Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.KEEPER_KEYPAIR_PATH ?? "", "utf8"))));
const price = hermesPrice(process.env.HERMES_URL ?? HERMES_URL);
const rescueLog = cfg.rescueLog ?? fileURLToPath(new URL("../../docs/rescue-log.jsonl", import.meta.url));
mkdirSync(dirname(rescueLog), { recursive: true });
const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
const events = await startEvents(
  cfg.eventsPort,
  fileURLToPath(new URL("../../docs/keeper-events.jsonl", import.meta.url)),
);

function chainFor(reserve: PublicKey): RescueChain {
  let last: ReserveAccount | undefined; // the Rescuer always reads the reserve before it sends
  return {
    async readReserve() {
      const a = await conn.getAccountInfo(reserve);
      if (!a) throw new Error(`reserve ${reserve.toBase58()} not found`);
      return (last = decodeReserve(Buffer.from(a.data)));
    },
    async vaultBalance(mint) {
      return BigInt((await conn.getTokenAccountBalance(vaultAta(reserve, mint))).value.amount);
    },
    async sendRescue({ amount, maxFee, update }) {
      if (!keeper) throw new Error("dry run: refusing to send");
      const r = last ?? (await this.readReserve());
      const ev = Keypair.generate(); // CCTP's MessageSent account: fresh per rescue, signs the tx
      const { consumerSig, signatures } = await postWithRescue({
        connection: conn,
        payer: keeper,
        feedIdHex: "0x" + Buffer.from(r.params.pythFeedId).toString("hex"),
        updateData: update.data,
        programId: PROGRAM_ID,
        build: (priceUpdate) => ({
          instruction: rescueIx({
            keeper: keeper.publicKey,
            reserve,
            priceUpdate,
            messageSentEventData: ev.publicKey,
            amount,
            maxFee,
            mint: r.mint,
          }),
          signers: [ev],
        }),
      });
      return { sig: consumerSig, pythTxs: signatures };
    },
  };
}

const watchers = cfg.positions.map((p) => {
  const agentKey = p.agentKeyEnv ? process.env[p.agentKeyEnv] : undefined; // never logged
  const rescuer = new Rescuer(p, {
    chain: chainFor(reservePda(new PublicKey(p.owner), p.hlUser)),
    price,
    quoteFee: (amount) => quoteMaxFee(amount),
    hl,
    agent: agentKey ? new Agent(agentKey as `0x${string}`, hl, cfg.testnetHl) : undefined,
    emit: events.emit,
    appendLog: (line) => appendFileSync(rescueLog, toJson(line) + "\n"),
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    dryRun,
  });
  return new Watcher(p, {
    dryRun,
    emit: events.emit,
    onAlarm: rescuer.onAlarm,
    read: async () => {
      const [{ pos, withdrawable }, mark] = await Promise.all([hl.position(p.hlUser, p.coin), hl.mark(p.coin)]);
      return { pos, withdrawable, mark };
    },
  });
});

console.log(`events on http://127.0.0.1:${events.port}/events`);
console.log(`watching ${watchers.length} position(s), tick ${cfg.tickMs} ms${dryRun ? " (DRY RUN)" : ""}`);
if (keeper) console.log(`keeper ${keeper.publicKey.toBase58()}, rescue log ${rescueLog}`);
setInterval(() => {
  for (const w of watchers) void w.tick();
}, cfg.tickMs);
