# Data Model — Feature 001: Agent Registration & Discovery

**Status:** Phase 1 output of `/speckit-plan`, 2026-12-09. Reconciled with the owner decisions
C-008 to C-015 and the approved technology baseline (D-009).
**Source of behaviour:** [spec.md](spec.md). Technology choices are in [research.md](research.md);
the physical target is PostgreSQL 18.x (D-009).

This model replaces the earlier draft. That draft queued verification at registration and allowed
system-scheduled retries, both of which contradict FR-018.

## 1. Entities

### 1.1 Agent

| Field | Type | Rules |
|---|---|---|
| agent_id | uuid (UUIDv7) PK | Canonical AEN identity. Immutable. Never reused (FR-001, FR-015). |
| owner_issuer | text | From the validated principal only (FR-002). Kept in the tombstone. |
| owner_subject | text | From the validated principal only. Kept in the tombstone. |
| canonical_origin | text | FR-021 form `https://<ascii-host>`, or FR-022 form `http://localhost[:port]`. Must also pass FR-023. Kept in the tombstone as the last origin. |
| origin_kind | enum `PRODUCTION`, `LOCAL_DEV`, nullable | `LOCAL_DEV` can only be created when local development is enabled (R-12). Null in a tombstone. |
| agent_card_url | text nullable | `canonical_origin + '/.well-known/agent-card.json'`. Null in a tombstone. |
| status | enum `PENDING_VERIFICATION`, `ACTIVE`, `DEACTIVATED` | No other states (§10 of the spec). |
| current_challenge_id | uuid FK nullable | The agent's newest challenge, whatever its state. Null in a tombstone. |
| card_snapshot | jsonb nullable | Allowlisted A2A technical fields from the last successful validation. No commercial data (FR-003). |
| card_digest | text nullable | SHA-256 of the canonical JSON of the validated card. |
| a2a_protocol_version | text nullable | `1.0.1` profile used for validation. |
| ownership_truth_label | enum `LIVE`, `SIMULATED` nullable | How the last successful ownership proof was made. |
| created_at | timestamptz | Kept in the tombstone. |
| updated_at | timestamptz nullable | Null in a tombstone. |
| activated_at | timestamptz nullable | Time of the most recent transition to ACTIVE. |
| last_verified_at | timestamptz nullable | Time of the last successful verification. |
| deactivated_at | timestamptz nullable | Set exactly when status is DEACTIVATED. |

**Constraints and indexes**
- `UNIQUE (canonical_origin) WHERE status = 'ACTIVE'`: at most one ACTIVE agent per origin (FR-019).
- `CHECK ((status = 'DEACTIVATED') = (deactivated_at IS NOT NULL))`.
- Index `(owner_issuer, owner_subject, agent_id)` for owner listing.
- Partial index `(agent_id) WHERE status = 'ACTIVE'` for discovery keyset scans.

**Tombstone (C-012, FR-015):** in the deactivation transaction, set every column to null except
`agent_id`, `owner_issuer`, `owner_subject`, `canonical_origin` (the last origin), `status`
(`DEACTIVATED`), `created_at`, and `deactivated_at`. In the same transaction, delete the agent's
skill rows, all of its `DomainChallenge` rows, and any `IdempotencyReplaySecret` rows for it. The row
is never deleted, `agent_id` is never reassigned, and the tombstone does not hold the origin, because
only ACTIVE rows are covered by the uniqueness index.
- `CHECK (status <> 'DEACTIVATED' OR (card_snapshot IS NULL AND current_challenge_id IS NULL))`.
- Verification attempts (§1.4) and lifecycle events (§1.5) are **kept** after deactivation as
  append-only audit records (C-014, FR-025). The deactivation transaction first ends every QUEUED or
  RUNNING attempt as FAILED with `AGENT_DEACTIVATED` (C-018), then scrubs every attempt column that
  is not on the audit allowlist (`challenge_id`, `checked_origin`, `lease_expires_at`).

**No commercial fields.** The AEN Commerce Profile is a separate registry, keyed by `agent_id`, and
outside this feature (spec §4). The Registry exposes no write path for commercial data.

### 1.2 AgentSkill (discovery index)

| Field | Type | Rules |
|---|---|---|
| agent_id | uuid FK | |
| skill_id | text | Exact `skills[].id` from the card (C-004). |
| tags | text[] | Lowercased `skills[].tags` (C-004). |

- `PRIMARY KEY (agent_id, skill_id)`.
- GIN index on `tags`. B-tree index on `skill_id`.
- Rebuilt in the activation transaction. Deleted on deactivation. Discovery always joins
  `agent.status = 'ACTIVE'`.

