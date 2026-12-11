# Tasks: A2A Agent Interaction & Negotiation (Feature 002)

**Input:** design documents in `specs/002-a2a-agent-interaction-negotiation/`:
- [spec.md](spec.md) (FR-001–FR-028, US-1–US-5, SC-001–SC-007) and [clarifications.md](clarifications.md)
  (C-001–C-016, I-1–I-3);
- [plan.md](plan.md), [research.md](research.md) (R-01–R-18) and [data-model.md](data-model.md);
- [contracts/](contracts/) and [quickstart.md](quickstart.md);
- decisions D-034–D-044 in `docs/decisions/ARCHITECTURE_DECISIONS.md`.

**Prerequisites:** the Feature 001 Registry is merged (`origin/main` `997472b`). The planning decisions
are approved.

**Tests:** required by Constitution X. Test tasks come before the implementation they verify and must
fail first. All tests are local:
- Testcontainers PostgreSQL for the in-process Registry, plus loopback HTTP;
- the external-network guard is active;
- no wallets, funds, mainnet, LLMs or external DNS (Constitution VIII).

**Format:** `- [ ] T### [P] [US#] Description`.
- **`[P]`:** can run in parallel (a different file, with no dependency on an unfinished task).
- **`[US#]`:** the user story (spec §User Scenarios).
- **Descriptions** name the file paths, the traced requirements or decisions, and a **Done when**
  criterion.
- **Field citations:** constrained fields are cited as `data-model.md <table>.<field>`.

**Scope guard:** no payments, wallets, AP2, x402, MCP, blockchain, physical fulfillment, dashboards, or
production OIDC provider selection.

**Truth labels:** everything this feature produces is `LIVE`. Only physical delivery and fulfillment,
which are out of scope, are `SIMULATED`. Development-only switches (`http://localhost`, the mock owner
principal, Simulated DNS) are labelled as such (C-010, C-016).

## Path conventions

- `services/agents/` — the new workspace package: `src/shared`, `src/issuer`, `src/market`,
  `src/personal`, `src/cli`, `config/` and `test/{unit,integration,contract,security}`.
- `services/registry/` — Feature 001. Only an `exports` map and an additive egress POST function are
  changed.
- Root: `package.json` (workspaces), `package-lock.json`, `.npmrc`, `.node-version`.

---

## Phase 1: Setup (workspace and package scaffolding)

**Purpose:** introduce npm workspaces without changing Feature 001 behaviour, and scaffold the agents
package.

- [X] T001 Record the Feature 001 regression baseline before any change. From `services/registry`, run
  `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run lint:openapi` and `npm test`.
  Record the counts (files and tests passed, skipped 0) in `specs/002-a2a-agent-interaction-negotiation/checklists/workspace-baseline.md`.
  (D-038, R-7)
  **Done when:** the baseline is recorded with exit codes, and the Registry suite passes on the current
  `main` tree.
- [X] T002 Create the root workspace.
  - Add a root `package.json` (`private: true`, `workspaces: ["services/*"]`, no runtime
    dependencies), root `.npmrc` (`save-exact=true`, `engine-strict=true`) and `.node-version`
    (`26.13.1`).
  - Generate the single root `package-lock.json` with `npm install` at the root, and remove
    `services/registry/package-lock.json`.
  - `services/registry/package.json` dependencies and scripts stay byte-identical.
  (D-037, D-038)
  **Done when:** `npm ci` at the root succeeds with no install-script approvals added. `git diff
  services/registry/package.json` is empty, and `npm ls --workspaces` resolves with no version
  changes to the Registry's dependency tree.
- [X] T003 Re-run the full Registry suite after the workspace migration, from the root with
  `-w services/registry`: typecheck, lint, format, OpenAPI lint and `npm test`. Append the result to
  `checklists/workspace-baseline.md`. (D-038, R-7)
  **Done when:** the pass counts equal the T001 baseline, with 0 skipped, no unhandled errors and exit
  code 0. Any difference blocks Phase 2.
- [X] T004 Update `services/registry/README.md` setup instructions for the root workspace (`npm ci`
  at the root; scripts with `-w services/registry`). Leave every documented behaviour unchanged.
  (D-038, Constitution XIII)
  **Done when:** the README commands are executed once and work as documented.
- [X] T005 Scaffold `services/agents/`:
  - `package.json`: `name @aen/agents`, `type module`, `engines.node: "26.13.1"`. Dependencies reuse
    the Registry's pinned versions of fastify, jose 6.3.1, pino, ajv and undici. `@aen/registry` is a
    workspace dependency. Dev dependencies: typescript, vitest, eslint, prettier, tsx.
  - `tsconfig.json`, `eslint.config.js`, `.prettierrc`, `.prettierignore`.
  - `vitest.config.ts` with projects unit, integration, contract and security, the external-network
    guard setup, and container-backed projects grouped with `maxWorkers: 2` as in D-031.
  - `.gitignore` ignoring `config/*.env` and keeping `config/*.env.example`.
  - Scripts per contracts/cli.md: `start:issuer`, `start:market`, `start:personal`, `catalog`,
    `limits`, `negotiate`, `events`, `timeline`, `typecheck`, `lint`, `format:check`,
    `test[:project]`.
  (D-037, D-038, plan §Project Structure)
  **Done when:** `npm run typecheck|lint|format:check -w services/agents` pass, and `npm test -w
  services/agents` passes with empty suites.
- [X] T006 [P] Add placeholder configuration examples:
  - `services/agents/config/issuer.env.example`, `market.env.example`, `personal.env.example` and
    `catalog.env.example`, with exactly the variables of plan.md §5 for each process;
  - placeholders only, with no real IDs, credentials or keys;
  - the variable `AEN_AGENT_TOKEN_ISSUER_URL` used everywhere.
  (D-043, D-044)
  **Done when:** a test (T011) parses every example, and a repository scan finds no
  `AEN_ISSUER_URL` or `AEN_TOKEN_ISSUER_URL`.
- [X] T007 [P] Add an ESLint `no-restricted-imports` rule in `services/agents/eslint.config.js`. It
  forbids `src/**` from importing any test-support path (`@aen/registry/test-support/*`, `test/**`).
  It also forbids `src/**` from importing the Registry's test-only egress seams. (Standing rule:
  test-only overrides are never reachable from production.)
  **Done when:** a fixture violation fails lint and the rule is enforced in CI scripts.

