# F-22: Landing scroll story, scenes 1-6 on real Oct 10 data

**Task:** B-40 (the landing's "show before tell" story) · **Depends on:** F-21 (#22); F-25 (PriceChart, motion and
caveat tokens, in parallel) · **PR:** [#24](https://github.com/patrick-steve/talos/pull/24)

## What it is

The top of the Talos landing page tells one true story before it explains anything. A price chart stays pinned (right
on desktop, top half on mobile) while six scenes of text scroll past it, and each step drives the chart: a SOL 10x long
opened Oct 10 2025 at 21:00 UTC, the wick, the liquidation at 21:14:21, the zoom out to Monday's $208.69 close ("You
were right, but it didn't matter."), the rewind with Talos (alarm, backup, the liquidation line sliding from $181.4 to
$141.2, still open), and act 2: a 20x long where money isn't enough and six 25% cuts leave it open at 18% of its size.
Every price and time is real Binance data from the replay; every replay moment says "simulation".

## Why the system needs it

The rejected v1 landing told before it showed. Judges need to feel a liquidation being prevented, on real prices, in
the first scroll, and to see both moves (money first, then size) and both ways to lose. Without this the page has no
hook and the product's argument (84 = 84; the cut is what gets through) never lands. Users: judges and traders on first
visit, screen-reader and reduced-motion visitors.

## Scope

**In:**

- `sim/landing-data.ts`: a build-time script that reads `sim/out/oct10-lanes.json` (`featuredRescue`, `featured`) and
  writes `app/src/landing/story-data.json`: both series downsampled with every bucket's extremes and every event second
  kept, the events, entry, leverage and the sim constants the arithmetic needs. It also fetches Binance SOLUSDT daily
  klines for Oct 10-13 2025 from `data-api.binance.vision` into `app/src/landing/sol-daily.json`, URL recorded.
- `app/src/landing/`: the pure story model (scene steps, scene-state reducer, Act 1 arithmetic, time formatting),
  the scroll driver (one IntersectionObserver), the scenes, the pinned chart stage, and `Landing.tsx` composing scenes
  1-6 plus a marked Scene 7+ placeholder for F-24.
- `app/src/main.tsx`: renders `Landing`; the F-21/F-25 specimen stays reachable at `#specimen`.
- Times in UTC and the visitor's own zone (`Intl`), with a UTC-only fallback.
- Reduced motion: each step shows its end frame, no draw-on, no rewind. Story text is real text in reading order; the
  chart has an accessible summary per step and a polite live region.
- Tests in `tests/unit/`; Playwright screenshots under `docs/design/screenshots/`.

**Out (and where it goes instead):**

- Chart primitive, tokens, gauge: F-25 (never duplicated here). Address check (`app/src/check/`): F-23. Scenes 7-12:
  F-24. No scroll library, no scrubbing by scroll position, no new fonts.

## Design

- **Data.** `story-data.json` holds `act1` and `act2` as `{ entry, entryPrice, lev, points: [t, price][], events }` in
  unix seconds. Downsampling: fixed buckets; each bucket emits its first close, its min low and its max close in time
  order; event seconds and the global low (174.28 act 1, 168.79 act 2) are always kept. Act 2's pre-series hour
  (18:00 to 18:59:37) comes from `sim/klines.ts` (`loadKlines`, cached in ignored `sim/data/`) so the line starts at
  the entry. Target about 300 points per act, under 30 KB in all. `npm run landing:data` regenerates it.
- **Arithmetic** (`story.ts`, pure): `liqPrice(entry, notional, margin, maint)` uses the sim's formula
  (`sim/lanes.ts`); the backup lands as `margin x reserveX` less the CCTP fast fee and forwarder fee, read from the
  JSON, giving $181.4 → $141.2. `pnlAt(close)` gives +$62 on $1,000 at the Oct 13 close, labelled "our arithmetic,
  before fees and funding". Nothing on the page is a hard-coded result.
