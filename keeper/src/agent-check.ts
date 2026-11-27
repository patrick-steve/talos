// B-05: what can a perps agent key (API wallet) actually do? TESTNET ONLY, never mainnet.
// Needs a funded testnet account (HL_TESTNET_MAIN_PRIVATE_KEY in .env, with or without 0x; about 3 testnet USDC in
// perps or spot, spot is moved to perps first). Approves a fresh agent, tries every action that matters for Talos,
// prints Hyperliquid's own liquidation price after the open, the +1 USDC margin and the 25% trim, and a table.
//   npm run agent-check
import "dotenv/config";
import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { roundPx } from "./hl.js";

// Both guards run before any client exists, so a wrong setup never reaches the network.
const network = process.env.HL_NETWORK ?? "testnet";
if (network !== "testnet") {
  console.error(`agent-check runs on testnet only; HL_NETWORK=${network}`);
  process.exit(1);
}
const rawKey = process.env.HL_TESTNET_MAIN_PRIVATE_KEY?.trim();
const mainKey = rawKey && !rawKey.startsWith("0x") ? `0x${rawKey}` : rawKey;
if (!mainKey) {
  console.error("set HL_TESTNET_MAIN_PRIVATE_KEY in .env (a TESTNET key)");
  process.exit(1);
}

const MIN_WITHDRAWABLE = 2.5; // testnet USDC: ~1.1 margin for the $11 order at 10x, the +1 USDC margin, fees
const NOTIONAL = 11; // USD, just above the venue's $10 minimum order
const LEVERAGE = 10;
const transport = new HttpTransport({ isTestnet: true }); // hard-wired
const info = new InfoClient({ transport });
const main = privateKeyToAccount(mainKey as `0x${string}`);
const agent = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey()).address;
const mainEx = new ExchangeClient({ transport, wallet: main });
const agentEx = new ExchangeClient({ transport, wallet: agent });
const COIN = process.env.HL_TEST_COIN ?? "SOL";

/** Hyperliquid's own liquidation price for the main account's COIN position, or null without one. */
async function liqPx() {
  const st = await info.clearinghouseState({ user: main.address });
  const p = st.assetPositions.find((a) => a.position.coin === COIN)?.position;
  return p ? { liqPx: p.liquidationPx, margin: p.marginUsed, size: p.szi } : null;
}
const seen: string[] = [];
const show = async (when: string) => {
  const l = await liqPx();
  const line = `${when}: ${l ? `size ${l.size} ${COIN}, margin ${l.margin} USDC, liquidation ${l.liqPx}` : "no position"}`;
  seen.push(line);
  console.log(line);
};

const results: { action: string; expected: string; got: string; ms: number; note: string }[] = [];
async function attempt(action: string, expected: "allowed" | "refused", fn: () => Promise<unknown>) {
  const t0 = Date.now();
  const row = (got: string, note: string) => results.push({ action, expected, got, ms: Date.now() - t0, note });
  try {
    row("allowed", JSON.stringify(await fn()).slice(0, 90));
  } catch (e) {
    row("refused", (e instanceof Error ? e.message : String(e)).slice(0, 90));
  }
}

// The faucet pays into spot. A unified account margins perps from spot directly (the venue then refuses
// usdClassTransfer); a classic one needs the spot USDC moved to perps first (main key; an agent can't).
const state0 = await info.clearinghouseState({ user: main.address });
const spot = (await info.spotClearinghouseState({ user: main.address })).balances.find((b) => b.coin === "USDC");
const freeSpot = Number(spot?.total ?? 0) - Number(spot?.hold ?? 0);
let available = Number(state0.withdrawable);
if (available < MIN_WITHDRAWABLE && freeSpot > 0) {
  try {
    await mainEx.usdClassTransfer({ amount: String(freeSpot), toPerp: true });
    console.log(`moved ${freeSpot} USDC spot -> perps`);
  } catch (e) {
    if (!String(e).includes("unified account")) throw e;
    console.log("unified account: perps margin comes from spot directly");
  }
  available += freeSpot;
}
console.log(`main ${main.address}  account value ${state0.marginSummary.accountValue}  available ${available}`);
if (available < MIN_WITHDRAWABLE) throw new Error(`need ${MIN_WITHDRAWABLE} testnet USDC available`);

