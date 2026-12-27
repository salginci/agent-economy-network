# Data Model — Feature 002: A2A Agent Interaction & Negotiation

**Phase 1 output of `/speckit-plan`, 2026-12-10.**

**Storage:** each agent persists its own state in its own SQLite database through Node's built-in
`node:sqlite` (D-037; runtime pinned to 26.13.1; the API is a release candidate in that version). There are no
shared tables, and the Registry stores nothing for this feature. The local token issuer holds only
an in-memory signing key and stores nothing.

**Conventions:**
- Money is integer cents in USD (`*_cents INTEGER`), with currency fixed to `USD` (C-004).
- Timestamps are ISO 8601 UTC strings with millisecond precision, as in A2A §5.6.1.
- Identifiers are UUIDv7 strings unless stated otherwise.
- Every event row carries `truth_label`. In this feature it is always `LIVE` (C-010, FR-025).

## 0. Store identity (both agents; D-043)

### `store_identity` — a single row written when the store is created

| Field | Type | Rules |
|---|---|---|
| `agent_role` | TEXT | `MARKET_AGENT` or `PERSONAL_AGENT` |
| `agent_id` | TEXT | The canonical AEN Agent ID the store belongs to |
| `schema_version` | INTEGER | Store schema version |
| `created_at` | TEXT | |

On every start, a process compares its configured role and `AEN_AGENT_ID` with this row and refuses to
start on a mismatch. This prevents two agents from sharing one store by accident.

## 1. Market Agent store

### 1.1 `catalog_product` — owner-maintained catalog (C-011, I-2, I-3; FR-015, FR-015a)

| Field | Type | Rules |
|---|---|---|
| `product_id` | TEXT PK | Owner-chosen stable identifier: 1–64 characters `[A-Za-z0-9._-]` |
| `name` | TEXT | 1–200 characters |
| `unit` | TEXT | 1–32 characters, for example `kg`, `each` |
| `currency` | TEXT | Always `USD` |
| `list_price_cents` | INTEGER | > 0 and ≤ 100 000 000 |
| `floor_price_cents` | INTEGER | > 0 and ≤ `list_price_cents` |
| `stock_quantity` | INTEGER | ≥ 0. Maintained for the later order step; **never read by negotiation** (I-2, FR-027b) |
| `created_at`, `updated_at` | TEXT | Set by the store |
| `removed_at` | TEXT NULL | Set by removal (a soft delete). A removed product accepts no new quotes or new seller offers (I-2) |

- **No shipped data:** the repository ships no rows, seed files or sample data (FR-015).
- **Who writes:** rows change only through the owner catalog interface (contracts/market-agent-owner.openapi.yaml).
  Every change appends a `CATALOG_PRODUCT_UPSERTED` or `CATALOG_PRODUCT_REMOVED` event.
- **Re-adding:** a removed product can be re-added by the owner with a new upsert, which clears
  `removed_at`. That upsert is recorded as an event.

### 1.2 `negotiation` — seller-side negotiation and A2A task (FR-018, FR-019)

| Field | Type | Rules |
|---|---|---|
| `negotiation_id` | TEXT PK | Chosen by the buyer in the quote request; unique per buyer agent |
| `task_id` | TEXT UNIQUE | A2A task ID, server-generated (A2A §3.4.2) |
| `context_id` | TEXT | A2A context ID, server-generated |
| `buyer_agent_id` | TEXT | The `sub` of the validated agent token. **Never taken from the payload** |
| `product_id` | TEXT | Product requested |
| `quantity` | INTEGER | 1–10 000 |
| `state` | TEXT | `OFFERED` or a final outcome (§4) |
| `task_state` | TEXT | A2A `TaskState` per the mapping (contracts/a2a-mapping.md) |
| `buyer_rounds_used` | INTEGER | 0–3 (I-1) |
| `final_response_sent` | INTEGER (bool) | True once the seller has given its one final response after round 3 |
| `current_offer_id` | TEXT NULL | The only offer that can be accepted or countered (FR-017) |
| `outcome` | TEXT NULL | `AGREED`, `REJECTED`, `NO_AGREEMENT`, `EXPIRED`, `CANCELED` or `FAILED` |
| `outcome_reason` | TEXT NULL | Stable reason code |
| `agreed_unit_price_cents`, `agreed_total_cents` | INTEGER NULL | Set only for `AGREED` |
| `created_at`, `updated_at` | TEXT | |

