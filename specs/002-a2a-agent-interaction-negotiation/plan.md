# Implementation Plan: A2A Agent Interaction & Negotiation

**Branch**: `feature/002-a2a-agent-interaction-negotiation` | **Date**: 2026-12-10 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification from `specs/002-a2a-agent-interaction-negotiation/spec.md` (clarified;
decisions C-001 to C-016 and I-1 to I-3 in [clarifications.md](clarifications.md); planning decisions
approved 2026-12-10 and recorded as D-034 to D-042)

> **Amendment (D-058, 2026-12-22; approved, not implemented):** C-003 is amended; see the
> [security bootstrap](contracts/agent-cards.md#security-bootstrap-d-058). This plan describes what was built.

## Summary

Two independently running agents, a client-only **Personal Agent** and a **Market Agent**,
negotiate the USD price of a product from the Market Agent's real, owner-maintained catalog. They
talk directly over **A2A v1.0.1** (JSON-RPC binding, standard `SendMessage` / `GetTask` /
`CancelTask`), after discovering each other through the existing Feature 001 Registry.

- **Authentication:** every request carries a short-lived ES256 agent token from a small **local
  token issuer**. The issuer issues only to the agent's owner, as verified through the Registry's
  existing owner API. The Market Agent validates the token and the caller's current ACTIVE status.
- **Negotiation data:** quotes, offers, counteroffers and outcomes follow a versioned JSON contract,
  carried as an A2A extension data part. No A2A fields or states are invented.
- **Records:** each agent keeps its own state and append-only event records in its own built-in
  SQLite store. A CLI merges both agents' records into one timeline.
- **Truth labels:** everything in this feature is `LIVE`. Only physical delivery and fulfillment, which
  are not part of this feature, are `SIMULATED`.

## Technical Context

**Language/Version**: TypeScript 6 on Node.js, with the agents' runtime pinned to **26.13.1** (D-037;
Feature 001 baseline D-009).
**Primary Dependencies**: no new dependencies (research R-17). Reused:
- Fastify 5 (HTTP);
- `undici` through the Feature 001 egress module (pinned connector; D-014, D-025);
- `jose` 6.3.1 (ES256 signing and verification, remote JWKS);
- `ajv` 8.20 (JSON Schema 2020-12, for the negotiation contract and A2A message checks);
- `pino` (redacted logs);
- the built-in `node:sqlite` (per-agent stores);
- `tsx` (local start scripts, D-033).
**Storage**: one SQLite database per agent through built-in `node:sqlite`, in WAL mode, with append-only
triggers (D-037). Known consideration: Node 26.13.1 documents `node:sqlite` as "Stability: 1.2 – Release
candidate", so it is isolated behind small store helpers. The issuer has no storage (in-memory key). The Registry stores nothing new.
**Testing**: Vitest projects (unit, integration, contract, security), as in Feature 001.
- Integration tests run the Feature 001 Registry in-process (Testcontainers PostgreSQL), plus the
  issuer and both agents on loopback ports.
- The external-network guard is active.
- No external network, DNS, wallets, funds or LLMs.
**Target Platform**: local developer machine for development. For the final LIVE demonstration,
owner-run HTTPS origins with real DNS ownership (C-016).
**Project Type**: a new package `services/agents` with three runnable processes (issuer, Market Agent,
Personal Agent) and CLIs, beside the existing `services/registry`.
**Performance Goals**: one full negotiation in under 30 s after start-up (SC-001); processing is
synchronous per message.
**Constraints**:
- Registry public-read limit of 20 per 10 s and 60 per 60 s per IP (research R-12).
- Five-minute offer and token validity.
- Deterministic decisions (FR-020).
- No commercial data in Agent Cards (D-011).
- Pinned A2A v1.0.1 with `protocolVersion "1.0"` (D-024).
**Scale/Scope**: two agents, one issuer, a small owner-entered catalog, one product line per
negotiation, at most three counteroffer rounds.

## Constitution Check

*Gate before Phase 0; re-checked after Phase 1 design.*

