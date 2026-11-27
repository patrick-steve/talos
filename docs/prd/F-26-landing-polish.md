# F-26: Landing polish, a design-quality pass with motion on the story and the check

**Task:** F-26 in `tasks/01-implementation.md` (B-40 story, B-31 check) · **Depends on:** F-22 (#24), F-23 (#25) ·
**PR:** [#27](https://github.com/patrick-steve/talos/pull/27)

## What it is

A design-quality pass over the landing scroll story (scenes 1-6) and the address check. The story, the copy meaning and
the palette are approved and stay as they are. What changes is the craft: hierarchy, spacing, type rhythm, and motion
that carries the story (the price line drawing on, the liquidation line sliding, the alarm, the backup path, the cuts,
the end markers) so the page feels made, not assembled. The pass runs as a loop: an independent impeccable critique,
then a redesign with the impeccable animate, delight, bolder and polish references, then a fresh critique, until the
score clears the bar below.

## Why the system needs it

The landing is the submission's front door. A judge forms a view of Talos in the first scroll, before reading the
README or the program. F-22 and F-23 made the story true and the check work; this pass makes them feel crafted and
alive. In the founder's words: "I need it to be damn good with smooth animations and visuals and it should be
appealing." Users: judges, traders who land from a post, and reduced-motion and screen-reader visitors.

## Scope

**In:**

- `app/src/landing/` (scenes 1-6: `Landing.tsx`, `Scenes.tsx`, `landing.css`, `useActiveStep.ts`, `useStoryClock.ts`,
  `story.ts`).
- `app/src/check/` (the address check: input, loading, result card, error states).
- Shared pieces both use: `app/src/tokens.css` (motion and spacing tokens, no palette change), `app/src/PriceChart.tsx`
  and `app/src/chart.ts`, and the gauge and logo where the story shows them.
- Screenshots of the result in `docs/design/screenshots/` and any matching notes in `docs/design/DESIGN.md`.

**Out (and where it goes instead):**

- Landing sections 7-12 and the `/sandbox` page: F-24, built in parallel in `app/src/sections/` and `app/src/sandbox/`.
  This PR does not edit those folders.
- Any change to the story, the copy's meaning or the palette. These are approved in `docs/design/landing-story.md`,
  `docs/design/landing-brief.md`, `docs/design/DESIGN.md` and `tasks/marketing/09-landing-v2.md`.
- New data, new scenes, a new route, or server work.

## Design

Rules this pass must keep (from the approved docs):

- Palette: charcoal `#1e1e1c`, sand `#d8cbb3`, electric blue `#2f6bff` means "Talos acted" and nothing else; green means
  still open or saved; muted red means liquidated; ochre is for input errors only. No bronze, no marble or columns, no
  third-party wallet or exchange branding. AI is not presented as a feature.
- Copy: the words "simulation" stay visible wherever a run is simulated; never quote 7 or 7.4 s; never say "safe" or
  "audited"; no em dashes. The "not on the page" list in `09-landing-v2.md` holds.
- Motion: transform and opacity only, plus SVG `stroke-dashoffset` on paths drawn with `pathLength=1`. No animation of
  layout properties (width, height, top, left, margin, padding). Durations and eases come from the motion tokens in
  `tokens.css`. Every looping or pulsing effect is bounded (WCAG 2.2.2). Scroll handlers are passive and do their work in
  one `requestAnimationFrame` per frame.
- Reduced motion: under `prefers-reduced-motion: reduce` each scene renders its complete end frame (line fully drawn,
  markers placed, outcome shown, no pulse, no rewind), and nothing important appears only during an animation.
- Weight: no new animation library unless it fits the budget below; CSS and the existing React code come first.

Sources: impeccable 3.0.7 `SKILL.md` and `reference/` (brand, motion-design, animate, delight, bolder, polish,
critique, heuristics-scoring, spatial-design, typography, responsive-design); `tasks/design/critique-F21.md` for the
previous review format; [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 1.4.3, 1.4.11, 2.2.2, 2.3.3.

Baseline at the start (`npx vite build` on `origin/main` b695d3a): the landing loads `index-*.js` 11.79 KB gz plus
`ShieldGauge-*.js` 70.85 KB gz, about 83 KB gz of JS; the check adds `check-*.js` 16.39 KB gz.

## Plan

The work runs as a critique-redesign loop on this branch.

1. **Baseline critique.** Build and serve (`npx vite build`, `npx vite preview --port 4174 --host` in WSL), capture
   screenshots of every scene and of the check (rest, loading, result, error) at 1440, 768 and 390 px and with reduced
   motion, using Playwright. An independent reviewer scores the page with impeccable `critique.md` and
   `heuristics-scoring.md` (out of 40) and runs the audit (P0 to P3). The result is written to
   `tasks/design/critique-F26-r0.md`.
2. **Redesign and motion.** Fix the findings in priority order (P0, P1, then the cheapest high-impact P2s), using the
   impeccable animate, delight, bolder, spatial-design, typography and polish references: scene transitions, chart
   draw-on and the sliding liquidation line, the alarm and backup moments, the end markers, the check's loading and
   result reveal, and the hover, focus and press states. Each change keeps the rules in Design.
3. **Verify.** Rebuild, re-screenshot, check reduced motion scene by scene, record a scroll performance trace (frames
   at 60 fps on a mid laptop profile, no layout or paint storms from animation), check the JS budget, and run all
   checks.
4. **Fresh critique.** A new independent reviewer, who has not seen the earlier rounds' fixes, scores the new build
   (`tasks/design/critique-F26-rN.md`). If the score is below 32/40 or any P0 or P1 audit issue remains, go back to
   step 2 with the new findings. Stop when the bar is met.
5. **Ship.** Update screenshots and `DESIGN.md`, fill "Changed in build", and open the PR.

## Done when

- [ ] An independent impeccable critique of the final build scores at least 32/40, with no P0 or P1 audit issue
      (recorded in `tasks/design/critique-F26-rN.md`).
- [ ] With reduced motion, every scene (1-6) and every check state shows a complete static end frame (screenshots in
      `docs/design/screenshots/`).
- [ ] Scrolling the story holds 60 fps on a mid laptop profile; animations use transform, opacity and
      `stroke-dashoffset` only, with no layout-property animation (checked by grep of the CSS and a performance trace).
- [ ] The landing's JS is at most about 120 KB gz in `npx vite build` output.
- [ ] Copy rules hold: "simulation" visible on simulated runs, no 7/7.4 s, no "safe" or "audited", no em dashes
      (checked by grep over `app/src/landing/` and `app/src/check/`).
- [ ] All existing checks are green.

## Checks that gate the PR

`lint`, `typecheck` and `test:unit` at the root (including the app contrast, chart and gauge tests), and the app's
`npm run build` (`tsc --noEmit && vite build`). `test:program` and `lint:rust` are unaffected but must stay green.
Feature-specific: the critique score file, the reduced-motion screenshots, the performance trace note and the bundle
size line in the PR description.

## Risks and open questions

- F-24 runs in parallel and may also touch shared files (`tokens.css`, `App.tsx`, `index.html`). Keep shared-file edits
  small and additive, and rebase on `origin/main` before shipping.
- Motion can fight comprehension: a scene that is beautiful but slow hides the point. The critique checks that each
  scene's point is readable within a few seconds and at its static end frame.
- An animation library (for example GSAP ScrollTrigger) would cost budget; it is only added if CSS and the existing
  scroll hooks cannot reach the result, and only if the landing stays under about 120 KB gz.
- "Independent" means a reviewer context that did not do the redesign; each round uses a fresh one.

## Changed in build