- **Unique key:** `(buyer_agent_id, negotiation_id)`.
- **No transitions out of a final state:** an update that would change a final `state` is
  rejected.
- **Authorization:** a negotiation is visible only to its `buyer_agent_id`. Other callers get
  `TaskNotFoundError`.

### 1.3 `offer` — seller offers and buyer counteroffers, immutable (FR-017, FR-027a)

| Field | Type | Rules |
|---|---|---|
| `offer_id` | TEXT PK | UUIDv7 |
| `negotiation_id` | TEXT FK | |
| `kind` | TEXT | `OFFER` (seller) or `COUNTER_OFFER` (buyer) |
| `round` | INTEGER | 0 for the initial quote; 1–3 for buyer counteroffers and the seller offers answering them |
| `in_response_to` | TEXT NULL | The offer this answers |
| `is_final` | INTEGER (bool) | True for the seller's final counteroffer after round 3 |
| `product_id`, `product_name`, `unit` | TEXT | Copied at issue time, never rewritten (FR-027a) |
| `quantity` | INTEGER | |
| `unit_price_cents`, `total_cents` | INTEGER | `total_cents = unit_price_cents × quantity` |
| `issued_at`, `expires_at` | TEXT | `expires_at = issued_at + 5 minutes` (C-002) |

- **Immutable:** triggers reject `UPDATE` and `DELETE`, so a catalog change can never rewrite an
  issued offer.

### 1.4 `processed_message` — idempotency (FR-021)

| Field | Type | Rules |
|---|---|---|
| `caller_agent_id` | TEXT | From the validated token |
| `message_id` | TEXT | A2A `Message.messageId` |
| `request_digest` | TEXT | SHA-256 of the canonical request payload |
| `response_json` | TEXT | The JSON-RPC result or error returned the first time |
| `created_at` | TEXT | |

- **Key:** primary key `(caller_agent_id, message_id)`.
- **Replay:** a repeat with the same digest returns `response_json` unchanged.
- **Conflict:** a repeat with a different digest gets `InvalidParamsError`, reason
  `MESSAGE_ID_REUSED`.

### 1.5 `agent_event` — append-only event record (FR-024, FR-025)

| Field | Type | Rules |
|---|---|---|
| `seq` | INTEGER PK AUTOINCREMENT | Local ordering |
| `event_id` | TEXT UNIQUE | UUIDv7 |
| `occurred_at` | TEXT | |
| `agent_role` | TEXT | `MARKET_AGENT` |
| `agent_id` | TEXT | This agent's canonical AEN Agent ID |
| `negotiation_id` | TEXT NULL | Correlation key shared with the buyer |
| `message_id` | TEXT NULL | |
| `event_type` | TEXT | See §3 |
| `truth_label` | TEXT | `LIVE` |
| `summary_json` | TEXT | Non-secret summary: amounts, states, reason codes. Never tokens, keys or owner credentials (FR-026) |

- **Append-only:** triggers reject `UPDATE` and `DELETE`.

## 2. Personal Agent store

### 2.1 `buyer_limit` — owner-set limits (FR-016)

| Field | Type | Rules |
|---|---|---|
| `product_id` | TEXT PK | The Market Agent's product identifier |
| `currency` | TEXT | `USD` |
| `target_price_cents` | INTEGER | > 0 |
| `max_price_cents` | INTEGER | ≥ `target_price_cents` |
| `updated_at` | TEXT | |

- **Who writes:** the buyer's owner, through the Personal Agent's local `limits` command. The Personal
  Agent has no inbound interface (C-005). Each change appends a `BUYER_LIMIT_SET` event.

