# Research — Feature 002: A2A Agent Interaction & Negotiation

**Phase 0 output of `/speckit-plan`, 2026-12-10.** Each item gives a decision, its rationale and the
alternatives considered. All planning choices were approved by the owner on 2026-12-10 and are
recorded as D-034 to D-042.

## R-01 A2A specification provenance (external validation, Q7)

- **Verified source:** `specification/a2a.proto` at A2A commit
  `3303592588e388e62e0f69f701af531d2f4e3991` (tag v1.0.1) was downloaded on 2026-12-10. Its SHA-256,
  `e195bf96ab630c69797851970203e1b2b6b19528f2e9803b7d904b91a5104016`, **matches D-024 exactly**.
- **Specification text:** `docs/specification.md` from the same commit was read for the operation,
  binding, versioning, error and multi-turn semantics.
- **Structural schema:** the vendored v1.0.1 JSON Schema (Feature 001, D-024) was used to check field
  shapes.
- **No invention:** every protocol element used by this plan appears in these sources. Nothing is
  invented.

## R-02 Binding: JSON-RPC 2.0 over HTTP(S) (Q7)

- **Decision:** the Market Agent exposes one A2A interface with `protocolBinding: "JSONRPC"` and
  `protocolVersion: "1.0"`, at `<origin>/a2a/jsonrpc`.
- **Verified facts (spec §9):**
  - JSON-RPC 2.0 over HTTP(S), `Content-Type: application/json`.
  - PascalCase method names: `SendMessage`, `GetTask`, `CancelTask`.
  - Service parameters travel as HTTP headers.
  - Errors use the JSON-RPC error object, with A2A codes in `-32001` to `-32099` (spec §5.4).
- **Rationale:** one endpoint and one method dispatch, which is the smallest surface. The A2A
  interface policy (D-015) and Feature 001's fixture agent already use JSON-RPC.
- **Alternatives:** HTTP+JSON/REST (several paths, same semantics, no advantage here); gRPC (new
  transport and dependency, unjustified for a two-agent demonstration).

## R-03 Operations used (Q7)

| Operation | Use |
|---|---|
| `SendMessage` | Quote request (no `taskId`), then counteroffer, acceptance and decline (with `taskId`) |
| `GetTask` | Personal Agent reconciliation after a lost response; read-only |
| `CancelTask` | Buyer cancellation before a final outcome |

- **Not used:** `SendStreamingMessage`, `SubscribeToTask`, the push-notification operations and
  `GetExtendedAgentCard`. The card declares `streaming: false` and `pushNotifications: false`, so
  their absence is consistent (spec §3.3.4 capability validation).
- **Versioning:** the client MUST send `A2A-Version: 1.0` on every request (spec §3.6.1). The server
  MUST answer `VersionNotSupportedError` for other versions, and an empty header means 0.3, which
  this server does not support (§3.6.2).

## R-04 Multi-turn negotiation as one A2A task (Q7)

- **Verified facts (spec §3.4):**
  - Task IDs are server-generated.
  - A client continues a task by sending a message with the same `taskId`.
  - `INPUT_REQUIRED` is an interrupted state that the client resumes with a new message.
  - Agents MUST reject a mismatched `contextId` and `taskId`, and messages to terminal tasks fail
    with `UnsupportedOperationError`.
  - `messageId` may be used to detect duplicates (§3.3.1).
- **Decision:** one negotiation is one A2A task on the Market Agent. The task is in
  `TASK_STATE_INPUT_REQUIRED` whenever the seller has issued an offer and is waiting for the buyer.
  It ends in a terminal state per R-05.

## R-05 Task-state mapping (approved, D-034; Q7)

A2A states used, with their verified meanings:
- **`INPUT_REQUIRED`:** interrupted; awaiting client input.
- **`COMPLETED`:** finished successfully (terminal).
- **`REJECTED`:** "the agent has decided to not perform the task", at creation or later (terminal).
- **`CANCELED`:** canceled before completion (terminal).
- **`FAILED`:** finished with an error (terminal).

`SUBMITTED`, `WORKING` and `AUTH_REQUIRED` are not used: every message is processed synchronously
within `SendMessage`, and authentication happens before any task exists.

**Two layers (owner refinement, D-034):** the A2A task state represents the protocol task lifecycle,
and the negotiation outcome represents the AEN commercial result. A commercial `REJECTED` (the
negotiation completed and the commercial result is a rejection, for example the buyer declined)
maps to `COMPLETED`. A2A `REJECTED` is used only when the seller refuses to perform the task, for
example because the product is not in the catalog, or was removed before a new seller response
could be produced. The mapping contract and the tests preserve this distinction.