---

## Phase 2: Foundational (blocking prerequisites)

**Purpose:** shared, tested building blocks needed by every story. No story starts until this phase
is done.

### Registry reuse (single-source SSRF; D-038)

- [X] T008 Add an `exports` map to `services/registry/package.json`:
  - **Runtime:** the egress modules (address policy, pinned connector, production and localhost
    fetchers), `a2a/validateCard`, `a2a/interfacePolicy` and `domain/origin/normalize`;
  - **Test only:** a separate subpath, `./test-support/*`, for the in-process test app, Postgres and
    network guard.
  No source file moves. (D-038)
  **Done when:** `services/agents` can import these modules under typecheck. The Registry suite still
  matches the baseline (T003 procedure).
- [X] T009 [P] Write Registry security tests for an additive JSON POST through the pinned connector in
  `services/registry/test/security/egressPost.test.ts`. They cover:
  - resolve-once pinning and peer verification;
  - no redirects;
  - forbidden-destination refusal (IANA lists and the D-025 deny list);
  - loopback-only `http://localhost` in local mode, and HTTPS only otherwise;
  - response size and time limits, and JSON content type.
  (FR-013, D-014, D-025, D-038)
  **Done when:** the tests exist and fail until T010.
- [X] T010 Implement the additive JSON POST function in `services/registry/src/egress/` (a new export
  beside the existing GET path; the GET behaviour is untouched). (FR-013, D-038)
  **Done when:** T009 passes and the complete Registry suite still equals the baseline.

### Configuration and process isolation (D-043, D-044)

- [X] T011 [P] Write unit tests in `services/agents/test/unit/config.test.ts`:
  - `--config` is required. The file is parsed with `node:util` `parseEnv`. A missing file means
    refusal.
  - Every process-specific (P) variable of plan.md §5 is set in the shell → refusal naming the key,
    never its value.
  - A shared (S) variable in the shell and the file with different values → refusal. The same value
    is accepted.
  - Required variables are present, and the defaults are those in plan.md §5.
  - Production-like profiles refuse `AEN_LOCAL_DEVELOPMENT_ENABLED=true` and `http://` origins and
    URLs.
  - A file containing `AEN_OWNER_CREDENTIAL` with a mode other than 0600 → refusal.
  - `AEN_AGENT_TOKEN_ISSUER_URL` is the only issuer variable; the old names are not recognized.
  - All config examples from T006 parse.
  **Done when:** the tests exist and fail until T012.
- [X] T012 Implement `services/agents/src/shared/config.ts`: per-process schemas (issuer, market,
  personal, catalog), P/S classification, `util.parseEnv` loading, shell-collision refusal, the 0600
  check and the profile guard (reusing the Feature 001 startup-guard rules). No configuration
  dependency. (D-043, D-044, FR-013)
  **Done when:** T011 passes.

### Per-agent storage (D-037)

- [X] T013 [P] Write integration tests in `services/agents/test/integration/store/store.test.ts`:
  - WAL mode is on.
  - Schema migrations are versioned.
  - `store_identity` is written once at creation (data-model.md `store_identity.agent_role`,
    `store_identity.agent_id`). A process opening it with a different role or agent ID refuses
    (D-043).
  - Data persists across a process restart (a child process writes, the parent reopens).
  - Concurrent access from a server process and a CLI child process on one database, with
    `BEGIN IMMEDIATE` serialization and no lost update.
  - Transaction rollback is atomic.
  - Triggers reject `UPDATE` and `DELETE` on `agent_event`.
  - Idempotent replay data survives a restart.
  - Node 26.13.1 is asserted at runtime (release-candidate API, D-037).
  **Done when:** the tests exist and fail until T014–T016.
- [X] T014 Implement `services/agents/src/shared/store/` with small helpers: open in WAL mode, migrate,
  verify identity, and a `transaction` helper using `BEGIN IMMEDIATE`. No persistence framework. (D-037)
  **Done when:** T013 passes for the store helpers.
- [X] T015 [P] Implement the Market Agent schema migration in
  `services/agents/src/market/store/schema.ts`, with constraints and triggers:
  - data-model.md `catalog_product.product_id`, `catalog_product.name`, `catalog_product.unit`,
    `catalog_product.currency`, `catalog_product.list_price_cents`,
    `catalog_product.floor_price_cents` (at most the list price), `catalog_product.stock_quantity`
    (≥ 0) and `catalog_product.removed_at`;
  - `negotiation.quantity` (1–10 000), `negotiation.state`, `negotiation.task_state`,
    `negotiation.buyer_rounds_used` (0–3), `negotiation.outcome`, and the unique key
    `(buyer_agent_id, negotiation_id)`;
  - `offer.kind`, `offer.round` (0–3), `offer.is_final`, `offer.expires_at`, and immutable `offer`
    rows (triggers);
  - `processed_message` with primary key `(caller_agent_id, message_id)`;
  - `agent_event.truth_label` limited to `LIVE`, with append-only triggers.
  No seed rows. (FR-015, FR-017, FR-021, FR-024, FR-027a)
  **Done when:** T013 passes for the Market Agent schema, and no seed rows exist.
- [X] T016 [P] Implement the Personal Agent schema migration in
  `services/agents/src/personal/store/schema.ts`:
  - data-model.md `buyer_limit.target_price_cents` (> 0) and `buyer_limit.max_price_cents` (≥ target);
  - `negotiation.outcome_observed_by`;
  - immutable `offer`;
  - `outbound_message` keyed by `message_id`;
  - append-only `agent_event`.
  (FR-016, FR-021, FR-024)
  **Done when (T014–T016):** T013 passes for both schemas.

### Events, logging and contracts

- [X] T017 [P] Write unit tests in `services/agents/test/unit/events.test.ts`:
  - only `LIVE` is accepted (data-model.md `agent_event.truth_label`);
  - event types are limited to data-model.md §3;
  - summaries never contain token-, credential- or key-shaped values;
  - the NDJSON export is camelCase and read-only;
  - the logger redacts `authorization`, `token`, `credential` and `AEN_OWNER_CREDENTIAL`.
  (FR-024, FR-025, FR-026)
  **Done when:** the tests exist, run, and fail until T018.
