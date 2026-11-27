# F-27: Landing v3, a static story page at /, with the web deploy and the testnet cap guard

**Task:** F-27 in `tasks/01-implementation.md` (B-40 story, landing) · **Depends on:** F-22 (#24), F-23 (#25), F-24 (#26)
· **PR:** [#29](https://github.com/patrick-steve/talos/pull/29)

## What it is

The public front door, rebuilt as one static page in `site/`: the headline "Never miss a right trade." over the real
Oct 10, 2025 SOL line, then an eight-screen scroll film of one night (a 10x SOL long liquidated at 05:14, SOL back by
Monday, then the same night with Talos: alarm, backup lands, still in the trade at +$618). Below it: Built on Solana,
How it works (three steps), Crash it yourself (a terminal that replays the night with the keeper's log, plus the
address check), Proof, Questions, and the close. Around the page: the deploy that serves it at `/` beside the React
app's `/check.html` and `/sandbox`, a Vercel bundle, and a keeper guard for Hyperliquid testnet's lifetime credit cap.

## Why the system needs it

A judge forms a view of Talos in the first scroll. The React landing (F-22, F-24) told the story in parts; this page
tells it as one film on real prices, then answers the objections a trader has before trusting a keeper with money.
Separately, the Nov 27 devnet runs hit a $1,000 lifetime CCTP credit cap per testnet address (confirmed by Circle and
Hyperliquid): Iris said COMPLETE and nothing was credited. The keeper has to stop before that line instead of burning
devnet USDC into a dead address. Users: judges, traders arriving from a post, keyboard and reduced-motion visitors.

## Scope

**In:**

- `site/`: the page (`index.html`, built from `site/.taste-skill/src/index.tpl.html` + `data.json` by `build.py`;
  never edit `index.html` by hand), its favicon and share image, and the taste kit's vendored assets in `site/assets/`.
- `deploy/Caddyfile.template`: `/` serves the landing, `/sandbox` and the app's files serve the React app,
  `/.taste-skill/*` is 404. `deploy/vercel.json` and `scripts/build-web.sh` bundle the same into `web-dist/` for
  Vercel.
- `app/src/check/Check.tsx`: `/check.html?address=0x…` fills the field and runs the check (the landing's form submits
  there).
- `keeper/src/rescue.ts`: on testnet, refuse a rescue that would take a reserve past 950 USDC lifetime
  (`TESTNET_LIFETIME_LIMIT`, event `refused_cap` with `testnetLifetimeLeft`).
- Tests: `tests/unit/keeper-rescue.test.ts` (the cap), `tests/unit/deploy.test.ts` (the new Caddy routes).
- Lint config: `site/` and `web-dist/` are vendored or built output and are not linted.

**Out (and where it goes instead):**

- The Talos terminal as a real product screen on live keeper events, replacing `/sandbox`: F-28. The landing's
  terminal is a labelled simulation on real prices.
- Restyling `/check.html` to the landing's look: a later task.
- The old React landing in `app/src/landing/` stays in the repo, unrouted; removing it is its own clean-up.

## Design

- One static HTML page, no framework. GSAP 3.12.5 ScrollTrigger (CDN) drives the story; the monitor is native sticky.
  Prices come from `data.json` (the F-22 numbers: entry $196.55, liq $181.25 → $160.40, alarm 05:12:29, backup lands
  05:12:41).
- Palette: the hero and story keep the navy film light; below the story the page is flat black (`#000`, cards
  `#181818`, lines `#272727`) with the brighter blue `#4c7dff`. Blue means Talos acted, red liquidation, green
  survived.
- Type: Mona Sans, Geist Mono for numbers and the log. Sizes on the 12/14/16/18/20/24/30/36/48 steps below the story.
- Nav: a floating pill with one button, "Crash it yourself" (the founder chose it over the kit's flush bar).
- Questions: collapsible, answers taken from `tasks/marketing/05-judge-qa.md` and the message kit; none of the banned
  words (safe, secure, audited, insurance, instant, AI).
- Motion: transform and opacity, `prefers-reduced-motion` shows end states; the terminal and the trim loop play only
  on demand or while on screen.

## Done when

- [x] `/` serves the landing and `/sandbox` the app, `/.taste-skill/*` is 404 (`tests/unit/deploy.test.ts`).
- [x] On testnet the keeper refuses a rescue past 950 USDC lifetime per reserve and says how much is left
      (`tests/unit/keeper-rescue.test.ts`).
- [x] `/check.html?address=0x…` fills and runs the check (manual, in a browser).
- [x] The page has no console errors and no sideways scroll at 1440 and 390 px; the terminal plays the night and its
      log reaches "Credited" before the old line is crossed (manual, Playwright screenshots).
- [x] Every number on the page is in `tasks/marketing/07-from-the-build.md`.

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`, `app:lint`. No program change, so `test:program` and `lint:rust` do not apply.

## Risks and open questions

- The testnet guard counts `Reserve.total_rescued` (principal only) per reserve, but Hyperliquid's cap is per HyperCore
  address. It assumes a fresh address used by one reserve, which is how the sandbox is set up (recipient
  `0x4026…152b`, reserve `4wKX…zs9`). Credits from another reserve or a manual deposit to the same address are not
  counted. A per-address count (from Hyperliquid's ledger) is a follow-up.
- Once the lifetime limit is reached it does not recover: every alarm is refused, and with the shrink opt-in the
  position is trimmed 25% a minute while the alarm stays crossed, as with an empty vault. The sandbox says which limit
  stopped the backup ("this testnet address reached Hyperliquid's lifetime deposit limit").
- Story and terminal clocks are UTC+8 (the night is 21:00 to 21:25 UTC on Friday Oct 10, 2025), and both say so.

- `site/assets/` is the taste kit vendored whole (about 37 MB, ~1,600 files), most of it unused by this page. It ships
  in the repo and in `web-dist/`. Trimming it to what the page loads is worth a follow-up.
- GSAP loads from jsDelivr; if the CDN is down the story shows its static end frames.
- The terminal's "credited 12 s after the alarm" is the replay figure, not a measured testnet credit (testnet credits
  are blocked by the cap above). The page labels it.
- The landing claims 1.1 s alarm to confirmed rescue (devnet, #20: 1.076 s). The Nov 27 run measured 1.21 s.