| AEN negotiation state or outcome | A2A task state | Reasoning |
|---|---|---|
| `OFFERED` (seller offer or final counteroffer outstanding) | `INPUT_REQUIRED` | The seller needs the buyer's next move |
| `AGREED` | `COMPLETED` | The negotiation task finished successfully with an agreement |
| `NO_AGREEMENT` | `COMPLETED` | The task concluded as designed; the rules produced no agreement. Not an error |
| `EXPIRED` | `COMPLETED` | Concluded by the expiry rule; not an error |
| Seller refuses to perform the task (product not in catalog, or removed before a new seller response) — outcome `REJECTED` | `REJECTED` | The seller decides not to perform the task, which is exactly the A2A meaning |
| Commercial rejection, for example the buyer declines an offer — outcome `REJECTED` | `COMPLETED` | The negotiation task completed; the commercial result is a rejection |
| `CANCELED` (buyer `CancelTask`) | `CANCELED` | Direct correspondence |
| `FAILED` (seller-side processing error) | `FAILED` | Direct correspondence |

- **Outcome in the payload:** the AEN outcome is always carried in the negotiation payload (R-07),
  so an observer never needs to infer it from the task state (FR-008).
- **Buyer-only failures:** failures the Market Agent never observes (counterpart not ACTIVE before
  sending, unreachable seller) are recorded `FAILED` on the Personal Agent only. Each record states
  which side observed what (spec §4).

## R-06 Error mapping (Q7)

| Situation | Response |
|---|---|
| Missing, invalid, expired or wrong-audience agent token | HTTP 401 with `WWW-Authenticate: Bearer`, one fixed body, before JSON-RPC processing (spec §3.3.2 authentication errors; §7.4) |
| Valid token, caller not ACTIVE in the Registry | HTTP 403 with one fixed body (authorization error) |
| Unsupported or missing `A2A-Version` | `VersionNotSupportedError` `-32009` |
| Request without the required negotiation extension | `ExtensionSupportRequiredError` `-32008` |
| Unknown `taskId`, or a task belonging to another caller | `TaskNotFoundError` `-32001`. Existence is not revealed (§3.3.2) |
| Message to a terminal task | `UnsupportedOperationError` `-32004` (§3.1.1) |
| `CancelTask` on a terminal task | `TaskNotCancelableError` `-32002` |
| Invalid negotiation payload, wrong round, superseded offer, fourth counteroffer, unknown contract version | `InvalidParamsError` `-32602`, with a `google.rpc.ErrorInfo` detail whose `reason` is the stable AEN code (`OFFER_SUPERSEDED`, `ROUND_LIMIT_EXCEEDED`, `NEGOTIATION_CONTRACT_INVALID`, …). No state change |
| Inbound message to the Personal Agent | `UnsupportedOperationError` `-32004` for every method (client-only) |
| Unparseable JSON, or not a JSON-RPC request | `-32700` / `-32600` |

All JSON-RPC codes above are verified against the spec's §5.4 error-code table (`-32001` to
`-32009`) and the standard JSON-RPC codes (§9.5).

## R-07 Negotiation payload as an A2A extension (Q9)

- **Verified facts (spec §4.6):**
  - Agents declare extensions in `AgentCard.capabilities.extensions[]` (`uri`, `description`,
    `required`).
  - Clients opt in with the `A2A-Extensions` service parameter, sent as an HTTP header.
  - Messages list the extensions they use in `Message.extensions[]`.
  - A `Part` carries structured JSON in its `data` field, with an optional `mediaType`.
- **Decision:**
  - The AEN negotiation contract is an A2A extension, `required: true`, declared in the Market
    Agent's card.
  - Every negotiation message carries exactly one `Part` with `data` holding the negotiation
    payload and `mediaType: "application/json"`.
  - The message lists the extension URI in `Message.extensions`, and the client sends
    `A2A-Extensions: <uri>`.
  - A request without the extension fails with `ExtensionSupportRequiredError` (`-32008`), a
    defined A2A error.
  - The payload is versioned inside the data (`contract`, `version`) and defined by
    `contracts/negotiation-v1.schema.json`.
