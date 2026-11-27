# F-38: Landing says connect, protect, then watch it on your dashboard

**Task:** B-40 (landing story) · **Depends on:** F-35, F-36, F-37 (dashboard at `/dashboard`) · **PR:** <filled at ship>

## What it is

A copy-only change to the static landing at `/`. The page already sells "Connect and protect" (`/app`). Now that the
dashboard exists, it says what comes after the second signature: the keeper picks the reserve up within a minute and
the trader watches it live on `/dashboard`. The path reads as three steps: connect, protect, watch it live.

## Why the system needs it

The judge story is connect, protect, see it protected, in under a minute and with no explanation. Today the landing
stops at "Signature two creates your vault", so a visitor doesn't know there is anything to see afterwards.

## Scope

**In (only `site/` plus this PRD and `docs/README.md`):**

- "Two signatures to protect a position", step 4: the keeper picks the reserve up within a minute, and the dashboard
  shows it watched live.
- Close: the line under "Next time you're right, stay in." becomes the three steps, with the devnet crash terminal
  kept as the no-wallet option.
- Footer, Product column: a "Your dashboard" link to `/dashboard`.

**Out (and where it goes instead):**

- No new sections, no new components, no style changes. "Connect and protect" (`/app`) stays the only primary CTA.
- No link to a single reserve: the dashboard needs the owner's wallet and there is no public watch-by-reserve page.
  The no-wallet live view stays `/sandbox`, which the page already links in "Watch Talos protect you", the close and
  the footer.
- The dashboard itself: F-37.

## Design

- Edit `site/.taste-skill/src/index.tpl.html` and rebuild with
  `python site/.taste-skill/src/build.py site/.taste-skill/src/data.json`; `site/index.html` is only build output.
- "Within a minute" comes from F-31: the keeper scans for new reserves every 30 s and right after a new approval, and
  the `/app` "Protected" screen says the same.
- The page keeps one story and both dealt moments; only text inside existing elements changes, plus one footer list
  item in the existing pattern.

## Plan

1. `site/.taste-skill/src/index.tpl.html`: step 4 paragraph, the close line, the footer link.
2. `site/index.html`: rebuilt from the template.
3. `docs/README.md`: list this PRD.

## Done when

- [ ] The built `site/index.html` carries the three changes, and nothing else differs from main.
- [ ] Served locally, `/` returns 200 and every internal link on it points to an existing route or anchor
      (`/app`, `/sandbox`, `/dashboard`, `/check.html`, `#…`).
- [ ] Merged only after F-37, so `/dashboard` resolves on the live site.

## Checks that gate the PR

`npm run lint` (`site/` is ignored by eslint and prettier, so this checks only the PRD and README). No code outside
`site/` changes, so `typecheck` and the test suites are unaffected.

## Risks and open questions

- `/dashboard` 404s until F-37 is deployed: hold the merge until then.
- The dashboard needs the owner's Solana wallet connected; the copy says "your dashboard" so it doesn't promise a
  public view.
