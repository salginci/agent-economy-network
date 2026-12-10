# Quickstart & Validation Guide — Feature 001

**Status:** Phase 1 output of `/speckit-plan`, 2026-12-09, reconciled with C-008 to C-018 and D-009.
Updated 2026-12-10 (T095) with the real npm scripts from T008 and the local tooling from T093. All
commands run in `services/registry/`. The developer guide is
[`services/registry/README.md`](../../services/registry/README.md).

**References:** behaviour in [spec.md](spec.md); API in [contracts/openapi.yaml](contracts/openapi.yaml);
entities and result codes in [data-model.md](data-model.md); technical choices in
[research.md](research.md).

## 1. Prerequisites

- Node.js 26 LTS, a container runtime (for Testcontainers with a PostgreSQL 18 image), and Git.
- Install the pinned dependencies: `npm ci`.
- Project commands (npm scripts, T008):

  | Command | Purpose |
  |---|---|
  | `npm run typecheck` | TypeScript type check |
  | `npm run lint` | ESLint |
  | `npm run format:check` | Prettier check |
  | `npm test` | All suites (unit, integration, contract, security) |
  | `npm run test:unit`, `npm run test:integration`, `npm run test:contract`, `npm run test:security` | One suite |
  | `npm run db:migrate`, `npm run db:migrate:down` | Apply / roll back migrations against `DATABASE_URL` |
  | `npm run lint:openapi` | Lint `contracts/openapi.yaml` (pinned Redocly CLI, telemetry off) |
  | `npm run start:api`, `npm run start:worker` | **Local/demo only:** start the API and the worker as separate processes with `tsx` (T102, D-033) |
- No cloud account, wallet, testnet, or mainnet access is needed. Automated tests never perform real
  external DNS or HTTP requests and never contact `market.shop-demo.net` (R-20). This feature performs no payments
  or blockchain activity (Constitution VIII).

## 2. Environment profiles

| Profile | Local dev (`localhost` HTTP) | Mock principal | Simulated DNS | Notes |
|---|---|---|---|---|
| `test` | enabled by the test harness | enabled | enabled | Automated tests only. |
| `local` | must be enabled explicitly | must be enabled explicitly | must be enabled explicitly | Developer machine. |
| `staging`, `production` | refused at startup | refused at startup | refused at startup | Real OIDC, real DNS, full SSRF policy. |

A missing or unknown profile is treated as `production` (research R-12). Everything verified with the
Simulated DNS adapter shows `truthLabel: SIMULATED` in API responses and lifecycle events.

## 3. Local end-to-end walkthrough (Simulated ownership proof)

**Run it automatically:** `npm run test:integration -- test/integration/localWalkthrough.test.ts`
performs every step below in-process (T092).

**Run it by hand (local/demo only, T102):** use separate terminals, each with the same environment
(README §9 lists it in full, with placeholder keys you generate locally). Never use these commands
or switches for staging or production.

1. Start PostgreSQL and the Registry API and worker with the `local` profile, with local development,
   the mock principal, and Simulated DNS explicitly enabled
   (`AEN_ENVIRONMENT_PROFILE=local`, `AEN_LOCAL_DEVELOPMENT_ENABLED=true`,
   `AEN_AUTH_MOCK_PRINCIPAL_ENABLED=true`, `AEN_DNS_SIMULATED_ENABLED=true`).
   - PostgreSQL: `docker compose -f docker-compose.local.yml up -d`, then
     `DATABASE_URL=postgres://aen_dev:aen_dev_local_only@127.0.0.1:55432/aen_registry_dev npm run db:migrate`.
   - Environment in **each** terminal: the four switches above, `DATABASE_URL`,
     `AEN_REPLAY_SECRET_KEYS=local1:<base64 32-byte key>`, `AEN_REPLAY_SECRET_ACTIVE_KEY_ID=local1`,
     `AEN_CURSOR_SIGNING_KEY=<base64 32-byte key>` (placeholders: generate locally, never commit), and
     optionally `AEN_HTTP_PORT` (default 8080) and `AEN_DNS_SIMULATED_SOCKET_DIR`.
   - Terminal 1: `npm run start:api` (API on `http://127.0.0.1:8080`).
   - Terminal 2: `npm run start:worker` (worker plus the Simulated DNS seeding socket).
   - The mock principal accepts `Authorization: Bearer mock.<base64url({"iss":"…","sub":"…"})>`.
2. Start a local A2A test agent that serves a valid v1.0.1 Agent Card at
   `http://localhost:4100/.well-known/agent-card.json`:
   `node tools/fixtureAgent.ts --port 4100` in terminal 3 (port 4100 avoids the API's default port
   8080).
3. `POST /v1/agents` with `{"origin": "http://localhost:4100"}` and an `Idempotency-Key`.
   - **Expect:** 201. `agent.status = PENDING_VERIFICATION`, `origin = http://localhost:4100`,
     `challenge.truthLabel = SIMULATED`, `attemptsRemaining = 5`. No attempt exists yet (FR-018).
