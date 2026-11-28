// The 60-second path on /sandbox (F-42, F-46 adds the advisor step): each step needs the ones before it; the crash step follows only the moment
// its own press opened, and keeps it when another viewer's Reset clears the terminal's; /health names the reserve.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sandboxReserve } from "../../app/src/sandbox/state.js";
import { owns, progress, start } from "../../app/src/sandbox/walk.js";

const ready = { ...start, connected: true, advised: true, protected: true };

test("the walk starts at connect, then the advisor, then protect, then crash", () => {
  assert.equal(progress(start, false).active, "connect");
  assert.equal(progress({ ...start, connected: true }, false).active, "advise");
  assert.equal(progress({ ...start, connected: true, advised: true }, false).active, "protect");
  assert.equal(progress(ready, false).active, "crash");
});

test("a step without the ones before it does not count", () => {
  const p = progress({ connected: false, advised: true, protected: true, pressedAt: 1, opened: 5 }, true);
  assert.equal(p.active, "connect");
  assert.deepEqual(p.done, { connect: false, advise: false, protect: false, crash: false, dashboard: false });
});

test("no press, no moment of its own: someone else's rescue never completes the crash step", () => {
  assert.equal(owns(ready, { t0: 10_000 }), false);
  assert.equal(owns({ ...ready, pressedAt: 10_000 }, { t0: 5_000 }), false); // opened well before the press
});

test("the first moment after the press is the tour's, then only that one", () => {
  const pressed = { ...ready, pressedAt: 10_000 };
  assert.equal(owns(pressed, { t0: 10_500 }), true);
  assert.equal(owns(pressed, { t0: 9_000 }), true); // a back-dated rescue_sent within the slack
  const opened = { ...pressed, opened: 10_500 };
  assert.equal(owns(opened, { t0: 10_500 }), true);
  assert.equal(owns(opened, { t0: 70_000 }), false); // a later crash is not this one
  assert.equal(owns(opened, null), false);
});

test("the crash counts once its moment opened, the dashboard once it ended, and a cleared moment changes neither", () => {
  const opened = { ...ready, pressedAt: 10_000, opened: 10_500 };
  assert.equal(progress({ ...ready, pressedAt: 10_000 }, false).active, "crash");
  assert.equal(progress(opened, false).active, "dashboard");
  const p = progress(opened, true);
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
