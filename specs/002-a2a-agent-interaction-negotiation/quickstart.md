# Quickstart & Validation Guide — Feature 002

**Status:** Phase 1 output of `/speckit-plan`, 2026-12-10; updated after implementation (T064). The
commands below exist and were executed end to end on 2026-12-10 (`services/agents/README.md` §3).

**References:**
- behaviour: [spec.md](spec.md) and [clarifications.md](clarifications.md);
- protocol: [contracts/a2a-mapping.md](contracts/a2a-mapping.md);
- payload: [contracts/negotiation-v1.schema.json](contracts/negotiation-v1.schema.json);
- data: [data-model.md](data-model.md).

> **Superseded in part (D-064, 2026-12-24):** A2A requests are now signed and the local token issuer is
> removed. For current commands see `services/agents/README.md` and
> `specs/005-direct-signed-requests/`. The text below is kept as the Feature 002 record.

## 1. Prerequisites

- **Feature 001 Registry** running (README §9 of `services/registry`) with its local PostgreSQL.
  Development uses the `local` profile; the final LIVE demonstration has its own prerequisites (§4).
- **Node.js 26.13.1** (pinned, D-037) and npm. No cloud account, wallet, payment provider or LLM
  provider is needed.
- **Install once from the repository root:** `npm ci` (npm workspaces with one root lockfile, D-038).
  Scripts run from the root with `-w services/agents` or `-w services/registry`.
- **Isolated configuration per process (D-043):** the issuer, the Market Agent and the Personal Agent
  each have their own config file, passed with `--config`. The Registry keeps its own environment
  (Feature 001). See §1a.
- **No shipped data:** the repository contains no catalog data. The Market Agent's owner enters the
  real catalog (step 3).

## 1a. Separate process configurations (D-043, D-044)

Copy each placeholder file in `services/agents/config/` to a real file and fill in your own values.
The real files are git-ignored. **Do not export** process-specific variables (`AEN_HTTP_PORT`,
`AEN_AGENT_ID`, `AEN_AGENT_STORE_PATH` and the others marked P in plan.md §5) in your shell. A process
that finds one of them in the shell refuses to start and names the variable.

`config/issuer.env`:

```text
AEN_ENVIRONMENT_PROFILE=local
AEN_LOCAL_DEVELOPMENT_ENABLED=true
AEN_REGISTRY_URL=http://127.0.0.1:8080
AEN_AGENT_TOKEN_ISSUER_URL=http://127.0.0.1:8090
AEN_HTTP_PORT=8090
```

`config/market.env`:

```text
AEN_ENVIRONMENT_PROFILE=local
AEN_LOCAL_DEVELOPMENT_ENABLED=true
AEN_REGISTRY_URL=http://127.0.0.1:8080
AEN_AGENT_TOKEN_ISSUER_URL=http://127.0.0.1:8090
AEN_HTTP_PORT=8081
AEN_AGENT_ID=<Market Agent's AEN Agent ID>
AEN_AGENT_ORIGIN=http://localhost:8081
AEN_AGENT_STORE_PATH=<path to the Market Agent's own database file>
AEN_AGENT_NAME=<name>
AEN_AGENT_DESCRIPTION=<description>
AEN_AGENT_VERSION=<version>
```

`config/personal.env`, mode 0600 because it holds the owner credential:

```text
AEN_ENVIRONMENT_PROFILE=local
AEN_LOCAL_DEVELOPMENT_ENABLED=true
AEN_REGISTRY_URL=http://127.0.0.1:8080
AEN_AGENT_TOKEN_ISSUER_URL=http://127.0.0.1:8090
AEN_HTTP_PORT=8082
AEN_AGENT_ID=<Personal Agent's AEN Agent ID>
AEN_AGENT_ORIGIN=http://localhost:8082
AEN_AGENT_STORE_PATH=<path to the Personal Agent's own database file>
AEN_AGENT_NAME=<name>
AEN_AGENT_DESCRIPTION=<description>
AEN_AGENT_VERSION=<version>
AEN_OWNER_CREDENTIAL=<buyer owner's Registry credential>
```

`config/catalog.env`, mode 0600, for the Market Agent owner's `catalog` command (the profile keys let
it reach `http://localhost` in development):

```text
AEN_ENVIRONMENT_PROFILE=local
AEN_LOCAL_DEVELOPMENT_ENABLED=true
AEN_MARKET_AGENT_URL=http://localhost:8081
AEN_OWNER_CREDENTIAL=<Market Agent owner's Registry credential>
```

