# Product

## Register

brand

## Users

Primary (first 10 seconds): **hackathon judges** skimming dozens of Dev3pack entries in a browser tab, deciding in seconds whether the idea is clear, real and memorable. They reward proof (live links, measured numbers) and punish hype.

Secondary: **Hyperliquid perps traders** running 10-20x who have been liquidated by a wick while their thesis was right. They hold USDC on Solana and distrust anything that takes custody.

## Product Purpose

Talos keeps a trader's backup USDC in their own Solana wallet (a vault program). When a Hyperliquid position nears liquidation and a fresh on-chain price proves the alarm was crossed, it sends the backup over Circle CCTP V2 fast transfer straight into the trader's own Hyperliquid margin; opt-in, it shrinks the position 25% instead of letting it die. Success for the landing page: a judge understands the product in one screen, tries "Would Talos have saved you?" or the crash button, and leaves remembering one sentence and one number.

## Brand Personality

**Watchful, precise, honest.** A bronze guardian that speaks like an instrument: calm, exact, never salesy. Emotional goal after the check: **relief and "I want this"**, not fear. Every number carries its source and its caveat; limits are stated as plainly as strengths.

## Anti-references

- Crypto neon-on-black, gradient blobs, glowing "DeFi" dashboards.
- Greek-temple clichés: marble textures, columns, meander borders, statue stock art.
- SaaS hero-metric templates (big number + small label + three stats), identical feature-card grids.
- Phantom or Hyperliquid branding, logos, screenshots or colours.
- Fear-selling (red alarms everywhere, "you'll lose everything").
- Insurance language ("insured", "risk-free", "safe").

## Design Principles

1. **Show the moment, not the machine.** Lead with the trader's own liquidation and the rescue racing it; architecture comes after.
2. **Every number is a link.** Measured values show their n and a transaction or command; simulations say "simulation" in the same line.
3. **One instrument, one shape.** The round shield is the logo, the gauge and the loading state; the brand and the product are the same object.
4. **Honest limits are a feature.** What it can't do sits in plain view next to what it can.
5. **Proof over polish.** A live test-mode button beats any illustration.

## Accessibility & Inclusion

WCAG 2.2 AA: contrast on charcoal checked for every text/accent pair, full keyboard use, visible focus. `prefers-reduced-motion` replaces the rescue/race animations with static end states. Status is never colour alone: saved / shrunk / too fast / liquidated each carry an icon and a word.
