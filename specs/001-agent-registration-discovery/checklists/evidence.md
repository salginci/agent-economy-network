# Acceptance Evidence — Feature 001 (T098)

**Recorded:** 2026-12-10 for `/speckit-converge` (Constitution X, quickstart §7).
**Contract:** `contracts/openapi.yaml` v0.3.6.
**Environment:** Node.js 26.13.1, local Docker, PostgreSQL 18.7 Testcontainers. The external-network
guard (`test/support/noExternalNetwork.ts`) was active in every project. No cloud resources,
production credentials, wallets, funds or chains were used.

## Final validation runs

`npm test` was run twice in a row from `services/registry/`, with `AEN_TESTCONTAINER_TRACE` set to
record container lifetimes.

| Run | Exit code | Test files | Tests | Skipped | Unhandled errors | Containers (start / stop / peak concurrent) |
|---|---|---|---|---|---|---|
| 1 | 0 | 54 passed | 535 passed | 0 | 0 | 29 / 29 / 2 |
| 2 | 0 | 54 passed | 535 passed | 0 | 0 | 29 / 29 / 2 |

After both runs no PostgreSQL test container remained, and the Testcontainers reaper exited on its own.

Static checks run in the same session, all clean:
- `npm run typecheck` and `npm run lint`;
- `npm run format:check`;
- `npm run lint:openapi`: valid, with 3 existing warnings (license, two tag descriptions);
- `npm audit --omit=dev`: 0 vulnerabilities. The 7 moderate dev-only advisories are accepted in D-019.

**Contract audit:** every response served by a test app was checked against the contract
(`test/support/contractAudit.ts`, T096). No violations were reported in either run.

**Separate-process check (T102):** `npm run start:api` and `npm run start:worker` were started as
separate processes in the `local` profile against the compose database, together with
`tools/fixtureAgent.ts`. Quickstart §3 was run by hand with `curl` and `tools/seedSimulatedDns.ts`:
- registration: 201, label `SIMULATED`, 5 attempts remaining;
- verification: `SUCCEEDED / SUCCEEDED_ACTIVATED`;
- discovery: listed with `ownershipTruthLabel: SIMULATED`;
- deactivation: five-field tombstone, removed from discovery, and re-registering the origin gave a
  new ID.

The challenge value appeared in no log. The worker removed its seeding socket on SIGTERM.

## Acceptance validation map (quickstart §4)

Every test listed below passed in both runs. Paths are relative to `services/registry/test/`.

