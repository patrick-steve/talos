// Turns Hyperliquid's clearinghouseState into the rows the onboarding lists: one per open perps position, with what
// Talos needs to protect it (side, liquidation price, mark) and whether the keeper supports its market.

/** The part of clearinghouseState we read (@nktkas/hyperliquid ClearinghouseStateResponse; Hyperliquid docs,
 *  info endpoint "Retrieve user's perpetuals account summary"). Numbers arrive as decimal strings. */
export interface ClearinghouseLike {
  assetPositions: {
    position: {
      coin: string;
      szi: string; // signed size in coins: negative is short
      leverage: { type: "isolated" | "cross"; value: number };
      positionValue: string; // |szi| * mark, USD
      liquidationPx: string | null;
    };
  }[];
}

export type RowStatus = "ok" | "unsupported" | "no-liq";

export interface PositionRow {
  coin: string;
  side: "long" | "short";
  leverage: number;
  margin: "isolated" | "cross";
  size: number; // coins, positive
  sizeUsd: number;
  mark: number; // positionValue / size: the venue's mark when the state was read
  liqPx: number | null;
  /** ok: protectable; unsupported: the keeper has no price feed for the market; no-liq: the venue gives no
   *  liquidation price (a cross position the account can carry), so there is nothing to place the alarm against. */
  status: RowStatus;
}

/** Rows for every non-zero position, largest first. `markets` are the coins in /api/config `markets`. */
export function positionRows(state: ClearinghouseLike, markets: readonly string[]): PositionRow[] {
  const supported = new Set(markets);
  const rows: PositionRow[] = [];
  for (const { position: p } of state.assetPositions) {
    const szi = Number(p.szi);
    if (!Number.isFinite(szi) || szi === 0) continue;
    const size = Math.abs(szi);
    const sizeUsd = Number(p.positionValue);
    const liq = p.liquidationPx === null ? null : Number(p.liquidationPx);
    const liqPx = liq !== null && Number.isFinite(liq) && liq > 0 ? liq : null;
    rows.push({
      coin: p.coin,
      side: szi > 0 ? "long" : "short",
      leverage: p.leverage.value,
      margin: p.leverage.type,
      size,
      sizeUsd,
      mark: sizeUsd / size,
      liqPx,
      status: !supported.has(p.coin) ? "unsupported" : liqPx === null ? "no-liq" : "ok",
    });
  }
  return rows.sort((a, b) => b.sizeUsd - a.sizeUsd);
}
