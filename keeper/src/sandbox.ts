// Judge sandbox (docs/sandbox.md), devnet only: a simulated position marked at a price the keeper sets, the
// matching on-chain MockPrice, and the /crash, /reset and /price buttons that move both together.
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { floorFor } from "../../sdk/src/alarm.js";
import { DISC, sandboxSetPriceIx } from "../../sdk/src/program.js";
import type { WatchConfig, SandboxConfig } from "./config.js";
import type { Emit, Route } from "./events.js";
import type { Snapshot } from "./hl.js";
import type { PriceSource } from "./pyth.js";

// https://solana.com/docs/references/clusters
export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
// MockPrice: disc[8] | reserve[32] | price_e8 u64 | publish_time i64 (programs/talos/src/state.rs)
const MOCK_PRICE_LEN = 56;
const MOCK_RESERVE_AT = 8;
const MOCK_PRICE_AT = 40;
const MOCK_TIME_AT = 48;

export interface SandboxDeps {
  reserve: PublicKey;
  signer: PublicKey;
  /** Signs, sends and confirms a one-instruction transaction; never called in dry run. */
  send: (ix: TransactionInstruction) => Promise<string>;
  emit: Emit;
  dryRun: boolean;
}

export class Sandbox {
  readonly reserve: string;
  private readonly s: SandboxConfig;
  price: number;
  size: number;
  liqPx: number;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly c: WatchConfig,
    private readonly d: SandboxDeps,
  ) {
    if (!c.sandbox) throw new Error("not a sandbox position");
    this.s = c.sandbox;
    this.reserve = d.reserve.toBase58();
    this.price = this.s.startPrice;
    this.size = this.s.size ?? 1;
    this.liqPx = this.s.liqPx;
  }

  /** The simulated cross position at its current size and liquidation price, marked at our price. */
  read = async (): Promise<Snapshot> => {
    const { side, startPrice } = this.s;
    const { size, liqPx, price: mark } = this;
    return {
      mark,
      withdrawable: 0,
      pos: {
        coin: this.c.coin,
        side,
        size,
        entryPx: startPrice,
        liqPx,
        isolated: false,
        leverage: 0,
        marginUsed: 0,
        positionValue: size * mark,
      },
    };
  };

  /** Sets the on-chain MockPrice the program checks, then the simulated mark. Presses run one at a time, so the
   *  mark always ends on the price that landed last. */
  async setPrice(price: number, reset = false) {
    if (!(Number.isFinite(price) && price > 0)) throw new Error(`price must be a number > 0, got ${price}`);
    const run = this.queue.then(() => this.apply(price, reset));
    this.queue = run.catch(() => {});
    return run;
  }

  private async apply(price: number, reset: boolean) {
    const { reserve, signer, send, emit, dryRun } = this.d;
    if (!dryRun) await send(sandboxSetPriceIx({ signer, reserve, priceE8: BigInt(Math.round(price * 1e8)) }));
    this.price = price;
    // `reset` tells a page that replays the stream that the moment before it is over (app/src/sandbox/state.ts).
    emit({ type: "sandbox_price", reserve: this.reserve, price, dryRun, ...(reset && { reset: true }) });
    return { reserve: this.reserve, price };
  }

  /** The opt-in shrink on the simulated position: a reduce-only cut at `mark` keeps the equity (the freed margin is
   *  re-added, as the real isolated path does), so the remaining size stands `1 / (1 - fraction)` further from
   *  liquidation. Maintenance margin and fees are ignored, as everywhere in the sandbox. No chain or venue call.
   *  A mark at or past liqPx (only POST /price can set one) means the position is already liquidated: null, no cut. */
  cut = (fraction: number, mark: number) => {
    if (this.s.side === "long" ? mark <= this.liqPx : mark >= this.liqPx) return null;
    const k = 1 - fraction;
    const sizeBefore = this.size;
    const away = this.s.side === "long" ? mark - (mark - this.liqPx) / k : mark + (this.liqPx - mark) / k;
    this.liqPx = Number(away.toFixed(4));
    this.size = Number((this.size * k).toFixed(6));
    return { sizeBefore, sizeAfter: this.size, liqPx: this.liqPx };
  };

  /** A simulated credit of `usdc` added to the position's margin: the liquidation price moves away by usdc / size in
   *  coin, where the position holds marginUsdc between its start price and its configured liqPx. Ignores
   *  maintenance margin and fees, like the cut. */
  topUp = (usdc: number) => {
    const { side, startPrice, liqPx: liq0, marginUsdc = 10 } = this.s;
    const coin = (marginUsdc / Math.abs(startPrice - liq0)) * this.size; // the position in coin units
    const move = usdc / coin;
    // A long's line stops at 0: past it the position could not be liquidated at any price.
    this.liqPx = Number((side === "long" ? Math.max(0, this.liqPx - move) : this.liqPx + move).toFixed(4));
    return { liqPx: this.liqPx };
  };

  /** Whether rescues and cuts have carried the line more than half the configured start-to-liquidation span from where
   *  it was configured. Each crash lands just inside the current line, so without a bound repeated presses walk the
   *  whole position down (75 → 60 → 45 → … → 1.82) and the page shows prices no market has. */
  drifted() {
    const { startPrice, liqPx: liq0 } = this.s;
    return Math.abs(this.liqPx - liq0) > Math.abs(startPrice - liq0) / 2;
  }

  /** Just inside the alarm: half the coin's floor away from the current liquidation price, on the danger side.
   *  A drifted position is put back to its configured size and line first, so a crash always happens near the
   *  configured prices. */
  crash() {
    if (this.drifted()) {
      this.size = this.s.size ?? 1;
      this.liqPx = this.s.liqPx;
    }
    const d = floorFor(this.c.coin) / 2;
    return this.setPrice(Number((this.liqPx * (this.s.side === "long" ? 1 + d : 1 - d)).toFixed(4)));
  }

  /** Back to the configured position: start price, size and liquidation price. */
  reset() {
    this.size = this.s.size ?? 1;
    this.liqPx = this.s.liqPx;
    return this.setPrice(this.s.startPrice, true);
  }
}

