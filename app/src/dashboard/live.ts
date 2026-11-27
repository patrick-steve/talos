// The dashboard's two lines to the keeper: one EventSource on /events filtered to the owner's reserves (one connection
// for every card), and /health polled every 10 s. The folding is model.ts; this file is only the I/O.
import { useEffect, useMemo, useReducer, useState } from "react";
import { KEEPER_URL } from "../sandbox/keeper.js";
import type { KeeperEvent } from "../sandbox/state.js";
import { stream } from "../sandbox/stream.js";
import { initialLive, parseHealth, reduceLive, reserveQuery, type Health, type Live, type Net } from "./model.js";

const HEALTH_MS = 10_000;
const HEALTH_TIMEOUT_MS = 8_000;
const CLOCK_MS = 2_000; // re-render so a /health answer that stops arriving reads as offline

type Action = { kind: "event"; e: KeeperEvent } | { kind: "reset"; reserves: string[] };

/** Live views of `reserves` (sorted base58 addresses), the latest /health (undefined until the first answer), whether
 *  the stream is reconnecting, and the local clock the states are read at. */
export function useLive(reserves: string[], net: Net | null) {
  const key = reserves.join(",");
  const list = useMemo(() => (key ? key.split(",") : []), [key]);
  const [live, dispatch] = useReducer(
    (s: Live, a: Action): Live => (a.kind === "reset" ? initialLive(a.reserves) : net ? reduceLive(s, a.e, net) : s),
    list,
    initialLive,
  );
  const [health, setHealth] = useState<Health | null | undefined>(undefined);
  const [reconnecting, setReconnecting] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!list.length) return;
    // The keeper replays each reserve's history to every new connection: start from empty rather than count twice.
    return stream(`${KEEPER_URL}/events?${reserveQuery(list)}`, {
      open: () => {
        setReconnecting(false);
        dispatch({ kind: "reset", reserves: list });
      },
      event: (e) => dispatch({ kind: "event", e }),
      offline: () => setReconnecting(true),
    });
  }, [list]);

  useEffect(() => {
    if (!list.length) return;
    let live = true;
    let inFlight = false;
    const poll = () => {
      if (inFlight) return; // a slow answer is not stacked with another request
      inFlight = true;
      fetch(`${KEEPER_URL}/health?${reserveQuery(list)}`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (v: unknown) => live && setHealth(parseHealth(v, Date.now())),
          () => live && setHealth(null),
        )
        .finally(() => (inFlight = false));
    };
    poll();
    const timer = setInterval(poll, HEALTH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [list]);

  return { live, health, reconnecting, now };
}
