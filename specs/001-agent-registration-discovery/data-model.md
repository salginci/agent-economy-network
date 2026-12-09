# Logical Data Model — Feature 001

**Status:** Proposed; physical schema waits for technology approval.

## Entity: Agent

| Field | Type (logical) | Notes |
|---|---|---|
| agent_id | opaque unique string | AEN canonical ID; immutable; never reused |
| owner_issuer | string | OIDC issuer claim from trusted principal |
| owner_subject | string | OIDC subject claim from trusted principal |
| agent_origin | HTTPS URL | Owner-provided public HTTPS origin used to construct the standard well-known card URL |
| agent_card_url | URL | Derived as origin + /.well-known/agent-card.json |
| status | enum | PENDING_VERIFICATION, ACTIVE, DEACTIVATED |
| card_digest | string | Digest of last successfully validated Agent Card snapshot |
| card_snapshot | JSON object | Validated public Agent Card projection/snapshot |
| created_at | timestamp | Creation time |
| updated_at | timestamp | Last successful owner-visible change |
| last_verified_at | timestamp nullable | Last successful verification |
| deactivated_at | timestamp nullable | Terminal deactivation timestamp |\n| last_verification_error_code | string nullable | Safe, bounded machine-readable status for the owner view |

Unique constraint: `agent_id`. Owner lookup index: `(owner_issuer, owner_subject, created_at)`. Discovery index: active status plus indexed skill IDs/tags.

## Entity: AgentSkill

| Field | Type | Notes |
|---|---|---|
| agent_id | string | Parent agent |
| skill_id | string | Exact A2A AgentSkill.id |
| name | string | Display name from the Agent Card |
| description | string | Description from the Agent Card |
| tags | string array | Normalized lowercase values for exact tag filtering |

Use a uniqueness constraint on `(agent_id, skill_id)`.

## Entity: DomainVerificationChallenge

| Field | Type | Notes |
|---|---|---|
| challenge_id | opaque unique string | Challenge identity |
| agent_id | string | Parent agent |
| hostname | string | Hostname being proven |
| challenge_hash | string | Hash of the one-time DNS TXT value; raw challenge is never persisted |
| expires_at | timestamp | Short challenge expiry |
| verified_at | timestamp nullable | Proof completion time |
| created_at | timestamp | Challenge creation |

The suggested DNS record name is `_aen-verification.<hostname>`. A challenge is single-use and invalid after expiry.

## Entity: VerificationJob

| Field | Type | Notes |
|---|---|---|
| verification_id | opaque unique string | Job identity |
| agent_id | string | Target agent |
| requested_by | owner principal or system actor | Audit context |
| status | enum | QUEUED, RUNNING, SUCCEEDED, FAILED |
| attempt_count | integer | Bounded attempts |
| next_attempt_at | timestamp | Retry scheduling |
| last_error_code | string nullable | Machine-readable bounded error |
| created_at, updated_at | timestamps | Job lifecycle |

## Entity: LifecycleEvent

| Field | Type | Notes |
|---|---|---|
| event_id | opaque unique string | Event identity |
| agent_id | string | Related agent |
| event_type | string | Registered, verification succeeded/failed, origin changed, deactivated |
| actor_type | string | Owner, system, administrator (admin deferred) |
| actor_reference | string nullable | Safe principal reference; no tokens |
| occurred_at | timestamp | Event time |
| safe_metadata | JSON object | No secrets or raw external response bodies |

## Entity: IdempotencyRecord

| Field | Type | Notes |
|---|---|---|
| owner_issuer, owner_subject | string | Idempotency scope |
| idempotency_key | string | Client-generated key |
| request_digest | string | Detect key reuse with different body |
| response_snapshot | JSON object | Original stable response |
| created_at, expires_at | timestamp | Retention window |

## Data handling rules

- Do not persist authentication tokens, private keys, seed phrases, or wallet signing material.
- Do not persist raw Agent Card fetch error bodies.\n- Do not persist the raw DNS challenge token or log it.
- Retain only the validated Agent Card projection required for public discovery and A2A connection setup.
- Treat agent-provided descriptions, tags, and metadata as untrusted display data; never execute or interpret them as instructions.
- Apply bounded sizes and lengths to all external fields.
- Exact physical types, ID format, indexes, migrations, and retention periods require a technology decision.
