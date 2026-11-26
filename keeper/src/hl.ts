// Read side of the perps venue for the keeper: a trader's position and the mark price.
// Sources: info endpoint `clearinghouseState` and `allMids`,
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint
import { HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import type { Side } from "../../sdk/src/alarm.js";

export interface Position {
  coin: string;
  side: Side;
  size: number; // absolute, in coin units
  entryPx: number;
  liqPx: number | null; // null when the venue reports no liquidation price
  isolated: boolean;
  leverage: number;
  marginUsed: number;
  positionValue: number;
}

export interface Snapshot {
  pos: Position | null;
  withdrawable: number;
  mark: number;
}

export class HlReader {
  private readonly info: InfoClient;

  constructor(readonly testnet = false) {
    this.info = new InfoClient({ transport: new HttpTransport({ isTestnet: testnet }) });
  }

  async position(user: `0x${string}`, coin: string): Promise<{ pos: Position | null; withdrawable: number }> {
    const s = await this.info.clearinghouseState({ user });
    const withdrawable = Number(s.withdrawable);
    const p = s.assetPositions.find((a) => a.position.coin === coin)?.position;
    const szi = Number(p?.szi ?? 0);
    if (!p || szi === 0) return { pos: null, withdrawable };
    return {
      withdrawable,
      pos: {
        coin,
        side: szi > 0 ? "long" : "short",
        size: Math.abs(szi),
        entryPx: Number(p.entryPx),
        liqPx: p.liquidationPx == null ? null : Number(p.liquidationPx),
        isolated: p.leverage.type === "isolated",
        leverage: p.leverage.value,
        marginUsed: Number(p.marginUsed),
        positionValue: Number(p.positionValue),
      },
    };
  }

  async mark(coin: string): Promise<number> {
    const px = (await this.info.allMids())[coin];
    if (px === undefined) throw new Error(`no mark for ${coin}`);
    return Number(px);
  }
}
