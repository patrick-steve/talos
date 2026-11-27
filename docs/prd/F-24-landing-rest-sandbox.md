# F-24: Landing scenes 7-12, the /sandbox rescue moment, and the app served from the server

**Task:** B-28 (a stranger triggers a rescue from the live link), B-32 (finish the page) · **Depends on:** F-20 (#21),
F-22 (#24), F-23 (#25), F-25 (#23) · **PR:** [#26](https://github.com/patrick-steve/talos/pull/26)

## What it is

The rest of the landing after the Oct 10 story: the hook resolves ("Still in the trade when you wake up."), the
address check (F-23) is mounted under "That was Oct 10. Here's yours.", then how it works, the proof, trust, a band to
the sandbox, and the for-wallets / short answers / footer close. Plus a `/sandbox` page where a judge presses
**Crash** and watches the real devnet rescue arrive event by event: a stopwatch, the Solana -> Circle -> Hyperliquid
rail with each stop's real state and explorer link, the liquidation line sliding, and, once the backup is spent, the
25% cuts ticking the size down. The server then serves the built app and the keeper behind one HTTPS name.

## Why the system needs it

Without it the landing ends on a placeholder, the check lives on a side page, and B-28's "a stranger can trigger a
rescue from the live link" has no button: today a judge needs `curl`. Users: judges (the crash button is the demo
moment), traders (the check, the trust section), wallet integrators (the SDK snippet), the operator (deploy, CLI).

## Scope

**In:**

- `app/src/sections/`: scenes 7-12 per [landing-story.md](../design/landing-story.md) and marketing 09 sections 5-8
  (08 sections 2.5-2.10 where 09 keeps them). Copy has no em dashes; every simulated number says "simulation".
- Scene 9's race from `sim/out/oct10-lanes.json` `totals` (imported, 375 / 84 / 84 / 0 of 864), animated in on scroll;
  "measured so far" rows from [rescue-log.md](../rescue-log.md): 8.5 s mainnet transfer (n = 1, Solscan link),
  ~1.1 s devnet crash to Solana confirm, testnet credit open.
- Scene 12's SDK snippet is the README's `ts` block, imported raw and extracted, never retyped.
- `app/src/sandbox/`: the `/sandbox` route, a pure event reducer, SSE + POST client at `VITE_KEEPER_URL` (default
  `https://52-175-126-142.sslip.io/api`), the gauge, Crash / Reset / Crash again, the rescue-moment overlay, offline
  state with retry. "TEST MODE" in the page header, the overlay and every button.
- Serving: Caddy routes `/api/*` (prefix stripped) to the keeper and everything else to `app/dist` with SPA fallback;
  `deploy-keeper.sh` builds `app/` on the server. Not run here: the operator deploys.
- Owner CLI `set-shrink on|off` (read params, flip `shrinkOptIn`, `update_params`); dry run unless `--send`.

**Out (and where it goes instead):**

- Edits to `app/src/landing/`, `app/src/check/`, `tokens.css`, `PriceChart`: F-26 owns them. The only lines touched
  there are Landing's placeholder swapped for `<Sections />` (two lines), which F-26 must keep.
- Keeper code: CORS is already `*` and `/events`, `/crash`, `/reset` are already public; only Caddy changes.
- Running the deploy, SSH, or `set-shrink --send`: the operator. Re-initialising the devnet reserve's hourly cap.
- Wallet connect, a real (non-test) protect flow, OG/share images: later features.

## Design

**Routing.** `main.tsx` picks by `location.pathname`: `/sandbox` renders `Sandbox`, `#specimen` keeps the specimen,
anything else the landing. No router dependency; links are plain `<a href="/sandbox">`. Vite's dev server and Caddy's
`try_files {path} /index.html` both fall back to `index.html`.

**Sandbox reducer** (`sandbox/state.ts`, pure): `(State, KeeperEvent) -> State`. State: `price, liqPx, distance,
size, reserve` (rim: 1, then 0 once spent or refused), `connection` (`connecting | live | offline`), and a `moment`
started by `alarm`: `{ t0, steps: { sent, confirmed, credited, margin }, sig, cuts[], liqFrom, liqTo, end }`. Stop
states: Solana `waiting | sent | confirmed (sig)`; Circle `waiting | burned (Iris sandbox lookup by sig)`;
Hyperliquid `waiting | credited | pending (testnet issue)`. `pending` is set only by an `error` naming the credit
timeout after `solana_confirmed`, never by a timer, and is never shown as credited. `shrunk` appends a cut
(`sizeBefore -> sizeAfter`, new `liqPx`). `refused_cap` / `reserve_empty` mark the reserve spent. `end` is derived:
`credited`, `credit pending`, `cut to N%`, `failed`. Stopwatch = `event.t - alarm.t` per step; between events it runs
on the local clock and freezes at the last step.

**Rescue moment.** A full-bleed fixed layer (`role="region"`, `aria-label`), not a dialog: no focus trap; on open,
focus moves to its heading; Escape or the close button dismisses and returns focus to Crash. Steps animate with
transform/opacity, exponential ease-out; `prefers-reduced-motion` shows each end frame. Links: Solana devnet
`explorer.solana.com/tx/<sig>?cluster=devnet`, Circle `iris-api-sandbox.circle.com/v2/messages/5?transactionHash=<sig>`,
Hyperliquid testnet explorer for the `hlUser` from `watching`.

**Race data** (`sections/race.ts`, pure): `totals -> [{ lane, label, lost, of, share }]` in the order no backup,
parked 3x, backup only, Talos; the bars scale to `n`. Scroll-in drives one CSS custom property per bar.

**Caddy.** `handle_path /api/*` -> `reverse_proxy 127.0.0.1:8787 { flush_interval -1 }`; `handle` -> `root
/opt/talos/app/app/dist`, `try_files {path} /index.html`, `file_server`. Old root paths (`/events`, `/crash`) stop
working; docs move to `/api/...`.

## Done when

- [ ] The reducer turns a recorded event stream into the rescue-moment state: steps with seconds since alarm, sig and
      links; a credit-timeout `error` gives `pending (testnet issue)`, a stream with no credit and no error stays
      `waiting`; `refused_cap` then two `shrunk` give two cuts and size 0.5625; `tick` updates price/liq/distance;
      offline and reconnect (`tests/unit/sandbox-state.test.ts`).
- [ ] Race rows equal `oct10-lanes.json` totals in story order with shares of 864 (`tests/unit/landing-sections.test.ts`).
- [ ] The extracted SDK snippet equals the README's `ts` block (`tests/unit/landing-sections.test.ts`).
- [ ] `set-shrink on|off` parses (bad value and `--hl` refused), dry run prints one `updateParams` equal to the SDK's
      with only `shrinkOptIn` changed, `--send` signs it, a missing reserve refuses (`tests/unit/owner-cli.test.ts`).
- [ ] Caddyfile routes `/api/*` unbuffered to the events port and serves `app/dist` with SPA fallback; the script
      builds `app/` (`tests/unit/deploy.test.ts`).
- [ ] Playwright at 1440 and 390, normal and reduced motion: scenes 7-12 and `/sandbox` against a recorded stream
      (idle, mid-rescue, pending credit, cuts, offline); screenshots in `docs/design/screenshots/`.

## Checks that gate the PR

`npm run lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`; `test:program` and `lint:rust` unchanged (no
program change) but run in `npm run check`. Playwright screenshots above. No transaction is signed or sent.

## Risks and open questions

- Landing.tsx is F-26's file: the two-line mount may conflict on rebase; keep it to the placeholder lines only.
- The deployed reserve's hourly cap is 2x per-rescue, so after `set-shrink on` the cut shows only after a second real
  rescue (docs/sandbox.md "Both moves"); the page says what it saw, not what should happen.
- No Hyperliquid testnet credit has been seen live: the credited stop is coded but shown `pending` in practice.
- Building the app on the 1 GiB server: npm ci + vite build lean on the 2 GiB swap; Caddy must be able to read
  `/opt/talos/app/app/dist` (world-readable, as installed).
- Marketing 09's not-on-the-page row "the sandbox never cuts" is stale since F-20; the page says it cuts, simulated.

## Plan

1. **CLI** `scripts/src/reserve.ts` (+35): `set-shrink <on|off>` in `COMMANDS` and USAGE; `run` reads the reserve with
   `getReserve` (refuse if none), builds `updateParamsIx` with `{ ...params, shrinkOptIn }`, prints it via `describe`,
   signs only with `--send`. Tests in `tests/unit/owner-cli.test.ts` (+40): parse on/off, refuse `maybe`, dry run
   equals the SDK ix and sends nothing, `--send` signs once, no reserve refuses. Docs: `docs/owner-cli.md`,
   `docs/sandbox.md` "Both moves" setup line.
2. **Serving** `deploy/Caddyfile.template` (+10), `scripts/deploy-keeper.sh` (+4: `npm ci --prefix app`,
   `npm run build --prefix app` in the ship step); `tests/unit/deploy.test.ts` (+10, adapt the proxy test);
   `docs/deploy.md`, `docs/sandbox.md`: routes under `/api/`, the app at `/` and `/sandbox`.
3. **Sandbox core** `app/src/sandbox/state.ts` (~120): types, `reduce`, `links(sig, hlUser)`, derived `end`;
   `app/src/sandbox/keeper.ts` (~50): `KEEPER_URL` from `import.meta.env.VITE_KEEPER_URL`, `connect()` over `EventSource` (`/events`), `press("crash" | "reset")` POST JSON. Recorded stream
   `tests/fixtures/sandbox-events.json` (Move 1 with credit-timeout error, then `refused_cap` + two `shrunk`,
   shaped from rescue-log run 3 and sandbox.md); `tests/unit/sandbox-state.test.ts` (~110).
4. **Sandbox page** `app/src/sandbox/Sandbox.tsx` (~130: header with TEST MODE, gauge from ticks, buttons, offline and
   retry, live region), `app/src/sandbox/Moment.tsx` (~120: overlay, stopwatch, rail, liq slide, cuts, end state,
   focus management), `app/src/sandbox/sandbox.css` (~150). `app/src/vite-env.d.ts` if `import.meta.env` needs it.
5. **Sections** `app/src/sections/race.ts` (~25: rows from totals; `snippet(readme)` extracts the `ts` block);
   `app/src/sections/copy.ts` (~90: all scene 7-12 copy, no em dashes); `app/src/sections/Sections.tsx` (~200:
   Scene 7 headline + `<Check />`, Scene 8 rail + cut + 84 = 84, Scene 9 race + measured rows, Scene 10 can / can't /
   you can + limits box, Scene 11 band to `/sandbox`, Scene 12 snippet, four answers, footer);
   `app/src/sections/useInView.ts` (~20: IntersectionObserver once, reduced motion = in view);
   `app/src/sections/sections.css` (~200). `tests/unit/landing-sections.test.ts` (~40).
6. **Mount** `app/src/main.tsx` (+4: `/sandbox` route), `app/src/landing/Landing.tsx` (placeholder -> `<Sections />`,
   2 lines), `app/vite.config.ts` (allow `../README.md` for the raw import). `docs/README.md` links this PRD.
7. **Verify** `npm run check` in WSL; Vite dev + Playwright at 1440 and 390, normal and `reducedMotion: reduce`:
   landing scenes 7-12, `/sandbox` idle, mid-rescue, pending credit, cuts, offline, with the recorded stream served by
   `page.route` (and once against a local `DRY_RUN` keeper with the sandbox example config for the live wiring).
   Screenshots to `docs/design/screenshots/F-24-*.png`. Marketing hand-off: `07-from-the-build.md`.

Test cases, by file: `sandbox-state` (tick, alarm opens moment, sent/confirmed/credited timings, credit-timeout ->
pending, no credit no error -> waiting, cuts 1 -> 0.75 -> 0.5625 with new liq, refused_cap marks reserve spent,
offline/live, reset clears the moment); `landing-sections` (race rows and shares, order, snippet equals README block);
`owner-cli` (set-shrink cases above); `deploy` (Caddy `/api` + SPA fallback, script builds app). Rough total: ~1,300
lines, about 40% CSS and copy.
