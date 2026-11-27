// Perps venue side of the keeper: read a position, the mark and the ledger (for the CCTP credit), and act with the
// trader's agent key (add isolated margin, shrink).
// Sources: info endpoint `clearinghouseState`, `allMids`, `meta`, `userNonFundingLedgerUpdates`,
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint ; exchange endpoint
// `updateIsolatedMargin`, `order`, https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint
import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";
import type { Side } from "../../sdk/src/alarm.js";
import { checkRecipient } from "../../sdk/src/recipient.js";
import { reserveOf, type WatchConfig } from "./config.js";
import type { Emit } from "./events.js";

// Ledger delta types a forwarder credit has shown up as on the prototype's runs (it varies with the forward path).
export const CREDIT_TYPES = ["send", "deposit", "cDeposit"];
export const SHRINK_SLIPPAGE = 0.01; // the reduce-only IOC is priced 1% through the mark so it fills
// Perps prices: 5 significant figures and at most 6 - szDecimals decimals (docs, "Tick and lot size").
const PX_SIG_FIGS = 5;
const MAX_PX_DECIMALS = 6;

/** A valid perps order price. One decimal under the limit is still a valid tick, and it is the rounding the
 *  prototype's testnet orders were accepted with, so we keep it rather than sit on the edge of the rule. */
export const roundPx = (px: number, szDecimals: number) =>
  Number(px.toPrecision(PX_SIG_FIGS)).toFixed(Math.max(0, MAX_PX_DECIMALS - szDecimals - 1));

type LedgerDelta = { type: string; usdc?: string; amount?: string; user?: string; destination?: string };

/** Flattens ledger rows for the credit watch. A `send` counts only when it arrives at `user`: an outgoing send of
 *  the trader's own must not pass for the CCTP credit. */
export function toLedgerRows(user: string, rows: { time: number; hash?: string; delta: unknown }[]): LedgerRow[] {
  const me = user.toLowerCase();
  return rows
    .map((u) => ({ time: u.time, hash: u.hash, d: u.delta as LedgerDelta }))
    .filter(({ d }) => d.type !== "send" || (d.destination?.toLowerCase() === me && d.user?.toLowerCase() !== me))
    .map(({ time, hash, d }) => ({ time, ...(hash && { hash }), type: d.type, usdc: Number(d.usdc ?? d.amount ?? 0) }));
}

export interface LedgerRow {
  time: number; // ms, HyperCore's clock
  hash?: string; // the row's L1 hash, which tells two equal credits apart (AccountBook.claim)
  type: string;
  usdc: number;
}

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
  private universe?: { name: string; szDecimals: number }[];

  constructor(testnet = false) {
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

  async assetIndex(coin: string) {
    this.universe ??= (await this.info.meta()).universe;
    const asset = this.universe.findIndex((u) => u.name === coin);
    if (asset < 0) throw new Error(`unknown coin ${coin}`);
    return { asset, szDecimals: this.universe[asset].szDecimals };
  }

  /** The agents (API wallets) `user` has approved, with each one's expiry in ms or null (sign-up check). */
  async agents(user: `0x${string}`): Promise<{ address: string; validUntil: number | null }[]> {
    return this.info.extraAgents({ user });
  }

  /** Non-funding ledger rows from `sinceMs`, flattened to the fields the credit watch needs. */
  async ledger(user: `0x${string}`, sinceMs: number): Promise<LedgerRow[]> {
    return toLedgerRows(user, await this.info.userNonFundingLedgerUpdates({ user, startTime: sinceMs }));
  }
}

/** Venue wording when an agent is not (or no longer) approved, e.g. "User or API Wallet 0x… does not exist." */
const AGENT_GONE = /does not exist|not authori[sz]ed|unauthori[sz]ed|invalid (agent|signer)/i;

/** True for an error that may mean the trader revoked the agent: worth one `extraAgents` check, not proof. */
export const isAgentError = (e: unknown) => AGENT_GONE.test(e instanceof Error ? e.message : String(e));

/** The trader's agent key: can trade and move margin, cannot withdraw. */
export class Agent {
  private readonly ex: ExchangeClient;

  /** `onError` sees every failed venue call before it is rethrown (sign-up uses it to notice a revoked agent). */
  constructor(
    privateKey: `0x${string}`,
    private readonly reader: HlReader,
    testnet = false,
    private readonly onError?: (e: unknown) => void,
  ) {
    this.ex = new ExchangeClient({
      transport: new HttpTransport({ isTestnet: testnet }),
      wallet: privateKeyToAccount(privateKey),
    });
  }

  /** Isolated positions only: move `usdc` from the account's free balance into the position's margin. */
  async addIsolatedMargin(coin: string, side: Side, usdc: number) {
    const ntli = Math.floor(usdc * 1e6);
    if (ntli <= 0) return null;
    const { asset } = await this.reader.assetIndex(coin);
    return this.ex.updateIsolatedMargin({ asset, isBuy: side === "long", ntli }).catch(this.fail);
  }

  /** Reduce the position by `fraction` with an aggressive reduce-only IOC. */
  async shrink(coin: string, side: Side, size: number, fraction: number, mark: number) {
    const { asset, szDecimals } = await this.reader.assetIndex(coin);
    const s = (size * fraction).toFixed(szDecimals);
    if (Number(s) <= 0) return null;
    const px = side === "long" ? mark * (1 - SHRINK_SLIPPAGE) : mark * (1 + SHRINK_SLIPPAGE);
    return this.ex
      .order({
        orders: [
          { a: asset, b: side === "short", p: roundPx(px, szDecimals), s, r: true, t: { limit: { tif: "Ioc" } } },
        ],
        grouping: "na",
      })
      .catch(this.fail);
  }

  private readonly fail = (e: unknown): never => {
    this.onError?.(e);
    throw e;
  };
}

/** Testnet only: drops (with an `error` event) each position whose address Circle's testnet forwarder would not
 *  credit, so the keeper never burns USDC into a silent failure (docs/sandbox.md). Mainnet makes no request. */
export async function receivable(
  positions: WatchConfig[],
  o: { testnet: boolean; emit: Emit; fetch?: typeof globalThis.fetch },
): Promise<WatchConfig[]> {
  if (!o.testnet) return positions;
  const ok = await Promise.all(
    positions.map(async (p) => {
      const error = await checkRecipient(p.hlUser, { testnet: true, fetch: o.fetch }).then(
        (r) => (r.ok ? null : r.note),
        (e: unknown) => `recipient check failed: ${(e as Error).message}`,
      );
      if (error)
        o.emit({
          type: "error",
          reserve: reserveOf(p).toBase58(),
          hlUser: p.hlUser,
          error,
        });
      return !error;
    }),
  );
  return positions.filter((_, i) => ok[i]);
}