The committed examples in `services/agents/config/` also set `AEN_HTTP_HOST=localhost` for the three
processes. It listens on both `127.0.0.1` and `::1` (loopback only), so `http://localhost:<port>` works
however `localhost` resolves (the Registry's verification worker may connect over `::1`).

The same agent's CLIs (`events`, `limits`) use that agent's file, so they open the same store. A
process refuses to start if its store was created for a different role or agent ID.

## 2. Development walkthrough (local profile, development-only labels)

Use one terminal per process, each with the local environment from plan.md §5. In development the
agents use `http://localhost:<port>` origins, and their Registry ownership proof may be Simulated DNS.
Both are development-only and labelled as such. This feature's own activity is `LIVE`.

1. **Register and activate both agents in the Registry** (Feature 001): the Market Agent with its
   card (contracts/agent-cards.md) and the Personal Agent with its client-only card. Note both AEN
   Agent IDs.
2. **Start the processes** (one terminal each, from the repository root; relative `config/...` paths
   are resolved inside `services/agents`):
   `npm run start:issuer -w services/agents -- --config config/issuer.env`,
   `npm run start:market -w services/agents -- --config config/market.env`,
   `npm run start:personal -w services/agents -- --config config/personal.env`.
3. **Market Agent owner enters the real catalog:**
   `npm run catalog -w services/agents -- --config config/catalog.env put <productId> --name … --unit … --list-price … --floor-price … --stock …`
   - **Expect:** 200. A credential that is not the Market Agent owner's is refused with a uniform
     401 or 404.
4. **Personal Agent owner sets buyer limits:** `npm run limits -w services/agents -- --config config/personal.env set <productId> --target … --max …`.
5. **Negotiate:** `npm run negotiate -w services/agents -- --config config/personal.env --product <productId> --quantity <n>`.
   - **Expect:**
     - discovery through `skillId=grocery-price-negotiation`;
     - an ACTIVE check before every outgoing message;
     - a token from the issuer;
     - A2A `SendMessage` calls to the Market Agent's verified endpoint;
     - a final outcome printed, with the negotiation ID.
   - **Cancel an outstanding negotiation (optional):** the buyer's owner runs
     `npm run negotiate -w services/agents -- --config config/personal.env cancel <negotiationId>`.
     It is canceled on both sides (`CANCELED` / `BUYER_CANCELED`); a final negotiation is refused and
     left unchanged; a failure is reported and changes nothing.
6. **Timeline:** `npm run events -w services/agents -- --config config/market.env export > m.ndjson`,
   `npm run events -w services/agents -- --config config/personal.env export > p.ndjson`, then
   `npm run timeline -w services/agents -- m.ndjson p.ndjson`.
   - **Expect:** one chronological timeline with both agents' events, correlated by negotiation ID,
     every line labelled `LIVE`.

### Registry read limits and a throttle-safe sequence (D-041)

The Registry limits public reads per client IP to **20 per 10 seconds** and **60 per 60 seconds**
(D-022). These limits are unchanged. In local development every process calls from `127.0.0.1`, so
they share one budget.
- **One negotiation (measured, T059):** 7 public Registry reads for an agreement at the quote and 13
  for the longest negotiation (quote, three counteroffers, final decline). They are the Personal
  Agent's discovery (2) and its ACTIVE check before each message, the Market Agent's ACTIVE check of
  the caller for each inbound message, and the issuer's audience check for each token. The issuer's
  owner lookup uses the owner endpoint, which is not under the public read limit.
- **Stay within the limits:** run one negotiation at a time and wait about 10 seconds between
  negotiations. Do not run more than three negotiations in a minute.
- **If throttled:** a throttled negotiation ends `FAILED` with a bounded reason. Wait for the
  `Retry-After` period and start a new negotiation.
- **Automated tests:** they use the Registry's existing in-process test configuration and do not
  depend on these pauses.

## 3. Acceptance validation map

Test levels: U unit, I integration (in-process Registry, issuer and both agents, no external
network), S security.

| Spec scenario | Validation | Level |
|---|---|---|
| US-1.1–1.4 | Discovery, ACTIVE check, endpoint from the Registry copy only (no live card fetch), refusal of non-ACTIVE agents and of cards without a qualifying interface | I |
| US-2.1–2.4 | Round-0 offer at the current list price, 5-minute expiry, no stock check; unknown or removed product → `REJECTED`; malformed request → error with no state; duplicate `messageId` → same response | I |
| US-3.1–3.10 | Rule cases: immediate acceptance at or below target; counter at target; seller accepts at or above floor; seller midpoint never below floor; buyer halfway never above maximum; round 3 plus final seller response (`AGREED` / `NO_AGREEMENT`); fourth counteroffer refused; expiry → `EXPIRED`; catalog price change does not rewrite an issued offer; removed product: issued offer still acceptable, new seller response → `REJECTED` | U (rules), I |
| US-4.1–4.3 | Timeline merges both stores in order with `LIVE` labels; no secrets in records, logs or timeline | I, S |
| US-5.1–5.5 | Bad, expired, wrong-audience or wrong-issuer token → 401; non-ACTIVE caller → 403; URLs in payloads never contacted; `http://localhost` refused in production-like profiles; inbound calls to the Personal Agent → `-32004` | S |
| FR-010b / C-012 | The issuer refuses tokens for agents the caller does not own, or that are not ACTIVE, by forwarding the owner credential to the Registry | S |
| FR-015a / I-3 | Catalog changes only by the Market Agent's owner (Registry-verified); a caller-supplied owner ID is ignored | S |
| FR-027b / I-2 | Stock is never read during negotiation, and an agreement changes no stock | I |
| SC-002 | Ten consecutive runs with the same data give identical message sequences and outcomes (Registry with relaxed test rate policy) | I |
| FR-006 / Q7 | Every request carries `A2A-Version: 1.0` and `A2A-Extensions: urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72`; responses validate against the A2A v1.0.1 schema; payloads validate against `negotiation-v1.schema.json` | I |
| D-034 | Both layers asserted for every outcome: A2A task state (protocol lifecycle) and negotiation outcome (commercial result). Commercial `REJECTED` → `COMPLETED`; seller refusing to perform the task → `REJECTED` | I |
| D-035, D-039 | The extension identifier is identical in the served card, headers, messages, schema and tests. The Market Agent's served card matches the negotiation contract (`aenAgentToken` scheme, `securityRequirements`, extension `required: true`) and passes Feature 001 validation | U, I |
| D-036 | Token timing: JWT lifetime `exp = iat + 300 s`, verification clock tolerance 60 s, so a token is accepted at `exp` + 59 s and refused (401) at `exp` + 60 s (up to 360 s after issuance, while the key is available). Key rotation: an issuer restart creates a new key; a new-key token is verified after jose's unknown-`kid` refresh (cooldown 5 s); an old-key token can verify from the cached key within the same window; a failed JWKS fetch means 401; every JWKS request goes through the Feature 001 egress. The private key never appears on disk or in logs | S |
| D-037 | Each agent's database persists across process restart; server and CLI access one database concurrently; transactions roll back atomically; append-only tables reject updates and deletes; idempotent replay survives restart | I |
| D-040 | Expiry is enforced on access using `expiresAt`; the in-process sweep persists `EXPIRED` and appends `OFFER_EXPIRED` for offers that were never accessed | I |
| D-043 | A process-specific variable exported in the shell → refusal naming the key (no value printed); a store created for another role or agent ID → refusal; a credential file not mode 0600 → refusal; self-negotiation and `agentId = audienceAgentId` refused; a port in use → clear bind error | U, S |
| D-044 | `AEN_AGENT_TOKEN_ISSUER_URL` is the `iss` the issuer signs, the issuer the Market Agent trusts (JWKS) and the issuer the Personal Agent calls; a token with a different `iss` is refused | U, S |

## 4. Final LIVE demonstration prerequisites (C-016)

- **Real ownership:** both agents are activated in the Registry with real DNS TXT ownership
  verification (`ownershipTruthLabel: LIVE`) at real, reachable HTTPS origins.
- **No development switches:** the profile is not `local` or `test`. `http://localhost` and Simulated
  DNS are not used.
- **Real owner authentication:** the Registry runs with a real OIDC identity provider for owner
  authentication; selecting one is an open decision (plan.md §9).
- **Only simulated part:** physical delivery and fulfillment, which are not part of this feature.

## 5. Done signal

- Every row in §3 passes in automated tests with the external-network guard active.
- Type check, lint, format and the contract checks pass.
- The development walkthrough in §2 produces a correct combined timeline.
