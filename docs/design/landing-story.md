# Talos landing: the story layout (draft for approval, Nov 27)

Opening line (founder): Scene 1 opens with **"Imagine you were right about a trade."** The "still got liquidated" punch lands at Scene 3. The page tells that story on real
prices before it explains anything. Scroll-told: the chart is pinned, text steps scroll past it, each step drives the chart.

Real data used (all checked):

- Act 1, SOL 10x long, opened Oct 10 2025 21:00 UTC at $196.55 (sim/out/oct10-lanes.json `featuredRescue`): without
  backup liquidated 21:14:21; with Talos, alarm 21:12:29, backup landed 21:12:41, survived at full size (simulation).
  SOL daily closes (Binance): Oct 12 $197.00, **Oct 13 $208.69** (above the entry). On $1,000 notional that's about
  +$62 (our arithmetic, before fees and funding). With the backup the liquidation price was ~$141, below the Oct 11 low of
  $172.58, so it stayed open through the weekend (arithmetic, labelled).
- Act 2, SOL 20x long, opened 18:00 at $209.72 (`featured`): no backup liquidated 19:29:37; 3x parked margin liquidated
  21:14:17; Talos: backup landed 19:10:55, then six 25% cuts (21:00:53 to 21:25:16), still open at 18% of its size.
- Times also shown in the visitor's own time zone.

```
SCENE 0  ── removed (founder, Nov 27): the page opens directly on Scene 1, over the faint price line ──

SCENE 1  ── pinned chart (right), story text (left) ────────────────────────────
│ Imagine you were right about a trade.   │  $196.55 ●────────                 │
│ Friday, Oct 10, 2025, 9:00 p.m. UTC     │  you, 10x long                     │
│ (5:00 a.m. your time).                  │  - - - - - - - - - liq $181 (sand) │
│ You go long SOL. 10x. $1,000.           │                                    │

SCENE 2  ── the wick ─────────────────────────────────────────────────────────────
│ 9:12 p.m. Something breaks.             │  ╲                                 │
│ SOL falls $20 in minutes,               │   ╲__  price draws down live       │
│ but you're asleep.                      │      ╲ clock ticks in mono         │

SCENE 3  ── the liquidation (red, the sting) ───────────────────────────────────
│ 9:14:21 p.m.                            │        ✕ LIQUIDATED (muted red)    │
│ Liquidated. Your $100 is gone.          │                                    │

SCENE 4  ── "you were right" (the twist) ─────────────────────────────────────────
│ Monday, Oct 13. SOL closes at $208.69.  │  chart zooms out to days:          │
│ Above your entry.                       │  ╲_✕_/‾‾‾‾‾‾‾ 208.69               │
│ You were right, but it didn't matter.   │                                    │

SCENE 5  ── rewind: the same night, with Talos (blue enters) ───────────────────
│ Let's run it back,                      │  ◀◀ rewind to 9:12 p.m.            │
│ but now with Talos.                     │                                    │
│ 9:12:29 Price nears your liquidation.   │  ● alarm (blue)                    │
│ 9:12:41 Backup lands from your own      │  wallet ──blue──▶ margin           │
│ Solana wallet. Liquidation line drops.  │  liq line slides $181 → $141       │
│ 9:14:21 The wick passes.                │  ✓ still open (GREEN)              │
│ Monday: you're up about $62.            │  ‾‾‾‾/ 208.69  (arithmetic, label) │

SCENE 6  ── act 2: when money isn't enough (the cut) ───────────────────────────
│ Some nights, money isn't enough.        │  3 lanes on one real price line:   │
│ 6:00 p.m., 20x long, the full crash.    │  ─ no backup     ✕ 7:29 p.m.       │
│                                         │  ─ 3x parked     ✕ 9:14:17 p.m.    │
│ Backup lands 7:10:55. Price keeps going.│  ─ Talos: ● backup, then           │
│ Talos cuts 25%. Then again. Six times.  │       ✂ ✂ ✂ ✂ ✂ ✂  (blue)         │
│ Parked margin dies 4 s after cut three. │                                    │
│ Talos: still open. 18% of the size.     │  ✓ still open · 18% (GREEN)        │
│         Smaller, not zero.              │                                    │

SCENE 7  ── the hook resolves + "your turn" (unpinned, full width) ──────────────
│            Still in the trade when you wake up.                              │
│  Money first, then size. Backup USDC waits in your own Solana wallet;        │
│  if the crash outlasts it, Talos trims the trade instead of letting it die.  │
│                                                                              │
│  That was Oct 10. Here's yours.                                              │
│  [ 0x… your Hyperliquid address ]  [ Would Talos have saved you? ]           │
│  ① we find your real liquidations ② replay them with backup, then cuts      │
│  ③ show what you'd have kept      Read-only. Nothing to connect or sign.     │
│  → results inline: saved by backup (green) · saved by cuts, kept X% (green)  │
│    · too fast (grey, honest limit) · couldn't check                          │

SCENE 8  ── explain (only now): "First money. Then size." ──────────────────────
│  ◉ your Solana wallet ──── ◉ Circle fast transfer ──── ◉ your margin         │
│  + if spent: cut 25%, at most once a minute (opt-in)                         │
│  Why both: on Oct 10, money alone protected exactly as well as parking it    │
│  on the exchange (84 = 84). The cut is what got everyone through.            │

SCENE 9  ── prove ───────────────────────────────────────────────────────────────
│  Oct 10, 864 positions, same money:  375 · 84 · 84 · 0   (simulation)        │
│  Measured: 8.5 s real mainnet transfer (n = 1) · ~1.1 s devnet crash→confirm │

SCENE 10 ── trust: keeper can / can't / you can, limits in view ────────────────
SCENE 11 ── try: [ Crash the price ] test mode, now shows backup AND cut ───────
SCENE 12 ── for wallets (SDK snippet) · 4 short answers · footer               │
│            Smaller, not zero.   Talos, the bronze guardian of Crete.         │
```

Colour roles: sand = the story, lines, danger thresholds; muted red = liquidated; **electric blue = Talos acting**
(alarm, backup path, cuts); **green = still open / saved**. Reduced motion: each scene shows its end frame, no drawing.
Mobile: the chart pins to the top half, text scrolls in the bottom half.