- [X] T018 Implement `services/agents/src/shared/events.ts` (write and export) and
  `src/shared/logger.ts` (pino with redaction). (FR-024–FR-026)
  **Done when:** T017 passes.
- [X] T019 [P] Write contract tests in `services/agents/test/contract/negotiation-contract.test.ts`:
  - the vendored copy `src/shared/negotiation/negotiation-v1.schema.json` is byte-identical to
    `specs/.../contracts/negotiation-v1.schema.json`;
  - strict Ajv 2020 accepts the six message types and rejects round 4, non-USD amounts, `SIMULATED`,
    payload buyer IDs, unknown fields, version ≠ 1.0, fractional cents, and an `AGREED` outcome
    without terms;
  - the extension constant equals `urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72` and the schema
    `$id`.
  (D-035, FR-007)
  **Done when:** the tests exist, run, and fail until T020.
- [X] T020 Implement `services/agents/src/shared/negotiation/contract.ts`: the schema loader, the
  validator and the `NEGOTIATION_EXTENSION_URI` constant, which is the only place the identifier is
  written in source. (D-035, FR-007)
  **Done when:** T019 passes.
- [X] T021 [P] Write exhaustive unit tests for the pure pricing rules in
  `services/agents/test/unit/rules.test.ts`:
  - seller initial quote = current list price (C-015);
  - buyer accepts at round 0 only if the price is at or below target, otherwise counters at target
    capped at its maximum (C-013);
  - buyer halfway value = `floor((prev+offer)/2)`, capped at its maximum (R-13);
  - seller accepts at or above its floor; otherwise its counter is `ceil((prev+counter)/2)`, raised to
    its floor;
  - rounds 1–3 only, with exactly one final seller response after round 3 (I-1); a fourth counter
    and a counter after the final offer are refused;
  - a buyer maximum below the seller floor leads to `NO_AGREEMENT`;
  - property tests over generated ranges: the buyer never offers or accepts above its maximum, and
    the seller never offers below its floor;
  - determinism: identical inputs give an identical sequence.
  (FR-016, FR-019, FR-020)
  **Done when:** the tests exist, run, and fail until T022.
- [X] T022 Implement `services/agents/src/shared/negotiation/rules.ts` as pure functions with no I/O.
  (FR-019, FR-020)
  **Done when:** T021 passes.
- [X] T023 [P] Write unit and contract tests for the JSON-RPC and A2A helpers in
  `services/agents/test/contract/a2a.test.ts`:
  - envelope parsing;
  - `A2A-Version: 1.0` enforcement (`-32009` otherwise) and `A2A-Extensions` enforcement (`-32008`
    otherwise);
  - exactly one data part with `mediaType application/json`;
  - the error mapping `-32001`, `-32002`, `-32004`, `-32602` (with `google.rpc.ErrorInfo` reasons),
    `-32700` and `-32600`;
  - `Message`, `Task` and `SendMessageResponse` shapes validate against the vendored A2A v1.0.1
    schema.
  (FR-006, D-034)
  **Done when:** the tests exist, run, and fail until T024.
- [X] T024 Implement `services/agents/src/shared/a2a/` (envelope, headers, errors, message and task
  builders) per contracts/a2a-mapping.md. (FR-006, FR-008, D-034)
  **Done when:** T023 passes.
- [X] T025 [P] Write unit tests for the Registry client in
  `services/agents/test/unit/registryClient.test.ts`:
  - `GET /v1/agents?skillId=…` discovery;
  - `GET /v1/agents/{id}`: 200 means ACTIVE, 404 means not ACTIVE;
  - `GET /v1/owners/me/agents/{id}` with the owner credential forwarded unchanged and never logged;
  - the base URL comes only from config;
  - all calls go through the Registry egress (T010 POST / existing GET) with timeouts;
  - 429 maps to a bounded `REGISTRY_RATE_LIMITED` result.
  (FR-001, FR-002, FR-005, FR-013)
  **Done when:** the tests exist, run, and fail until T026.
- [X] T026 Implement `services/agents/src/shared/registryClient.ts`. (FR-001, FR-002, FR-028)
  **Done when:** T025 passes, and no Registry API is added or changed.

### Agent servers (needed so agents can be registered in tests) and test harness

- [X] T027 [P] Write contract tests in `services/agents/test/contract/cards.test.ts`. (D-039, C-005,
  FR-009)
  - **Market Agent card:** it passes the Feature 001 validator and interface policy
    (`@aen/registry` exports). It declares `aenAgentToken` (`httpAuthSecurityScheme` Bearer/JWT), a
    `securityRequirements` entry, and the extension URI with `required: true`. It carries no
    commercial fields.
  - **Personal Agent card:** it passes, with `skills: []`.
  - **Consistency:** the served Market Agent card matches the negotiation contract (negotiation-extension.md §5).
  **Done when:** the tests exist, run, and fail until T028.
- [X] T028 Implement the card serving and HTTP skeletons:
  - `services/agents/src/market/server.ts`: card, plus an `/a2a/jsonrpc` placeholder answering
    `-32004` until US2;
  - `services/agents/src/personal/server.ts`: card, plus an `/a2a/jsonrpc` that refuses every method
    with `-32004`.
  Each process starts only from its own `--config`. (FR-009, FR-009a, D-039, D-043)
  **Done when:** T027 passes and both servers start from their example-derived configs.
- [X] T029 Build the integration harness in `services/agents/test/support/harness.ts`:
  - start the Feature 001 Registry in-process from `@aen/registry/test-support` (Testcontainers
    PostgreSQL), listening on a loopback port;
  - optionally inject a rate-limit clock or policy through the existing test seam (D-041);
  - start the issuer, Market Agent and Personal Agent in-process on loopback ports, each with its own
    temporary config file and store;
  - register and activate both agents through the real Feature 001 path (card fetched from the agent,
    Simulated DNS labelled development-only);
  - provide owner credentials through the guarded test mock principal.
  (FR-028, D-041, D-043)
  **Done when:** a smoke test brings up all four components and sees both agents ACTIVE through the
  public profile.

