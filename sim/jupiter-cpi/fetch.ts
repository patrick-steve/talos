// Downloads, read-only from mainnet, the Jupiter Perps and Squads v4 programs plus the accounts prove.ts loads.
// Skips when data/ is already complete; pass --refresh to download again. SOLANA_RPC_URL overrides the public RPC.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { AnchorProvider, BorshAccountsCoder, Program, Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, type AccountInfo } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { PROGRAM_DATA_HEADER, programDataAddress } from "./lib.js";

const JUP = new PublicKey("PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu");
const SQDS = new PublicKey("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf");
const POOL = new PublicKey("5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const CUSTODIES = 6; // JLP pool custodies on Nov 25, 2026; a different count means the pool layout moved
const DATA = join(import.meta.dirname, "data");

const EXPECTED = [
  "jup_perps.so",
  "squads.so",
  "jup_idl_onchain.json",
  ...["perpetuals", "pool", "usdc_mint", "wsol_mint", "squads_program_config", "squads_treasury"].map(
    (n) => `${n}.json`,
  ),
  ...Array.from({ length: CUSTODIES }, (_, i) => `custody_${i}.json`),
];

if (!process.argv.includes("--refresh") && EXPECTED.every((f) => existsSync(join(DATA, f)))) {
  console.log(`fetch: all ${EXPECTED.length} files present in data/, skipping download (--refresh to redo)`);
  process.exit(0);
}

const conn = new Connection(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", "confirmed");
mkdirSync(DATA, { recursive: true });

async function get(pk: PublicKey, retries = 5): Promise<AccountInfo<Buffer>> {
  for (let i = 0; i < retries; i++) {
    try {
      const a = await conn.getAccountInfo(pk);
      if (a) return a;
    } catch (e) {
      console.log("retry", pk.toBase58(), (e as Error).message);
    }
    await sleep(1500 * (i + 1)); // linear backoff keeps us under public RPC rate limits
  }
  throw new Error(`missing account ${pk.toBase58()}`);
}

function save(name: string, pk: PublicKey, acc: AccountInfo<Buffer>) {
  const json = {
    pubkey: pk.toBase58(),
    lamports: acc.lamports,
    owner: acc.owner.toBase58(),
    executable: acc.executable,
    data: acc.data.toString("base64"),
  };
  writeFileSync(join(DATA, `${name}.json`), JSON.stringify(json));
  console.log("saved", name, pk.toBase58(), acc.data.length, "bytes");
}

async function program(name: string, pk: PublicKey) {
  const programData = new PublicKey(programDataAddress((await get(pk)).data));
  const d = await get(programData);
  writeFileSync(join(DATA, `${name}.so`), d.data.subarray(PROGRAM_DATA_HEADER));
  console.log("program", name, "last deployed slot", d.data.readBigUInt64LE(4).toString());
}

await program("jup_perps", JUP);
await program("squads", SQDS);

const provider = new AnchorProvider(conn, new Wallet(Keypair.generate()), {});
const idl = await Program.fetchIdl(JUP, provider);
if (!idl) throw new Error(`no on-chain IDL for ${JUP.toBase58()}`);
writeFileSync(join(DATA, "jup_idl_onchain.json"), JSON.stringify(idl));
console.log("on-chain IDL:", idl.instructions.length, "instructions");

const [perpetuals] = PublicKey.findProgramAddressSync([Buffer.from("perpetuals")], JUP);
save("perpetuals", perpetuals, await get(perpetuals));
const poolAcc = await get(POOL);
save("pool", POOL, poolAcc);
save("usdc_mint", USDC, await get(USDC));
save("wsol_mint", WSOL, await get(WSOL));

const coder = new BorshAccountsCoder(idl);
const custodies: PublicKey[] = coder.decode("Pool", poolAcc.data).custodies;
if (custodies.length !== CUSTODIES) throw new Error(`pool has ${custodies.length} custodies, expected ${CUSTODIES}`);
for (const [i, c] of custodies.entries()) {
  save(`custody_${i}`, c, await get(c));
  await sleep(300);
}

const [programConfig] = multisig.getProgramConfigPda({});
const pcAcc = await get(programConfig);
save("squads_program_config", programConfig, pcAcc);
const [pc] = multisig.accounts.ProgramConfig.fromAccountInfo(pcAcc);
save("squads_treasury", pc.treasury, await get(pc.treasury));
