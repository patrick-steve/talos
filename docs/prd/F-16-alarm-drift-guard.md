# F-16: Alarm-drift guard

**Task:** B-06 follow-up (found by the F-14 review) · **Depends on:** F-14 · **PR:** [#17](https://github.com/patrick-steve/talos/pull/17)

## What it is

The keeper may nudge a reserve's alarm price because the position's liquidation price moves. Today each nudge is
bounded (`keeper_alarm_move_bps`, at least 30 s apart), but nudges chain. This feature bounds the keeper's **total**
move per hour: the program remembers the alarm at the start of the keeper's current one-hour window (the anchor) and
refuses any keeper update that lands more than `keeper_alarm_move_bps` away from it. The owner stays unrestricted,
and every owner alarm write re-anchors.

## Why the system needs it

A stolen keeper key can today walk the alarm to the market in minutes (about 3 steps, 1.5 min, from an alarm 30%
away at a 10% step) and fire a rescue early. The money still only reaches the owner's own HyperCore address, but an
early rescue spends the reserve before the trader needs it. With this guard the alarm actually holds back a stolen
key: it can move the alarm by at most one bound per window (two across a window edge), which gives the owner time to notice and pause. Users:
trader (their alarm means something), judge (the security model's keeper-stolen case gets a real bound).

## Scope

**In:**

- `Reserve` gains `alarm_anchor_e8: u64` and `alarm_window_start: i64`, appended after `total_rescued` (existing
  offsets unchanged). Size 248 -> 264 bytes. Not deployed, so no migration.
- `update_alarm` (keeper path): if `now - alarm_window_start >= ALARM_WINDOW_SECS`, re-anchor
  (`alarm_anchor_e8 = current alarm`, `alarm_window_start = now`); then require
  `|new - anchor| * 10_000 <= anchor * keeper_alarm_move_bps` (u128, no overflow), else `AlarmMoveTooLarge`.
- Owner re-anchors (`anchor = new alarm`, `window_start = now`) in `init_reserve`, the owner path of `update_alarm`
  and `update_params` when it changes the alarm (an unrelated params write must not hand a stolen keeper a fresh band).
- New constant `ALARM_WINDOW_SECS: i64 = 3_600` in `constants.rs` (not `RESCUE_WINDOW_SECS`: different guard, same
  value today, and tying them would couple two unrelated limits).
- SDK `ReserveAccount` + `decodeReserve` gain `alarmAnchorE8`, `alarmWindowStart`. `getReserve` uses
  `decodeReserve` (no hard-coded offsets), so it needs no change.
- Docs: `docs/program.md` (layout rows, sizes, `update_alarm` guard row, the rescue note on alarm moves),
  `docs/security-model.md` (trigger model item 2, keeper-stolen section, Limits). Marketing: one row.

**Out (and where it goes instead):**

- F-15's fee-drain guard (parallel PR). On rebase keep both features' changes in `lib.rs`, `state.rs` and tests.
- A keeper that proposes alarm moves itself: the keeper never calls `update_alarm` today; no keeper change.
- A sliding (rather than fixed) window: not needed for the bound we document (see Risks).

## Design

**Per-step rule removed, interval kept.** The per-step bps check (`|new - old| <= old * bps`) becomes redundant: the
first keeper step of a window is measured from the anchor, which equals the current alarm, so it is the same check;
every later step must land within `anchor ± bound` anyway, so the step check could only refuse moves that stay inside
the band, which never widens how far the alarm can reach. The 30 s interval (`KEEPER_ALARM_UPDATE_INTERVAL_SECS`)
stays: it still rate-limits keeper writes and costs one comparison.

**No new error variant.** The drift check replaces the step check and keeps its error, `AlarmMoveTooLarge` (6017,
"too large or too frequent", still accurate). This keeps the error ABI unchanged and avoids an ordering conflict
with F-15, which may append a variant.

**Layout** (offsets after the 8-byte discriminator, `docs/program.md` table continues):

| Offset | Field                | Type  | Note                                                        |
| -----: | -------------------- | ----- | ----------------------------------------------------------- |
|    248 | `alarm_anchor_e8`    | `u64` | alarm at the start of the keeper's window; owner writes set |
|    256 | `alarm_window_start` | `i64` | start of that window; owner writes and expiry reset it      |

`8 + Reserve::INIT_SPACE = 264` (asserted in `state.rs` `layout_sizes`).

**Precise bound.** Within one window the keeper keeps the alarm within `anchor × (1 ± b)`, `b = keeper_alarm_move_bps
/ 10_000` (owner-chosen, ≤ 20%, SDK default 10%). Windows are fixed and restart at the first keeper update after
expiry, so any 60-minute span touches at most two windows: worst case `(1 + b)² − 1` within an hour (21% at the 10%
default, 44% at the 20% maximum), then a further factor of `(1 ± b)` per hour. Before: unbounded within minutes.

Files touched: `programs/talos/src/{lib.rs,state.rs,constants.rs}`, `sdk/src/program.ts`,
`tests/program/owner.test.ts`, `tests/unit/program-sdk.test.ts`, `tests/unit/keeper-rescue.test.ts` (fixture
literal), `docs/program.md`, `docs/security-model.md`, this PRD.

## Done when

- [ ] `state.rs` `layout_sizes`: `8 + Reserve::INIT_SPACE == 264`; `tests/program/owner.test.ts` init test sees a
      264-byte account with `alarmAnchorE8 == alarm` and `alarmWindowStart == now`.
- [ ] `tests/program/owner.test.ts`: chained keeper steps, each within the old step size and 30 s apart, are refused
      with `AlarmMoveTooLarge` once they would leave `anchor ± bound`; a step landing exactly on the bound passes.
- [ ] `tests/program/owner.test.ts`: after `ALARM_WINDOW_SECS` the next keeper update re-anchors to the current alarm
      and the new bound applies from there (a move refused before expiry passes after, one past the new bound fails).
- [ ] `tests/program/owner.test.ts`: owner `update_alarm` and `update_params` are unrestricted (any valid alarm, no
      interval) and re-anchor: a keeper move within the bound of the owner's new alarm passes right after.
- [ ] `tests/program/owner.test.ts`: the existing "update_alarm" test still covers the 30 s interval, stranger,
      zero alarm and upward bound; its "exactly 10% of 66.5" second step is changed to stay within the anchor band
      (that chain is exactly what this feature forbids).
- [ ] `tests/unit/program-sdk.test.ts`: `decodeReserve` round-trips `alarmAnchorE8` and `alarmWindowStart`.
- [ ] All other existing unit and program tests pass unchanged (apart from fixture literals gaining the two fields).
- [ ] `docs/program.md` and `docs/security-model.md` state the bound above; marketing row added with the PR number.

## Checks that gate the PR

`npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run test:program` (after `anchor build --arch v0` /
`npm run build:sandbox`), `npm run lint:rust` (including `cargo test` for `layout_sizes`). No feature-specific
verifier: nothing here touches CCTP or Pyth bytes.

## Risks and open questions

- **Parallel F-15:** both edit `lib.rs`, `state.rs` and the program tests. If F-15 also appends `Reserve` fields,
  the rebase must re-derive offsets and the size (fields stay in merge order; update `docs/program.md` and
  `layout_sizes`). No error-ordering conflict, since F-16 adds no variant.
- **Window edge burst:** a fixed window lets a patient attacker do two bounds within ~30 s across an edge. Documented
  as the worst case; a sliding window would need history and isn't worth it for the stated bound.
- **Owner lowering `keeper_alarm_move_bps` mid-window** tightens the bound immediately (checked at call time); that is
  the safe direction, and raising it is an owner action anyway.
- **A legitimate keeper can lag a fast-moving liquidation price** by more than one bound per hour. The owner (or the
  SDK `protect` flow) can always set the alarm directly; noted in the security model.

## Plan

No prototype code to port: `margin-reserve` has only the per-step rule (it has no anchor or window), so this is a new
change on top of the F-01 port. Line counts are rough net changes.

**Steps (in order):**

1. **Rust state + constant** (~12 lines)
   - `programs/talos/src/constants.rs`: add `ALARM_WINDOW_SECS: i64 = 3_600`, with a one-line why comment.
   - `programs/talos/src/state.rs`: append `alarm_anchor_e8: u64` and `alarm_window_start: i64` to `Reserve` (after
     `total_rescued`), with doc comments. Change the size comment to `8 + 256 = 264`. Add
     `impl Reserve { pub fn reanchor(&mut self, now: i64) }`, which sets anchor = `params.alarm_price_e8` and
     window_start = `now`. `layout_sizes` asserts 264.
2. **Rust instructions** (`programs/talos/src/lib.rs`, ~10 lines changed)
   - `init_reserve`: `r.reanchor(now)`, using the same `now` as `last_alarm_update_ts`.
   - `update_params`: `r.reanchor(now)` after `r.params = params`.
   - `update_alarm`: the keeper branch keeps the 30 s interval check. Then, if `now - r.alarm_window_start >=
ALARM_WINDOW_SECS`, call `r.reanchor(now)`, which anchors to the current alarm because the new one is not written
     yet. Replace the step check with the anchor check: `anchor.abs_diff(new) * 10_000 <= anchor * bps` (u128),
     error `AlarmMoveTooLarge`. The owner branch calls `r.reanchor(now)` after writing the new alarm. Update the
     doc comment on `update_alarm` to say "within `keeper_alarm_move_bps` of the window's anchor, per hour".
3. **SDK** (`sdk/src/program.ts`, ~4 lines): add `alarmAnchorE8: bigint` and `alarmWindowStart: bigint` to
   `ReserveAccount`; `decodeReserve` reads `r.u64()` and `r.i64()` after `totalRescued`. `getReserve` and
   `scripts/src/reserve.ts` need no change.
4. **Unit tests** (~8 lines)
   - `tests/unit/program-sdk.test.ts`: append `u64(7n), u64(8n)` to the body. The length assert changes from 240 to
     256, and the expected value gains `alarmAnchorE8: 7n, alarmWindowStart: 8n`.
   - `tests/unit/keeper-rescue.test.ts`: the `ReserveAccount` fixture literal gains `alarmAnchorE8: 0n,
alarmWindowStart: 0n` (typecheck).
5. **Build**: `anchor build --arch v0`, then `npm run build:sandbox`. This regenerates the IDL and types.
6. **Program tests** (`tests/program/owner.test.ts`, ~45 lines). Params: alarm 70, `keeper_alarm_move_bps` 1000,
   so the first band is [63, 77].
   - Init test: `acc.data.length === 264`; `alarmAnchorE8 === E8(70)`; `alarmWindowStart === s.h.now()`.
   - Existing "update_alarm" test: the second keeper step goes from 59.85 to 63 (exactly 10% of the anchor 70), and
     the owner-event assert's `old` changes from 59.85 to 63. Everything else stays: within 30 s refused, 62.9 over
     10% refused, the 5 s interval, stranger, zero alarm, owner 50/120, 132.1 upward refused.
   - New test "update_alarm: keeper drift is bounded per hour from the anchor":
     a. chained steps: +30 s keeper 66.5 ok; +30 s keeper 63 ok (exactly on the bound); +30 s keeper 62.99 refused
     `AlarmMoveTooLarge` (only 0.02% from 63, so the old per-step rule would have passed it); +30 s keeper 77
     ok (the upper edge, a 22% step, still inside the band); state: anchor 70, window start unchanged.
     b. window expiry: +30 s keeper 84 refused (outside [63, 77]). Advance to window start + `ALARM_WINDOW_SECS`;
     keeper 84 now ok (inside the new band [69.3, 84.7] around the re-anchor 77). Assert anchor = E8(77) and
     window start = now. Then +30 s keeper 84.7 ok (exactly the new upper bound), and +30 s keeper 69.29 refused
     (past 77 − 7.7).
   - New test "update_alarm: owner writes are unrestricted and re-anchor":
     c. owner alarm 100 right after a keeper move (no interval, 43% away); anchor = E8(100), window start = now; +30 s
     keeper 110 ok, +30 s keeper 110.01 refused; owner `update_params` with alarm 50 gives anchor E8(50); +30 s
     keeper 45 ok, +30 s keeper 44.99 refused.
7. **Docs** (~25 lines)
   - `docs/program.md`: the size goes from 248 to 264 bytes. Add layout rows 248 `alarm_anchor_e8` and 256
     `alarm_window_start`. The `update_alarm` guard row becomes "keeper move > `keeper_alarm_move_bps` from the
     window's anchor (1 h, re-anchored on expiry and on every owner alarm write) or < 30 s apart `AlarmMoveTooLarge`".
     The rescue note at lines 123-124 is updated to match.
   - `docs/security-model.md`: in trigger-model item 2, replace "per update" with "per hour from the anchor". The
     keeper-stolen bullet gives the bound: at most b per window, worst case (1+b)²−1 in any hour (21% at 10%,
     44% at 20%), then a further factor of (1±b) per hour. It says that a stolen key now needs hours, not minutes, which gives the
     owner time to pause. Limits adds one bullet: the window-edge burst, and that a legitimate keeper can lag a
     liquidation price that moves fast; the owner or `protect` resets the alarm. The keeper actor row names the
     new owner.test.ts test.
   - `README.md` line 61: "only within a band (at most 20%, default 10%) of the alarm at the start of each hour,
     at most every 30 s". Update the `test:program` count in "What's verified" (42 to 44).
8. **Marketing** (`tasks/marketing/07-from-the-build.md`, outside the repo): add one row (F-16): "A stolen keeper
   key can move the alarm at most `keeper_alarm_move_bps` from its anchor per hour (worst case 21% in any 60 min at
   the 10% default, 44% at the 20% max); before, about 30% in 1.5 min". Evidence: owner.test.ts plus
   security-model.md. Caveat: LiteSVM, unaudited. The PR number is filled at ship.
9. **Checks**: `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run test:program`, `npm run lint:rust`.

**Independent steps:** 1 and 2 are sequential (Rust). Steps 3–4 (SDK and unit tests) and 7–8 (docs) do not depend on
the Rust work and can be done in any order. Step 6 needs 1–5. Step 9 is last.

**Guards covered:** keeper 30 s interval (existing), stranger `NotOwnerOrKeeper` (existing), zero alarm
`InvalidParams` (existing), drift past the band down and up (6a, 6b, 6c), exact band edges pass (6a, 6b, 6c),
re-anchor on expiry (6b), owner unrestricted and re-anchoring via both `update_alarm` and `update_params` (6c).

**Total:** about 15 Rust, 4 SDK, 55 test and 30 doc lines.