**Checkpoint:** shared code, storage, configuration and harness are ready. The Registry suite still
equals the baseline.

---

## Phase 3: User Story 1 — Discover and validate a counterpart (P1)

**Goal:** the Personal Agent finds an ACTIVE Market Agent through the Registry and selects a verified
endpoint from the Registry's card copy (FR-001–FR-005).

**Independent test:** with one ACTIVE Market Agent, discovery selects it. Non-ACTIVE agents and agents
without a qualifying interface are refused, and the live card is never fetched.

- [X] T030 [P] [US1] Write integration tests in `services/agents/test/integration/discovery.test.ts`:
  - **US-1.1:** selects the agent by `skillId=grocery-price-negotiation` and records
    `COUNTERPART_DISCOVERED` with the agent ID, endpoint and Registry ownership label;
  - **US-1.2:** no match → `NO_COUNTERPART_FOUND`, CLI exit code 1;
  - **US-1.3:** a deactivated agent, or one pending after an origin change → not contacted;
  - **US-1.4:** a card copy without a JSON-RPC interface with `protocolVersion "1.0"` →
    `COUNTERPART_REJECTED`;
  - an egress spy shows no request to the agent's `/.well-known/agent-card.json` (C-003);
  - a counterpart ID equal to the agent's own ID is refused (D-043).
  (FR-001, FR-002, FR-003, FR-004, FR-005)
  **Done when:** the tests exist, run, and fail until T031.
- [X] T031 [US1] Implement `services/agents/src/personal/discovery.ts`: discovery, the ACTIVE check,
  endpoint selection from the card copy using the Feature 001 interface policy, and event recording.
  (FR-001–FR-005, C-003)
  **Done when:** T030 passes.

---

## Phase 4: User Story 5 — Trust boundaries and authentication (P1)

**Goal:** real ES256 agent tokens from a Registry-checked issuer. The Market Agent verifies tokens and
the caller's ACTIVE status. Untrusted requests are refused uniformly (FR-010–FR-013, C-001, C-012,
D-036). Ordered before US2 because every quote request is authenticated.

**Independent test:** each invalid-credential case is refused with no negotiation state. A valid
owner-issued token is accepted.

- [X] T032 [P] [US5] Write security tests for the issuer in
  `services/agents/test/security/issuer.test.ts`:
  - the owner credential for the owner's own ACTIVE agent → a token;
  - another owner's agent, an unknown agent, a non-ACTIVE agent or a non-ACTIVE audience → identical
    403;
  - a missing or invalid owner credential → 401;
  - `agentId` equal to `audienceAgentId` → refused;
  - Registry unavailable → 503;
  - claims: `alg` ES256, `iss` = `AEN_AGENT_TOKEN_ISSUER_URL`, `sub`, `aud`, `exp − iat = 300`,
    `nbf`, unique `jti`;
  - JWKS exposes public keys only;
  - the private key never appears in logs, the process's temporary directory or responses;
  - no code path issues a token without the Registry owner check (no mock bypass).
  (FR-010b, C-012, D-036, D-044)
  **Done when:** the tests exist, run, and fail until T033.
- [X] T033 [US5] Implement the issuer: `services/agents/src/issuer/` (`POST /v1/agent-tokens`,
  `GET /.well-known/jwks.json`, in-memory key generation at start-up) and its process entry point.
  (FR-010b, D-036)
  **Done when:** T032 passes, and the issuer API validates against contracts/token-issuer.openapi.yaml.
- [X] T034 [P] [US5] Write deterministic key-rotation tests in
  `services/agents/test/security/jwks.test.ts`. They use a controlled clock (fake timers) and a
  loopback JWKS test server that can rotate keys and fail on demand. They rely on `jose` 6.3.1's
  built-in remote JWKS behaviour, with no custom refresh logic. (D-036, R-2)
  - **SSRF-safe fetching:** every JWKS request goes through the Feature 001 egress via `customFetch`
    (an egress spy sees each fetch), only to `AEN_AGENT_TOKEN_ISSUER_URL`.
  - **Key rotation:** after the issuer restarts with a new key, a new-key token is accepted once the
    cached set is older than `cooldownDuration: 5000`, through jose's unknown-`kid` refresh.
  - **Token expiration (JWT lifetime 300 s, clock tolerance 60 s):** with the controlled clock, a token
    still verifies at `exp` + 59 s (inside the tolerance, given the key is available). It is refused
    (401) at `exp` + 60 s and later, which is up to 360 s after issuance. It is **not** refused
    immediately at `exp`. An old-key token after an issuer restart follows the same window from the
    cached key. None of this is treated as revocation.
  - **Unknown `kid`:** within the 5-second cooldown, an unknown-`kid` token is refused (401) without a
    new fetch. After the cooldown, one re-fetch happens.
  - **Failed JWKS fetch:** a server error or timeout → 401, with no unbounded retries.
  **Done when:** the tests exist, run, and fail until T035.
- [X] T035 [US5] Implement the token verification middleware in `services/agents/src/market/auth.ts`:
  - `jose` `jwtVerify` with `algorithms: ['ES256']`, exact `iss`, `aud` equal to its own AEN Agent ID,
    and `exp`/`nbf` with `clockTolerance: 60` (lifetime 300 s, so the verification window is up to
    360 s after issuance while the key is available);
  - the key set from `createRemoteJWKSet` (`jose` 6.3.1) with `cooldownDuration: 5000`, and
    `customFetch` routed through the Feature 001 egress (configured issuer URL only);
  - jose's built-in caching, cooldown and shared concurrent fetch, used as they are: no custom refresh
    orchestration, no explicit reload coordination and no custom single-flight logic;
  - then the Registry ACTIVE check of `sub`;
  - 401 or 403 with fixed bodies, and `AUTH_ACCEPTED` / `AUTH_REJECTED` events (reason code only).
  (FR-010–FR-012, D-036)
  **Done when:** T034 and T036 pass.
- [X] T036 [P] [US5] Write security tests in `services/agents/test/security/marketAuth.test.ts`:
  - **US-5.1:** missing, malformed, bad-signature, wrong-`iss`, wrong-`aud`, expired, not-yet-valid,
    `alg: none` and HS256 tokens → identical 401 with `WWW-Authenticate: Bearer`, and no negotiation
    row;
  - **US-5.2:** a valid token whose `sub` is not ACTIVE → 403, with no state;
  - a token for another audience is refused;
  - Registry ownership of an origin alone never authenticates a request (FR-011).
  (FR-010–FR-012, SC-005)
  **Done when:** the tests exist, run, and fail until T035.
