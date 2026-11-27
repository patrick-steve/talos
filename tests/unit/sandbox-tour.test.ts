// The 60-second path on /sandbox (F-42): each step needs the ones before it, a crash counts only once its moment
// opens, and the dashboard step is done once that moment ends.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sandboxReserve } from "../../app/src/sandbox/state.js";
import { progress, start } from "../../app/src/sandbox/walk.js";

const moment = { t0: 1 };

test("the walk starts at connect", () => {
  assert.equal(progress(start, null, false).active, "connect");
});

test("connect, then protect, then crash", () => {
  assert.equal(progress({ ...start, connected: true }, null, false).active, "protect");
  assert.equal(progress({ ...start, connected: true, protected: true }, null, false).active, "crash");
});

test("a step without the ones before it does not count", () => {
  const p = progress({ connected: false, protected: true, crashed: true }, moment, true);
  assert.equal(p.active, "connect");
  assert.deepEqual(p.done, { connect: false, protect: false, crash: false, dashboard: false });
});

test("a moment from someone else's crash does not count until the tour's own crash went out", () => {
  assert.equal(progress({ connected: true, protected: true, crashed: false }, moment, true).active, "crash");
});

test("the crash counts once its moment opens; the dashboard once it ends", () => {
  const t = { connected: true, protected: true, crashed: true };
  assert.equal(progress(t, null, false).active, "crash");
  assert.equal(progress(t, moment, false).active, "dashboard");
  const p = progress(t, moment, true);
  assert.equal(p.active, null);
  assert.ok(Object.values(p.done).every(Boolean));
});

test("the terminal streams only the sandbox reserve, which /health names", () => {
  const health = {
    positions: [
      { reserve: "Real111", sandbox: false },
      { reserve: "Sand111", sandbox: true },
    ],
  };
  assert.equal(sandboxReserve(health), "Sand111");
  assert.equal(sandboxReserve({ positions: [{ reserve: "Real111", sandbox: false }] }), null);
  assert.equal(sandboxReserve(null), null);
  assert.equal(sandboxReserve({ positions: "nope" }), null);
});