| Principle | Status | Evidence |
|---|---|---|
| I. Demonstration-first | ✅ | Three small processes and CLIs; no marketplace platform, dashboard, broker or cloud |
| II. Specification before implementation | ✅ | Spec clarified (16 decisions plus 3 interpretations); this plan adds no behaviour. Open items are listed in §9 |
| III. Human ownership and explicit authority | ✅ | Ownership comes from Registry authentication for token issuance (C-012) and catalog changes (I-3), never from caller-supplied IDs. Buyer limits and floor prices are enforced in deterministic code |
| IV. Portable agent identity | ✅ | Tokens name the canonical AEN Agent ID. Endpoints come from the Registry and are mappings, not identity |
| V. Cloud-agnostic participation | ✅ | Each agent is independently runnable with its own store. Nothing requires AEN-hosted runtime |
| VI. Protocol composition | ✅ | A2A only, used as specified. No AP2, x402, MCP or settlement. Agreements make no payment or order claims |
| VII. Security by deterministic enforcement | ✅ | Real signature verification, Registry ACTIVE checks, SSRF-safe egress reused from Feature 001, idempotent messages, schema validation of untrusted input, no URLs from payloads |
| VIII. Financial safety (non-negotiable) | ✅ | No wallets, funds, mainnet, payment providers or paid infrastructure. Tests are local only |
| IX. Observable and honest | ✅ | Append-only per-agent events with truth labels; combined timeline. Only delivery is `SIMULATED`; development-only switches are labelled; Feature 001 evidence is kept |
| X. Testable requirements | ✅ | quickstart.md §3 maps each scenario to test levels, including security and concurrency |
| XI. Minimal justified architecture | ✅ | One new package. The issuer is a separate process only because the spec defines it as a separate trust anchor. Workspaces (D-038) reuse reviewed egress code rather than copying it. The expiry sweep runs inside the Market Agent (D-040). See Complexity Tracking |
| XII. Decision traceability | ✅ | All planning decisions approved and recorded as D-034 to D-042. Open items are recorded in §9 (risks) |
| XIII. Documentation and implementation aligned | ✅ | Contracts written before implementation; quickstart marks commands as defined but not yet existing |

**Gate result:** passes. All planning decisions are approved (D-034 to D-042). Task generation needs
the owner's separate approval.

## Project Structure

### Documentation (this feature)

```text
specs/002-a2a-agent-interaction-negotiation/
├── spec.md                 # clarified specification
├── clarifications.md       # owner decisions C-001..C-016, I-1..I-3
├── plan.md                 # this file
├── research.md             # Phase 0: A2A validation and technical decisions
├── data-model.md           # Phase 1: per-agent stores, state machine, token claims
├── quickstart.md           # Phase 1: validation guide
├── contracts/
│   ├── a2a-mapping.md                  # operations, headers, task-state and error mapping
│   ├── negotiation-v1.schema.json      # versioned negotiation payload (JSON Schema 2020-12)
│   ├── agent-cards.md                  # Market and Personal Agent cards (technical only)
│   ├── token-issuer.openapi.yaml       # local issuer API
│   ├── market-agent-owner.openapi.yaml # owner-only catalog interface
│   └── cli.md                          # processes and commands
└── checklists/requirements.md
```

### Source Code (repository root)

