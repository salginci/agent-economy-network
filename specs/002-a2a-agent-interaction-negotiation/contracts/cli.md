# Contract — Processes and Command-Line Interfaces (Feature 002)

All commands live in the `services/agents` workspace package (plan.md §6, D-038). Dependencies are
installed once from the repository root with `npm ci` (one root lockfile). Scripts run from the root
with `-w services/agents`, for example `npm run start:market -w services/agents`, or from inside
`services/agents`. The Node.js runtime is pinned to 26.13.1 (D-037).
**Configuration (D-043):** every process and command takes `--config <file>`, its own env file,
parsed with Node's built-in `util.parseEnv`. Process-specific variables (plan.md §5, kind P) must come
from that file and must not be exported in the shell; otherwise the command refuses to start and
names the variable. Secrets such as owner credentials and keys are never printed. Exit codes: `0` success, `1` operation
refused or failed, `2` usage error.

These are local development and demonstration commands, like the Registry's `start:*` scripts
(D-033).
- **Development:** `http://localhost` endpoints, the mock owner principal and Simulated DNS are
  development-only and labelled as such.
- **Final LIVE demonstration:** real DNS ownership and real HTTPS endpoints (C-016).

## Long-running processes (one terminal each)

| npm script | Process | Notes |
|---|---|---|
| `start:issuer --config <issuer file>` | Local token issuer | Serves `/v1/agent-tokens` and `/.well-known/jwks.json` (contracts/token-issuer.openapi.yaml) |
| `start:market --config <market file>` | Market Agent | Serves its card, the A2A endpoint `/a2a/jsonrpc` and the owner catalog interface `/owner/v1/...`; runs the in-process expiry sweep every `AEN_EXPIRY_SWEEP_INTERVAL_SECONDS` (D-040) |
| `start:personal --config <personal file>` | Personal Agent (`serve`) | Serves only its card and the refusing A2A endpoint (client-only) |

## Commands

### `catalog` — Market Agent owner catalog (C-011, I-3)

A thin client for contracts/market-agent-owner.openapi.yaml. It reads `AEN_MARKET_AGENT_URL` and
`AEN_OWNER_CREDENTIAL` from its `--config` file and sends the credential; the Market Agent verifies it
with the Registry.

```text
npm run catalog -- --config <catalog file> list [--include-removed]
npm run catalog -- --config <catalog file> put <productId> --name <text> --unit <text> --list-price <USD amount> \
                       --floor-price <USD amount> [--stock <integer> [--expected-stock <integer>]]
npm run catalog -- --config <catalog file> remove <productId>
```

**Amended by Feature 003 OD-9 (option B, D-050)**, as specified in
[../../003-order-management/contracts/cli.md](../../003-order-management/contracts/cli.md):
- **New product:** `--stock` is still required.
- **Existing product, active or removed:**
  - **Without `--stock`:** the name, unit and prices are updated and the stock is kept. A re-add keeps
    any units restored by an earlier order cancellation.
  - **With `--stock`:** `--expected-stock`, the stock last seen, is required. If it no longer matches,
    the Market Agent answers 409 `STOCK_CHANGED` with the current stock, nothing is applied, and the
    command exits 1.
  - A missing `--expected-stock` is a usage error (exit 2).

Amounts are entered as USD decimals with at most two fractional digits, for example `4.99`, and
converted to cents exactly. No data is shipped or generated; every entry is typed by the owner.

### `limits` — Personal Agent buyer limits (FR-016)

Writes to the Personal Agent's own store. The Personal Agent has no inbound interface.

```text
npm run limits -- --config <personal file> set <productId> --target <USD amount> --max <USD amount>
npm run limits -- --config <personal file> list
```

### `negotiate` — run one negotiation as the Personal Agent (client)

```text
npm run negotiate -- --config <personal file> --product <productId> --quantity <integer>
```

1. Discovers the Market Agent through the Registry (`skillId=grocery-price-negotiation`), checks it
   is ACTIVE, and selects the endpoint from the Registry's verified card copy (FR-001 to FR-004).
2. Obtains a token from the issuer with the buyer owner's credential (C-012).
3. Negotiates under the approved rules (FR-019, I-1, I-2), checking the counterpart's ACTIVE status
   before every outgoing message (C-008).

   **Amendment (D-058, 2026-12-22; approved, not implemented):** before each outgoing message in step 3, the command runs the
   [security bootstrap](agent-cards.md#security-bootstrap-d-058). A failure ends the negotiation `FAILED`
   (exit code `1`) with its bounded reason.
4. Prints the final outcome and the negotiation ID.

Exit code `0` covers any final outcome, including `NO_AGREEMENT`. Exit code `1` means `FAILED`, or no
counterpart was found.

### `negotiate cancel` — cancel one outstanding negotiation (buyer's owner; T067)

```text
npm run negotiate -- --config <personal file> cancel <negotiationId>
```

The buyer owner's explicit commercial decision. An interrupted, exited or disconnected `negotiate`
never cancels anything.

1. Refused locally, with no request sent, when the negotiation is unknown, already final in any other
   outcome (a terminal negotiation is never changed to `CANCELED`), or has no seller task yet.
2. Otherwise the Personal Agent checks the Market Agent is ACTIVE (C-008), obtains a token and sends
   the standard A2A `CancelTask` for its own task (contracts/a2a-mapping.md §3.3). The Market Agent
   accepts only a task owned by the authenticated caller that is still cancelable.
3. On a validated `TASK_STATE_CANCELED` response, both agents record `CANCELED` / `BUYER_CANCELED`,
   observed by both, and their events.

- **Idempotent:** a negotiation already recorded as `CANCELED` reports it again (exit 0) without
  contacting the seller. If the seller had already canceled the task, the seller's repeat answer is
  recorded.
- **Failures:** a network, Registry, token or seller failure, or a seller refusal (for example
  `TASK_NOT_CANCELABLE` because its task is already final), is reported as
  `cancellation not completed: <reason>`. The existing negotiation state is left unchanged.
- **Exit codes:** `0` canceled (including a repeat), `1` not canceled, `2` usage error.

### `events export` — export one agent's own records (C-006)

```text
npm run events -- --config <market or personal file> export [--negotiation <id>] > <file>.ndjson
```

Writes one JSON object per event (data-model.md §1.5 fields, camelCase), read-only on that agent's
store.

### `timeline` — combined chronological timeline (FR-024a)

```text
npm run timeline -- <export1.ndjson> <export2.ndjson> [--negotiation <id>] [--format table|ndjson]
```

- **Merge order:** by `occurredAt`, then agent role, then `seq`.
- **Columns:** time, agent role, negotiation ID, event type, summary, truth label.
- **Truth labels:** shown on every line, `LIVE` for all Feature 002 events. Any input line with a
  missing or unknown truth label is reported as an error and is not displayed silently.