### 2.2 `negotiation` — buyer-side copy (FR-018, FR-024)

Same fields as §1.2, except:
- `seller_agent_id` replaces `buyer_agent_id`.
- `endpoint_url` holds the verified interface URL taken from the Registry's card copy (FR-003,
  FR-004).
- `seller_ownership_truth_label` holds the Registry's ownership label (FR-002, FR-025).
- `task_id` and `context_id` are learned from the seller's response.
- `outcome_observed_by` is `BOTH` or `BUYER_ONLY` (spec §4).

### 2.3 `offer` — buyer-side copy of every offer and counteroffer

Same fields as §1.3, stored as sent and received. Immutable.

### 2.4 `outbound_message` — retry safety (FR-021)

| Field | Type | Rules |
|---|---|---|
| `message_id` | TEXT PK | Generated once per logical message and reused on a retry |
| `negotiation_id` | TEXT | |
| `payload_json` | TEXT | Exact payload, so a retry is byte-identical |
| `response_json` | TEXT NULL | The response once received |
| `created_at` | TEXT | |

### 2.5 `agent_event` — same schema as §1.5, with `agent_role = PERSONAL_AGENT`

## 3. Event types

| Event type | Agent | Meaning |
|---|---|---|
| `CATALOG_PRODUCT_UPSERTED`, `CATALOG_PRODUCT_REMOVED` | Market | Owner catalog change (who: the owner of the agent; no owner identifier stored) |
| `BUYER_LIMIT_SET` | Personal | Owner set or updated buyer limits |
| `COUNTERPART_DISCOVERED`, `NO_COUNTERPART_FOUND` | Personal | Discovery result through the Registry |
| `COUNTERPART_VALIDATED`, `COUNTERPART_REJECTED` | Personal | ACTIVE check and endpoint selection (FR-002 to FR-004) |
| `ACTIVE_CHECK_PASSED`, `ACTIVE_CHECK_FAILED` | Both | Registry ACTIVE check before each outgoing message (Personal) or for each inbound caller (Market) |
| `TOKEN_OBTAINED`, `TOKEN_REFUSED` | Personal | Issuer result (token content never recorded) |
| `AUTH_ACCEPTED`, `AUTH_REJECTED` | Market | Token validation result (reason code only) |
| `MESSAGE_SENT`, `MESSAGE_RECEIVED` | Both | A2A message with `message_id`, payload `type` and amounts |
| `DECISION` | Both | Accept, counter, reject or decline, with the rule that produced it (`rule` field) |
| `NEGOTIATION_STATE_CHANGED` | Both | Old and new state, task state, round |
| `OFFER_EXPIRED` | Both | Expiry detected |
| `NEGOTIATION_FINISHED` | Both | Final outcome, agreed terms, observed-by, and the notice that order, payment and delivery are outside Feature 002 |
| `DUPLICATE_MESSAGE_REPLAYED` | Market | Idempotent replay |

## 4. Negotiation state machine (spec §4, I-1, I-2)

**States:** `QUOTE_REQUESTED` (buyer side, before the response), `OFFERED`, `COUNTERED` (buyer side,
between sending a counteroffer and receiving the response), and the final states `AGREED`,
`REJECTED`, `NO_AGREEMENT`, `EXPIRED`, `CANCELED`, `FAILED`.

