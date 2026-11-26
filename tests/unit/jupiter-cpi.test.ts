// Unit tests for the Jupiter Perps CPI proof helpers: ELF trimming, ProgramData lookup and the pass/fail verdict.
import { test } from "node:test";
import assert from "node:assert/strict";
import { elfLength, programDataAddress, verdict, type Case } from "../../sim/jupiter-cpi/lib.js";

/** A 64-byte ELF64 header with only the fields elfLength reads, plus zero padding. */
function elf(shoff: number, shentsize: number, shnum: number, size = 512): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x7f, 0x45, 0x4c, 0x46]);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(0x28, BigInt(shoff), true);
  view.setUint16(0x3a, shentsize, true);
  view.setUint16(0x3c, shnum, true);
  return bytes;
}

const clean = (label: string): Case => ({ label, ok: true, ownerMatches: true, logs: ["Program log: ok"] });

test("elfLength: end of the section header table", () => {
  assert.equal(elfLength(elf(200, 64, 3)), 392);
});

test("elfLength: ignores trailing zero padding", () => {
  assert.equal(elfLength(elf(200, 64, 3, 4096)), 392);
});

test("elfLength: rejects bad magic and an overrun", () => {
  const bad = elf(200, 64, 3);
  bad[0] = 0;
  assert.throws(() => elfLength(bad), /not an ELF/);
  assert.throws(() => elfLength(elf(500, 64, 3)), /past 512 bytes/);
});

test("programDataAddress: reads bytes 4..36 of a Program account", () => {
  const acc = new Uint8Array(36);
  acc[0] = 2;
  const addr = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  acc.set(addr, 4);
  assert.deepEqual(programDataAddress(acc), addr);
  acc[0] = 3; // ProgramData, not Program
  assert.throws(() => programDataAddress(acc), /expected 2/);
});

test("verdict: three clean cases pass", () => {
  const v = verdict([clean("a"), clean("b"), clean("c")]);
  assert.deepEqual(v, { pass: true, line: "3/3 OK", failures: [] });
});

test("verdict: a failed case fails the run and is named", () => {
  const v = verdict([clean("a"), { ...clean("b"), ok: false }, clean("c")]);
  assert.equal(v.pass, false);
  assert.equal(v.line, "2/3 OK");
  assert.match(v.failures[0], /^b:/);
});

test("verdict: a wrong PositionRequest owner fails", () => {
  assert.equal(verdict([clean("a"), { ...clean("b"), ownerMatches: false }]).pass, false);
});

test("verdict: a blocked-CPI log line fails", () => {
  for (const log of ["Error Code: CPINotAllowed", "Error Number: 6033", "custom program error: 0x1791"]) {
    const v = verdict([clean("a"), { ...clean("b"), logs: [log] }]);
    assert.equal(v.pass, false, log);
    assert.match(v.failures[0], /CPINotAllowed/, log);
  }
});

test("verdict: an empty run does not pass", () => {
  assert.equal(verdict([]).pass, false);
});
