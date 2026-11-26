// The check's only I/O, read-only and straight from the browser (both hosts send Access-Control-Allow-Origin: *):
// the address's fills and the venue's meta from Hyperliquid's info endpoint, 1 s spot klines from Binance.
import {
  KLINES_PER_PAGE,
  MAX_FILLS,
  MAX_LIQUIDATIONS,
  WINDOW_DAYS,
  binanceSymbol,
  liquidationsFromFills,
  maintenanceRates,
  pageFills,
  pageKlines,
  pathFromKlines,
  pathWindow,
  replayLiquidation,
  type Fill,
  type Kline,
  type Liquidation,
  type Replay,
} from "../../../sdk/src/replay.js";
import type { Action } from "./state.js";

// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint
const INFO = "https://api.hyperliquid.xyz/info";
// Binance's public market-data host: https://developers.binance.com/docs/binance-spot-api-docs/rest-api/general-api-information
const KLINES = "https://data-api.binance.vision/api/v3/klines";
const RETRY_MS = 1500;
const PARALLEL = 2; // liquidations whose prices load at once
const SLOW_MS = 10_000;

class NoPair extends Error {}

/** One retry after a pause on 429 or 5xx; Binance answers an unknown pair with 400. */
async function get<T>(url: string, signal: AbortSignal, body?: object): Promise<T> {
  const init = body
    ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }
    : { signal };
  for (let retry = false; ; retry = true) {
    const res = await fetch(url, init);
    if (res.ok) return res.json();
    if (res.status === 400 && !body) throw new NoPair();
    if (retry || !(res.status === 429 || res.status >= 500)) throw new Error(`HTTP ${res.status} from ${url}`);
    await new Promise((r) => setTimeout(r, RETRY_MS));
  }
}

async function loadPath(liq: Liquidation, signal: AbortSignal) {
  const pair = binanceSymbol(liq.coin);
  if (!pair) return "noPair" as const;
  const w = pathWindow(liq);
  if (w.to * 1000 > Date.now()) return "recent" as const; // the hour after hasn't happened yet
  const url = (t: number) =>
    `${KLINES}?symbol=${pair.symbol}&interval=1s&startTime=${t}&endTime=${w.to * 1000 - 1}&limit=${KLINES_PER_PAGE}`;
  try {
    const rows = await pageKlines((t) => get<Kline[]>(url(t), signal), w.from * 1000, w.to * 1000);
    return { path: pathFromKlines(rows, w.from, w.to), mult: pair.mult };
  } catch (e) {
    if (signal.aborted) throw e;
    return e instanceof NoPair ? ("noPair" as const) : ("fetch" as const);
  }
}

async function inParallel<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await f(items[i]);
    }
  };
  await Promise.all(Array.from({ length: n }, worker));
  return out;
}

/** Runs the check for `user`, reporting each real step through `dispatch`; aborting `signal` stops it silently. */
export async function runCheck(user: string, signal: AbortSignal, dispatch: (a: Action) => void) {
  const send = (a: Action) => {
    if (!signal.aborted) dispatch(a);
  };
  const slow = setTimeout(() => send({ type: "slow" }), SLOW_MS);
  try {
    const startTime = Date.now() - WINDOW_DAYS * 86_400_000;
    const [fills, meta] = await Promise.all([
      pageFills((t) => get<Fill[]>(INFO, signal, { type: "userFillsByTime", user, startTime: t }), startTime),
      get<{ universe: { name: string; maxLeverage: number }[] }>(INFO, signal, { type: "meta" }),
    ]);
    const all = liquidationsFromFills(fills, user);
    // The info endpoint serves only the newest 10,000 fills, so a capped history starts at its oldest fill.
    const since = fills.length >= MAX_FILLS ? Math.min(...fills.map((f) => f.time)) : null;
    send({ type: "found", n: all.length, since });
    if (!all.length) return;
    const liqs = all.slice(0, MAX_LIQUIDATIONS);
    const paths = await inParallel(liqs, PARALLEL, (l) => loadPath(l, signal));
    send({ type: "replaying" });
    await new Promise((r) => setTimeout(r)); // let the third step paint; the replay itself is synchronous
    const mm = maintenanceRates(meta);
    const results = liqs.map((l, i): Replay => {
      const p = paths[i];
      return typeof p === "string"
        ? { liq: l, outcome: "unknown", why: p }
        : replayLiquidation(l, p.path, mm[l.coin], p.mult);
    });
    send({ type: "done", results });
  } catch {
    send({ type: "fail" });
  } finally {
    clearTimeout(slow);
  }
}