```text
package.json                     # NEW (D-038): npm workspaces ["services/*"]; one root package-lock.json
.node-version                    # NEW (D-037): 26.13.1
services/
├── registry/                    # Feature 001, unchanged in behaviour
│   └── package.json             # adds an "exports" map for egress, a2a and origin modules (D-038);
│                                #   scripts, dependencies and tests unchanged
└── agents/                      # NEW package (Feature 002)
    ├── package.json             # engines.node 26.13.1; scripts: start:issuer, start:market, start:personal, catalog,
    │                            #          limits, negotiate, events, timeline; lint, typecheck, tests
    ├── config/                  # issuer.env.example, market.env.example, personal.env.example, catalog.env.example
    │                            #   placeholders only (D-043); real *.env files git-ignored
    ├── .gitignore               # ignores config/*.env, keeps config/*.env.example
    ├── src/
    │   ├── shared/
    │   │   ├── config.ts            # --config file via util.parseEnv, shell-export refusal, profiles,
    │   │   │                        #   startup guard (Feature 001 rules) (D-043, D-044)
    │   │   ├── registryClient.ts    # discovery, public profile (ACTIVE), owner lookup
    │   │   ├── negotiation/         # contract types, schema validation, deterministic rules (pure)
    │   │   ├── a2a/                 # JSON-RPC envelope, headers, error mapping (contracts/a2a-mapping.md)
    │   │   ├── egress.ts            # outbound A2A POST via the Feature 001 pinned connector
    │   │   ├── store/               # node:sqlite helpers, migrations, append-only triggers
    │   │   └── events.ts            # event writer and export (truth label LIVE)
    │   ├── issuer/                  # token issuer: owner check via Registry, ES256 signing, JWKS
    │   ├── market/                  # A2A server, token verification, negotiation engine,
    │   │                            # catalog owner interface, expiry sweep, card
    │   ├── personal/                # client-only: card + refusing endpoint, negotiation client,
    │   │                            # buyer limits
    │   └── cli/                     # catalog, limits, negotiate, events, timeline
    └── test/                        # unit, integration, contract, security
```

**Structure decision:** one new package with separate entry points. Agents and issuer stay separately
runnable processes with separate stores. They share code but never share state. The Registry
package stays the AEN platform service and is only given an `exports` map.

## 5. Configuration (per process)

The names follow the Feature 001 conventions (D-020) and were approved with D-038 and D-044. Local-only
switches default to off and are refused in production-like profiles by the same guard logic as
Feature 001. "Required" means the process refuses to start without a value. Secrets are never logged.

**Per-process configuration (D-043):**
- **Own file:** each process (issuer, Market Agent, Personal Agent, and each CLI invocation) is
  started with `--config <file>` naming its own env file. The file is parsed with Node's built-in
  `util.parseEnv`; no dotenv or other configuration dependency.
- **Process-specific keys:** these are marked **P** in the table. They must be in that file and must
  not also be exported in the shell; a shell export makes the process refuse to start, naming the
  key. This was verified on Node 26.13.1: `--env-file` alone does not override shell exports.
- **Shared keys:** these are marked **S**. They may come from the file or the shell. If both define
  one with different values, the process refuses to start.
- **Cross-process safeguards:**
  - the store records its role and agent ID at creation, and a mismatch means refusal;
  - no self-negotiation;
  - the issuer refuses `agentId = audienceAgentId`;
  - a port in use fails at bind.
- **Secrets:** a config file containing `AEN_OWNER_CREDENTIAL` must be mode 0600. Real config files
  are git-ignored; only placeholder `.example` files are committed.

| Variable | Kind | Used by | Purpose | Default |
|---|---|---|---|---|
| `AEN_ENVIRONMENT_PROFILE` | S | issuer, market, personal | `production`, `staging`, `local` or `test` | `production` (missing or unknown means production) |
| `AEN_LOCAL_DEVELOPMENT_ENABLED` | S | issuer, market, personal | Allows `http://localhost` peers and origins (local/test only) | `false` |
| `AEN_REGISTRY_URL` | S | issuer, market, personal | Registry base URL (configured, never taken from messages) | none (required) |
| `AEN_AGENT_TOKEN_ISSUER_URL` | S | issuer, market, personal | **Issuer:** its canonical issuer URL, used as the JWT `iss`. **Market:** the issuer it trusts and whose JWKS it retrieves. **Personal:** the issuer it requests tokens from (D-044) | none (required) |
| `AEN_LOG_LEVEL` | S | issuer, market, personal | Pino log level | `info` |
| `AEN_HTTP_HOST` | P | issuer, market, personal (`serve`) | Listen host | `127.0.0.1` |
| `AEN_HTTP_PORT` | P | issuer, market, personal (`serve`) | Listen port | issuer `8090`, market `8081`, personal `8082` (Registry keeps `8080`) |
| `AEN_AGENT_ID` | P | market, personal | This agent's canonical AEN Agent ID | none (required) |
| `AEN_AGENT_ORIGIN` | P | market, personal | This agent's registered origin (card URLs) | none (required) |
| `AEN_AGENT_STORE_PATH` | P | market, personal, `events`/`limits` CLIs | The agent's SQLite database file | none (required; no implicit location) |
| `AEN_AGENT_NAME`, `AEN_AGENT_DESCRIPTION`, `AEN_AGENT_VERSION` | P | market, personal | Card text, owner-chosen | none (required) |
| `AEN_EXPIRY_SWEEP_INTERVAL_SECONDS` | P | market | Interval of the in-process expiry sweep (D-040) | `30` |
| `AEN_OWNER_CREDENTIAL` | P | personal (`negotiate`), `catalog` CLI | The owner's Registry credential (secret) | none (required where used) |
| `AEN_MARKET_AGENT_URL` | P | `catalog` CLI | The Market Agent the owner CLI manages | none (required) |

