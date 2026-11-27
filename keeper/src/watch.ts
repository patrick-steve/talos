// One watched position: each tick reads the position and mark, updates the volatility estimate, asks the
// alarm engine whether to rescue, and publishes the result. What a rescue does is injected (F-11, onAlarm).
import { EwmaVol, decide, type Decision } from "../../sdk/src/alarm.js";
import { reserveOf, type WatchConfig } from "./config.js";
import type { Emit } from "./events.js";
import type { Position, Snapshot } from "./hl.js";

const ERROR_MAX = 300; // characters of an error message in an `error` event; venue errors can carry whole responses

export interface AlarmContext {
  reserve: string;
  pos: Position;
  mark: number;
  decision: Decision;
  t: number;
}

export interface WatcherDeps {
  read: () => Promise<Snapshot>;
  emit: Emit;
  onAlarm?: (ctx: AlarmContext) => Promise<void>;
  dryRun: boolean;
  sandbox?: boolean; // the mark is a price we set, so its volatility means nothing: floor only, no warm-up
}

/** What `GET /health` shows of one watcher: all of it already public in its `watching` event, plus liveness. */
export interface WatcherStatus {
  reserve: string;
  coin: string;
  hlUser: string;
  lastTickMs: number | null; // the last tick whose read succeeded, whether or not it emitted a `tick` event
  warm: boolean;
  dryRun: boolean;
  sandbox: boolean;
}

export class Watcher {
  readonly reserve: string;
  private lastTickMs: number | null = null;
  private readonly vol = new EwmaVol();
  private hadPosition = false;
  private inAlarm = false;
  private busy = false;
  private reading = false;

  constructor(
    private readonly c: WatchConfig,
    private readonly deps: WatcherDeps,
  ) {
    this.reserve = reserveOf(c).toBase58();
    deps.emit({ type: "watching", reserve: this.reserve, hlUser: c.hlUser, coin: c.coin, dryRun: deps.dryRun });
  }

  status(): WatcherStatus {
    const { c, deps } = this;
    return {
      reserve: this.reserve,
      coin: c.coin,
      hlUser: c.hlUser,
      lastTickMs: this.lastTickMs,
      warm: this.vol.warm,
      dryRun: deps.dryRun,
      sandbox: !!deps.sandbox,
    };
  }

  /** Never rejects: a bad read or a bad mark becomes an `error` event and the next tick runs as usual. */
  async tick(nowMs = Date.now()) {
    const { emit, dryRun, onAlarm } = this.deps;
    const reserve = this.reserve;
    // A read slower than the tick skips this tick, so an older snapshot never lands after a newer one.
    if (this.reading) return;
    try {
      this.reading = true;
      const { pos, mark } = await this.deps.read().finally(() => (this.reading = false));
      this.lastTickMs = nowMs; // one number per watcher: liveness without logging the per-second ticks
      this.vol.update(mark, nowMs);
      if (!pos) {
        if (this.hadPosition) emit({ type: "position_closed", reserve, t: nowMs });
        this.hadPosition = this.inAlarm = false;
        return;
      }
      this.hadPosition = true;
      if (pos.liqPx == null && this.inAlarm) {
        this.inAlarm = false;
        emit({ type: "alarm_cleared", reserve, t: nowMs, mark, liqPx: null, dryRun });
      }
      // Live mode waits for 60 one-second returns so a cold sigma of 0 never sets the alarm; dry run shows it at once.
      const { sandbox } = this.deps;
      if (pos.liqPx == null || (!dryRun && !sandbox && !this.vol.warm)) return;

      const sigma = sandbox ? 0 : this.vol.sigma;
      const d = decide({ side: pos.side, mark, liqPx: pos.liqPx, sigma, coin: this.c.coin });
      const { distance, alarm, alarmPrice } = d;
      emit({
        type: "tick",
        reserve,
        t: nowMs,
        mark,
        liqPx: pos.liqPx,
        distance,
        alarm,
        alarmPrice,
        sigma,
        warm: this.vol.warm,
      });
      if (d.rescue !== this.inAlarm) {
        this.inAlarm = d.rescue;
        emit({
          type: d.rescue ? "alarm" : "alarm_cleared",
          reserve,
          t: nowMs,
          mark,
          liqPx: pos.liqPx,
          distance,
          alarm,
          dryRun,
        });
      }
      // Called every crossed tick while not busy: retries and cooldown belong to the executor.
      if (dryRun || !d.rescue || !onAlarm || this.busy) return;
      this.busy = true;
      try {
        await onAlarm({ reserve, pos, mark, decision: d, t: nowMs });
      } finally {
        this.busy = false;
      }
    } catch (e) {
      emit({
        type: "error",
        reserve,
        t: nowMs,
        error: (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX),
      });
    }
  }
}