- **Extension URI (approved, D-035):** `urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72`, one stable
  UUID URN generated 2026-12-10. It needs no hosted domain or endpoint, and it is used unchanged in
  every Agent Card, `A2A-Extensions` header, `Message.extensions` entry, the schema `$id` and tests.
  The extension is specified in `contracts/negotiation-extension.md`.
  - **Alternatives considered:** a named URN such as `urn:aen:…` (not adopted by the owner, who chose
    `urn:uuid:`); a GitHub URL to the schema file (ties the identifier to repository hosting).
- **Alternatives considered for the payload:** a text part with embedded JSON (loses typing);
  message `metadata` (meant for extension context, not primary content).

## R-08 Agent Card security declaration (FR-010)

- **Verified shapes (normative proto and schema):**
  - `AgentCard.securitySchemes` is a map from name to `SecurityScheme`.
  - The bearer variant is `{"httpAuthSecurityScheme": {"scheme": "Bearer", "bearerFormat": "JWT"}}`.
  - `AgentCard.securityRequirements` is an array of `{"schemes": {"<name>": {"list": []}}}`.
- **Discrepancy found:** the spec's own sample card (§8.5) uses an older field name, `security`. The
  normative proto and the pinned schema use `securityRequirements`, and the plan follows those.
- **Decision:** the Market Agent's card declares the scheme `aenAgentToken`, of type HTTP bearer
  with format JWT, and requires it for every request. The card carries no commercial data (D-011).

## R-09 Local token issuer and agent tokens (C-001, C-012)

- **Decision:** a small local service with two endpoints:
  - `POST /v1/agent-tokens`: owner-authenticated issuance;
  - `GET /.well-known/jwks.json`: the public verification keys.
- **Owner authentication and ownership, reusing the Registry (C-012):**
  - The issuer forwards the caller's `Authorization` header to the Registry's existing owner endpoint,
    `GET /v1/owners/me/agents/{agentId}`.
  - It issues a token only if the Registry answers 200 with `status: ACTIVE`. Any other answer gets a
    uniform refusal.
  - This reuses Feature 001's owner authentication (OIDC/JWT, or the guarded local mock principal) and
    its owner-scoped lookup, which returns the same 404 for unknown and non-owned agents.
  - A caller-supplied owner ID is never accepted, and no new identity system is created.
  - The audience agent must also be ACTIVE, checked through the public profile.