**Naming check against the Registry's configuration** (`services/registry`, D-020):
- **Shared generic names, same meaning:** `AEN_ENVIRONMENT_PROFILE`, `AEN_LOCAL_DEVELOPMENT_ENABLED`,
  `AEN_HTTP_HOST`, `AEN_HTTP_PORT` and `AEN_LOG_LEVEL` are also read by the Registry. They are kept
  (D-043). The agents' per-process configuration files and the shell-export refusal prevent
  accidental sharing of process-specific values.
- **Token issuer:** `AEN_AGENT_TOKEN_ISSUER_URL` is the single name in all three processes (D-044).
  It is distinct from the Registry's `AEN_AUTH_ISSUER_ALLOWLIST`, which stays unchanged for OIDC owner
  authentication.
- **No collisions:** no other name is shared. In particular `DATABASE_URL`, the `AEN_AUTH_*`,
  `AEN_REPLAY_SECRET_*`, `AEN_CURSOR_SIGNING_KEY` and `AEN_DNS_SIMULATED_*` names are not used by
  the agents.

## 6. Architecture and components

```text
                    ┌──────────────────────── AEN Registry (Feature 001, unchanged) ───────────┐
                    │ discovery GET /v1/agents?skillId=…   public profile GET /v1/agents/{id}    │
                    │ owner lookup GET /v1/owners/me/agents/{id}  (owner auth)                   │
                    └──────▲──────────────────▲────────────────────────────▲─────────────────────┘
          discovery, ACTIVE│      owner + ACTIVE│ checks          ACTIVE (caller), owner│(catalog)
                    ┌──────┴───────┐   ┌──────┴───────────┐          ┌───────────────┴──────────┐
                    │Personal Agent│──▶│ Local token issuer│ JWKS ◀──│        Market Agent       │
                    │ (client-only)│   │ ES256, in-memory  │─────────▶│ A2A JSON-RPC /a2a/jsonrpc│
                    │ own SQLite   │   └───────────────────┘          │ owner API /owner/v1/...  │
                    │ events, limits│                                  │ own SQLite: catalog,     │
                    └──────┬───────┘ A2A SendMessage (Bearer agent token, A2A-Version 1.0)  │ negotiations, events     │
                           └──────────────────────────────────────────────────────────────▶└──────────────────────────┘
       timeline CLI ◀── events export (each agent, own store)
```

- **Registry (existing):** discovery and identity only. It is never in the A2A message path (FR-028).
- **Local token issuer:** `POST /v1/agent-tokens` forwards the owner credential to the Registry's owner
  lookup, then signs (research R-09). `GET /.well-known/jwks.json`.
- **Market Agent:**
  - A2A server: verifies the token, checks the caller's ACTIVE status, checks the version and
    extension, ensures idempotency, then runs the negotiation engine.
  - Catalog owner interface, with Registry-verified owner authority (R-14).
  - Expiry sweep: on access, and periodically, it moves outstanding expired offers to `EXPIRED`.
- **Personal Agent:**
  - `serve` (card plus the refusing endpoint);
  - `negotiate` client: discovery, then endpoint selection from the Registry copy, then token, then
    ACTIVE check before each message, then rules;
  - buyer limits command.
- **Negotiation rules:** pure, deterministic functions shared by both agents (data-model.md §4,
  research R-13). Unit-tested exhaustively.
- **Timeline:** each agent exports its events; the merger orders and prints them (R-15).

## 7. Interaction flow (one negotiation)