4. Seed the Simulated DNS zone with the returned `recordName` and `recordValue`, using local tooling:
   `node tools/seedSimulatedDns.ts add <recordName> <recordValue>` in terminal 4 (worker's owner-only
   Unix socket, D-027; same `AEN_DNS_SIMULATED_SOCKET_DIR` as the worker).
5. `POST /v1/agents/{id}/verification-attempts`.
   - **Expect:** 202 with an attempt in `QUEUED`. `attemptsRemaining` is still 5 until the worker claims
     the attempt, then 4 (C-009). Poll `GET …/verification-attempts/{attemptId}` until it reaches
     `SUCCEEDED / SUCCEEDED_ACTIVATED`.
6. `GET /v1/agents?skillId=<a skill on the card>`.
   - **Expect:** the agent is listed with `ownershipTruthLabel: SIMULATED`.
7. `DELETE /v1/agents/{id}`.
   - **Expect:** 200 `DEACTIVATED`. The owner view shows only the tombstone fields. The agent is gone
     from discovery. A new registration of `http://localhost:4100` gets a different `agentId`.

## 4. Acceptance validation map

Each row is a scenario that the automated suites must prove. The suites are integration (I),
security (S), contract (C), and unit (U).

| Spec scenario | What to prove | Suite |
|---|---|---|
| US-001.1 | 201, new UUIDv7 `agentId`, PENDING_VERIFICATION, challenge issued, **no attempt row** | I, C |
| US-001.2, US-001.5 | Origin rejections return `ORIGIN_INVALID` with the right `reason`; `https://MARKET.shop-demo.net:443/` → `https://market.shop-demo.net`; IDN → A-label; trailing dot removed | U, C |
| US-001.3 | A body containing `owner_id` → 400 `UNKNOWN_FIELD`; ownership comes from `(iss, sub)` | I |
| US-001.4 | Unauthenticated → 401 and no row. Every authentication failure (missing, malformed, bad signature, wrong issuer, wrong audience, expired, not yet valid, unknown key) returns the identical `UNAUTHENTICATED` body with no JWT validation detail (T022, T031, T090) | U, I, S |
| US-001.6, US-001.7 | `http://localhost:8080` accepted only with local mode on; `127.0.0.1`, `[::1]`, private IPs, other names rejected; production profile rejects all `http://` | U, I |
| US-001.8 | Single-label names, `localhost`/`*.localhost`, names under each IANA special-use snapshot entry, and `.internal` → 422 `HOSTNAME_RESERVED` with no agent and no challenge; `http://app.localhost:8080` rejected in local mode | U, I |
| US-001 registration limit (R-11) | The 21st registration by one owner within an hour → 429 `RATE_LIMITED` with `Retry-After`; no agent created (T037) | I |
| US-002.1 | DNS proof then card validation → ACTIVE; challenge CONSUMED | I |
| US-002.2 | Unreachable, malformed, or incompatible card → remains PENDING; bounded result code | I, S |
| US-002.4 | Origin change on ACTIVE → PENDING, removed from discovery, new challenge, same `agentId`, no attempt | I |
| US-002.5 | Second agent for an ACTIVE origin → attempt `ORIGIN_CONFLICT`; challenge stays OPEN | I |
| US-002.6 | Two agents racing for one origin → exactly one ACTIVE (run concurrently, repeated) | I |
| US-002.7 | DNS passes, card fails → PENDING; attempt counted; challenge still OPEN; next attempt re-queries DNS (spy on resolver) | I |
| US-002.8 | Card with an interface on another host or port, a disallowed scheme, user info, or a fragment → `CARD_INTERFACE_NOT_ALLOWED`; agent PENDING; no request to any interface URL | U, I |
| US-002.9 | Losing the activation race → attempt result `ORIGIN_CONFLICT` on `GET …/verification-attempts/{id}` | I |
| US-002.10 | Card declaring JSON-RPC, gRPC (`protocolBinding: GRPC`, `https` URL) and HTTP+JSON on the verified authority → accepted; `ws://`, `wss://` or `grpc://` interface → `CARD_INTERFACE_NOT_ALLOWED` | U, I |
| US-002 worker concurrency (R-11) | With more attempts queued, the worker never runs more than 4 concurrently overall, nor more than 1 concurrently per hostname (T052) | I |
| US-003.1–4 | Exact skillId/tag filters; only ACTIVE; empty page shape | I, C |
| US-003.5 | Keyset traversal yields no duplicates while agents activate or deactivate between pages; cursor rejected with different filters | I |
| US-003 discovery limit (R-11) | From one client IP: a burst of 20 is served; sustained requests beyond 60 per minute → 429 `RATE_LIMITED` with `Retry-After`; other IPs unaffected (T073) | I |
| US-004.1–3 | Public profile allowlist; unknown and non-ACTIVE give the same 404; no owner, challenge, or internal fields | I, C |
| US-004 public-profile limit (R-11) | From one client IP: a burst of 20 is served; sustained requests beyond 60 per minute → 429 `RATE_LIMITED` with `Retry-After`; other IPs unaffected (T069) | I |
| US-005.1 | Owner list returns only the caller's agents | I |
| US-005.3 | Second request during QUEUED/RUNNING returns the same attempt (200); `attempts_started` unchanged; no outbound call. Accepting an attempt does not count; the worker claim does. An attempt that fails pre-claim checks is not counted. ACTIVE agent → 409 `AGENT_NOT_PENDING`. | I |
| US-005.5 | Another owner's agent → 404, record unchanged. For every owner-only operation, a non-owner gets a byte-identical 404 for an unknown agent ID, another owner's agent, another owner's deactivated agent, and another owner's agent whose per-agent limits are exhausted; never a 409 or 429 (T079) | I |
| US-005.6 | Deactivated `agentId` never reassigned; tombstone keeps only agent ID, owner, last origin, created/deactivated timestamps; challenge rows, replay secrets, snapshot, and skills deleted | I |
| FR-025 | After deactivation, attempts and lifecycle events still exist with only allowlisted columns (no challenge, DNS, body, token, or snapshot data); the owner can still read their attempt history; no public endpoint returns them; the application role cannot `UPDATE` or `DELETE` events | I, S |
| US-005.7 | After 5 claimed attempts or expiry → 409 `CHALLENGE_ATTEMPTS_EXHAUSTED` / `CHALLENGE_EXPIRED`; renewal then issues a new challenge for the same `agentId`; early renewal → 409 `CHALLENGE_STILL_VALID`; renewal rate limit → 429; a crashed claimed attempt (`ATTEMPT_ABANDONED`) still counts | I |
| US-005.8 | Deactivate with a QUEUED attempt and with a RUNNING attempt → both immediately FAILED / `AGENT_DEACTIVATED` (queued uncounted, running keeps its number); a worker returning after deactivation (activation or failure path) cannot overwrite the status or activate; a worker crash after deactivation leaves no RUNNING attempt; repeated concurrent deactivation terminates each attempt once; attempts and lifecycle events retained; agent stays DEACTIVATED and undiscoverable | I |