- **Steps and reducer.** `STEPS` lists about 12 steps across scenes 1-6. `sceneState(step)` returns which series
  (`act1` | `days` | `act2`), the revealed time window, which marks show (liq line, alarm, backup, liq slide,
  liquidated, still open, cuts, lanes), and the caption. It is the only place scene logic lives.
- **Driver.** One IntersectionObserver over the step elements sets the active step (rootMargin centres the trigger).
  On a step change a short `requestAnimationFrame` tween moves chart time from the previous step's end to this one's
  (`--dur-draw`, `--ease-draw`; the rewind uses `--dur-rewind`); the clock ticks in mono. Reduced motion skips the
  tween. Scroll back works the same way.
- **Layout.** Desktop: two columns, text left (68ch), chart `position: sticky` right. Mobile (< 900px): chart sticky
  in the top half, steps scroll beneath. Steps are tall enough that one is active at a time.
- **Chart.** Built on F-25's `<PriceChart points marks lanes progress/>` and `chart.ts` (`Marks`, `Lane`, `clock`,
  `chartLabel`). If F-25 has not merged when coding starts, scenes target a thin local adapter with the same types,
  replaced by F-25's real import at rebase; no second chart primitive lands.

## Changed in build

- The scene-state reducer is `buildStory(data, daily, zone)`, which returns every step's state at once (not a
  `sceneState(step)` over a `STEPS` list); `Scenes.tsx` holds the built steps.
- A liquidation second keeps its low, not its close, so the drawn line meets the liq line at the red mark. "The wick
  passes" keeps its 9:14:21 time but its frame runs to the night's end, past the $174.28 low.
- F-25 merged before coding, so the scenes import `PriceChart` and `chart.ts` directly; no adapter was written.
- The model is `app/src/landing/story.ts` and the component `Scenes.tsx` (a `Story.tsx` would clash with `story.ts` on
  case-insensitive disks).
