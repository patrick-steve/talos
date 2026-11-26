// The address check's fetch layer with a stubbed fetch: one retry on 429/5xx, Binance's 400 as no pair, a price
// that won't load as couldn't check, and an aborted run that reports nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runCheck } from "../../app/src/check/api.js";
import type { Action } from "../../app/src/check/state.js";
import type { Fill } from "../../sdk/src/replay.js";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/check/${name}`, import.meta.url), "utf8"));
const USER = "0xf4349a87d8c71a517ecadbefbbc4b0db70fc6108";
const ARB = (fixture("user-fills.json") as Fill[]).filter((f) => f.coin === "ARB"); // one liquidation
const META = fixture("meta.json");

/** Runs the check against `klines` (status codes answered in turn, then 200 with no rows); returns the actions. */
async function check(klines: number[], signal = new AbortController().signal) {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    if (init?.body) return Response.json(JSON.parse(init.body as string).type === "meta" ? META : ARB);
    const status = klines[calls++] ?? 200;
    return status === 200 ? Response.json([]) : new Response("", { status });
  }) as typeof fetch;
  const actions: Action[] = [];
  try {
    await runCheck(USER, signal, (a) => actions.push(a));
  } finally {
    globalThis.fetch = real;
  }
  const done = actions.find((a) => a.type === "done");
  const r = done?.type === "done" ? done.results[0] : undefined;
  return { actions, calls, why: r && "why" in r ? r.why : undefined };
}

test("a 429 is retried once, then the price loads", async () => {
  const { calls, why, actions } = await check([429]);
  assert.equal(calls, 2);
  assert.equal(why, "gap", "loaded, but the stub has no rows");
  assert.deepEqual(
    actions.map((a) => a.type),
    ["found", "replaying", "done"],
  );
});

test("Binance's 400 means no pair; two 5xx in a row mean the price couldn't load", async () => {
  assert.deepEqual(await check([400]).then((r) => [r.calls, r.why]), [1, "noPair"]);
  assert.deepEqual(await check([500, 502]).then((r) => [r.calls, r.why]), [2, "fetch"]);
});

test("an aborted run dispatches nothing", async () => {
  const c = new AbortController();
  c.abort();
  assert.deepEqual((await check([], c.signal)).actions, []);
});
