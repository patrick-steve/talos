// Downloads the real programs and accounts the LiteSVM suites run against: Circle's TokenMessengerMinterV2 and
// MessageTransmitterV2 binaries, their state PDAs and the USDC mint. Read-only RPC calls, nothing is signed.
//   npm run fetch:fixtures          -> tests/fixtures/mainnet/
//   npm run fetch:fixtures:devnet   -> tests/fixtures/devnet/ (for the sandbox build's suites)
import { mkdirSync, writeFileSync } from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";

const DEVNET = process.argv.includes("--devnet");
const RPC = DEVNET
  ? "https://api.devnet.solana.com"
  : (process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com");
const conn = new Connection(RPC, "confirmed");
// https://developers.circle.com/cctp/solana-programs and https://developers.circle.com/stablecoins/usdc-contract-addresses
const TMM = new PublicKey("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
const MT = new PublicKey("CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC");
const USDC = new PublicKey(
  DEVNET ? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" : "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
);
/** CCTP domain of HyperEVM, and its USDC token address, left-padded to 32 bytes. */
const HYPEREVM_DOMAIN = "19";
const HYPEREVM_USDC = Buffer.concat([Buffer.alloc(12), Buffer.from("b88339CB7199b77E23DB6E890353E22632Ba630f", "hex")]);
/** Upgradeable-loader ProgramData header: 4-byte enum tag, 8-byte slot, 1+32-byte optional authority. */
const PROGRAMDATA_HEADER = 45;
const out = new URL(DEVNET ? "./fixtures/devnet/" : "./fixtures/mainnet/", import.meta.url);
mkdirSync(out, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(pk: PublicKey) {
  for (let i = 0; i < 5; i++) {
    try {
      return await conn.getAccountInfo(pk);
    } catch (e: unknown) {
      console.log("retry", pk.toBase58(), e instanceof Error ? e.message : String(e));
      await sleep(1500 * (i + 1));
    }
  }
  throw new Error("rpc failed for " + pk.toBase58());
}

/** ELF length from the section-header fields, so trailing zero padding in programdata is dropped. */
function elfLength(b: Buffer) {
  const shoff = Number(b.readBigUInt64LE(0x28));
  return shoff + b.readUInt16LE(0x3a) * b.readUInt16LE(0x3c);
}

async function program(name: string, pk: PublicKey) {
  const p = await get(pk);
  if (!p) throw new Error("missing program " + name);
  const programData = await get(new PublicKey(p.data.subarray(4, 36)));
  if (!programData) throw new Error("missing programdata for " + name);
  const elf = programData.data.subarray(PROGRAMDATA_HEADER);
  writeFileSync(new URL(`${name}.so`, out), elf.subarray(0, elfLength(elf)));
  console.log("program", name, "deployed at slot", programData.data.readBigUInt64LE(4).toString());
}

async function account(name: string, pk: PublicKey) {
  const a = await get(pk);
  if (!a) {
    console.log("account", name, pk.toBase58(), "does not exist (fine for unused PDAs)");
    return;
  }
  const json = {
    pubkey: pk.toBase58(),
    lamports: a.lamports,
    owner: a.owner.toBase58(),
    executable: a.executable,
    data: a.data.toString("base64"),
  };
  writeFileSync(new URL(`${name}.json`, out), JSON.stringify(json));
  console.log("account", name, pk.toBase58(), a.data.length, "bytes");
}

const pda = (seeds: Buffer[], p: PublicKey) => PublicKey.findProgramAddressSync(seeds, p)[0];
const seed = (s: string) => Buffer.from(s);

await program("token_messenger_minter_v2", TMM);
await program("message_transmitter_v2", MT);
await account("usdc_mint", USDC);
await account("message_transmitter", pda([seed("message_transmitter")], MT));
await account("token_messenger", pda([seed("token_messenger")], TMM));
await account("remote_token_messenger_19", pda([seed("remote_token_messenger"), seed(HYPEREVM_DOMAIN)], TMM));
await account("token_minter", pda([seed("token_minter")], TMM));
await account("local_token_usdc", pda([seed("local_token"), USDC.toBuffer()], TMM));
await account("tmm_sender_authority", pda([seed("sender_authority")], TMM));
await account("tmm_event_authority", pda([seed("__event_authority")], TMM));
// Sweep-back (HyperEVM -> Solana receive) accounts, mainnet only.
if (!DEVNET) {
  await account("token_pair_19_usdc", pda([seed("token_pair"), seed(HYPEREVM_DOMAIN), HYPEREVM_USDC], TMM));
  await account("custody_usdc", pda([seed("custody"), USDC.toBuffer()], TMM));
  await account("mt_authority_tmm", pda([seed("message_transmitter_authority"), TMM.toBuffer()], MT));
}
writeFileSync(new URL("fetched-at.txt", out), new Date().toISOString() + "\n");