- Reduced motion: `PriceChart` draws everything it is given, so the stage passes `endFrame(step)` (the data cut at the
  step's time) instead of a progress; each end frame fits its own scale.
- The stage draws its own head (liq readout only once reached, clock in UTC and the visitor's zone with the date), so
  `PriceChart`'s head is hidden there; the liq readout would otherwise show $141.2 before the backup lands.
- Phones: a step is about as tall as the visible bottom half with its words at its foot, so they are in view the whole
  time the step drives the chart. Copy times come from the data (event times, the 9:12 break minute, "4 s after cut
  three", "Six times", 18%); "SOL falls $20 in minutes" is checked against the data by a test.

## Done when

- [x] Downsampling keeps each act's global low and high, every event second (21:12:29, 21:12:41, 21:14:21; 19:10:43,
      19:10:55, 19:29:37, 21:14:17, the six cuts) and stays under the point budget (`tests/unit/landing-data.test.ts`).
- [x] `sol-daily.json` has Oct 10-13 closes with Oct 12 197.00 and Oct 13 208.69 and the source URL
      (`tests/unit/landing-data.test.ts`).
- [x] The arithmetic gives liq $181.4 and $141.2 (to $0.1) and +$62 on $1,000 at $208.69, from the data
      (`tests/unit/landing-story.test.ts`).
- [x] `sceneState`: no liquidated mark before the Scene 3 step; alarm, backup and slide only from Scene 5; green
      "still open" only in Scenes 5-6; act 2 shows 3 lanes, 6 cuts and "still open, 18% of size"; every replay step
      carries a simulation caveat (`tests/unit/landing-story.test.ts`).
- [x] Times render in UTC and a given IANA zone (`tests/unit/landing-story.test.ts`).
- [x] Copy has no em dashes and none of 08/09's "not on the page" words (`tests/unit/landing-story.test.ts`).
- [x] Playwright at 1440x900 and 390x844, normal and reduced motion, through every step: no horizontal scroll, no
      console errors, the chart shows each step's end frame; screenshots committed under `docs/design/screenshots/`.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`, `app:build`. `test:program` and `lint:rust` run in `check` but nothing
on-chain changes. Feature-specific: the Playwright run above, read by eye.

## Risks and open questions

- F-25 is unmerged and its API may still change; the adapter keeps the diff at rebase to imports and props.
- F-25's `PriceChart` has no explicit time domain; zoom to days uses the daily series as its own `points`, and the
  rewind runs `progress` backward. If that reads badly, ask F-25 for a `domain` prop rather than forking the chart.
- The $181.4/$141.2 figures depend on counting the CCTP fees in the landed backup; the test pins the sim's formula.
- Binance daily close is the 00:00 UTC candle close; the page says "closes" with the date, as the story does.

## Plan

Nothing ports from the prototype (no landing there); this builds on F-21's `app/` and F-25's chart. About +900 lines
in all, tests and docs included; line counts are rough.

1. **F-25 check.** `git fetch`; if F-25 is on `main`, rebase and import `PriceChart`/`chart.ts` directly. If not,
   `app/src/landing/chart-adapter.ts` (+15) re-exports F-25's types (`Point`, `Marks`, `Lane`) and a placeholder
   `PriceChart` signature; at ship, rebase and delete it. Never a second chart.
2. **Data script.** `sim/landing-data.ts` (+90): read `sim/out/oct10-lanes.json`, prefix act 2 from `loadKlines`,
   `downsample(close, low, events, buckets)` (pure, exported for the test), fetch
   `https://data-api.binance.vision/api/v3/klines?symbol=SOLUSDT&interval=1d&startTime=<Oct 10>&endTime=<Oct 13>`,
   write `app/src/landing/story-data.json` and `app/src/landing/sol-daily.json` (Prettier-formatted, committed,
   small). Root `package.json`: `landing:data` script (+1). Run it once.
3. **Story model.** `app/src/landing/story.ts` (+140, no DOM): types, `liqPrice`, `landedBackup`, `pnlAt`,
   `STEPS` (scene, copy key, chart window), `sceneState(step)`, `timeLabel(t, zone)` (UTC plus visitor zone),
   `stepSummary(step)` for the aria text. `app/tsconfig.json`: `resolveJsonModule` (+1).
4. **Tests.** `tests/unit/landing-data.test.ts` (+60): extremes and event seconds kept, point budget, monotonic `t`,
   daily closes and URL. `tests/unit/landing-story.test.ts` (+110): $181.4/$141.2/+$62; reducer marks per step
   (no early liquidated or green, blue only from Scene 5, act 2 lanes/cuts/18%); caveat on every replay step; UTC and
   `Asia/Kolkata` time labels; copy scan for em dashes and banned words.
5. **Driver.** `app/src/landing/useActiveStep.ts` (+40): one IntersectionObserver, returns the active step;
   `useStoryClock.ts` (+40): rAF tween of chart time between steps, skipped under reduced motion.
6. **Scenes.** `app/src/landing/Story.tsx` (+150): the sticky stage (PriceChart from `sceneState`, mono clock in UTC
   and local time, `.caveat` "simulation" line, `.sr-status` live summary) and the step list as real `<section>`s with
   headings in reading order; copy from `landing-story.md`. `app/src/landing/Landing.tsx` (+30): nav-less top, the
   story, then a marked `<section data-placeholder="F-24">` for Scene 7 onward.
7. **Styles.** `app/src/landing/landing.css` (+110): two-column sticky layout, mobile top-half pin under 900px,
   step heights, scene accents from tokens only (blue only where Talos acts, green open, red liquidated).
8. **Entry.** `app/src/main.tsx` (+6): `Landing` by default, specimen at `#specimen`.
9. **Docs.** `docs/README.md` index line for F-22 (+1); this PRD's "Changed in build" if anything moves.
10. **Visual check.** Playwright at 1440x900 and 390x844, normal and reduced motion, scroll through every step,
    look and fix; commit 4-6 shots `docs/design/screenshots/landing-*.png`. Note the numbers proved (liq slide, +$62)
    in `../tasks/marketing/07-from-the-build.md`.
11. **Ship stage.** `npm run check`, rebase on `main` (switch to F-25's API if step 1 used the adapter).
