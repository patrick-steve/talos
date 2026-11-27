# F-34: Keeper side of the dashboard

**Task:** F-34 in `tasks/01-implementation.md` · **Depends on:** F-31 (discovered positions) · **PR:** <filled at ship>

## What it is

The keeper's event server learns to answer for one protected position at a time. `GET /events?reserve=<base58>`
streams only that reserve's events and replays only its history plus its latest backup; `GET /recent?reserve=` gives
the same list as JSON. `GET /health` says the keeper is up and, per watched position, when it last read the position
successfully, so the dashboard can show "keeper online". Each reserve keeps its own bounded history, so one noisy
reserve cannot push another's out.

## Why the system needs it

The dashboard (app/, built later) shows per position: backup, alarm, distance to liquidation, "keeper online" and a
live rescue log. Today the stream carries every reserve's events and a 500-event global replay: with discovery
watching many positions, a trader's page would receive strangers' events and could lose its own history to them, and
nothing reports whether the keeper is actually reading a position. Users: the trader through the dashboard.

## Scope

**In:**

- `keeper/src/events.ts`: `?reserve=` filter on `/events` and `/recent` (validated, 400 on bad), per-reserve history
  with its latest `watching` and `backup`, bounded by reserve count; route context gains `query`.
- `keeper/src/watch.ts`: `Watcher.status()` with `lastTickMs`, the last tick whose read succeeded.
- `keeper/src/health.ts`: the `/health` GET route; wired in `keeper/src/main.ts`.
- Tests and `docs/keeper.md`.

**Out (and where it goes instead):**

- The dashboard UI and its "online" threshold: app/ (F-32/F-33 and after).
- Caddy routes for `/api/health` and the filtered stream on the VM: with the app deploy.
- A throttled per-reserve tick summary: not needed; a filtered stream gets every tick of its reserve.
- Rate limiting `/health` and `/events`: neither had one; both are cheap reads of memory (follow-up if abused).

## Design

- **Filter syntax:** repeated parameters, `?reserve=A&reserve=B` (URLSearchParams `getAll`), at most 20. A comma list
  is a 400 rather than a second syntax. A value is valid when `new PublicKey(v).toBase58() === v`. Unfiltered routes
  are unchanged; the 400 check skips `OPTIONS`, so preflight is as before.
- **History:** `byReserve: Map<reserve, Kept[]>`, the last 100 non-tick events with a global sequence number (to merge
  several reserves in emission order). Map order is recency: every event, tick included, re-inserts its reserve last;
  past 256 the first reserve not `pinned` is dropped. The keeper pins every reserve in `live`. Reserve "" keeps none.
- **Sticky:** the latest `watching` and `backup` per reserve in their own map (replacing the old `backups` map),
  outside the eviction, dropped by `events.forget(reserve)` when the keeper stops watching a position.
- **Request target:** split on the first `?` and read with `URLSearchParams`, never `new URL()`, which throws on
  targets such as `//[/events` inside the request listener and would kill the keeper.
- **Liveness:** one number per watcher, set after a successful read; no event, no log line. `/health` adds `now`,
  `uptimeSecs`, `tickMs` and `lastTickAgeSecs`. Only fields already public in `watching` are exposed.

## Plan

1. `keeper/src/events.ts`: `reserveFilter`, per-reserve history and eviction, filtered clients and replay.
2. `keeper/src/watch.ts`: `WatcherStatus`, `lastTickMs`, `status()`.
3. `keeper/src/health.ts` + `keeper/src/main.ts`: the route over `live`.
4. `tests/unit/keeper-events.test.ts`, `tests/unit/keeper-health.test.ts`.
5. `docs/keeper.md` (routes table, bound, liveness), `docs/README.md` (this PRD).

## Done when

- [x] A filtered stream gets only its reserve's events, ticks included; unfiltered gets all (`keeper-events.test.ts`).
- [x] A filtered replay is its last 100 events plus its latest `watching` and `backup`, and the SSE replay equals
      `/recent?reserve=`; a 1000-event neighbour does not touch it; several reserves merge in order
      (`keeper-events.test.ts`).
- [x] Bad, empty, comma-listed, wrong-length or too many reserve parameters are 400 on `/events`, `/recent` and
      `/health`; `OPTIONS` still 204 (`keeper-events.test.ts`, `keeper-health.test.ts`).
- [x] Past 256 reserves the one heard from longest ago is dropped; a tick keeps a reserve; a watched reserve that never
      ticks keeps its history, `watching` and `backup` past 650 others, also in the unfiltered replay; `forget` drops
      them (`keeper-events.test.ts`).
- [x] A malformed request target (`//[/events`) gets an answer and the server stays up; a disconnected SSE client is
      removed; empty-reserve events never reach a filtered stream (`keeper-events.test.ts`).
- [x] `/health` shape, uptime, tick age growing with the clock, `null` before the first read, a failed read leaves
      `lastTickMs` alone, `?reserve=` narrows (`keeper-health.test.ts`).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`. No program or app change.

## Risks and open questions

- A rescuer `backup` read in flight when its position stops can land after `forget` and leave one stale pair until the
  keeper restarts. Bounded by the number of positions ever stopped; accepted.
- `lastTickMs` counts a read with a bad mark (the alarm engine's `RangeError`) as alive: the keeper and venue answered.
- An unknown but valid reserve is an empty replay, not a 404, so the UI cannot tell "not yet watched" from "quiet"
  except through `/health` (no position).
