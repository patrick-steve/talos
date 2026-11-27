# F-35: Landing repositioned around "Trade anywhere. Keep your money on Solana."

**Task:** B-40 (landing story) · **Depends on:** F-27, F-28 · **PR:** <#, filled at ship>

## What it is

The landing at `/` is reworked around the positioning in `tasks/marketing/10-positioning-and-roadmap.md`: the
trader's pain first (the real Oct 10, 2025 SOL night, kept), then Solana as the home for a trader's perps money
(the official section 3.1 pitch), how easy it is to start (two signatures, the real steps as UI), how a rescue runs
(one flow: backup first, then trim), the measured proof, a short block for builders, one roadmap band and the close.
Every section was re-judged against that story: kept, rewritten, merged or cut.

## Why the system needs it

The current page pitches "Perps anywhere. Collateral on Solana." as one block in the middle. Judges ask "why Solana
when the action is on Hyperliquid"; section 3.1 answers it, and the page has to carry that answer as its spine. The
product is now an app a trader connects to (doc 10 section 2), so the page must show the connect flow, not the SDK.

## Scope

**In (only `site/` plus this PRD and the board):**

- `site/.taste-skill/src/index.tpl.html` and `data.json`, built with `python site/.taste-skill/src/build.py
  site/.taste-skill/src/data.json`; `site/index.html` is only ever the build output.
- New sections: Solana statement (`word-highlight`), the reserve hub with the three reasons, "Easy to start"
  (`pinned-chapters`, four drawn UI steps), "How a rescue works" (one looping flow), proof with the six measured
  facts, "Watch Talos protect you" (terminal + address check), builders (SDK snippet), roadmap band, questions (6),
  close (connect, crash terminal).
- Section verdicts: hero kept (lead and facts rewritten); story film kept; "Perps anywhere" rewritten as the spine;
  "How it works" merged into "Easy to start" (card 1) and "How a rescue works" (cards 2 and 3); "Crash it yourself"
  rewritten as "Watch Talos protect you" (the inline simulation is cut, the live terminal and the address check
  stay); proof rewritten; questions cut from 9 to 6; close kept with two actions.

**Out (and where it goes instead):**

- `app/`, `sdk/`, `keeper/`, `programs/`: the integration work (F-30 to F-34) runs there in parallel.
- Palette and fonts: unchanged; the palette redo is its own task.
- Deploys (Vercel, Azure): not in this PR; the user reviews a local preview first.

## Design

- **Two dealt moments** (taste skill: two on a long page): `word-highlight` on the Solana statement (also the
  landing-page-design B11 tagline reveal) and `pinned-chapters` on "Easy to start". The proof's old `counter-rolls`
  is dropped so the page keeps two. The story film stays the page's own pinned film (existing waivers).
- **The reserve hub** is a drawn diagram (vault in the middle, three venues): Hyperliquid marked Today and lit,
  Solana perps venues marked Next and any CCTP venue marked After, both drawn dashed and labelled Roadmap. A pulse
  goes out to Hyperliquid and comes home, a card loop on `--m-cycle`, played only while on screen.
- **The rescue flow** is one chart panel that alternates two subjects per cycle (taste: one subject a cycle):
  the backup lands and the line drops; then, once the backup is spent and trims are on, a 25% trim. The four flow
  steps beside it light with the loop.
- **Honesty:** every number from `01-message-kit.md` or `07-from-the-build.md`: 1.1–1.2 s alarm to Solana confirm
  (devnet), 8.5 s mainnet transfer credited, 375/375 Oct 10 liquidations warned at least 17 s ahead, CCTP burn 6/6
  real mainnet transfers, 42/42 LiteSVM program tests (every guard), $66.81 → $60.23 agent margin add on
  Hyperliquid testnet, 20,000 traders / 46% of a sample of 300. "Program on devnet" said in the proof head. Roadmap
  items carry a Roadmap label on the page. No yield or APY, no "guarantee", "safe", "risk-free", no "AI" for the
  keeper, no Phantom or Hyperliquid logos.
- **The agent's reach, said plainly:** the Hyperliquid step's mock says the agent can add margin and trade, Talos
  uses it only to add margin and trim, and it can't withdraw (as verified on testnet, doc 07 #B-05 row).

## Done when

- [ ] The built `site/index.html` shows the sections above in order; no number on it is missing from the two sources.
- [ ] taste-skill gate `GATE: PASS` (waivers recorded with reasons in `site/.taste-skill/waivers.json`).
- [ ] Playwright at 390, 768 and 1440: no console errors, no horizontal overflow; reduced motion shows every section
      finished (statement in full ink, chapters as static rows, flow at its end state).
- [ ] One adversarial review, findings fixed or answered in the PR.

## Checks that gate the PR

The taste-skill gate (`node <skill>/scripts/gate.mjs site/index.html`), copy-lint, the Playwright pass above. No
code outside `site/` changes, so `lint`, `typecheck` and the test suites are unaffected.

## Risks and open questions

- **TODO (connect route):** "Connect and protect" links to `/sandbox` until the integration work (F-33, `/app`
  onboarding) is merged; then switch the hero, nav and close buttons to `/app`.
- **TODO (SDK link):** the builders block links to `docs/sdk.md` on GitHub; it 404s for visitors until the repo is
  public.
- The story film keeps its eight screens: its timeline is set one unit per screen, so cutting a beat would mean
  re-timing the whole film; its copy is tightened instead.