| Scenario | Evidence (tests) |
|---|---|
| US-001.1 | `integration/register.test.ts`; `contract/registerAgent.test.ts` |
| US-001.2, US-001.5 | `integration/register.test.ts`; `integration/registerIdempotency.test.ts` |
| US-001.3 | `integration/register.test.ts` |
| US-001.4 | `integration/register.test.ts`; `unit/api/server.test.ts` (UNKNOWN_FIELD, owner identifiers) |
| US-001.6, US-001.7 | `integration/register.test.ts`; `unit/origin/normalize.test.ts` |
| US-001.8 | `integration/register.test.ts`; `unit/origin/eligibility.test.ts` |
| US-001 registration limit (R-11) | `integration/register.test.ts` ("rejects the 21st registration … with 429 and Retry-After") |
| US-002.1 | `integration/worker.test.ts` ("activates a local agent … consumed challenge"); `integration/localWalkthrough.test.ts` |
| US-002.2 | `integration/worker.test.ts` ("records bounded codes …"); `security/productionEgress.test.ts`; `security/localhostEgress.test.ts`; `unit/a2a/validateCard.test.ts` ("invalid cards"); `unit/tools/fixtureAgent.test.ts` |
| US-002.4 | `integration/changeOrigin.test.ts` |
| US-002.5 | `integration/concurrency/activation.test.ts` ("an agent verifying an origin that is already ACTIVE ends with ORIGIN_CONFLICT") |
| US-002.6 | `integration/concurrency/activation.test.ts` ("two agents racing for one origin … (repeated)"); `integration/schema/constraints.test.ts` |
| US-002.7 | `integration/worker.test.ts` ("DNS success with a card failure keeps the challenge OPEN and re-checks DNS next time") |
| US-002.8 | `unit/a2a/validateCard.test.ts` ("supportedInterfaces policy"); `integration/worker.test.ts` (interface-policy failures); `unit/tools/fixtureAgent.test.ts` (`foreign-interface`) |
| US-002.9 | `integration/concurrency/activation.test.ts` (loser's attempt result `ORIGIN_CONFLICT`) |
| US-002.10 | `unit/a2a/validateCard.test.ts` ("accepts all three bindings", "allows only http on the exact localhost authority"); `unit/tools/fixtureAgent.test.ts` |
| US-002 worker concurrency (R-11) | `integration/worker.test.ts` ("never runs more than 4 attempts at once, nor more than 1 per hostname") |
| US-003.1–4 | `integration/discover.test.ts`; `contract/discover.test.ts` |
| US-003.5 | `integration/concurrency/pagination.test.ts`; `unit/domain/cursor.test.ts` |
| US-003 discovery limit (R-11) | `integration/discover.test.ts` ("discovery rate limiting") |
| US-004.1–3 | `integration/publicProfile.test.ts`; `contract/publicProfile.test.ts` |
| US-004 public-profile limit (R-11) | `integration/publicProfile.test.ts` ("burst of 20 …", "at most 60 per 60 s …") |
| US-005.1 | `integration/ownership.test.ts`; `contract/ownerOperations.test.ts` |
| US-005.3 | `integration/requestVerification.test.ts` ("returns the same attempt for duplicates", "counting duplicates"); `integration/concurrency/activation.test.ts` ("concurrent duplicate verification requests create exactly one attempt"); `integration/worker.test.ts` (counted on claim, pre-claim failure not counted) |
| US-005.5 | `integration/ownership.test.ts` (byte-identical 404s; 401 before limits) |
| US-005.6 | `integration/deactivate.test.ts` |
| FR-025 | `security/auditTrail.test.ts`; `integration/observability/lifecycleEvents.test.ts`; `integration/schema/constraints.test.ts`; `integration/publicProfile.test.ts` |
| US-005.7 | `integration/renewChallenge.test.ts` |
| US-005.8 | `integration/concurrency/deactivation.test.ts` (queued, running, worker returning, worker crash, repeated concurrent deactivation, deadlock regression); `integration/concurrency/activation.test.ts`; `integration/ownerObservability.test.ts` |

## Security validation (quickstart §5)

| Row | Evidence (tests) |
|---|---|
| Forbidden destinations, mixed resolution, DNS rebinding | `security/productionEgress.test.ts`; `unit/egress/addressPolicy.test.ts` |
| Redirects | `security/productionEgress.test.ts`; `security/localhostEgress.test.ts` ("never follows a redirect") |
| Localhost mapped to a non-loopback address | `security/localhostEgress.test.ts` |
| Limits (timeout, size, content type) and TLS | `security/productionEgress.test.ts` |
| Startup guard | `security/startupGuard.test.ts` (API and worker entry points, all production-like profiles); `unit/config/startupGuard.test.ts`; `unit/api/main.test.ts` |
| Log redaction | `security/logRedaction.test.ts`; `unit/observability/logger.test.ts`; `integration/ownerObservability.test.ts` |
| Uniform authentication errors | `security/logRedaction.test.ts` (15 failure kinds × 8 owner routes); `unit/api/server.test.ts`; `integration/ownership.test.ts` |
| Generic unexpected errors | `security/logRedaction.test.ts` (thrown database error, unmapped constraint violation, database outage); `unit/api/server.test.ts` |
| No external network | `security/noExternalNetwork.test.ts` (guard loaded by every project) |
| Challenge storage | `security/auditTrail.test.ts` (database dump); `unit/crypto/replaySecret.test.ts`; `integration/registerIdempotency.test.ts` |
| Simulated DNS seeding channel (D-027) | `security/simulatedDnsSeed.test.ts` |
| Pool error handling (D-031) | `unit/persistence/poolErrorLogger.test.ts`; `integration/poolErrors.test.ts` |
