// Proves in LiteSVM, against the real mainnet Jupiter Perps program, that a program-owned PDA (a Squads v4 vault,
// which signs via invoke_signed as a Talos vault would) can open and fund a position request through a CPI.
// Three cases: direct-wallet control, vault opens a position via CPI, vault adds collateral only via CPI.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import anchor, { type Idl } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT as WSOL,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
} from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import { JLP_POOL, JUP_PERPS_ID, SQUADS_V4_ID, type Case, elfLength, verdict } from "./lib.js";

// anchor 0.29 is CommonJS and Node cannot see its BN re-export as a named ESM export.
const { AnchorProvider, BN, BorshAccountsCoder, Program, Wallet } = anchor;
type BN = InstanceType<typeof BN>;

const JUP = new PublicKey(JUP_PERPS_ID);
const SQDS = new PublicKey(SQUADS_V4_ID);
const POOL = new PublicKey(JLP_POOL);
const SOL_CUSTODY = new PublicKey("7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz");
const SIDE_LONG = 1; // Jupiter Perps Side enum byte used in position seeds
const LOOSE_SLIPPAGE = new BN("1000000000000"); // max acceptable price $1,000,000 (6 decimals)
const MAX_COMPUTE_UNITS = 1_400_000; // per-transaction cap, https://solana.com/docs/core/fees#compute-unit-limit
const DATA = join(import.meta.dirname, "data");

const svm = new LiteSVM();
for (const [id, file] of [
  [JUP, "jup_perps.so"],
  [SQDS, "squads.so"],
] as const) {
  const bytes = readFileSync(join(DATA, file));
  svm.addProgram(id, bytes.subarray(0, elfLength(bytes)));
}
for (const f of readdirSync(DATA).filter((f) => f.endsWith(".json") && f !== "jup_idl_onchain.json")) {
  const a = JSON.parse(readFileSync(join(DATA, f), "utf8"));
  svm.setAccount(new PublicKey(a.pubkey), {
    lamports: Math.max(a.lamports, LAMPORTS_PER_SOL), // fund fee/rent payers among the fetched accounts
    data: Buffer.from(a.data, "base64"),
    owner: new PublicKey(a.owner),
    executable: a.executable,
    rentEpoch: 0,
  });
}
const clock = svm.getClock();
clock.unixTimestamp = BigInt(Math.floor(Date.now() / 1000)); // fetched oracle prices must not look stale
svm.setClock(clock);

const idl = JSON.parse(readFileSync(join(DATA, "jup_idl_onchain.json"), "utf8")) as Idl;
const offline = new AnchorProvider(new Connection("http://127.0.0.1:1"), new Wallet(Keypair.generate()), {});
const jup = new Program(idl, JUP, offline);
const coder = new BorshAccountsCoder(idl);
const [perpetuals] = PublicKey.findProgramAddressSync([Buffer.from("perpetuals")], JUP);
const [eventAuthority] = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], JUP);

/** Sends one tx; quiet on success, prints the error and logs on failure. */
function send(ixs: TransactionInstruction[], signers: Keypair[], label: string): Case {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_COMPUTE_UNITS }), ...ixs);
  tx.recentBlockhash = svm.latestBlockhash();
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);
  const res = svm.sendTransaction(tx);
  svm.expireBlockhash();
  const failed = res instanceof FailedTransactionMetadata;
  const logs = failed ? res.meta().logs() : res.logs();
  if (failed) console.log(`\n${label}: FAILED\nerror: ${res.err().toString()}\n${logs.join("\n")}`);
  return { label, ok: !failed, logs };
}

function positionOf(owner: PublicKey): PublicKey {
  const seeds = [owner, POOL, SOL_CUSTODY, SOL_CUSTODY].map((k) => k.toBuffer());
  return PublicKey.findProgramAddressSync([Buffer.from("position"), ...seeds, Buffer.from([SIDE_LONG])], JUP)[0];
}

function requestOf(owner: PublicKey, counter: BN): PublicKey {
  const seeds = [Buffer.from("position_request"), positionOf(owner).toBuffer(), counter.toArrayLike(Buffer, "le", 8)];
  return PublicKey.findProgramAddressSync([...seeds, Buffer.from([SIDE_LONG])], JUP)[0];
}

/** createIncreasePositionMarketRequest for a long SOL position, collateral in SOL. */
function increaseIx(owner: PublicKey, fundingAccount: PublicKey, counter: BN, sizeUsd: number, lamports: number) {
  const positionRequest = requestOf(owner, counter);
  return jup.methods
    .createIncreasePositionMarketRequest({
      sizeUsdDelta: new BN(sizeUsd),
      collateralTokenDelta: new BN(lamports),
      side: { long: {} },
      priceSlippage: LOOSE_SLIPPAGE,
      jupiterMinimumOut: null,
      counter,
    })
    .accounts({
      owner,
      fundingAccount,
      perpetuals,
      pool: POOL,
      position: positionOf(owner),
      positionRequest,
      positionRequestAta: getAssociatedTokenAddressSync(WSOL, positionRequest, true),
      custody: SOL_CUSTODY,
      collateralCustody: SOL_CUSTODY,
      inputMint: WSOL,
      referral: JUP, // Anchor encodes an absent optional account as the program id (what null becomes)
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
      eventAuthority,
      program: JUP,
    })
    .instruction();
}

function wrapSol(payer: PublicKey, owner: PublicKey, lamports: number) {
  const ata = getAssociatedTokenAddressSync(WSOL, owner, true);
  const ixs = [
    createAssociatedTokenAccountIdempotentInstruction(payer, ata, owner, WSOL),
    SystemProgram.transfer({ fromPubkey: payer, toPubkey: ata, lamports }),
    createSyncNativeInstruction(ata),
  ];
  return { ata, ixs };
}

