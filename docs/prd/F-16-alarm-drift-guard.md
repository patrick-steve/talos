# F-16: Alarm-drift guard

**Task:** B-06 follow-up (found by the F-14 review) · **Depends on:** F-14 · **PR:** <#, filled at ship>

## What it is

The keeper may nudge a reserve's alarm price because the position's liquidation price moves. Today each nudge is
bounded (`keeper_alarm_move_bps`, at least 30 s apart), but nudges chain. This feature bounds the keeper's **total**
move per hour: the program remembers the alarm at the start of the keeper's current one-hour window (the anchor) and
refuses any keeper update that lands more than `keeper_alarm_move_bps` away from it. The owner stays unrestricted,
and every owner write re-anchors.

## Why the system needs it

A stolen keeper key can today walk the alarm to the market in minutes (about 3 steps, 1.5 min, from an alarm 30%
away at a 10% step) and fire a rescue early. The money still only reaches the owner's own HyperCore address, but an
early rescue spends the reserve before the trader needs it. With this guard the alarm actually holds back a stolen
key: it can move the alarm by at most one bound per hour, which gives the owner time to notice and pause. Users:
trader (their alarm means something), judge (the security model's keeper-stolen case gets a real bound).

## Scope

**In:**

- `Reserve` gains `alarm_anchor_e8: u64` and `alarm_window_start: i64`, appended after `total_rescued` (existing
  offsets unchanged). Size 248 -> 264 bytes. Not deployed, so no migration.
- `update_alarm` (keeper path): if `now - alarm_window_start >= ALARM_WINDOW_SECS`, re-anchor
  (`alarm_anchor_e8 = current alarm`, `alarm_window_start = now`); then require
  `|new - anchor| * 10_000 <= anchor * keeper_alarm_move_bps` (u128, no overflow), else `AlarmMoveTooLarge`.
- Owner re-anchors (`anchor = new alarm`, `window_start = now`) in `init_reserve`, `update_params` and the owner path
  of `update_alarm`.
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
default, 44% at the 20% maximum), then `b` per further hour. Before: unbounded within minutes.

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