- [X] T037 [P] [US5] Write unit tests for the token client in
  `services/agents/test/unit/tokenClient.test.ts`: it obtains a token with the owner credential,
  reuses it until fewer than 30 s remain, refreshes, and maps a refusal to `TOKEN_REFUSED` →
  `FAILED`. (C-012, D-036)
  **Done when:** the tests exist, run, and fail until T038.
- [X] T038 [US5] Implement `services/agents/src/personal/tokenClient.ts`. (C-012)
  **Done when:** T037 passes.
- [X] T039 [P] [US5] Write security tests in `services/agents/test/security/boundaries.test.ts`:
  - **US-5.3:** URLs in payload fields are never contacted (egress spy across a full negotiation);
  - **US-5.4:** with a production-like profile, `http://localhost` counterpart endpoints and issuer or
    Registry URLs are refused;
  - **US-5.5:** every JSON-RPC method sent to the Personal Agent → `-32004`, with the payload not
    parsed;
  - outbound calls go only to the Registry, the issuer, or the FR-004-selected endpoint.
  (FR-005, FR-009a, FR-013, SC-006)
  **Done when:** it passes against T028 and T031 to T038.

---

## Phase 5: User Story 2 — Quote and structured offer, with the real catalog (P1) 🎯 MVP

**Goal:** the Market Agent's owner maintains the real catalog. An authenticated quote request returns
a round-0 offer at the current list price, valid five minutes, with no stock check (FR-014–FR-017,
FR-015a, FR-021, FR-027b, C-011, C-015, I-2, I-3).

**Independent test:** after the owner enters a product, a quote request returns a schema-valid `OFFER`
in task state `INPUT_REQUIRED`, and both agents record it.

- [X] T040 [P] [US2] Write security and integration tests in
  `services/agents/test/integration/catalog.test.ts`:
  - the Market Agent's owner (Registry-verified via `GET /v1/owners/me/agents/{marketId}`) can upsert,
    list and remove products;
  - a non-owner credential → uniform 404; unauthenticated → uniform 401;
  - a caller-supplied owner ID field is rejected or ignored as unknown;
  - validation of data-model.md `catalog_product.floor_price_cents` (at most the list price),
    `catalog_product.list_price_cents` (> 0), `catalog_product.stock_quantity` (≥ 0) and
    `catalog_product.product_id`;
  - removal sets `catalog_product.removed_at` (a soft delete) and re-adding clears it;
  - `CATALOG_PRODUCT_UPSERTED` and `CATALOG_PRODUCT_REMOVED` events are recorded;
  - a repository scan finds no product data, seed file or price fixture under `services/agents`
    (outside `test/`).
  (FR-015, FR-015a, I-3, C-011)
  **Done when:** the tests exist, run, and fail until T041.
- [X] T041 [US2] Implement the owner catalog interface in `services/agents/src/market/catalog/`
  (routes per contracts/market-agent-owner.openapi.yaml, with the Registry owner check), and the
  `catalog` CLI in `src/cli/catalog.ts` (USD decimal → exact cents, `--config`). (FR-015a, I-3)
  **Done when:** T040 passes and the routes validate against the OpenAPI contract.
- [X] T042 [P] [US2] Write integration tests for the `limits` CLI in
  `services/agents/test/integration/limits.test.ts`: set and list; data-model.md
  `buyer_limit.max_price_cents` at or above `buyer_limit.target_price_cents`, both > 0; USD only; a
  `BUYER_LIMIT_SET` event. (FR-016)
  **Done when:** the tests exist, run, and fail until T043.
- [X] T043 [US2] Implement `services/agents/src/personal/limits.ts` and `src/cli/limits.ts`. (FR-016)
  **Done when:** T042 passes.
- [X] T044 [P] [US2] Write integration tests for the quote request in
  `services/agents/test/integration/quote.test.ts`:
  - **US-2.1:** `SendMessage` `QUOTE_REQUEST` with all required headers → task
    `TASK_STATE_INPUT_REQUIRED`, `OFFER` round 0 at the current list price, `expiresAt = issuedAt +
    5 min`, `truthLabel LIVE`; a product with `stock_quantity` 0 still quotes, since stock is never
    read (I-2, FR-027b);
  - **US-2.2:** an unknown or removed product → `TASK_STATE_REJECTED` plus `OUTCOME REJECTED /
    PRODUCT_NOT_AVAILABLE`;
  - **US-2.3:** a malformed payload → `-32602 NEGOTIATION_CONTRACT_INVALID` with no rows; missing
    `A2A-Version` → `-32009`; missing extension → `-32008`; two parts → `-32602`;
  - **US-2.4:** a duplicate `messageId` → byte-identical response with no second negotiation, and a
    reused `messageId` with a different payload → `MESSAGE_ID_REUSED`;
  - the buyer identity is taken from the token `sub`;
  - responses validate against the A2A schema and the negotiation schema.
  (FR-006, FR-007, FR-014, FR-015, FR-017, FR-021, D-034, D-035)
  **Done when:** the tests exist, run, and fail until T045 and T046.
- [X] T045 [US2] Implement the Market Agent `SendMessage` handler for `QUOTE_REQUEST` in
  `services/agents/src/market/a2a/`:
  - task and context creation;
  - data-model.md `negotiation.task_id`, `negotiation.buyer_agent_id` (from the token) and
    `offer.expires_at`;
  - `processed_message` idempotency inside the same transaction;
  - events.
  (FR-014–FR-017, FR-021)
  **Done when:** T044 passes.
- [X] T046 [US2] Implement the Personal Agent quote step in `services/agents/src/personal/negotiation/`:
  - an ACTIVE check immediately before sending;
  - the token from T038;
  - `outbound_message` with a reusable `messageId` for retries;
  - the A2A request via the Registry egress POST;
  - response validation and events.
  (FR-002, FR-021, C-008)
  **Done when:** T044's buyer-side assertions pass. An end-to-end quote works in the harness (MVP).

