# AEN Agents — Features 002 and 003: A2A Negotiation and Order Management

Three separately running processes that demonstrate two agents finding each other through the AEN
Registry (Feature 001), negotiating a price over A2A v1.0.1 (Feature 002), and turning an agreement
into an order with atomic stock changes (Feature 003). Orders are **never paid**: payment,
settlement and fulfillment are outside these features.

| Process                | Entry                    | Role                                                                                                            |
| ---------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Local token issuer     | `npm run start:issuer`   | Issues short-lived ES256 agent tokens after the Registry confirms the owner owns an ACTIVE agent                |
| Market Agent (seller)  | `npm run start:market`   | Serves its Agent Card, the A2A JSON-RPC endpoint `/a2a/jsonrpc` and the owner catalog interface `/owner/v1/...` |
| Personal Agent (buyer) | `npm run start:personal` | Client-only: serves only its card and an endpoint that refuses every method (`-32004`)                          |

Plus the commands `catalog`, `limits`, `negotiate`, `order`, `orders`, `events` and `timeline`.
Specifications:

- [`specs/002-a2a-agent-interaction-negotiation`](../../specs/002-a2a-agent-interaction-negotiation/);
- [`specs/003-order-management`](../../specs/003-order-management/).

> **Local development and demonstration only.** These commands run TypeScript through `tsx` (a
> development dependency, D-033) and use development switches. See §6 for what a final LIVE
> demonstration needs.

## Contents