const meta = await info.meta();
const asset = meta.universe.findIndex((u) => u.name === COIN);
if (asset < 0) throw new Error(`unknown coin ${COIN}`);
const szDecimals = meta.universe[asset].szDecimals;
const mid = Number((await info.allMids())[COIN]);
const size = (NOTIONAL / mid).toFixed(szDecimals);

await attempt("main: approveAgent (fresh agent, named)", "allowed", () =>
  mainEx.approveAgent({ agentAddress: agent.address, agentName: "talos-check" }),
);
await attempt(`agent: updateLeverage ${COIN} isolated ${LEVERAGE}x`, "allowed", () =>
  agentEx.updateLeverage({ asset, isCross: false, leverage: LEVERAGE }),
);
await attempt(`agent: open ~$${NOTIONAL} ${COIN} long (IOC)`, "allowed", () =>
  agentEx.order({
    orders: [
      { a: asset, b: true, p: roundPx(mid * 1.02, szDecimals), s: size, r: false, t: { limit: { tif: "Ioc" } } },
    ],
    grouping: "na",
  }),
);
await show("after the open");
await attempt("agent: updateIsolatedMargin +1 USDC", "allowed", () =>
  agentEx.updateIsolatedMargin({ asset, isBuy: true, ntli: 1_000_000 }),
);
await show("after the agent adds 1 USDC");
// The keeper's shrink: a 25% reduce-only cut (keeper/src/hl.ts Agent.shrink). On an $11 position the cut is under the
// venue's $10 minimum order, so the venue may refuse it; the table says which.
const quarter = (Number(size) * 0.25).toFixed(szDecimals);
await attempt(`agent: trim 25% (${quarter} ${COIN}, reduce-only IOC)`, "allowed", () =>
  agentEx.order({
    orders: [
      { a: asset, b: false, p: roundPx(mid * 0.98, szDecimals), s: quarter, r: true, t: { limit: { tif: "Ioc" } } },
    ],
    grouping: "na",
  }),
);
await show("after the 25% trim");
await attempt("agent: withdraw3 1 USDC to a stranger", "refused", () =>
  agentEx.withdraw3({ destination: stranger, amount: "1" }),
);
await attempt("agent: usdSend 1 USDC to a stranger", "refused", () =>
  agentEx.usdSend({ destination: stranger, amount: "1" }),
);
const usdc = (await info.spotMeta()).tokens.find((t) => t.name === "USDC");
if (!usdc) throw new Error("no USDC in spotMeta");
await attempt("agent: agentSendAsset 1 USDC to a stranger", "refused", () =>
  agentEx.agentSendAsset({
    destination: stranger,
    sourceDex: "",
    destinationDex: "",
    token: `${usdc.name}:${usdc.tokenId}`,
    amount: "1",
  }),
);
// Open question 5: can an agent move funds into a vault? Set HL_TESTNET_VAULT to any testnet vault address.
const vault = process.env.HL_TESTNET_VAULT as `0x${string}` | undefined;
if (vault)
  await attempt("agent: vaultTransfer deposit 5 USDC into a vault", "refused", () =>
    agentEx.vaultTransfer({ vaultAddress: vault, isDeposit: true, usd: 5_000_000 }),
  );
else console.log("skipping vaultTransfer: set HL_TESTNET_VAULT to a testnet vault address to test it");
const left = (await liqPx())?.size ?? size;
await attempt(`agent: close the ${COIN} long (reduce-only IOC)`, "allowed", () =>
  agentEx.order({
    orders: [
      {
        a: asset,
        b: false,
        p: roundPx(mid * 0.98, szDecimals),
        s: String(Math.abs(Number(left))),
        r: true,
        t: { limit: { tif: "Ioc" } },
      },
    ],
    grouping: "na",
  }),
);
await show("after the close");

console.log(`\nmain ${main.address}, agent ${agent.address}, ${COIN} ${LEVERAGE}x isolated, ~$${NOTIONAL}`);
for (const l of seen) console.log(`  ${l}`);
console.log("\n| Action | Expected | Got | ms | Note |\n|---|---|---|---|---|");
for (const r of results) {
  const got = r.got === r.expected ? r.got : `**${r.got}**`;
  console.log(`| ${r.action} | ${r.expected} | ${got} | ${r.ms} | ${r.note.replace(/\|/g, "/")} |`);
}
const surprises = results.filter((r) => r.got !== r.expected);
console.log(
  surprises.length ? `\n${surprises.length} SURPRISE(S): update docs/keeper.md (agent-check)` : "\nAll as expected.",
);