| Trigger | Precondition | Result |
|---|---|---|
| `QUOTE_REQUEST` received | Product exists and is not removed | Offer at the current list price, round 0, expires in 5 minutes → `OFFERED` (task `INPUT_REQUIRED`) |
| `QUOTE_REQUEST` received | Product unknown or removed | `REJECTED`, reason `PRODUCT_NOT_AVAILABLE` (task `REJECTED`) |
| Buyer evaluates the round-0 offer | Price ≤ target | Buyer sends `ACCEPT` |
| Buyer evaluates the round-0 offer | Price > target | Buyer sends `COUNTER_OFFER` at its target, capped at its maximum (round 1) |
| Buyer evaluates a later seller offer | Price ≤ maximum | Buyer sends `ACCEPT` |
| Buyer evaluates a later seller offer | Price > maximum, rounds used < 3, not final | Buyer sends `COUNTER_OFFER` = min(floor((previousCounter + offer)/2), maximum) |
| Buyer evaluates the seller's final offer | Price > maximum | Buyer sends `DECLINE`, reason `ROUNDS_EXHAUSTED` → `NO_AGREEMENT` |
| `COUNTER_OFFER` received | Product removed | `REJECTED`, reason `PRODUCT_REMOVED` (task `REJECTED`: the seller refuses to perform the task, D-034) |
| `COUNTER_OFFER` received | Counter ≥ current floor | `AGREED` at the counter price (task `COMPLETED`) |
| `COUNTER_OFFER` received | Counter < floor, round 1 or 2 | Seller offer = max(ceil((previousOffer + counter)/2), floor), same round → `OFFERED` |
| `COUNTER_OFFER` received | Counter < floor, round 3 | **Final** seller offer as above, `is_final = true` → `OFFERED` (I-1) |
| `COUNTER_OFFER` received | A fourth counteroffer, or one after the final offer | Error, reason `ROUND_LIMIT_EXCEEDED`; no state change |
| `ACCEPT` received | References the current offer, not expired | `AGREED` at the offer's terms, even if the product was removed or prices changed since (I-2) (task `COMPLETED`) |
| `ACCEPT` received | Current offer expired | `EXPIRED` (task `COMPLETED`) |
| `ACCEPT` or `COUNTER_OFFER` received | References a non-current offer | Error, reason `OFFER_SUPERSEDED`; no state change |
| `DECLINE` received | After the final offer | `NO_AGREEMENT` (task `COMPLETED`) |
| `DECLINE` received | Otherwise | `REJECTED`, reason `BUYER_DECLINED` (task `COMPLETED`: commercial rejection, the task itself completed, D-034) |
| `CancelTask` | Non-final | `CANCELED` (task `CANCELED`) |
| Next access or state change, or the in-process sweep (D-040) | Current offer's `expiresAt` has passed and state `OFFERED` | `EXPIRED` (task `COMPLETED`); an `OFFER_EXPIRED` event is appended |
| Seller processing error | Any | `FAILED` (task `FAILED`) |

**Buyer-only failures:** the counterpart is not ACTIVE before an outgoing message
(`COUNTERPART_NOT_ACTIVE`), the seller is unreachable or answers invalidly, or the issuer refuses a
token. These are recorded `FAILED` with `outcome_observed_by = BUYER_ONLY`. The seller's task, if
any, later expires on its own.

**Amendment (D-058, 2026-12-22; approved, not implemented):** a failed
[security bootstrap](contracts/agent-cards.md#security-bootstrap-d-058) is also a buyer-only failure, with the
reason code listed there. `outcome_reason` has no value constraint, so no schema migration is expected.

**Stock:** never read during negotiation, and not reserved or decremented on agreement (I-2,
FR-027b).

## 5. Agent access token (not persisted)

| Claim | Value |
|---|---|
| Header `alg` / `kid` | `ES256` / the issuer's current key ID |
| `iss` | The issuer's configured base URL |
| `sub` | The caller's canonical AEN Agent ID |
| `aud` | The Market Agent's canonical AEN Agent ID |
| `iat`, `nbf`, `exp` | `exp = iat + 300 s` (JWT lifetime). Verifiers apply a 60 s clock tolerance, so verification is possible up to 360 s after issuance while the key is available (D-036) |
| `jti` | UUIDv7 |

Tokens never appear in stores, events or logs (FR-026). The issuer's private key exists only in its
process memory. A restart generates a new key pair. Earlier tokens can still verify from a verifier's
cached public key until `exp` plus the 60 s clock tolerance (up to 360 s after issuance); no
immediate revocation is claimed (D-036).