**Checkpoint (MVP):** discovery, authentication and a real quote work end to end between independently
running agents.

---

## Phase 6: User Story 3 — Counteroffers to a final outcome (P1)

**Goal:** the full deterministic negotiation, with the round limits, the final response, expiry,
cancellation, catalog changes, and the mapping of task state and outcome (FR-016–FR-023, FR-027,
FR-027a, I-1, I-2, D-034, D-040).

**Independent test:** scripted catalog values and buyer limits drive each final outcome. Both agents
record the same outcome and terms.

- [X] T047 [P] [US3] Write integration tests for seller-side negotiation in
  `services/agents/test/integration/sellerNegotiation.test.ts`. Each asserts **both layers** (A2A task
  state and negotiation outcome, D-034):
  - **US-3.1:** a counter at or above the floor → `AGREED`, task `COMPLETED`;
  - **US-3.2:** a counter below the floor → midpoint counter, never below the floor, task
    `INPUT_REQUIRED`;
  - **US-3.4 / I-1:** round 3 → final offer with `isFinal = true`; after the final offer, a buyer
    `DECLINE / ROUNDS_EXHAUSTED` → `NO_AGREEMENT`, task `COMPLETED`;
  - **US-3.10:** a fourth counter, or one after the final offer → `ROUND_LIMIT_EXCEEDED` with no
    state change;
  - a non-current offer → `OFFER_SUPERSEDED` with no state change;
  - **US-3.5:** acceptance of an expired offer → `EXPIRED`, task `COMPLETED`;
  - a commercial `REJECTED` (buyer `DECLINE / BUYER_DECLINED`) → task `COMPLETED`;
  - the seller refusing to perform the task (product removed before a new response) → task
    `REJECTED`.
  (FR-017–FR-019, FR-022, D-034)
  **Done when:** the tests exist, run, and fail until T048.
- [X] T048 [US3] Implement the seller negotiation engine in `services/agents/src/market/negotiation/`:
  - counter, accept and decline handling with the T022 rules;
  - data-model.md `negotiation.buyer_rounds_used`, `negotiation.final_response_sent`,
    `negotiation.current_offer_id` and `offer.is_final`;
  - the state machine in data-model.md §4;
  - the outcome payload with the fixed notice.
  (FR-017–FR-019, FR-027, D-034)
  **Done when:** T047 passes.
- [X] T049 [P] [US3] Write integration tests for catalog changes during an active negotiation in
  `services/agents/test/integration/catalogChanges.test.ts`:
  - **US-3.8:** a list or floor price change while an offer is outstanding → the accepted agreement
    uses the original offer terms; the next new seller offer uses the current prices; offer rows are
    unchanged (triggers);
  - **US-3.9:** a removed product → an unexpired offer is still accepted (`AGREED`), while a counter
    needing a new seller response → `REJECTED`, task `REJECTED`;
  - stock changes never affect negotiation, and an agreement never changes `stock_quantity`.
  (FR-027a, FR-027b, I-2)
  **Done when:** it passes against T048.
- [X] T050 [P] [US3] Write integration tests for cancellation and task access in
  `services/agents/test/integration/taskAccess.test.ts`:
  - `CancelTask` on a non-final task → `CANCELED` with `OUTCOME BUYER_CANCELED`, and a repeat is
    idempotent;
  - on a terminal task → `-32002`;
  - `SendMessage` to a terminal task → `-32004`;
  - `GetTask` by another caller → `-32001` (existence not revealed);
  - a `contextId` and `taskId` mismatch → `-32602`.
  (FR-018, FR-022, D-034)
  **Done when:** the tests exist, run, and fail until T051.
- [X] T051 [US3] Implement the Market Agent `CancelTask` and `GetTask` handlers in
  `services/agents/src/market/a2a/`. (FR-018, D-034)
  **Done when:** T050 passes.
- [X] T052 [P] [US3] Write integration tests for expiry in `services/agents/test/integration/expiry.test.ts`:
  - expiry is checked against data-model.md `offer.expires_at` on every access and state change;
  - the in-process sweep (`AEN_EXPIRY_SWEEP_INTERVAL_SECONDS`) persists `EXPIRED` and appends
    `OFFER_EXPIRED` for untouched offers;
  - the sweep resumes after a Market Agent restart;
  - a race between an acceptance and the sweep has one deterministic winner and records one outcome.
  (FR-018, FR-019, D-040)
  **Done when:** the tests exist, run, and fail until T053.
- [X] T053 [US3] Implement the expiry checks and the in-process sweep in
  `services/agents/src/market/expiry.ts`. It is not a separate worker. (D-040)
  **Done when:** T052 passes.
- [X] T054 [P] [US3] Write end-to-end integration tests for the buyer decision loop in
  `services/agents/test/integration/negotiation.test.ts`:
  - **US-3.3:** immediate acceptance when the quote is at or below target; a counter at target
    otherwise; acceptance of a later offer at or below the maximum;
  - the final-response acceptance and `NO_AGREEMENT`;
  - **US-3.6:** an offer above the maximum is never accepted;
  - **US-3.7:** an agreement carries the notice and reports no inventory change;
  - an ACTIVE check before **every** outgoing message (counted through a Registry spy);
  - **C-008:** a counterpart deactivated mid-negotiation → `FAILED / COUNTERPART_NOT_ACTIVE`, with
    `outcome_observed_by = BUYER_ONLY`;
  - an unreachable seller or an invalid response → `FAILED` with a bounded reason and no automatic
    re-negotiation;
  - token refresh during a negotiation.
  (FR-002, FR-016, FR-019, FR-023, FR-027, C-008)
  **Done when:** the tests exist, run, and fail until T055.
- [X] T055 [US3] Implement the Personal Agent decision loop and the `negotiate` CLI in
  `services/agents/src/personal/negotiation/` and `src/cli/negotiate.ts` (exit codes per
  contracts/cli.md). (FR-016, FR-019, FR-023)
  **Done when:** T054 passes.