/** Re-wraps an instruction from the Squads SDK, whose keys may come from another web3.js copy, into ours. */
function toLocal(ix: TransactionInstruction): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId.toBase58()),
    data: Buffer.from(ix.data),
    keys: ix.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey.toBase58()) })),
  });
}

// The Squads SDK reads the stored vault transaction through a Connection; serve it from LiteSVM instead.
const svmConnection = {
  getAccountInfo: async (pk: PublicKey) => {
    const a = svm.getAccount(pk);
    return a && { ...a, data: Buffer.from(a.data), rentEpoch: 0 };
  },
  getAddressLookupTable: async () => ({ value: null }),
} as unknown as Connection; // only the two methods vaultTransactionExecute calls

// 1. Control: a normal wallet calls Jupiter directly.
const user = Keypair.generate();
svm.airdrop(user.publicKey, BigInt(10 * LAMPORTS_PER_SOL));
const u = wrapSol(user.publicKey, user.publicKey, 0.1 * LAMPORTS_PER_SOL);
send(u.ixs, [user], "setup: user wSOL");
const control = send(
  [await increaseIx(user.publicKey, u.ata, new BN(1111), 20_000_000, 50_000_000)], // $20 size, 0.05 SOL
  [user],
  "control: wallet -> Jupiter (direct)",
);

// 2-3. A Squads vault PDA calls Jupiter via CPI (Squads executes stored instructions with invoke_signed).
const creator = Keypair.generate();
const createKey = Keypair.generate();
svm.airdrop(creator.publicKey, BigInt(10 * LAMPORTS_PER_SOL));
const [multisigPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
const [vaultPda] = multisig.getVaultPda({ multisigPda, index: 0 });
const [programConfig] = multisig.getProgramConfigPda({});
const pcAcc = svm.getAccount(programConfig);
if (!pcAcc) throw new Error("Squads program config not loaded: run fetch.ts");
const [pc] = multisig.accounts.ProgramConfig.fromAccountInfo({ ...pcAcc, data: Buffer.from(pcAcc.data), rentEpoch: 0 });

send(
  [
    multisig.instructions.multisigCreateV2({
      treasury: pc.treasury,
      createKey: createKey.publicKey,
      creator: creator.publicKey,
      multisigPda,
      configAuthority: null,
      threshold: 1,
      timeLock: 0,
      rentCollector: null,
      members: [{ key: creator.publicKey, permissions: multisig.types.Permissions.all() }],
    }),
  ],
  [creator, createKey],
  "setup: create Squads multisig",
);
svm.airdrop(vaultPda, BigInt(LAMPORTS_PER_SOL)); // the vault pays rent for the request accounts
const v = wrapSol(creator.publicKey, vaultPda, 0.1 * LAMPORTS_PER_SOL);
send(v.ixs, [creator], "setup: vault wSOL");

/** Stores ix as Squads vault transaction #transactionIndex, approves it, and executes it: Jupiter runs as a CPI. */
async function viaVault(ix: TransactionInstruction, transactionIndex: bigint, label: string): Promise<Case> {
  const message = new TransactionMessage({
    payerKey: vaultPda,
    recentBlockhash: svm.latestBlockhash(),
    instructions: [ix],
  });
  const base = { multisigPda, transactionIndex, creator: creator.publicKey };
  send(
    [
      multisig.instructions.vaultTransactionCreate({
        ...base,
        vaultIndex: 0,
        ephemeralSigners: 0,
        transactionMessage: message,
      }),
    ],
    [creator],
    `setup: vault transaction ${transactionIndex}`,
  );
  send(
    [
      multisig.instructions.proposalCreate(base),
      multisig.instructions.proposalApprove({ ...base, member: creator.publicKey }),
    ],
    [creator],
    `setup: proposal ${transactionIndex}`,
  );
  const { instruction } = await multisig.instructions.vaultTransactionExecute({
    connection: svmConnection,
    multisigPda,
    transactionIndex,
    member: creator.publicKey,
  });
  const result = send([toLocal(instruction)], [creator], label);
  return { ...result, viaCpi: result.logs.some((l) => l.startsWith(`Program ${JUP_PERPS_ID} invoke [2]`)) };
}

/** Whether the PositionRequest Jupiter created records the vault PDA as its owner. */
function ownerIsVault(counter: BN): boolean {
  const acc = svm.getAccount(requestOf(vaultPda, counter));
  return !!acc && (coder.decode("PositionRequest", Buffer.from(acc.data)).owner as PublicKey).equals(vaultPda);
}

const open = await viaVault(
  await increaseIx(vaultPda, v.ata, new BN(2222), 20_000_000, 50_000_000),
  1n,
  "vault PDA opens position via CPI",
);
open.ownerMatches = ownerIsVault(new BN(2222));
const deposit = await viaVault(
  await increaseIx(vaultPda, v.ata, new BN(3333), 0, 20_000_000), // collateral only: 0.02 SOL, no size change
  2n,
  "vault PDA adds collateral via CPI",
);
deposit.ownerMatches = ownerIsVault(new BN(3333));

const cases = [control, open, deposit];
for (const c of cases)
  console.log(
    `${c.ok ? "OK    " : "FAILED"} ${c.label}${c.viaCpi ? " (Jupiter at invoke [2])" : ""}${c.ownerMatches ? " (owner = vault PDA)" : ""}`,
  );
const result = verdict(cases);
console.log("CPINotAllowed seen:", result.cpiBlocked);
for (const f of result.failures) console.log("failure:", f);
console.log(result.line);
process.exit(result.pass ? 0 : 1);
