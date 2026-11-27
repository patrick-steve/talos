# F-31: Keeper sign-up and reserve discovery

**Task:** F-31 in `tasks/01-implementation.md` · **Depends on:** none (independent of F-30's seed change) · **PR:**
<filled at ship>

## What it is

A stranger can be protected without anyone editing the keeper's config. The keeper names an agent for the trader's
HyperCore address and Solana wallet (`POST /agent`), checks on Hyperliquid that the trader approved exactly that agent
(`POST /register`), and every 30 s (and right after a new approval) looks on chain for the reserves that name it as
keeper. A reserve is watched like a configured one when its address has an approved, unexpired agent that was made
for the reserve's own owner. `GET /config` tells the app which keeper key, program, cluster and markets to use.

## Why the system needs it

Positions came only from `keeper/config.json`, with each agent key in an environment variable named there. The
onboarding flow (two signatures to start: one `approveAgent`, one Solana transaction) needs the keeper to make the
agent, verify the approval and pick up the new reserve by itself. Users: the trader through the app (F-33), and the
keeper operator, who now sets one store key instead of one env var per trader.

## Scope

**In:**

- `keeper/src/agents.ts`: agents derived per (address, owner, expiry); an AES-256-GCM store of approved ones only.
- `keeper/src/signup.ts`: `/agent`, `/register`, `/config`, per-caller and venue-wide rate limits.
- `keeper/src/discover.ts`: the `getProgramAccounts` filter, account → candidate, and `reconcile`, the pure decision
  of what to start, stop and report.
- `keeper/src/events.ts`: GET routes, the caller's address, a route error with its own status (429), two event types.
- `keeper/src/hl.ts`: `HlReader.agents()`, an error hook on `Agent`, `isAgentError()`.
- `keeper/src/main.ts`: a live map that discovered positions join and leave, applying `reconcile`; the revocation
  check; sign-up only when `TALOS_AGENT_STORE_KEY` is set and the keeper runs live.
- `keeper/src/config.ts`: `reserve` on a watched position and `reserveOf()`; `maxDiscovered`; `positions` may be empty.

**Out (and where it goes instead):**

- The app's wallet and signing flow: F-32 and F-33.
- Filtering the event stream per reserve and a per-reserve health line: F-34 (today the stream carries every
  reserve's events, and the terminal at `/sandbox` does not filter by reserve).
- Deploying this to the VM, and Caddy routes for `/api/agent`, `/api/register`, `/api/config`: with F-33.
- Sharing one `allMids` read across all watchers each tick (each watcher reads its own today): follow-up, worth it
  once discovery watches more than a handful of positions.

## Design

- **Consent bound to the Solana owner.** Anyone can open a reserve naming any HyperCore address and this keeper. So
  the agent is made for one (address, owner) pair, and approving it is the trader's consent for that owner's reserves
  only: discovery watches a reserve only when its owner is the owner of the stored agent. No extra signature.
- **Stateless pending agents.** The key is `HMAC-SHA256(store key, "talos-agent" NUL hlUser NUL owner NUL
validUntil)`, read as a big-endian integer mod the secp256k1 order n, zero refused (SEC 2, 2.4.1). `validUntil` is
  now + 180 days rounded down to the hour, so repeated `/agent` calls in an hour give the same agent. `/register`
  takes the same three values, derives the agent again, and stores it only after Hyperliquid lists it. Nothing
  unapproved is ever written.
- **One agent per trader.** Hyperliquid replaces a named agent approved again under the same name, so the store keeps
  one per address: a new approval (another owner, or a renewal) replaces the old entry.
- **Expiry in the name.** The trader signs `agentName = "Talos valid_until <validUntil>"`. Source:
  `@nktkas/hyperliquid` 0.33.3, the `approveAgent` docs example "With expiration timestamp" and its length check,
  which strips a trailing `valid_until <digits>` before the 16-character limit. `/register` keeps the expiry
  Hyperliquid reports and refuses an agent it lists with none.
- **Proof of the address.** `/register` reads `extraAgents({ user })` (`InfoClient.extraAgents`, response
  `{ address, name, validUntil: number | null }[]`). Only the key of `user` can approve an agent for `user`.
- **Idempotent `/register`.** The agent already stored returns at once: no Hyperliquid call, no write, no event, no
  scan. Calls that do reach Hyperliquid share a venue-wide cap of 30 a minute on top of 10 per caller.
- **Store.** JSON of `[address, { privateKey, address, owner, validUntil }]`, encrypted as base64(iv ‖ tag ‖
  ciphertext), 16-byte tag, a blob under 28 bytes refused. Each write builds the new map, writes and fsyncs a
  temporary file, renames it over the store, and only then swaps the map in memory. A wrong key fails at start.
  Default path `keeper/agents.enc` (`TALOS_AGENT_STORE`), mode 0600, ignored by git.
- **Discovery.** `getProgramAccounts(PROGRAM_ID, [dataSize 264, memcmp offset 93 = keeper])`: 93 is where `params`
  start in `Reserve` and `keeper` is their first field ([program.md](../program.md#accounts)). The feed id maps to the
  market through `PYTH_FEEDS`. Reserves are watched under the address they were found at, so F-30's seeds need no
  change here. `reconcile` keeps at most one position per (address, market), the reserve that sorts first winning,
  and `maxDiscovered` (default 50) in all; a config reserve is never doubled. A reserve refused by the testnet
  recipient check is retried after 10 minutes. Each reserve gets at most one `unwatched` event per scan, and only when
  its reason changed.
- **Revocation.** A failed agent call that looks like a missing agent triggers one `extraAgents` read per trader per
  minute; if our agent is gone, the entry is dropped and a scan stops the trader's positions.
- **Rate limit.** Fixed one-minute windows. The caller is the last `X-Forwarded-For` hop (Caddy appends the client
  address; earlier hops are client-supplied), else the socket address.

## Plan

1. `keeper/src/config.ts`: `reserve?`, `reserveOf()`, `maxDiscovered`; allow an empty `positions`.
2. `keeper/src/watch.ts`, `keeper/src/hl.ts`: use `reserveOf()`; `HlReader.agents()`; `Agent` error hook.
3. `keeper/src/events.ts`: `RouteCtx`, `GetRoute`, `HttpError`, `callerIp()`, `registered` and `unwatched` events.
4. `keeper/src/agents.ts`, `keeper/src/signup.ts`, `keeper/src/discover.ts`: new.
5. `keeper/src/main.ts`: `start()` per position, the `live` map, `discover()` applying `reconcile`, `recheck()`.
6. Tests: `tests/unit/keeper-signup.test.ts`, `tests/unit/keeper-discover.test.ts`; adjust `keeper-watch` (empty
   positions) and `keeper-sandbox` (route context).
7. Docs: [keeper.md](../keeper.md#sign-up), [security-model.md](../security-model.md#the-agent-store), `.env.example`,
   `.gitignore`.

## Done when

- [x] The store round-trips, keeps nothing in the clear, refuses a wrong key, a changed byte or a truncated blob, and
      a failed save leaves memory unchanged (`keeper-signup.test.ts`).
- [x] The same (address, owner, expiry) derives the same agent, and changing any input or the store key gives another
      (`keeper-signup.test.ts`).
- [x] `/agent` stores nothing and gives the same answer for the same inputs; `/register` refuses an unlisted agent, an
      expiry `/agent` cannot give, an agent with no expiry, an expired one and over the venue cap; on success it
      stores the owner and Hyperliquid's expiry, emits `registered` and triggers discovery; twice is a no-op with no
      Hyperliquid call (`keeper-signup.test.ts`).
- [x] Over the limit is a 429 through the real server, limiter and caller address; `/config` is a GET with the three
      markets (`keeper-signup.test.ts`).
- [x] The filter offset matches a real `Reserve` layout; a reserve whose owner is not the approved one is skipped
      (`keeper-discover.test.ts`).
- [x] `reconcile`: restart on a new agent, stop on expiry or a gone reserve, a config reserve not doubled or noted,
      one per address and market, the total cap, refused reserves retried on their timer, one note per reserve
      (`keeper-discover.test.ts`).
- [x] Config positions, including the sandbox, start as before (`keeper-watch`, `keeper-sandbox`).

## Checks that gate the PR

`lint`, `typecheck`, `test:unit`. No program change, so no `test:program`.

## Risks and open questions

- **Hot keys in one file.** The store holds every approved agent key, and the store key derives any pending one. See
  [security-model.md](../security-model.md#the-agent-store) for what a stolen store can and cannot do.
- **180 days accepted?** The suffix format is confirmed from the SDK; whether Hyperliquid caps `valid_until` below 180
  days is not. Check with the first real testnet approval: `/register` stores whatever expiry Hyperliquid reports.
- **Revocation wording.** `isAgentError` matches the venue's "does not exist" and similar wording, which has not been
  seen live for a revoked agent; until then a revoked agent is also caught by its expiry.
- **Public stream.** `registered` events go on the public SSE stream and the JSONL log; the address and agent address
  are public on Hyperliquid already. F-34's per-reserve filter is the place to narrow it.
