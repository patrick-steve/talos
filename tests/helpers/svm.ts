// LiteSVM harness shared by every program suite: loads talos plus Circle's real CCTP V2 programs and state
// (fixtures from tests/fetch-fixtures.ts) and wraps sending transactions so a failure yields its custom error code.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import { ACCOUNT_SIZE, AccountLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  type Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { MT_V2, type Network, PROGRAM_ID, TMM_V2, USDC_MINT } from "./addresses.js";

export * from "./addresses.js";
export const FIXTURES: Record<Network, URL> = {
  mainnet: new URL("../fixtures/mainnet/", import.meta.url),
  devnet: new URL("../fixtures/devnet/", import.meta.url),
};
export const TALOS_SO = new URL("../../target/deploy/talos.so", import.meta.url);
/** The judge sandbox build (`npm run build:sandbox`), docs/sandbox.md. */
export const TALOS_SANDBOX_SO = new URL("../../target/deploy/talos_sandbox.so", import.meta.url);

/** Rent-exempt minimum for a 165-byte SPL token account. */
const TOKEN_ACCOUNT_LAMPORTS = 2_039_280;
/** Default tx compute budget, as in the prototype suites: room for a CCTP depositForBurn CPI. */
const DEFAULT_CU_LIMIT = 400_000;

export interface SendResult {
  ok: boolean;
  logs: string[];
  err: string;
  /** Custom program error number (Anchor error code) when the tx failed with one. */
  code?: number;
}

interface FixtureAccount {
  pubkey: string;
  lamports: number;
  owner: string;
  executable: boolean;
  data: string;
}

function readProgram(url: URL): Buffer {
  if (!existsSync(url))
    throw new Error(
      `missing ${url.pathname}: run npm run fetch:fixtures (or anchor build --arch v0, or npm run build:sandbox)`,
    );
  return readFileSync(url);
}

/**
 * Parses the custom error from LiteSVM's "InstructionErrorCustom { code: 101 }" (survives log truncation),
 * else from a "custom program error: 0x65" log line.
 */
function customCode(logs: string[], err: string): number | undefined {
  const m = /InstructionErrorCustom \{ code: (\d+) \}/.exec(err);
  if (m) return Number(m[1]);
  for (const l of logs) {
    const h = /custom program error: 0x([0-9a-f]+)/i.exec(l);
    if (h) return parseInt(h[1], 16);
  }
  return undefined;
}

export function createSvm({
  network = "mainnet",
  programSo = TALOS_SO,
}: { network?: Network; programSo?: URL | null } = {}) {
  const svm = new LiteSVM();
  const dir = FIXTURES[network];
  if (programSo) svm.addProgram(PROGRAM_ID, readProgram(programSo));
  svm.addProgram(TMM_V2, readProgram(new URL("token_messenger_minter_v2.so", dir)));
  svm.addProgram(MT_V2, readProgram(new URL("message_transmitter_v2.so", dir)));
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const a = JSON.parse(readFileSync(new URL(f, dir), "utf8")) as FixtureAccount;
    svm.setAccount(new PublicKey(a.pubkey), {
      lamports: a.lamports,
      data: Buffer.from(a.data, "base64"),
      owner: new PublicKey(a.owner),
      executable: a.executable,
      rentEpoch: 0,
    });
  }

  const now = () => svm.getClock().unixTimestamp;
  const setTime = (t: bigint) => {
    const c = svm.getClock();
    c.unixTimestamp = t;
    svm.setClock(c);
  };
  setTime(BigInt(Math.floor(Date.now() / 1000)));

  return {
    svm,
    network,
    now,
    setTime,
    advance: (secs: number) => setTime(now() + BigInt(secs)),
    fundSol: (pk: PublicKey, sol = 10) => svm.airdrop(pk, BigInt(sol * LAMPORTS_PER_SOL)),
    /** Writes an SPL token account directly: the USDC mint authority isn't ours. */
    setTokenAccount(addr: PublicKey, owner: PublicKey, amount: bigint, mint = USDC_MINT[network]) {
      const data = Buffer.alloc(ACCOUNT_SIZE);
      AccountLayout.encode(
        {
          mint,
          owner,
          amount,
          delegateOption: 0,
          delegate: PublicKey.default,
          state: 1,
          isNativeOption: 0,
          isNative: 0n,
          delegatedAmount: 0n,
          closeAuthorityOption: 0,
          closeAuthority: PublicKey.default,
        },
        data,
      );
      svm.setAccount(addr, {
        lamports: TOKEN_ACCOUNT_LAMPORTS,
        data,
        owner: TOKEN_PROGRAM_ID,
        executable: false,
        rentEpoch: 0,
      });
    },
    tokenBalance(addr: PublicKey): bigint {
      const a = svm.getAccount(addr);
      if (!a) throw new Error(`no token account at ${addr.toBase58()}`);
      return AccountLayout.decode(Buffer.from(a.data)).amount;
    },
    /**
     * Sends one tx (first signer pays). The blockhash is expired after, so identical txs can be resent.
     * cuLimit 0 leaves out the compute-budget ix, for txs (a CCTP receive) that only fit a legacy tx without it.
     */
    send(ixs: TransactionInstruction[], signers: Keypair[], cuLimit = DEFAULT_CU_LIMIT): SendResult {
      const budget = cuLimit ? [ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit })] : [];
      const tx = new Transaction().add(...budget, ...ixs);
      tx.recentBlockhash = svm.latestBlockhash();
      tx.feePayer = signers[0].publicKey;
      tx.sign(...signers);
      const res = svm.sendTransaction(tx);
      svm.expireBlockhash();
      if (res instanceof FailedTransactionMetadata) {
        const logs = res.meta().logs();
        const err = String(res.err());
        return { ok: false, logs, err, code: customCode(logs, err) };
      }
      return { ok: true, logs: res.logs(), err: "" };
    },
  };
}

export type Harness = ReturnType<typeof createSvm>;

/** Throws unless the tx failed with custom error `code`, showing the tail of the logs. */
export function expectErrorCode(r: SendResult, code: number): void {
  if (!r.ok && r.code === code) return;
  const got = r.ok ? "success" : `code ${r.code ?? "none"} (${r.err})`;
  throw new Error(`expected custom error ${code}, got ${got}\n${r.logs.slice(-8).join("\n")}`);
}