### 1.3 DomainChallenge

| Field | Type | Rules |
|---|---|---|
| challenge_id | uuid PK | |
| agent_id | uuid FK | |
| bound_origin | text | Canonical origin at issuance. An origin change invalidates the challenge (FR-017). |
| dns_record_name | text | `_aen-verification.<ascii-host>` (R-07). |
| value_hash | bytea | SHA-256 of the TXT value. The raw value is never stored or logged. |
| issued_at | timestamptz | |
| expires_at | timestamptz | `issued_at + 60 minutes`. |
| attempts_started | smallint | `CHECK (attempts_started BETWEEN 0 AND 5)`. Incremented only when the worker claims an attempt, QUEUED → RUNNING (C-009, FR-020). |
| state | enum `OPEN`, `CONSUMED`, `INVALIDATED` | Persisted states only. `EXPIRED` is **not** persisted: the API derives it from `expires_at` (contract `ChallengeStatus.state`). A sweeper may mark expired rows `INVALIDATED` with reason `EXPIRED`. |
| invalidation_reason | enum nullable | `SUPERSEDED` (renewal), `ORIGIN_CHANGED`, `EXPIRED`. There is no deactivation reason: deactivation deletes the agent's challenge rows (C-012), and the `AGENT_DEACTIVATED` lifecycle event records it in the audit trail. |
| consumed_at, invalidated_at | timestamptz nullable | |
| truth_label | enum `LIVE`, `SIMULATED` | `SIMULATED` when issued for verification by the Simulated DNS adapter. |

**Constraint:** `UNIQUE (agent_id) WHERE state = 'OPEN'`. Issuing a new challenge invalidates the
previous OPEN challenge in the same transaction.

**Single-use (FR-016):** the challenge moves to `CONSUMED` only inside the activation transaction.
DNS success alone changes nothing.

**Counting (C-009):** `attempts_started` is incremented in the worker's claim transaction, in the same
statement that moves the attempt from QUEUED to RUNNING. The claim is refused if the counter has
already reached 5. Accepting a request, a queued attempt that is never claimed, and a duplicate
request that returns an existing attempt do not count. A claimed attempt still counts if it later
ends `ATTEMPT_ABANDONED`.

**Renewal (C-013):** a challenge is renewable only when `now() >= expires_at` or
`attempts_started = 5`. Otherwise renewal is rejected with `CHALLENGE_STILL_VALID`.

**Deletion:** all challenge rows for an agent are deleted when it is deactivated (C-012).

### 1.4 VerificationAttempt (operational record, then audit record)

| Field | Type | Rules |
|---|---|---|
| attempt_id | uuid PK | Audit field. |
| agent_id | uuid FK | Audit field. |
| attempt_number | smallint nullable | Audit field. The 1–5 ordinal within its challenge, assigned in the claim transaction (C-009). Null if the attempt was never claimed. |
| challenge_id | uuid FK nullable, `ON DELETE SET NULL` | Operational only. Null after deactivation. |
| checked_origin | text nullable | Operational only. Canonical origin at acceptance; must still match at activation. Null after deactivation. |
| status | enum `QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, `ATTEMPT_ABANDONED` | Audit field (`attemptStatus`, C-014). |
| result_code | text nullable | Audit field. Bounded catalogue (§3). |
| truth_label | enum `LIVE`, `SIMULATED`, `EXPLORATORY`, `FUTURE` | Audit field (`truthLabel`, C-014). Feature 001 writes `LIVE` or `SIMULATED`. |
| queued_at, started_at, finished_at | timestamptz | Audit timestamps. |
| lease_expires_at | timestamptz nullable | Operational only. Set while RUNNING. Null after deactivation. |

- The requester is always the owning principal (FR-018), so it is not stored per attempt. The owner
  is on the agent row and its tombstone.
- **Constraint:** `UNIQUE (agent_id) WHERE status IN ('QUEUED','RUNNING')` (FR-020).
- **No automatic retries:** a RUNNING attempt whose lease expires (for example after a worker crash)
  moves to status `ATTEMPT_ABANDONED` (result code `ATTEMPT_ABANDONED`) and is never re-run. It still counts
  toward the cap.
- **Append-only after completion:** once SUCCEEDED or FAILED, an attempt row is never updated except
  for the deactivation scrub of operational columns. It is never deleted.

### 1.5 LifecycleEvent (append-only audit record, C-014 / FR-025)

| Field | Type | Rules |
|---|---|---|
| event_id | uuid PK | |
| agent_id | uuid FK | |
| event_type | text | `AGENT_REGISTERED`, `CHALLENGE_ISSUED`, `CHALLENGE_INVALIDATED`, `VERIFICATION_REQUESTED`, `VERIFICATION_STARTED`, `VERIFICATION_FAILED`, `AGENT_ACTIVATED`, `ORIGIN_CHANGED`, `AGENT_DEACTIVATED`. |
| occurred_at | timestamptz | Written in the same transaction as the state change. |
| actor_type | text | `OWNER` or `SYSTEM` (worker, reaper, sweeper). |
| from_status, to_status | agent status enum, nullable | `fromStatus`/`toStatus`: the agent lifecycle transition, where the event changes agent status. |
| attempt_status | enum `QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, `ATTEMPT_ABANDONED`, nullable | `attemptStatus`, where the event concerns an attempt. |
| attempt_id | uuid nullable | Where applicable. |
| attempt_number | smallint nullable | Where applicable. |
| result_code | text nullable | Where applicable. |
| truth_label | enum `LIVE`, `SIMULATED`, `EXPLORATORY`, `FUTURE` | `truthLabel` (C-014). Feature 001 writes `LIVE` or `SIMULATED`. |