1. **Discovery:** the Personal Agent calls `GET /v1/agents?skillId=grocery-price-negotiation` and
   selects a Market Agent. It records `COUNTERPART_DISCOVERED` and the seller's ownership label.
2. **Validation:** it calls `GET /v1/agents/{marketId}` (ACTIVE) and selects the JSON-RPC
   `protocolVersion "1.0"` interface from the verified card copy (FR-003, FR-004).
3. **Token:** it calls `POST {issuer}/v1/agent-tokens {agentId: personalId, audienceAgentId:
   marketId}` with its owner credential. The issuer checks with the Registry and returns the token.
4. **Quote request:** an ACTIVE check, then `SendMessage` (QUOTE_REQUEST).
   - The Market Agent verifies the token (JWKS, `iss`, `aud` = marketId, `exp`) and calls
     `GET /v1/agents/{personalId}` for the ACTIVE check.
   - It then creates the task and answers `INPUT_REQUIRED` with the round-0 OFFER at the current list
     price.
5. **Decision loop:** the Personal Agent decides (accept, counter, or decline after the final offer).
   Before each message it runs an ACTIVE check and refreshes the token if needed. Each response
   carries the new state.
6. **Finish:** both agents record `NEGOTIATION_FINISHED` with the same outcome. The task is terminal
   per the mapping (contracts/a2a-mapping.md §4).

## 8. Security design

- **Token validation:** ES256 only, key from the configured issuer's JWKS, exact `iss`, `aud` equal
  to the Market Agent's own ID, `exp`/`nbf` with a 60 s clock tolerance (JWT lifetime 300 s, so verification is possible up to
  360 s after issuance while the key is available), then a Registry ACTIVE check of `sub`.
  - **JWKS (D-036):**
    - `jose` `createRemoteJWKSet` with `cooldownDuration: 5000`, and all JWKS HTTP through the
      Feature 001 egress via `customFetch`.
    - jose's built-in caching, cooldown and concurrent-fetch handling are used as they are, with no
      custom refresh logic.
    - **After an issuer restart:** old-key tokens may still verify from the cached public key until
      `exp` plus the 60 s tolerance (up to 360 s after issuance), and new-key tokens are verified through jose's normal
      unknown-`kid` refresh.
    - No immediate revocation is claimed.
  - Failures: 401 (token) or 403 (not ACTIVE), with uniform bodies.
- **Issuer:**
  - Ownership: decided by the Registry's owner lookup, which reuses Feature 001 authentication and
    returns the same 404 for unknown and non-owned agents. The issuer never accepts owner IDs.
  - Key: in memory only; rotated on restart.
  - Residual risk: an issuer compromise means impersonation (spec §6).
- **Egress:** every outbound call (to the Registry, the issuer or an A2A endpoint) goes to a
  configured URL or a Registry-verified endpoint, through the Feature 001 pinned connector.
  `http://localhost` only in local/test; no redirects; bounded size and time. Payload URLs are never
  used.
- **Input validation:** JSON-RPC envelope, A2A message shape (exactly one data Part), negotiation
  schema (strict Ajv), and size limits.
- **Idempotency:** `processed_message` keyed by caller and message ID; per-negotiation serialization
  inside a store transaction (`BEGIN IMMEDIATE`).
- **Authorization:** a task is visible only to its creating caller. Others get `TaskNotFoundError`.
- **Catalog:** owner authority comes only from the Registry owner lookup of the Market Agent's
  canonical ID. Removal is a soft delete.
- **Secrets:** owner credentials and tokens come from the environment and memory only. Pino redaction
  covers `authorization`, `token` and `credential`. They are never stored in records (FR-026).
- **Startup guard:** production-like profiles refuse local-only switches and require HTTPS origins.

## 9. Approved planning decisions and remaining risks

All planning decisions were approved by the owner on 2026-12-10 and recorded (D-034 to D-044) in
`docs/decisions/ARCHITECTURE_DECISIONS.md`.

