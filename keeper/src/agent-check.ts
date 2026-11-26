// B-05: what can a perps agent key (API wallet) actually do? TESTNET ONLY, never mainnet.
// Needs a funded testnet account (HL_TESTNET_MAIN_PRIVATE_KEY in .env, ~20 testnet USDC in perps). Approves a fresh
// agent, tries every action that matters for Talos and prints a table.
//   npm run agent-check
import "dotenv/config";
import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

// Both guards run before any client exists, so a wrong setup never reaches the network.
const network = process.env.HL_NETWORK ?? "testnet";
if (network !== "testnet") {
  console.error(`agent-check runs on testnet only; HL_NETWORK=${network}`);
  process.exit(1);
}
const mainKey = process.env.HL_TESTNET_MAIN_PRIVATE_KEY;
if (!mainKey) {
  console.error("set HL_TESTNET_MAIN_PRIVATE_KEY in .env (a TESTNET key)");
  process.exit(1);
}

const MIN_WITHDRAWABLE = 15; // testnet USDC: covers the ~$12 order, 1 USDC margin and the 5 USDC vault attempt
const NOTIONAL = 12; // USD, just above the venue's $10 minimum order
const transport = new HttpTransport({ isTestnet: true }); // hard-wired
const info = new InfoClient({ transport });
const main = privateKeyToAccount(mainKey as `0x${string}`);
const agent = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey()).address;
const mainEx = new ExchangeClient({ transport, wallet: main });
const agentEx = new ExchangeClient({ transport, wallet: agent });
const COIN = process.env.HL_TEST_COIN ?? "ETH";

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

const state0 = await info.clearinghouseState({ user: main.address });
console.log(
  `main ${main.address}  account value ${state0.marginSummary.accountValue}  withdrawable ${state0.withdrawable}`,
);
if (Number(state0.withdrawable) < MIN_WITHDRAWABLE)
  throw new Error(`need ${MIN_WITHDRAWABLE} testnet USDC withdrawable`);

const meta = await info.meta();
const asset = meta.universe.findIndex((u) => u.name === COIN);
if (asset < 0) throw new Error(`unknown coin ${COIN}`);
const szDecimals = meta.universe[asset].szDecimals;
const mid = Number((await info.allMids())[COIN]);
const roundPx = (p: number) => Number(p.toPrecision(5)).toFixed(Math.max(0, 6 - szDecimals - 1)); // as hl.ts shrink
const size = (NOTIONAL / mid).toFixed(szDecimals);

await attempt("main: approveAgent (fresh agent, named)", "allowed", () =>
  mainEx.approveAgent({ agentAddress: agent.address, agentName: "talos-check" }),
);
await attempt(`agent: updateLeverage ${COIN} isolated 5x`, "allowed", () =>
  agentEx.updateLeverage({ asset, isCross: false, leverage: 5 }),
);
await attempt(`agent: open ~$${NOTIONAL} ${COIN} long (IOC)`, "allowed", () =>
  agentEx.order({
    orders: [{ a: asset, b: true, p: roundPx(mid * 1.02), s: size, r: false, t: { limit: { tif: "Ioc" } } }],
    grouping: "na",
  }),
);
await attempt("agent: updateIsolatedMargin +1 USDC", "allowed", () =>
  agentEx.updateIsolatedMargin({ asset, isBuy: true, ntli: 1_000_000 }),
);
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
await attempt(`agent: close the ${COIN} long (reduce-only IOC)`, "allowed", () =>
  agentEx.order({
    orders: [{ a: asset, b: false, p: roundPx(mid * 0.98), s: size, r: true, t: { limit: { tif: "Ioc" } } }],
    grouping: "na",
  }),
);

console.log("\n| Action | Expected | Got | ms | Note |\n|---|---|---|---|---|");
for (const r of results) {
  const got = r.got === r.expected ? r.got : `**${r.got}**`;
  console.log(`| ${r.action} | ${r.expected} | ${got} | ${r.ms} | ${r.note.replace(/\|/g, "/")} |`);
}
const surprises = results.filter((r) => r.got !== r.expected);
console.log(
  surprises.length ? `\n${surprises.length} SURPRISE(S): update docs/keeper.md (agent-check)` : "\nAll as expected.",
);
