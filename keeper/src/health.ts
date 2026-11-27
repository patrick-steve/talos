// GET /health (F-34): is the keeper up, and when did each watched position last get a good read. The dashboard
// shows "keeper online" from lastTickAgeSecs against a threshold of its own.
import { reserveFilter, type GetRoute } from "./events.js";
import type { WatcherStatus } from "./watch.js";

export interface PositionHealth extends WatcherStatus {
  lastTickAgeSecs: number | null; // null until the first good read
}

export interface Health {
  ok: true;
  now: number;
  uptimeSecs: number;
  tickMs: number;
  positions: PositionHealth[];
}

/** `?reserve=` (repeated) narrows the positions, validated as for /events; a reserve not watched is simply absent. */
export function healthRoute(opts: {
  statuses: () => WatcherStatus[];
  startedMs: number;
  tickMs: number;
  now?: () => number;
}): Record<string, GetRoute> {
  const now = opts.now ?? Date.now;
  return {
    "/health": async ({ query }): Promise<Health> => {
      const filter = reserveFilter(query);
      const t = now();
      return {
        ok: true,
        now: t,
        uptimeSecs: Math.floor((t - opts.startedMs) / 1000),
        tickMs: opts.tickMs,
        positions: opts
          .statuses()
          .filter((s) => !filter || filter.has(s.reserve))
          .map((s) => ({ ...s, lastTickAgeSecs: s.lastTickMs == null ? null : (t - s.lastTickMs) / 1000 })),
      };
    },
  };
}