- [X] T056 [P] [US3] Write concurrency and consistency tests in
  `services/agents/test/integration/concurrency.test.ts`:
  - parallel duplicate `SendMessage` with the same `messageId` → one state transition;
  - independent concurrent negotiations between the same two agents;
  - **SC-003:** both stores record an identical outcome and terms for every finished negotiation;
  - **SC-002:** 10 consecutive runs with identical catalog and limits produce identical message
    sequences and outcomes, using the harness's existing Registry rate-policy test seam.
  (FR-020, FR-021, SC-002, SC-003)
  **Done when:** it passes against T045–T055.

---

## Phase 7: User Story 4 — Observe the lifecycle (P2)

**Goal:** each agent exports its own events, and the `timeline` command merges them chronologically
with truth labels (FR-024, FR-024a, FR-025, FR-026, C-006).

**Independent test:** after a negotiation, the merged timeline shows both agents' events in order,
correlated by negotiation ID, every line `LIVE`, with no secrets.

- [X] T057 [P] [US4] Write integration tests in `services/agents/test/integration/timeline.test.ts`:
  - **US-4.1:** the `events export` NDJSON (read-only, filter by negotiation) from both stores merges
    into chronological order by `occurredAt`, then agent role, then `seq`;
  - **US-4.2:** every line carries `LIVE`, and an input with a missing or unknown label is reported as
    an error;
  - **US-4.3:** no tokens, credentials or keys in exports or output;
  - the table and NDJSON formats are produced;
  - **SC-007:** the outcome and terms are readable from the timeline alone.
  (FR-024, FR-024a, FR-025, FR-026, SC-004, SC-007)
  **Done when:** the tests exist, run, and fail until T058.
- [X] T058 [US4] Implement `services/agents/src/cli/events.ts` and `src/cli/timeline.ts` per
  contracts/cli.md. (FR-024a)
  **Done when:** T057 passes.

---

## Phase 8: Polish and cross-cutting validation

- [X] T059 Write and run the Registry rate-limit demonstration test in
  `services/agents/test/integration/demoRateLimit.test.ts`:
  - the complete quickstart §2 sequence runs against the Registry's **default** per-IP limits (no
    relaxed policy), with the Registry test clock advanced per the quickstart pacing (one negotiation
    at a time, about 10 s apart, at most three per minute). It hits no 429;
  - measure and record the actual Registry reads per negotiation (replacing the plan's estimate of
    about 15);
  - also show that an unpaced burst would be throttled and ends `FAILED` with a bounded reason.
  (D-041, R-3)
  **Done when:** it passes, and the measured read count is written into quickstart §2.
- [X] T060 Write and run an independent-process startup test in
  `services/agents/test/integration/processes.test.ts`:
  - spawn `start:issuer`, `start:market` and `start:personal` as separate child processes, each with
    its own `--config`;
  - an exported process-specific variable in the parent shell makes the child refuse to start
    (D-043);
  - run `negotiate` as a separate process over real loopback HTTP A2A, then `events export` and
    `timeline`;
  - restart the issuer and show that the next negotiation succeeds with a new-key token (jose's
    unknown-`kid` refresh), and that an old-key token is refused after `exp` + 60 s (R-2);
  - restart the Market Agent and show persisted state and resumed expiry.
  (D-036, D-037, D-040, D-043)
  **Done when:** it passes with no leaked child processes or containers.
- [X] T061 [P] Write a security sweep in `services/agents/test/security/secrets.test.ts`. After a full
  negotiation, scan both stores, all exports, the timeline output and the captured logs of every
  process. No owner credential, token, JWS fragment or private key may appear. (FR-026)
  **Done when:** the sweep passes for every store, export and log captured in the integration suites.
- [X] T062 [P] Write a contract audit in `services/agents/test/contract/audit.test.ts`. Every Market
  Agent JSON-RPC response observed across the integration suites validates against the vendored A2A
  v1.0.1 schema, every negotiation payload against `negotiation-v1.schema.json`, and every issuer and
  catalog response against its OpenAPI contract. (FR-006, Constitution XIII)
  **Done when:** every observed response and payload validates, and any violation fails the suite.
- [X] T063 [P] Write `services/agents/README.md`, covering:
  - root-workspace setup, the four isolated configs (D-043) and the start commands;
  - LIVE versus SIMULATED (only physical delivery and fulfillment are `SIMULATED`; development-only
    switches labelled);
  - token timing and issuer restart behaviour: JWT lifetime 300 s, 60 s verification clock tolerance,
    verification possible up to 360 s after issuance while the key is available; a new key on every
    restart; old-key tokens may verify from cache within that window; jose's built-in refresh with a
    5 s cooldown; no revocation guarantee (D-036);
  - the Registry limits and the demo pacing (D-041);
  - the final-LIVE-demonstration prerequisites (D-042);
  - the no-sample-data policy (C-011).
  (Constitution IX, XIII)
  **Done when:** every command in the README is executed once and works as documented, and the LIVE/SIMULATED section matches spec §7.
- [X] T064 [P] Update `specs/002-a2a-agent-interaction-negotiation/quickstart.md` with the real script
  names and commands from T005 and the read count measured in T059, keeping the validation map's
  meaning unchanged. (Constitution XIII)
  **Done when:** the quickstart commands are executed once and the §3 validation map is unchanged in meaning.
- [X] T065 Run the pin and dependency check:
  - Node 26.13.1, `jose` 6.3.1 and the shared dependency versions are identical to the Registry's;
  - no new runtime dependency beyond plan.md (no dotenv, no persistence framework, no A2A SDK);
  - runtime `npm audit --omit=dev` shows 0.
  Record any deviation for owner approval in `docs/decisions/ARCHITECTURE_DECISIONS.md` before
  proceeding. (D-037, D-038, Constitution XII)
  **Done when:** versions match, no unapproved dependency exists, and the runtime audit shows 0; any deviation is recorded for approval.
- [X] T066 Final validation:
  - from the root: typecheck, lint, format and OpenAPI lint for both workspaces;
  - the complete Registry suite (equal to the T001 baseline);
  - the complete agents suite, **twice in a row**, all passing with 0 skipped, no unhandled errors,
    exit code 0, and the container trace showing at most 2 concurrent;
  - record the evidence per acceptance scenario in
    `specs/002-a2a-agent-interaction-negotiation/checklists/evidence.md`.
  Runs only after T001–T065. (Constitution X, SC-001–SC-007)
  **Done when:** both full agents runs and the Registry run meet the stated criteria, and evidence.md lists every spec scenario with its tests.