/** The rescue's price in sandbox mode: the reserve's MockPrice account, which the program reads instead of Pyth. */
export function mockPriceSource(getData: () => Promise<Buffer | null>, reserve: PublicKey): PriceSource {
  return {
    async latest() {
      const b = await getData();
      if (!b) throw new Error("MockPrice account not found: press reset or set a price first");
      if (b.length !== MOCK_PRICE_LEN) throw new Error(`MockPrice is ${b.length} bytes, want ${MOCK_PRICE_LEN}`);
      if (!b.subarray(0, 8).equals(Buffer.from(DISC.mockPriceAccount))) throw new Error("not a MockPrice account");
      if (!b.subarray(MOCK_RESERVE_AT, MOCK_PRICE_AT).equals(reserve.toBuffer()))
        throw new Error("MockPrice names another reserve");
      return {
        data: [],
        priceE8: b.readBigUInt64LE(MOCK_PRICE_AT),
        publishTime: Number(b.readBigInt64LE(MOCK_TIME_AT)),
      };
    },
  };
}

/** POST routes for the events server. A body `reserve` picks the position, else the first sandbox one. */
export function sandboxRoutes(sandboxes: Sandbox[]): Record<string, Route> {
  const pick = (body: unknown) => {
    const want = (body as { reserve?: unknown } | null)?.reserve;
    const sb = sandboxes.find((s) => want === undefined || s.reserve === want);
    if (!sb) throw new Error(want === undefined ? "no sandbox position configured" : `no sandbox position ${want}`);
    return sb;
  };
  return {
    "/crash": async (b) => pick(b).crash(),
    "/reset": async (b) => pick(b).reset(),
    "/price": async (b) => {
      const price = (b as { price?: unknown } | null)?.price;
      // JSON numbers only: Number() would take true as 1 and "" as 0.
      if (typeof price !== "number") throw new Error("body must be { price: number }");
      return pick(b).setPrice(price);
    },
  };
}

/** Refuses an RPC that is not devnet, so a devnet-labelled config can't point the sandbox at mainnet. */
export async function assertDevnet(conn: Pick<Connection, "getGenesisHash">) {
  const hash = await conn.getGenesisHash();
  if (hash !== DEVNET_GENESIS) throw new Error(`sandbox refused: RPC genesis ${hash} is not devnet's`);
}