## 5. Security validation (suite S)

- **Forbidden destinations:** a card host resolving into each non-globally-reachable block of the
  pinned IANA IPv4/IPv6 special-purpose snapshots, and each AEN deny-list range (IPv4-mapped IPv6,
  NAT64, 6to4, Teredo, multicast, metadata addresses) → `DESTINATION_FORBIDDEN`, with no connection
  attempt. More specific "globally reachable" entries inside a non-global block (for example
  192.0.0.9) are still refused.
- **Mixed resolution:** one public and one private address → fails closed.
- **DNS rebinding:** a test resolver returns a public address on the first query and a private one
  on the second → the connection uses the pinned address or fails; the peer check rejects any
  mismatch.
- **Redirects:** a 301/302/307/308 to any target → `REDIRECT_NOT_ALLOWED`; the redirect target is
  never contacted.
- **Localhost:** `localhost` mapped to a non-loopback address in a test resolver →
  `LOCALHOST_NOT_LOOPBACK`.
- **Limits:** slow headers or body → `TIMEOUT`; a body over 256 KiB → `RESPONSE_TOO_LARGE`; wrong
  content type → `CONTENT_TYPE_INVALID`.
- **TLS:** wrong-host certificate → `TLS_FAILED`.
- **Startup guard:** the `production` profile with local mode, mock principal, or Simulated DNS
  enabled → the process refuses to start.
- **Log redaction:** challenge values and authorization headers never appear in captured logs (T090).
- **Uniform authentication errors:** every 401 case returns the identical `UNAUTHENTICATED` body, with no
  issuer, audience, parsing, or configuration detail (T022, T031, T090).
- **Generic unexpected errors:** forced failures (a thrown error, an unmapped database constraint
  violation, a database outage) return a generic 500 `INTERNAL_ERROR` with no stack trace, SQL,
  constraint name, internal message, or upstream detail; the diagnostic appears only in the redacted
  server log (T031, T090).
- **No external network:** a suite-level guard fails any test that attempts real outbound DNS or HTTP.
- **Challenge storage:** no plaintext challenge appears in any table. The replay secret is encrypted
  with a key that is not in the database, and it is purged after 24 h, on supersession, and on
  deactivation.

## 6. Contract check

- Validate every API response in the integration suites against `contracts/openapi.yaml`. Every
  response served by a test app is audited automatically; a test file fails on any undeclared status
  or schema mismatch (`test/support/contractAudit.ts`, T096).
- Run the OpenAPI linter: `npm run lint:openapi`.

## 7. Done signal

All rows in §4 and §5 pass in CI with no external network access, and evidence is recorded for
`/speckit-converge`. Final validation (T098): `npm test` run twice in a row, both with every test
passing, none skipped, no unhandled errors and exit code 0; plus `npm run typecheck`, `npm run lint`,
`npm run format:check` and `npm run lint:openapi`.
