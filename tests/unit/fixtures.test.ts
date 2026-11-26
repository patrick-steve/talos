// Checks the committed fixture JSON is complete and well formed. Plain node:fs, so it runs on any OS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { USDC_MINT } from "../helpers/addresses.js";

const COMMON = [
  "local_token_usdc",
  "message_transmitter",
  "remote_token_messenger_19",
  "token_messenger",
  "token_minter",
  "usdc_mint",
];
const NETWORKS = {
  mainnet: { names: [...COMMON, "custody_usdc", "token_pair_19_usdc"], usdc: USDC_MINT.mainnet.toBase58() },
  devnet: { names: COMMON, usdc: USDC_MINT.devnet.toBase58() },
};

for (const [net, { names, usdc }] of Object.entries(NETWORKS)) {
  const dir = new URL(`../fixtures/${net}/`, import.meta.url);

  test(`${net} fixtures: exactly the expected accounts`, () => {
    const found = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -5));
    assert.deepEqual(found.sort(), [...names].sort());
  });

  test(`${net} fixtures: every account is well formed`, () => {
    for (const name of names) {
      const a = JSON.parse(readFileSync(new URL(`${name}.json`, dir), "utf8"));
      assert.equal(new PublicKey(a.pubkey).toBytes().length, 32, name);
      assert.equal(new PublicKey(a.owner).toBytes().length, 32, name);
      assert.ok(Number.isSafeInteger(a.lamports) && a.lamports > 0, `${name} lamports`);
      assert.equal(a.executable, false, name);
      assert.equal(Buffer.from(a.data, "base64").toString("base64"), a.data, `${name} data is canonical base64`);
    }
    const mint = JSON.parse(readFileSync(new URL("usdc_mint.json", dir), "utf8"));
    assert.equal(mint.pubkey, usdc);
  });

  test(`${net} fixtures: fetched-at.txt is a date`, () => {
    const t = Date.parse(readFileSync(new URL("fetched-at.txt", dir), "utf8").trim());
    assert.ok(Number.isFinite(t));
  });
}