- **Token format:** a JWT signed with ES256, using the already pinned `jose` 6.3.1 library.
  - **Claims:** `iss` (the issuer's configured base URL), `sub` (the caller's canonical AEN Agent
    ID), `aud` (the Market Agent's canonical AEN Agent ID, audience-bound by identity, not URL),
    `iat`, `nbf`, `exp`, `jti`. No owner identifiers or personal data.
  - **Lifetime (approved, D-036):** `exp = iat + 300 s`, with a 60 s verification clock tolerance,
    so a token can verify for up to 360 s after issuance while its key is available. The 300 seconds is the same as the offer validity, so a token never
    outlives the window it serves. The client fetches a new token before its next message when fewer
    than 30 seconds remain.
- **Signing key (approved, D-036):** a new ES256 key pair is generated in memory at every issuer
  start-up. The private key is never persisted, written to disk or logged. Clients obtain a fresh
  token per negotiation and before expiry.
  - **Alternative:** a persisted key file. Rejected: it adds key storage with no demonstration
    benefit.
- **Verification by the Market Agent:**
  - It fetches JWKS from its configured issuer URL, never from a token or caller value, so this is no
    SSRF path.
  - **Built-in jose behaviour, used as is (D-036):** `createRemoteJWKSet` with
    `cooldownDuration: 5000`, with its HTTP routed through the Feature 001 egress via `customFetch`.
    No custom refresh orchestration. Observed in the installed `jose` 6.3.1:
    - the key set is cached (default `cacheMaxAge` 10 minutes, not changed);
    - on an unknown `kid` it re-fetches only when the cached set is older than the cooldown;
    - concurrent fetches share one request.
  - **After an issuer restart:**
    - **Old-key tokens** can remain verifiable with the cached public key until `exp` plus the 60 s
      clock tolerance, up to 360 s after issuance, unless a refresh has already replaced the cached
      set.
    - **New-key tokens** are verified through jose's normal unknown-`kid` refresh.
    - **No revocation guarantee:** no immediate revocation is claimed.
  - **Why 5 s:** an AEN demonstration choice, so that the unknown-`kid` refresh can happen within
    seconds of a restart. It is not jose's recommendation (its default is 30 s).
  - It checks signature, `alg` (ES256 only), `iss`, `aud` (its own Agent ID), `exp`, `nbf` (60-second clock tolerance) and `sub` format.
  - It then calls `GET /v1/agents/{sub}`: 200 means ACTIVE.
- **Trust boundary:** the issuer is the local demonstration's trust anchor for agent identity, not a
  production identity provider. Compromise of the issuer or key means agents can be impersonated
  (spec §6).

## R-10 Per-agent persistence: built-in SQLite (approved, D-037)

- **Decision:** each agent persists its state in its own SQLite file through Node's built-in
  `node:sqlite` module (verified in Node 26.13.1: SQLite 3.54.1, no experimental warning). There is
  no new dependency and no extra server.
- **Settings:** WAL journal mode, so an agent's server process and its CLI can share the file.
  Append-only event tables are enforced by triggers that reject `UPDATE` and `DELETE`.
- **Rationale:** agents are owner-operated and independently runnable (Constitution V, spec §3). A
  per-agent file fits that model and keeps local runs and tests infrastructure-free.
- **Alternatives:**
  - PostgreSQL, one database per agent: consistent with the Registry, but it couples agent runtimes
    to a shared server and adds operations work.
  - A JSON-lines file: no transactions, so idempotency and state integrity would be weak.
- **Runtime pin:** the agents' Node.js runtime is pinned to 26.13.1 (`.node-version` and the agents
  package's `engines`, with `engine-strict`).
- **Known technology consideration:** the Node 26.13.1 documentation marks `node:sqlite` as
  "Stability: 1.2 – Release candidate" (checked against `doc/api/sqlite.md` at tag v26.13.1). The API
  could still change before it becomes stable, so it is used through a few small store helpers. No
  persistence framework is introduced.
- **Required tests:** persistence across process restart, concurrent access (a server process and a
  CLI on one database), transaction atomicity and rollback, append-only enforcement, and idempotent
  replay after restart.

## R-11 Reusing Feature 001 code (approved, D-038)

- **Need:** the agents make outbound HTTP requests to verified endpoints and must use the Feature 001
  egress protections (FR-013: resolve once and pin, peer verification, no redirects, IANA
  special-purpose and AEN deny lists, loopback-only localhost). They also reuse the A2A
  interface-policy checks (FR-004) and the vendored data files.
- **Decision:** introduce npm workspaces at the repository root (`services/*`).
  - `services/registry` exposes its egress, interface-policy and origin-normalization modules through
    an explicit `exports` map, with no change to their behaviour.
  - The new `services/agents` package imports them. One `package-lock.json` at the repository root
    replaces the Registry's own lockfile.
  - **Preserved:** the Registry's scripts, behaviour, dependencies and tests. Its test suite must stay
    green after the migration.
  - **Setup instructions:** dependencies are installed once from the repository root (`npm ci`), and
    scripts run with `npm run <script> -w services/registry` or `-w services/agents`. The Registry
    README is updated when the workspace is created, so the documentation does not describe a layout
    that does not exist yet (Constitution XIII).
- **Alternatives:**
  - Copy the modules: they would diverge from the reviewed SSRF controls.
  - A separate shared package: more files moved, with no added benefit at this size.
- **Generalization needed:** the Feature 001 production fetcher is shaped around a GET of the Agent
  Card. The agents need a POST to the A2A endpoint through the same pinned connector and address
  policy, so the connector gains an additive JSON POST variant. It lives inside the same egress module,
  so the security controls keep a single reviewed source. The existing GET path, its behaviour and its
  tests are unchanged.

## R-12 Registry calls and rate limits

- **Calls per negotiation:**
  - Personal Agent: 1 discovery call plus 1 ACTIVE check before each outgoing message, up to 5.
  - Issuer: 1 owner lookup plus 1 audience check per token.
  - Market Agent: 1 public-profile check per inbound request.
  - Total: roughly 15 public reads, plus owner lookups.
- **Constraint:** the Registry's public-read limit is per IP (20 per 10 s, 60 per 60 s; D-022). All
  local processes share `127.0.0.1`. One negotiation fits, but ten back-to-back demonstrations
  within a minute would exceed it.
- **Decision:**
  - Tokens are reused until near expiry.
  - Automated tests run the Registry in-process with an injected, relaxed public-read policy (an
    existing Feature 001 test seam), so SC-002's ten consecutive runs do not hit the limit.
  - The interactive demonstration is paced normally.
  - No caching of ACTIVE status, because FR-002 and C-008 require a current check.
  - **Approved (D-041):** the Registry's per-IP limits stay unchanged. The quickstart documents them
    and sequences the demonstration to stay within them; the Registry's controls are not weakened.

## R-13 Deterministic rounding (FR-019)

- **Decision:** all amounts are integer cents.
  - The buyer's halfway value is `floor((previousCounter + sellerOffer) / 2)`, capped at its maximum.
  - The seller's midpoint is `ceil((previousOffer + counter) / 2)`, raised to its floor.
- **Rationale:** each side rounds in its own favour without ever crossing its limit.
- **Verification:** worked cases in the spec checklist and clarifications. The rule produces the
  approved outcomes, including the round-3 final response.

## R-14 Catalog management interface (C-011, I-3)

- **Decision:** the Market Agent's owner interface lives under `/owner/v1/catalog/...`, on the agent's
  HTTP server but outside the A2A endpoint. It requires an owner bearer credential.
  - **Authority check:** the Market Agent forwards that credential to the Registry's
    `GET /v1/owners/me/agents/{marketAgentId}`. A 200 means the caller is the owner of the agent's
    canonical ID, in any state.
  - **Client:** a thin `catalog` CLI.
  - **Removal:** a soft delete (`removed_at`), so already-issued offers keep resolving their product
    (I-2).
- **Alternative:** a CLI writing the SQLite file directly. Rejected: authority would rest on
  filesystem access instead of the Registry owner check that I-3 requires.

## R-15 Timeline CLI (C-006)

- **Decision:** each agent provides an `events export` command. It writes its own append-only events
  as NDJSON and is read-only on its store.
- **Merge:** a `timeline` command merges any number of exports by `occurredAt` (then source and
  sequence), filters by negotiation ID, and prints one chronological table with the source agent,
  event type, summary and truth label.
- **No new server surface:** no inbound endpoint is added to the client-only Personal Agent, and there
  is no central event service.
- **Alternative:** agents serve event APIs. Rejected: it adds inbound surface to the Personal Agent.

## R-16 Personal Agent minimal card and endpoint (C-005)

- **Decision:** the Personal Agent serves `/.well-known/agent-card.json` with:
  - one JSON-RPC interface at `<origin>/a2a/jsonrpc` with `protocolVersion: "1.0"`, which Feature 001
    requires;
  - `skills: []` (Feature 001's validation requires only an array);
  - no security requirements for business use, because it accepts no business requests.
- **Endpoint behaviour:** every inbound JSON-RPC method returns `UnsupportedOperationError` `-32004`.
- **Run modes:**
  - `personal-agent serve` serves the card and the refusal endpoint.
  - `personal-agent negotiate` runs one outbound negotiation as a client. Both share the agent's
    store.

## R-17 Toolchain

- **Reused from Feature 001 (D-009):**
  - Node.js 26, TypeScript 6, Fastify 5, `undici`, `jose`, `pino` (redaction), `ajv` (2020-12).
  - Vitest and Testcontainers: tests reuse the Registry in-process with PostgreSQL.
  - `tsx` for local start scripts (D-033).
- **New dependencies:** none. Storage uses the built-in `node:sqlite`.

## R-18 Isolated per-process configuration (D-043, D-044)

- **Verified on Node 26.13.1:**
  - Node's built-in `--env-file` loads a file, but **does not override variables already exported
    in the shell**. A shell `AEN_HTTP_PORT=9999` beat the file's `8081`, so `--env-file` alone cannot
    prevent accidental sharing.
  - The built-in `util.parseEnv` parses a file into a separate object with no warning, which allows
    explicit precedence and conflict detection.
- **Decision:**
  - Each process takes `--config <file>` and parses it with `util.parseEnv`.
  - Process-specific keys must be in the file and absent from the shell, otherwise the process
    refuses to start, naming the key.
  - Shared keys may come from either source; conflicting values mean refusal.
  - No dotenv or other dependency.
- **Additional safeguards:** store identity binding (data-model.md §0); refusal of self-negotiation and
  of `agentId = audienceAgentId`; credential-bearing files must be mode 0600; a port conflict fails
  at bind.
- **Token issuer variable (D-044):** `AEN_AGENT_TOKEN_ISSUER_URL` is the one name in all three
  processes. It is the issuer's `iss`, the Market Agent's trusted issuer (JWKS source) and the
  Personal Agent's token source. The Registry's `AEN_AUTH_ISSUER_ALLOWLIST` (OIDC owner
  authentication) is unchanged.
