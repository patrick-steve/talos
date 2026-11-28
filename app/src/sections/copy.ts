// Scenes 7-12 copy (docs/design/landing-story.md, marketing 09 sections 3-8). Every simulated number says
// "simulation" within its line, and numbers from the replay are passed in from its data, never typed here.
import type { Lane, cutCost } from "./race.js";

type Cost = ReturnType<typeof cutCost>;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const cell = (c: Cost["least"]) => `${c.coin} ${c.lev}x ${c.side}s`;

export const HOOK = {
  title: "Still in the trade when you wake up.",
  sub: "When a wick comes for your position, Talos sends backup money from your own Solana wallet. If the crash outlasts the money, it trims the trade, a quarter at a time, instead of letting it be liquidated.",
  yours: "That was Oct 10. Here's yours.",
};

export const HOW = {
  title: "First money. Then size.",
  intro: "Talos does two things, always in this order.",
  stops: [
    [
      "Your Solana wallet",
      "Backup USDC waits in your own Talos reserve. Only you can withdraw it, any time, even while paused.",
    ],
    [
      "Circle fast transfer",
      "When a fresh Pyth price on Solana proves your alarm was crossed, the program sends the backup over CCTP V2.",
    ],
    [
      "Your Hyperliquid margin",
      "It lands in your own perps balance and is added as margin. Your liquidation price moves away.",
    ],
  ],
  cut: [
    "Backup spent and the price still coming?",
    "Talos closes a quarter of what's left, at most once a minute, and keeps the freed margin behind the rest. Opt-in.",
  ],
  why: (parked: number, backup: number) => [
    "Why both",
    `${parked} = ${backup}`,
    "On Oct 10, backup money alone held exactly as well as the same money parked on the exchange (simulation). Size is what got through, but size is what you came for, so Talos spends the money first and cuts only when the money is gone.",
  ],
  foot: "The destination is your own Hyperliquid address, fixed at setup. Cuts need you to opt in and approve a Hyperliquid agent key that can trade but can't withdraw.",
};

export const PROOF = {
  title: "October 10, 2025. Same money, four places to keep it.",
  intro: (n: number) =>
    `${n} simulated positions, real prices, second by second. Each had 3x its margin. Only where that money waited, and what it was allowed to do, changed.`,
  lost: (l: Lane) => `${l.lost} of ${l.n} liquidated`,
  reading: (lanes: Lane[], c: Cost) => {
    const [, parked, backup, talos] = lanes;
    return [
      `In the simulation, the backup alone holds exactly as well as parking the money on the exchange (${parked.lost} = ${backup.lost}), while the money stays in your wallet.`,
      `Getting to ${talos.lost} takes the cuts, and the cuts cost size: survivors kept about ${pct(c.least.avgExposureAfterShrink!)} (${cell(c.least)}) to ${pct(c.most.avgExposureAfterShrink!)} (${cell(c.most)}) of it (simulation).`,
      `Cuts aren't free: ${c.cut} positions were cut at least once in the simulation, and only ${backup.lost} needed it.`,
    ];
  },
  caveat:
    "Simulation. Binance 1-second spot prices as a stand-in for the mark, Oct 10 2025 18:00-24:00 UTC, SOL, BTC and ETH at 10x and 20x, long and short. In-sample: the alarm was tuned on this day. No funding or keeper downtime modelled; cut fills assumed at 5 bp slippage, and real crash fills can be worse.",
  reproduce: "npx tsx sim/oct10-lanes.ts",
};

/** The measured rows: each number with its n and its link (docs/rescue-log.md). */
export const MEASURED = {
  title: "Measured so far. Small numbers, stated plainly.",
  rows: (warned: number) => [
    {
      value: "8.5 s",
      text: "One real 10 USDC transfer from a Solana wallet, credited 9.70 USDC to a Hyperliquid perps balance 8.5 s after the Solana block.",
      caveat: "n = 1, mainnet, sent by hand, not yet a keeper rescue.",
      link: [
        "Solscan",
        "https://solscan.io/tx/21euaoadesCNG3a6m1Dx2JgMizossJeGpLVatwf9DZpAGyrcgWQJzNiRFEZzcNcij9fJcqshKRW5aDa5dy4weD6p",
      ],
    },
    {
      value: "~1.1 s",
      text: "Test mode: crash pressed, the keeper sent the rescue and Solana confirmed it about 1.1 s after the alarm.",
      caveat: "Devnet. The Hyperliquid testnet credit is still open.",
      link: [
        "Solana Explorer",
        "https://explorer.solana.com/tx/3yRh6z5QncXHZBCbp5vb8JbtvxeFY7X96qNpTcPmbiDAXj6ZNC7QzMTnoKKstZWs7XGgND2unY7FyGW6Kye1BqaT?cluster=devnet",
      ],
    },
    {
      value: "≥17 s",
      text: `of warning before every one of ${warned} Oct 10 liquidations. A rescue needs about 10 s.`,
      caveat: "Simulation.",
    },
  ],
  none: "No cut has run live yet.",
};

