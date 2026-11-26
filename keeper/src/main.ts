// Talos keeper entry point: watch every configured position once per tick and publish events.
//
//   DRY_RUN=1 npm run keeper    # read live data, log decisions, never act
//
// Config: keeper/config.json or KEEPER_CONFIG (see keeper/config.example.json and docs/keeper.md).
import "dotenv/config";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { startEvents } from "./events.js";
import { HlReader } from "./hl.js";
import { Watcher } from "./watch.js";

const dryRun = process.env.DRY_RUN === "1";
const cfg = loadConfig();
const hl = new HlReader(cfg.testnetHl);
const events = await startEvents(
  cfg.eventsPort,
  fileURLToPath(new URL("../../docs/keeper-events.jsonl", import.meta.url)),
);

const watchers = cfg.positions.map(
  (p) =>
    new Watcher(p, {
      dryRun,
      emit: events.emit,
      read: async () => {
        const [{ pos, withdrawable }, mark] = await Promise.all([hl.position(p.hlUser, p.coin), hl.mark(p.coin)]);
        return { pos, withdrawable, mark };
      },
    }),
);

console.log(`events on http://127.0.0.1:${events.port}/events`);
console.log(`watching ${watchers.length} position(s), tick ${cfg.tickMs} ms${dryRun ? " (DRY RUN)" : ""}`);
if (!dryRun) console.log("no rescue executor wired (F-11): alarms are reported only");
setInterval(() => {
  for (const w of watchers) void w.tick();
}, cfg.tickMs);