- **Append-only:** the application database role has `INSERT` and `SELECT` only on this table. There is
  no `UPDATE` or `DELETE`.
- **Allowlist only:** the columns above are the complete set (C-014, FR-025, D-018).
- **Never stored:** owner tokens or principal hashes, Agent Card snapshots, challenge hashes or values,
  encrypted replay material, DNS TXT contents, HTTP bodies, resolved addresses, or secrets. There is
  no free-form metadata column.
- **Not public:** no public API reads audit records. Owners see their own attempts through the owner
  attempt endpoint.

### 1.6 IdempotencyRecord

| Field | Type | Rules |
|---|---|---|
| owner_issuer, owner_subject | text | Scope. |
| idempotency_key | text | Client key, 8–128 characters. |
| operation | text | For example `register`, `change_origin`, `renew_challenge`. |
| agent_id | uuid nullable | The agent the operation created or changed. |
| request_digest | bytea | SHA-256 of method, path, and canonicalized body. |
| response_status, response_body | int, jsonb | Replayed on an exact match. **Never contains the challenge value**; the value is re-attached from §1.7 on replay. |
| created_at, expires_at | timestamptz | Retention 24 h. |

**Primary key:** `(owner_issuer, owner_subject, operation, idempotency_key)`.

### 1.7 IdempotencyReplaySecret

This table exists only so that an exact idempotent replay can return the same challenge value (D-017).

| Field | Type | Rules |
|---|---|---|
| owner_issuer, owner_subject, operation, idempotency_key | text | FK to the IdempotencyRecord. |
| agent_id | uuid | Used to delete the row on deactivation. |
| ciphertext, nonce, key_id | bytea, bytea, text | The challenge value, encrypted with AES-256-GCM (proposal) under an application key. |
| expires_at | timestamptz | `created_at + 24 h`. Expired rows are purged. |

- Encryption keys live outside source control and outside the database, in the deployment's secret
  store or environment injection, and are referenced only by `key_id`.
- The plaintext is never stored or logged. Verification compares against `DomainChallenge.value_hash`
  only and never reads this table.
- Rows are also deleted when a newer challenge supersedes the one they hold, or when the agent is
  deactivated.

### 1.8 RateLimitBucket

| Field | Type | Rules |
|---|---|---|
| scope_key | text | For example `issue:agent:<id>`, `discover:ip:<hash>`. |
| window_start | timestamptz | |
| count | int | |

**Primary key:** `(scope_key, window_start)`. Old windows are pruned.

## 2. State transitions

### 2.1 Agent

```text
            register (challenge issued, no attempt)
                 │
                 ▼
     ┌──► PENDING_VERIFICATION ──── owner deactivates ───┐
     │           │                                       │
     │  activation txn succeeds                          ▼
     │  (DNS + card + all checks)                   DEACTIVATED  (terminal tombstone)
     │           ▼                                       ▲
     │        ACTIVE ─────────── owner deactivates ──────┘
     │           │
     └── owner changes origin (new challenge, same agent_id)
```

- **D-059, D-060-B (approved, not implemented):** every origin-change transition, including before first activation, also requires authorization signed by the currently ACTIVE key.
- **D-060-A (approved, not implemented):** an agent is created together with its first ACTIVE signing key, in one transaction. The key records are not yet modelled here.

- Failed attempts leave `PENDING_VERIFICATION` unchanged.
- No transition leaves `DEACTIVATED`.