| Decision | Summary |
|---|---|
| D-034 (P-1) | JSON-RPC binding with `SendMessage`, `GetTask`, `CancelTask`. A2A task state is the protocol lifecycle, the negotiation outcome is the commercial result. Commercial `REJECTED` → `COMPLETED`; seller refusing to perform the task → `REJECTED`; `AGREED`, `NO_AGREEMENT`, `EXPIRED`, buyer decline → `COMPLETED`; `CANCELED`; seller internal error → `FAILED`; awaiting the buyer → `INPUT_REQUIRED` |
| D-035 (P-2) | Extension identifier `urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72`, used everywhere; specification in contracts/negotiation-extension.md |
| D-036 (P-3) | ES256, 300 s tokens, private key in memory only, new key pair on every issuer restart. Verification uses jose's built-in remote JWKS with `cooldownDuration: 5000` and Feature 001 egress via `customFetch`; no custom refresh logic. Old-key tokens may verify from cache until `exp` + 60 s tolerance (up to 360 s after issuance); new-key tokens are verified via jose's unknown-`kid` refresh; no immediate revocation guarantee |
| D-037 (P-4) | One `node:sqlite` database per agent; Node 26.13.1 pinned; release-candidate API stability recorded; persistence, restart, concurrency and transaction tests |
| D-038 (P-5) | npm workspaces with one root lockfile; the Registry's SSRF protections reused from a single source; Registry scripts, behaviour, dependencies and tests preserved; configuration in §5 |
| D-039 (D-1) | The negotiation skill contract defines the bearer scheme and the extension; the served Market Agent card must match; consistency tests; the Feature 001 snapshot is unchanged |
| D-040 (D-2) | Expiry checked on every access and state change against `expiresAt`, plus a lightweight in-process sweep that persists status and appends events |
| D-041 (D-3) | Registry per-IP limits unchanged; documented in the quickstart; the demonstration sequence avoids throttling |
| D-042 (D-4) | Real owner OIDC identity and real HTTPS hosting are prerequisites for the final LIVE demonstration; no provider selected |
| D-043 (R-4) | Generic variable names kept. Each process has its own `--config` file parsed with built-in `util.parseEnv`. Process-specific keys must not come from the shell. Store, identity and port safeguards. No configuration dependency |
| D-044 (R-5) | `AEN_AGENT_TOKEN_ISSUER_URL` replaces `AEN_ISSUER_URL` and `AEN_TOKEN_ISSUER_URL` in all three processes; the Registry's `AEN_AUTH_ISSUER_ALLOWLIST` is unchanged |

**Remaining risks** (R-4 and R-5 were closed by D-043 and D-044; the other IDs are kept stable):

| ID | Risk | Mitigation |
|---|---|---|
| R-1 | `node:sqlite` is "Release candidate" in Node 26.13.1; its API could change before it becomes stable | Runtime pinned to 26.13.1; access isolated in small store helpers; covered by tests (D-037) |
| R-2 | After an issuer restart, previously issued tokens can still verify from the Market Agent's cached public key until `exp` + 60 s clock tolerance (up to 360 s after issuance); there is no immediate revocation | Short 300 s lifetime with a 60 s tolerance; documented (D-036). New-key tokens verify through jose's unknown-`kid` refresh |
| R-3 | The Registry's per-IP read limits are shared by all local processes on `127.0.0.1` | Paced demonstration sequence in the quickstart; tests use the existing in-process seam (D-041) |
| R-6 | The local issuer is a single trust anchor; its compromise allows agent impersonation | Local scope only, in-memory key, 300 s tokens; documented trust boundary (spec §6, D-036) |
| R-7 | The workspace migration touches the Registry's install layout (the lockfile moves to the root) | Registry scripts, dependencies and tests must stay green; verified during implementation (D-038) |

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
|---|---|---|
| A separate issuer process | The spec defines a running local issuer as an independent trust anchor (C-001) | Embedding it in an agent would make one agent the trust anchor for the other; adding it to the Registry would change Feature 001 (FR-028) |
| npm workspaces (D-038) | Reuse the reviewed SSRF and egress controls instead of copying them (FR-013) | Copying risks divergence from the security-reviewed code |
| An extended egress connector (POST) | A2A calls are JSON POSTs; Feature 001 only fetched cards with GET | A separate HTTP client would bypass the pinned-address protections |