1. [Setup](#1-setup)
2. [Configuration: one file per process](#2-configuration-one-file-per-process)
3. [Local walkthrough](#3-local-walkthrough)
4. [LIVE versus SIMULATED](#4-live-versus-simulated)
5. [Tokens, keys and issuer restarts](#5-tokens-keys-and-issuer-restarts)
6. [Registry limits and pacing](#6-registry-limits-and-pacing)
7. [Final LIVE demonstration prerequisites](#7-final-live-demonstration-prerequisites)
8. [No sample data](#8-no-sample-data)
9. [Commands reference](#9-commands-reference)
10. [Development](#10-development)

## 1. Setup

- **Node.js 26.13.1** exactly (`.node-version`). Each agent's store uses `node:sqlite`, a release
  candidate API in this version, so the runtime is pinned and checked at start-up (D-037).
- **Install once from the repository root:** `npm ci`. The repository uses npm workspaces with one
  root lockfile (D-038). Run scripts from the root with `-w services/agents`, or from this directory.
- **The Feature 001 Registry** must be running for discovery, identity and owner checks
  (`services/registry/README.md` §2 and §9). The agents never use it as a message relay.

## 2. Configuration: one file per process

Each process and command takes `--config <file>`, its own env file, parsed with Node's built-in
`util.parseEnv` (D-043). Start from the placeholders in `config/`:

| File                          | Used by                                                                     |
| ----------------------------- | --------------------------------------------------------------------------- |
| `config/issuer.env.example`   | `start:issuer`                                                              |
| `config/market.env.example`   | `start:market`, `events` (Market Agent)                                     |
| `config/personal.env.example` | `start:personal`, `negotiate`, `limits`, `order`, `events` (Personal Agent) |
| `config/catalog.env.example`  | `catalog`, `orders` (the Market Agent owner's commands)                     |

Copy each to the same name without `.example` (the real files are git-ignored), and fill in your own
values. Rules the processes enforce:

- **Process-specific variables** (`AEN_HTTP_HOST`, `AEN_HTTP_PORT`, `AEN_AGENT_ID`,
  `AEN_AGENT_ORIGIN`, `AEN_AGENT_STORE_PATH`, `AEN_AGENT_NAME`, `AEN_AGENT_DESCRIPTION`,
  `AEN_AGENT_VERSION`, `AEN_EXPIRY_SWEEP_INTERVAL_SECONDS`, `AEN_OWNER_CREDENTIAL`,
  `AEN_MARKET_AGENT_URL`) must be in the file and must **not** be exported in your shell. A process
  that finds one in the shell refuses to start and names the variable, never its value.
- **Shared variables** (`AEN_ENVIRONMENT_PROFILE`, `AEN_LOCAL_DEVELOPMENT_ENABLED`,
  `AEN_REGISTRY_URL`, `AEN_AGENT_TOKEN_ISSUER_URL`, `AEN_LOG_LEVEL`) may come from the file or the
  shell; conflicting values are refused.
- **`AEN_AGENT_TOKEN_ISSUER_URL`** is the single issuer variable (D-044): the issuer signs it as `iss`,
  the Market Agent trusts it and fetches its JWKS, and the Personal Agent requests tokens from it.
- A file containing `AEN_OWNER_CREDENTIAL` must be mode `0600` (`chmod 600 <file>`).
- Keys that do not belong to the process are refused.
- `AEN_AGENT_STORE_PATH` may be relative; it is resolved against the config file's directory. Each
  store records its agent role and ID when it is created, and a process configured for another agent
  refuses to open it. Never share a store between agents.
- Production-like profiles (`production`, the default, and `staging`) refuse
  `AEN_LOCAL_DEVELOPMENT_ENABLED=true` and every `http://` URL or origin. Plain HTTP is allowed only to
  loopback hosts in the `local` or `test` profile.
- The examples set `AEN_HTTP_HOST=localhost`, which listens on both `127.0.0.1` and `::1` (loopback
  only), so the development origin `http://localhost:<port>` works however `localhost` resolves.

## 3. Local walkthrough

This sequence was executed end to end on 2026-12-10 with the commands exactly as written (development
profile, Simulated DNS, the Registry's mock owner principal).

1. **Start the Registry** (Feature 001, `services/registry/README.md` §2 and §9): its local PostgreSQL
   with `docker compose -f docker-compose.local.yml up -d` and `npm run db:migrate`, then
   `npm run start:api` and `npm run start:worker` with the local environment from its §9.
2. **Register both agents** with the Registry (`POST /v1/agents` with the owner's credential) using
   the origins `http://localhost:8081` (Market Agent) and `http://localhost:8082` (Personal Agent).
   Note each returned `agentId` and challenge.
3. **Create the config files** from the examples: put each `agentId` in `AEN_AGENT_ID`, the buyer
   owner's Registry credential in `config/personal.env` and the seller owner's in `config/catalog.env`,
   then `chmod 600 config/personal.env config/catalog.env`. (The Registry URL may be written
   `http://127.0.0.1:8080`.)
4. **Start the three processes**, one terminal each, from the repository root:

   ```sh
   npm run start:issuer -w services/agents -- --config config/issuer.env
   npm run start:market -w services/agents -- --config config/market.env
   npm run start:personal -w services/agents -- --config config/personal.env
   ```

5. **Activate both agents** in the Registry: seed each challenge with
   `node tools/seedSimulatedDns.ts add <recordName> <recordValue>` (in `services/registry`) and request
   verification (`POST /v1/agents/{agentId}/verification-attempts`). The worker fetches each agent's
   served card and activates it; the public profile shows `ownershipTruthLabel: SIMULATED`.
6. **The Market Agent's owner enters the catalog:**

   ```sh
   npm run catalog -w services/agents -- --config config/catalog.env put demo-apples --name "Demo apples" --unit kg --list-price 10.00 --floor-price 8.00 --stock 25
   npm run catalog -w services/agents -- --config config/catalog.env list
   ```

   Another owner's credential gets a uniform 404.

7. **The Personal Agent's owner sets buyer limits:**

   ```sh
   npm run limits -w services/agents -- --config config/personal.env set demo-apples --target 7.00 --max 9.00
   ```

8. **Negotiate:**

   ```sh
   npm run negotiate -w services/agents -- --config config/personal.env --product demo-apples --quantity 3
   ```

   Observed: `outcome AGREED  observed by BOTH  agreed 8.50 USD each, 25.50 USD total for 3 kg of
demo-apples` (quote 10.00, buyer counter 7.00, seller 8.50, buyer accepts), exit code 0.

9. **Timeline:**

   ```sh
   npm run events -w services/agents -- --config config/market.env export --negotiation <id> > m.ndjson
   npm run events -w services/agents -- --config config/personal.env export --negotiation <id> > p.ndjson
   npm run timeline -w services/agents -- m.ndjson p.ndjson
   ```

   Observed: 34 lines from both agents in order, correlated by the negotiation ID, every line `LIVE`.

10. **Order the agreement (Feature 003).** Every step is the buyer owner's explicit command; the
    agreement can be ordered once, within 24 hours of `agreedAt`:

    ```sh
    npm run order -w services/agents -- --config config/personal.env place <negotiationId>
    npm run order -w services/agents -- --config config/personal.env status <negotiationId>
    npm run order -w services/agents -- --config config/personal.env cancel <negotiationId>
    npm run order -w services/agents -- --config config/personal.env list
    npm run orders -w services/agents -- --config config/catalog.env list [--status PLACED|CANCELED]
    npm run timeline -w services/agents -- m.ndjson p.ndjson --order <orderId>
    ```

    - **`place`:** prints `PLACED`, the agreed terms, the order-window end and the not-paid notice.
      `catalog list` then shows the stock reduced by the quantity.
    - **`cancel`:** restores the stock exactly once, even if the product was removed meanwhile; the
      product stays removed.
    - **Afterwards:** a cancelled order is never replaced. A new `place` answers `ALREADY_ORDERED`.

    These steps were not run by hand against the standalone Registry. They are exercised end to end
    with the issuer, Market Agent and Personal Agent as real processes, and every command run as its
    own process, by `test/integration/orderProcesses.test.ts` (2026-12-18).

## 4. LIVE versus SIMULATED

- **Only physical product delivery and fulfillment are `SIMULATED`**, and they are not performed by
  either feature.
  - **Feature 002:** an agreement is negotiated terms only, and no inventory is reserved; every
    outcome carries this notice.
  - **Feature 003:** an order records the agreed terms and changes stock, and nothing more.
- **Orders are never paid.** No order status, field or event means paid, shipped, delivered, held or
  confirmed. Every order answer and placement event carries the fixed notice: _"Not paid. Payment,
  settlement and fulfillment are outside Feature 003; physical fulfillment remains SIMULATED in the
  marketplace."_ The only order statuses are `PLACED` and `CANCELED`. Cancelling an order restores
  stock; it implies no refund or shipment.
- **Everything Features 002 and 003 do is `LIVE`**: discovery, authentication, the catalog, prices,
  offers, negotiation, order placement, refusal, status and cancellation, stock changes, and the
  records. Every event and payload carries `truthLabel: LIVE`; a timeline input with any other label
  is reported as an error.
- **Development-only switches**, labelled as such: `http://localhost` origins and endpoints, the
  Registry's Simulated DNS ownership proof (its profile shows `ownershipTruthLabel: SIMULATED`, which
  is not real domain ownership verification) and the Registry's mock owner principal.

## 5. Tokens, keys and issuer restarts

- **Lifetime:** every agent token expires 300 s after issue (`exp = iat + 300`).
- **Clock tolerance:** the Market Agent verifies with a 60 s clock tolerance, so a token is accepted
  up to 360 s after issue while its key is available, and refused at `exp + 60 s`.
- **Keys:** the issuer generates a new ES256 key pair in memory at every start. The private key is
  never exported, written or logged; the JWKS publishes only the public key.
- **After an issuer restart:** tokens signed with the old key may still verify from the Market Agent's
  cached key within that window. Tokens with the new key verify through `jose`'s built-in
  unknown-`kid` refresh, at most once per 5 s cooldown. There is no custom refresh logic, and **no
  revocation guarantee** (D-036).
- The Market Agent then checks the caller's ACTIVE status in the Registry for every request.

## 6. Registry limits and pacing

The Registry limits public reads (discovery and public profiles) to **20 per 10 s and 60 per 60 s
per client IP** (D-022, unchanged by D-041). Locally every process calls from `127.0.0.1` and shares
that budget. Measured reads per negotiation (T059): **7** for an agreement at the quote, **13** for the
longest negotiation (quote, three counteroffers and the final decline). Run one negotiation at a
time, about 10 s apart, and no more than three per minute. A throttled negotiation ends `FAILED` with
a bounded reason such as `REGISTRY_RATE_LIMITED`; wait and start a new one.

Every order message (`place`, `cancel`, and each of the at most two messages of `status`) first reads
the seller's public profile once. It also fetches the seller's live Agent Card (D-052), which does
not count against the Registry budget.

## 7. Final LIVE demonstration prerequisites

Not provided by this repository (D-042): both agents activated with **real DNS TXT** ownership
(`ownershipTruthLabel: LIVE`) at **real, reachable HTTPS origins**; a production-like profile (no
`local`/`test` switches); and the Registry configured with a **real OIDC owner identity provider**
(not yet selected).

## 8. No sample data

The repository ships no catalog rows, seed files or price fixtures (C-011). Every product is entered
by the Market Agent's owner through `catalog`; every buyer limit by the buyer's owner through `limits`.
Values in automated tests are test-only data inside isolated temporary stores.

## 9. Commands reference

Exit codes: `0` success, `1` refused or failed, `2` usage error. Secrets are never printed.

| Command                                                                                                                                                               | Purpose                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog --config <catalog file> list [--include-removed]`                                                                                                            | List products                                                                                                                                                                                                                                                                                                                                     |
| `catalog --config <catalog file> put <productId> --name <text> --unit <text> --list-price <USD> --floor-price <USD> [--stock <integer> [--expected-stock <integer>]]` | Create, update or re-add a product (USD decimals with at most two digits, converted exactly to cents). Amended by Feature 003 OD-9: a new product needs `--stock`; for an existing one, no `--stock` keeps the stock, and `--stock` needs `--expected-stock` (the stock last seen). A mismatch is `STOCK_CHANGED` (exit 1) and nothing is applied |
| `catalog --config <catalog file> remove <productId>`                                                                                                                  | Remove a product (soft delete; issued, unexpired offers stay acceptable)                                                                                                                                                                                                                                                                          |
| `limits --config <personal file> set <productId> --target <USD> --max <USD>` / `list`                                                                                 | Buyer limits                                                                                                                                                                                                                                                                                                                                      |
| `negotiate --config <personal file> --product <productId> --quantity <integer>`                                                                                       | One negotiation; exit 0 for any final outcome except `FAILED`                                                                                                                                                                                                                                                                                     |
| `negotiate --config <personal file> cancel <negotiationId>`                                                                                                           | The buyer owner's explicit cancellation of an outstanding negotiation (standard A2A `CancelTask`); exit 0 when `CANCELED` (also on a repeat), exit 1 when it could not be canceled (state unchanged). An interrupted `negotiate` never cancels                                                                                                    |
| `order --config <personal file> place <negotiationId>`                                                                                                                | The buyer owner's order for an `AGREED` negotiation. Exit 0 for `PLACED`, `ALREADY_ORDERED` from the seller, or a confirmed refusal; exit 1 for a local refusal, `DISPUTED`, an unconfirmed request or a failure                                                                                                                                  |
| `order --config <personal file> status <negotiationId>`                                                                                                               | Reconciles an unconfirmed request (one resend of the stored message), then asks the Market Agent for the authoritative status (`PLACED`, `CANCELED` or `NO_ORDER`)                                                                                                                                                                                |
| `order --config <personal file> cancel <negotiationId>`                                                                                                               | Cancels the agreement's `PLACED` order (`CANCEL_ORDER` in a new task, never A2A `CancelTask`); stock is restored exactly once; a repeat reports `ALREADY_CANCELED`                                                                                                                                                                                |
| `order --config <personal file> list`                                                                                                                                 | The buyer's own order copies (no network)                                                                                                                                                                                                                                                                                                         |
| `orders --config <catalog file> list [--status PLACED\|CANCELED]`                                                                                                     | The Market Agent owner's order listing (read-only; there is no seller cancel command)                                                                                                                                                                                                                                                             |
| `events --config <market or personal file> export [--negotiation <id>]`                                                                                               | That agent's events as NDJSON (read-only); each record carries `orderId` (`null` on events recorded without one, including every Feature 002 event)                                                                                                                                                                                               |
| `timeline <export.ndjson>... [--negotiation <id>] [--order <id>] [--format table\|ndjson]`                                                                            | Combined chronological timeline with an ORDER ID column. `--order` keeps only events carrying that order ID; `--negotiation` includes the negotiation's order events; both may be combined                                                                                                                                                        |

## 10. Development

```sh
npm run typecheck -w services/agents
npm run lint -w services/agents
npm run format:check -w services/agents
npm test -w services/agents        # unit, integration, contract and security projects
```

Integration tests start the real Feature 001 Registry in-process on PostgreSQL in Testcontainers (at
most two containers at a time), plus the issuer and both agents on loopback ports. No test reaches
the external network. Production code cannot import test-only seams (an ESLint rule enforces it).