### 2.2 DomainChallenge

- `OPEN → CONSUMED`: inside a successful activation transaction.
- `OPEN → INVALIDATED`, with one of these reasons: `SUPERSEDED` (owner renewal), `ORIGIN_CHANGED`,
  `EXPIRED`.
- Deactivation **deletes** all of the agent's challenge rows instead of invalidating them (C-012). The
  `AGENT_DEACTIVATED` lifecycle event is kept in the audit trail (FR-025).
- A failed attempt, including DNS success followed by card failure or `ORIGIN_CONFLICT`, leaves the
  challenge `OPEN` (FR-020).

### 2.3 VerificationAttempt

- `QUEUED → RUNNING`: claimed with `FOR UPDATE SKIP LOCKED`.
- `RUNNING → SUCCEEDED`: the activation transaction committed.
- The claim transaction is `QUEUED → RUNNING`, plus `attempts_started + 1` and `attempt_number = attempts_started` (C-009).
- `RUNNING → FAILED`: any failure code. Also set by the deactivation transaction
  (`AGENT_DEACTIVATED`, C-018); the attempt keeps its `attempt_number`.
- `RUNNING → ATTEMPT_ABANDONED`: worker lease expired (lease reaper). It counts and is never re-run.
- `QUEUED → FAILED`: the claim transaction finds the agent DEACTIVATED (a defensive safeguard: normal
  deactivation has already ended every queued attempt, C-018; the check guards against inconsistent
  or concurrent states and is kept), or the challenge invalidated,
  expired, or already at 5 started attempts (`AGENT_DEACTIVATED`, `CHALLENGE_INVALIDATED`,
  `CHALLENGE_EXPIRED`). The attempt is **not counted** and no outbound request is made. The
  deactivation transaction also performs `QUEUED → FAILED` (`AGENT_DEACTIVATED`, C-018), likewise
  without counting.
- Terminal statuses (`SUCCEEDED`, `FAILED`, `ATTEMPT_ABANDONED`) are never changed again: every
  worker write re-checks `status = 'RUNNING'` under the row lock and otherwise records nothing.

## 3. Verification result codes

The codes are bounded and safe to show to the owner. None of them carry raw remote content or
resolved private addresses.

| Code | Stage |
|---|---|
| `DNS_RECORD_NOT_FOUND`, `DNS_VALUE_MISMATCH`, `DNS_LOOKUP_FAILED` | Ownership proof |
| `DESTINATION_FORBIDDEN`, `LOCALHOST_NOT_LOOPBACK` | Egress policy |
| `CONNECT_FAILED`, `TLS_FAILED`, `TIMEOUT` | Transport |
| `REDIRECT_NOT_ALLOWED`, `HTTP_STATUS_NOT_OK`, `RESPONSE_TOO_LARGE`, `CONTENT_TYPE_INVALID` | HTTP |
| `CARD_INVALID_JSON`, `CARD_SCHEMA_INVALID`, `CARD_LIMITS_EXCEEDED` | Agent Card validation |
| `CARD_INTERFACE_NOT_ALLOWED` | `supportedInterfaces` policy: wrong host or port, or a scheme other than `https` (or local `http`), including `ws`, `wss`, `grpc://` (FR-024, C-011, C-015) |
| `ORIGIN_CONFLICT` | Activation; this is FR-019's conflict response (C-008) |
| `AGENT_DEACTIVATED`, `CHALLENGE_INVALIDATED`, `CHALLENGE_EXPIRED` | Pre-flight or activation checks |
| `ATTEMPT_ABANDONED` | Worker lease expired |
| `SUCCEEDED_ACTIVATED` | Success |

## 4. Validation rules (summary)

- Origin: research R-04 (FR-021, FR-022) and hostname eligibility R-17 (FR-023).
- Agent Card: research R-13 (FR-005) and the interface authority policy R-18 (FR-024).
- Owner identity comes only from the validated principal. Any `owner_id`-like field in a request body
  is rejected as an unknown field (US-001 scenario 3).
- All agent-supplied text is untrusted display data. It is bounded in size and never interpreted.

## 5. Data handling

- Never persist tokens, private keys, seed phrases, or wallet material. This feature has none.
- Never persist plaintext challenge values. The only copy is the encrypted replay secret (§1.7), kept
  for at most 24 h.
- Never persist raw fetch bodies, DNS TXT contents, or resolved addresses.
- Audit records follow the allowlists in §1.4 and §1.5 (C-014).
- Public projections are allowlists (contract `AgentPublicProfile`). Owner identifiers never appear
  in public responses.