---

## Dependencies & Execution Order

### Phase dependencies

- **Setup (T001–T007):** T001 → T002 → T003 (the regression gate) → T004. T005 depends on T002. T006
  and T007 depend on T005.
- **Foundational (T008–T029):** depends on T003 and T005.
  - T008 → T009 → T010 (Registry reuse).
  - T011 → T012; T013 → T014 → T015, T016; T017 → T018; T019 → T020; T021 → T022; T023 → T024;
    T025 → T026 (needs T010).
  - T027 → T028 (needs T008, T012, T014, T018).
  - T029 needs T008, T012, T014, T026 and T028.
- **US1 (T030–T031):** needs Phase 2.
- **US5 (T032–T039):** needs Phase 2. T035 needs T034; T038 needs T037; T039 needs T031–T038.
- **US2 (T040–T046):** needs US1 and US5. T041 needs T040; T043 needs T042; T045 needs T044 and T035;
  T046 needs T045, T031 and T038.
- **US3 (T047–T056):** needs US2. T048 needs T047 and T022; T049 needs T048; T051 needs T050; T053 needs
  T052; T055 needs T054 and T048; T056 needs T045–T055.
- **US4 (T057–T058):** needs T018 and at least one finished negotiation (US2; full coverage after US3).
- **Polish (T059–T066):** needs US1–US4. T066 is last.

### Critical path

T001 → T002 → T003 → T005 → T008 → T009 → T010 → T025 → T026 → T029 → T030 → T031 → T034 → T035 →
T044 → T045 → T046 → T047 → T048 → T054 → T055 → T056 → T059 → T060 → T066

### Parallel opportunities

- **Phase 2:** once T008 and T005 are done, the test-and-implementation pairs T011/T012, T013–T016,
  T017/T018, T019/T020, T021/T022, T023/T024 and T027/T028 touch different files and can proceed in
  parallel. T015 and T016 can run in parallel.
- **US5:** T032, T034, T036 and T037 (tests) in parallel. Then T033 and T038 in parallel.
- **US2:** T040, T042 and T044 (tests) in parallel. T041 and T043 in parallel.
- **US3:** T047, T049, T050, T052 and T054 (tests) in parallel. T051 and T053 in parallel with T048.
- **Polish:** T061, T062, T063 and T064 in parallel.

### Parallel example (US3 tests)

```text
T047 sellerNegotiation.test.ts | T049 catalogChanges.test.ts | T050 taskAccess.test.ts |
T052 expiry.test.ts | T054 negotiation.test.ts
```

## Implementation Strategy

1. **Regression-safe foundation:** T001–T003 must show the Registry suite unchanged before any agents
   code exists.
2. **MVP (US1 + US5 + US2):** authenticated discovery and a real quote between independently running
   agents (end of Phase 5).
3. **Full negotiation (US3):** rules, rounds, expiry, cancellation, catalog changes and concurrency.
4. **Observability (US4):** export and timeline.
5. **Polish:** rate-limit demonstration, process-level tests, security sweep, documentation, and the
   final validation run twice.

## Traceability

| Requirement / decision | Tasks |
|---|---|
| FR-001, FR-002, FR-003, FR-004, FR-005 (discovery, card copy, endpoint, no payload URLs) | T025, T026, T030, T031, T039 |
| FR-006–FR-008 (A2A, contract, task state) | T019–T024, T044, T047, T050, T062 |
| FR-009, FR-009a (cards, client-only) | T027, T028, T039 |
| FR-010–FR-012, FR-010b (authentication, issuer) | T032–T038 |
| FR-013 (egress) | T009, T010, T011, T012, T039 |
| FR-014–FR-017, FR-015a (catalog, limits, quote) | T015, T040–T046 |
| FR-018–FR-020 (outcomes, rules, determinism) | T021, T022, T047, T048, T052–T056 |
| FR-021–FR-023 (idempotency, stale, failures) | T044, T045, T046, T047, T054, T056 |
| FR-024–FR-026, FR-024a (events, labels, secrets, timeline) | T017, T018, T057, T058, T061 |
| FR-027, FR-027a, FR-027b (agreement, offers, inventory) | T044, T048, T049, T054 |
| FR-028 (Registry unchanged, never a relay) | T003, T008, T026, T029, T066 |
| SC-001–SC-007 | T060 and T066 (SC-001), T056 (SC-002, SC-003), T057 (SC-004, SC-007), T032 and T036 (SC-005), T039 (SC-006) |
| D-034 | T023, T024, T047, T050, T062 |
| D-035 | T019, T020, T027, T044 |
| D-036 | T032–T035, T037, T060 |
| D-037 | T002, T005, T013–T016, T060, T065 |
| D-038 | T001–T005, T008–T010, T065 |
| D-039 | T027, T028 |
| D-040 | T052, T053, T060 |
| D-041 | T029, T056, T059 |
| D-042 | T063 (documented only; no provider work) |
| D-043 | T006, T011, T012, T013, T030, T032, T060 |
| D-044 | T006, T011, T012, T032 |

## Phase 9: Convergence

- [X] T067 Give the Personal Agent a buyer-initiated cancellation path. It sends A2A `CancelTask` for its own non-final negotiation, records `CANCELED` / `BUYER_CANCELED` observed by both agents, and prints the outcome. **Decision required before implementation:** the trigger is not defined in contracts/cli.md or plan.md (for example a `negotiate cancel <negotiationId>` command, or cancellation when an interrupted `negotiate` exits). Per spec Edge Cases "Buyer cancellation before a final outcome: ends `CANCELED` on both sides" and the spec §4 state machine "buyer cancels → CANCELED". Today the seller side is implemented and tested (T050/T051), but the buyer can neither initiate nor record it (partial)
- [X] T068 Add an automated test in `services/agents/test/integration/startup.test.ts`: a process whose configured port is already in use refuses to start with a clear bind error and exit code 1. Per D-043 and quickstart §3 (D-043 row: "a port in use → clear bind error"). The behaviour was verified manually during convergence (`start:issuer: failed (Error): listen EADDRINUSE …`, exit 1), but no test asserts it (partial)
