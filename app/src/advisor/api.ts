// F-46, the advisor's I/O, all read-only: each coin's recent volatility from Hyperliquid's public candles, and
// POST /api/advise (a Vercel function, deploy/api/advise.ts) for the plain-language explanation. Both may fail; the panel still shows the ranked result.
import { EwmaVol } from "../../../sdk/src/alarm.js";
import { keepGrounded, type Facts } from "../../../sdk/src/advice.js";

// Mainnet candles even for a testnet account: the alarm should follow the real market's volatility.
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint#candle-snapshot
const INFO = "https://api.hyperliquid.xyz/info";
const VOL_MINUTES = 90;
export const ADVISE_TIMEOUT_MS = 7_000; // the function gives the model 6 s
/** Same origin on Vercel; anywhere else (dev, the VM's copy) it 404s and the panel shows the numbers alone. */
export const ADVISE_URL =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_ADVISE_URL ?? "/api/advise";

/** EWMA volatility per sqrt(second) from 1-minute closes (EwmaVol spreads each minute's return over its 60 s). */
export function sigmaFromCandles(candles: { T: number; c: string }[]): number {
  const v = new EwmaVol();
  for (const k of candles) v.update(Number(k.c), k.T);
  return v.sigma;
}

/** Each coin's sigma; a coin whose candles fail is left out, so its alarm sits at the coin's floor. */
export async function sigmas(coins: string[], signal: AbortSignal): Promise<Record<string, number>> {
  const now = Date.now();
  const out: Record<string, number> = {};
  await Promise.all(
    [...new Set(coins)].map(async (coin) => {
      try {
        const r = await fetch(INFO, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            type: "candleSnapshot",
            req: { coin, interval: "1m", startTime: now - VOL_MINUTES * 60_000, endTime: now },
          }),
          signal,
        });
        if (r.ok) out[coin] = sigmaFromCandles(await r.json());
      } catch {
        // no candles: the floor alone
      }
    }),
  );
  return out;
}

/** The explanations, checked again here against our own facts: a text that names a number the facts lack is
 *  dropped. Any failure or a slow answer gives {}. */
export async function explain(url: string, facts: Facts[], signal: AbortSignal): Promise<Record<string, string>> {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ positions: facts }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(ADVISE_TIMEOUT_MS)]),
    });
    if (!r.ok) return {};
    const { texts } = (await r.json()) as { texts?: Record<string, string> };
    return texts && typeof texts === "object" ? keepGrounded(texts, facts) : {};
  } catch {
    return {};
  }
}