export const TRUST = {
  title: "The keeper can push the button. It can't take the car.",
  columns: [
    [
      "The keeper can",
      [
        "send the backup when a fresh Pyth price is past your alarm",
        "add it as margin",
        "cut a quarter at a time, at most once a minute, only if you opted in",
        "nudge your alarm within a limited band per hour",
      ],
    ],
    [
      "The keeper can't",
      [
        "send your backup anywhere but your own Hyperliquid address",
        "withdraw",
        "change your caps or your destination",
        "go over your per-rescue and hourly caps",
      ],
    ],
    ["You can, always", ["withdraw, even while paused", "pause", "change your alarm"]],
  ] as [string, string[]][],
  limits: [
    "If the keeper's key were stolen, it still couldn't redirect your money, but it could waste fees: up to 5% of what each rescue moves, inside your hourly cap, until you pause.",
    "Cuts need a Hyperliquid agent key that can trade. It can't withdraw (Hyperliquid's documented rule; our own check hasn't run yet), but a leaked key could trade your account badly. That's why cuts are off unless you turn them on.",
    "Unaudited hackathon code. During the hackathon the deployer holds the program's upgrade key. Use small amounts.",
  ],
  proof: [
    "Circle burn encoding: 6/6 recent mainnet transfers match byte for byte",
    "Every guard has its own failing test, run against Circle's real CCTP V2 programs (local simulation)",
  ],
};

export const TRY = {
  title: "Crash the price. Watch Talos move.",
  body: "One button on devnet moves a test price past the alarm. The real rescue code runs, with every cap and check: watch the backup leave Solana, pass through Circle and head for Hyperliquid. Once the backup is spent, Talos cuts the simulated position, a quarter at a time.",
  caveat:
    "Test mode: devnet USDC, simulated position and cut. Solana confirms in about 1 s; the testnet credit step is still open.",
  cta: "Open the crash button",
};

/** The two ways off the landing: a demo in the terminal, or straight to the dashboard to use Talos. */
export const PATHS = {
  demo: {
    tag: "Want a demo?",
    body: "Open the Talos terminal: a test position on devnet with the crash button. Nothing to connect.",
    cta: "Go to the terminal demo",
    href: "/sandbox",
  },
  use: {
    tag: "Ready to use Talos?",
    body: "Go straight to the dashboard: connect your wallet, add the backup and watch your position.",
    cta: "Go to the dashboard",
    href: "/dashboard",
  },
} as const;

export const WALLETS = {
  title: "Any Solana wallet can add Talos to a position in about 10 lines.",
  body: "protect() builds one signature that creates the reserve, deposits the backup and sets the alarm; onRescue() tells you when a rescue lands. Add shrink: true to turn on the cut.",
  caveat: "SDK not yet published to npm.",
};

export const ANSWERS = (parked: number, n: number, talos: number): [string, string][] => [
  [
    "Is this insurance?",
    "No pool, no premium, no underwriter. It moves your own money between your own accounts, by rules you set.",
  ],
  [
    "Why not just add more margin?",
    `You can, and it holds exactly as well as our backup. But on Oct 10, 3x margin parked on the exchange still lost ${parked} of ${n} positions; backup plus cuts lost ${talos} (simulation). The difference is the cut, and the money stays in your wallet until it's needed.`,
  ],
  [
    "Doesn't cutting sell the bottom?",
    "Sometimes. That's why the backup goes first and the cut is opt-in. On Oct 10 the cut also fired on positions the backup alone would have carried.",
  ],
  [
    "What if the keeper is down?",
    "Nothing fires, and you're where you'd be without Talos. Your backup stays withdrawable.",
  ],
];

export const SECURITY_MODEL = "https://github.com/patrick-steve/talos/blob/main/docs/security-model.md";

export const FOOTER = {
  tagline: "Smaller, not zero.",
  myth: "Talos, the bronze guardian of Crete.",
  notice:
    "Unaudited, experimental hackathon code. Not financial advice. Not affiliated with Hyperliquid, Circle or Pyth.",
  links: [
    ["GitHub", "https://github.com/patrick-steve/talos"],
    ["Security model", SECURITY_MODEL],
    ["Oct 10 replay", "https://github.com/patrick-steve/talos/blob/main/docs/oct10-replay.md"],
  ],
};
