# F-44: /dashboard and /app at full width

**Depends on:** F-33, F-37, F-43 · **PR:** <#, filled at ship>

## What it is

/dashboard and /app (the protect flow) use the whole browser width instead of a 1120 px and a 760 px column.

## Scope

**In:** `app/src/dashboard/dashboard.css` (drop the `.db-wrap` max-width), `app/src/onboard/onboard.css` (drop the
`.ob-wrap` max-width; side padding grows from 16 px to 48 px with the screen so nothing touches the edge).

**Out:** /sandbox and the landing keep their own widths.

## Done when

- [x] At 1440 px both pages run edge to edge (checked on a local build); phones unchanged (16 px padding).

## Checks that gate the PR

`app:lint`, `app:build`.

## Review

One pass. `.ob-lede` keeps its 60ch cap, so the lede still reads at a sane length; the dashboard grid tracks are
already `minmax(0, 1fr)`, so the wider panels cannot overflow. Cards and inputs on /app now stretch with the screen:
accepted, as asked.
