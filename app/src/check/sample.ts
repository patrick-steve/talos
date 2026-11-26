// The empty and error states' sample: the Oct 10, 2025 SOL 10x long that the backup alone saved
// (sim/out/oct10-lanes.json, docs/oct10-replay.md), as a card drawn like any other.
import { featuredRescue as f, meta } from "../../../sim/out/oct10-lanes.json";
import { CCTP_FAST_FEE, FORWARD_FEE_USDC, RESERVE_X } from "../../../sdk/src/lanes.js";
import { chartPoints, type Checked } from "../../../sdk/src/replay.js";

const MM = 0.025; // SOL maintenance rate, MAINT in sim/klines.ts
const sec = (iso: string) => Date.parse(iso) / 1000;
const at = (kind: string) => sec(f.lanes.rescueOnly.events.find((e) => e.kind === kind)!.time);

const q = meta.notional / f.entryPrice;
const m = meta.notional / f.lev;
const liqPx = (margin: number) => (q * f.entryPrice - margin) / (q * (1 - MM));
const start = sec(f.seriesStart);

export const SAMPLE: Checked = {
  liq: {
    coin: f.coin,
    side: "long",
    q,
    time: Date.parse(f.lanes.none.events[0].time),
    markPx: liqPx(m),
    openedAt: Date.parse(f.entryTime),
  },
  outcome: "saved",
  margin: m,
  leverage: f.lev,
  alarm: at("alarm_rescue_sent"),
  landed: at("rescue_landed"),
  liqAfter: liqPx(m + RESERVE_X * m * (1 - CCTP_FAST_FEE) - FORWARD_FEE_USDC),
  backupLiq: null,
  cutsLiq: null,
  cuts: [],
  kept: 1,
  points: chartPoints({ lo: f.low, hi: f.close, cl: f.close }, start, 0, f.close.length, "long"),
};
