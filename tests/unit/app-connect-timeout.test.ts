// F-41: a wallet connect that never answers ends after CONNECT_TIMEOUT_MS (app/src/connect-timeout.ts), on mocked timers.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import {
  CONNECT_TIMEOUT_MESSAGE,
  CONNECT_TIMEOUT_MS,
  startConnectTimer,
  withConnectTimeout,
} from "../../app/src/connect-timeout.js";

test("the timer fires once at CONNECT_TIMEOUT_MS, and never after cancel", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    assert.equal(CONNECT_TIMEOUT_MS, 45_000);
    let fired = 0;
    startConnectTimer(() => fired++);
    mock.timers.tick(CONNECT_TIMEOUT_MS - 1);
    assert.equal(fired, 0);
    mock.timers.tick(1);
    assert.equal(fired, 1);
    mock.timers.tick(CONNECT_TIMEOUT_MS * 2);
    assert.equal(fired, 1);
    const cancel = startConnectTimer(() => fired++);
    cancel();
    mock.timers.tick(CONNECT_TIMEOUT_MS);
    assert.equal(fired, 1);
  } finally {
    mock.timers.reset();
  }
});

test("withConnectTimeout: a wallet that never answers rejects in plain words; an answer or a refusal passes through", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const hung = withConnectTimeout(new Promise<string[]>(() => {}));
    mock.timers.tick(CONNECT_TIMEOUT_MS);
    await assert.rejects(hung, { message: CONNECT_TIMEOUT_MESSAGE });
    assert.match(CONNECT_TIMEOUT_MESSAGE, /didn't answer.*unlock it, and try again/);

    assert.deepEqual(await withConnectTimeout(Promise.resolve(["0xabc"])), ["0xabc"]);
    const refusal = { code: 4001, message: "User rejected the request." };
    await assert.rejects(withConnectTimeout(Promise.reject(refusal as unknown as Error)), (e) => e === refusal);
  } finally {
    mock.timers.reset();
  }
});
