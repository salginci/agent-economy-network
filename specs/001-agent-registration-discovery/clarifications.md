# Clarification Record — Feature 001: Agent Registration & Discovery

**Status:** Decided — C-001 to C-004 and C-006 approved; C-005, C-007, and C-008 to C-015 decided by the owner (2026-12-09)\
**Purpose:** Resolve the open questions in spec.md sufficiently to create a reviewable technical plan. These are recommendations, not accepted architecture decisions until the project owner approves them.

## C-001 — Owner identity and authentication

**Question:** What authenticated principal contract does the Registry consume?

**Recommended default**
- The Registry consumes an authenticated principal from a framework-neutral authentication middleware.
- The principal is identified by the pair `issuer (iss) + subject (sub)` from a validated OIDC/JWT identity token.
- The Registry derives ownership from this trusted principal. Request bodies never establish ownership.
- No specific identity provider is selected by this feature.
- Local development and automated tests may use a development-only mock principal adapter. It must refuse to start in a production environment.

**Rationale**
This keeps the Registry independent of a particular cloud identity product and avoids building a complete identity platform as a prerequisite.

**Impact**
The owner key is a composite identity (`issuer`, `subject`), not a bare caller-provided string.

## C-002 — A2A Agent Card profile and verification

**Question:** Which A2A version/profile should the first Registry validate, and when?

**Recommended default**
- Target A2A Protocol **v1.0.1** for the first implementation.
- Derive the Agent Card URL from the registered HTTPS agent origin using the standard path `/.well-known/agent-card.json`.
- Require a valid Agent Card with the required v1.0.1 fields, including `name`, `description`, `supportedInterfaces`, `version`, `capabilities`, `defaultInputModes`, `defaultOutputModes`, and `skills`.
- Registration creates a `PENDING_VERIFICATION` record and returns a DNS TXT ownership challenge.
- The agent becomes `ACTIVE` only after both origin ownership proof and successful Agent Card fetch/schema validation.
- An owner can explicitly request re-verification. Changing the registered origin returns the record to `PENDING_VERIFICATION` until the new endpoint passes validation.
- Do not implement a periodic refresh job in the first slice.

**Refinement (approved 2026-12-09):** Registration creates the `PENDING_VERIFICATION` record and the DNS TXT challenge but does not start verification. Each explicit owner request queues exactly one background attempt: DNS TXT proof first, then Agent Card fetch/validation only if DNS proof succeeds. No automatic retries, polling, or scheduled outbound requests.

**Rationale**
A fixed A2A version and standard well-known URL remove ambiguity from the first interoperability milestone. Asynchronous verification avoids coupling registration latency to an external agent's availability.

**Security constraints**
- Production verification requires HTTPS.
- The verifier must block loopback, private, link-local, multicast, reserved, and cloud metadata destinations.
- Redirects must be disabled initially or revalidated hop-by-hop under the same egress policy.
- DNS resolution and connection behavior must resist DNS rebinding; use a controlled egress mechanism or pinned resolution.
- Enforce connection/overall timeouts and a strict response-size limit.
- Local HTTP/localhost endpoints may be enabled only by an explicit local-development configuration; never in production.

**Refinement (owner decision 2026-12-09) — local-development exception, reconciled with C-007:**
- Production requires HTTPS and normalized DNS hostnames (C-007).
- HTTP is permitted only for the exact hostname `localhost`, optionally with an explicit port, in an explicitly enabled local-development or test environment.
- That setting is disabled by default and is never available in production.
- The exception does not extend to other hostnames, IPv4 or IPv6 literals, or private network addresses.
- In local development, DNS TXT verification may use a deterministic mock adapter; its results are labelled Simulated.
- The Agent Card is still fetched and validated from the local HTTP endpoint.
- Production DNS ownership verification and SSRF protections are unchanged.
- The configuration mechanism is proposed in the plan (spec FR-022).

## C-003 — Discovery visibility and authentication

**Question:** Who can discover registered agents?

**Recommended default**
- In the first demo, active agents are publicly discoverable through read-only Registry endpoints.
- Registration, listing owned agents, update, verification, and deactivation require an authenticated owner principal.
- Only `ACTIVE` agents appear in public search and public profile endpoints.
- Public responses expose a deliberate allowlist of Agent Card fields and AEN metadata; they never expose owner identifiers, internal verification details, secrets, or wallet credentials.
- Private and unlisted visibility modes are out of the first slice.

**Rationale**
A public directory makes cross-owner agent discovery easy to demonstrate, while owner management remains authenticated. It also limits the initial authorization model to a testable boundary.

## C-004 — Capability matching

**Question:** What does capability-based search mean in the MVP?

**Recommended default**
- Search exact A2A `skills[].id` values using a `skillId` query parameter.
- Support exact tag matching against A2A `skills[].tags` using a `tag` query parameter; normalize tags to lowercase for indexing.
- Do not use fuzzy matching or free-text search in the first slice.
- Do not treat the A2A `capabilities` object (streaming, push notifications, etc.) as business skills. It describes protocol features rather than the agent's domain tasks.

**Rationale**
Exact skill IDs provide predictable behavior and a direct mapping to the A2A Agent Card. Free-text and ranking can be added after the first end-to-end scenario.

## C-005 — Updates, deactivation, and reactivation

**Question:** Which changes require re-verification and how does an agent return from deactivation?

**Recommended default**
- The Agent Card is the authoritative source for agent name, description, protocol interfaces, capabilities, and skills.
- AEN stores a validated snapshot and digest of the Agent Card for discovery; the owner cannot independently override those Agent Card fields in the Registry.
- Changing the registered origin always triggers re-verification. The new origin is not discoverable until verification succeeds.
- An owner can trigger manual re-verification without changing the origin.
- Deactivation is terminal for the first slice. The old `agent_id` remains reserved and non-discoverable; re-onboarding creates a new identity.
- `SUSPENDED` and reactivation workflows are deferred.

**Rationale**
This keeps a single source of truth for protocol metadata and avoids lifecycle complexity before the first demo.

**Owner decision (approved 2026-12-09) — supersedes the proposal above where they differ:**
- The A2A Agent Card is authoritative for technical agent metadata: A2A endpoint and protocol-facing information, technical name and description, skills, capabilities, and other A2A technical metadata.
- The AEN Commerce Profile is authoritative for commercial information: products and service offerings, prices and commercial terms, seller-facing commercial presentation, and fulfillment information.
- These are separate registry concerns; neither overwrites the other's data. Both are associated through the stable canonical AEN Agent ID.
- The Agent ID stays the same when the agent's endpoint or origin changes; the change requires fresh verification but never a new ID.
- Explicit owner deactivation is permanent and terminal. The deactivated Agent ID is retained as a tombstone and is never reused or reactivated.
- Re-onboarding after deactivation creates a new AEN agent identity and a new Agent ID.
- A deactivated agent's origin becomes available for new registrations, which must complete fresh DNS ownership proof and full verification before activation.
- Temporary endpoint changes or verification failures are never treated as deactivation.
- Consequence (owner decision 2026-12-09): permanent deactivation invalidates all outstanding DNS challenges for the agent. A queued or running verification attempt checks the agent's lifecycle status before activation, and a deactivated agent never becomes ACTIVE again, even if a previously queued attempt completes successfully. No new lifecycle state is introduced.

## C-006 — Prove control of the registered origin

**Question:** How does AEN establish that the authenticated owner controls the domain they are registering?

**Recommended default**
- Require a DNS TXT challenge before an agent can become ACTIVE.
- On registration, generate a cryptographically random, single-use challenge with a 60-minute expiry.
- Return the required DNS record name and value only to the authenticated owner. Proposed record name: `_aen-verification.<registered-hostname>`.
- Verify that the exact challenge value is published in DNS before fetching the Agent Card.
- Store only a hash of the challenge value and the challenge expiry; never log the raw value.
- After domain proof succeeds, fetch and validate the standard A2A Agent Card using the SSRF-safe egress component.
- A changed agent origin requires a fresh ownership challenge and new Agent Card verification.
- Local development may use a mock domain-verification adapter only in the local/test profile.

**Refinement (approved 2026-12-09) — attempts and renewal:** At most one queued or running verification attempt per agent; a duplicate request returns the existing attempt. At most five started attempts per challenge; duplicates do not count. When a challenge expires or reaches the limit, the agent stays `PENDING_VERIFICATION` and the owner may request a fresh 60-minute challenge for the same agent, invalidating the previous one; no new AEN Agent ID is created. Challenge issuance and renewal are rate-limited server-side (thresholds in the plan). Every started attempt counts toward the limit, including attempts that pass DNS but fail Agent Card validation or activation.

**Refinement (approved 2026-12-09) — meaning of single-use:** Single-use means one successful activation, not one successful DNS check. A challenge is consumed only when its agent becomes `ACTIVE`. If DNS proof succeeds but Agent Card retrieval/validation fails, or activation loses the atomic origin-conflict check, the challenge remains valid for its remaining attempts and original 60-minute period. Every attempt re-checks the DNS TXT record; previous DNS results are never cached or reused. The challenge is invalidated when the agent becomes `ACTIVE`, the owner requests a fresh challenge, the origin changes, or the 60-minute expiry is reached. The owner must keep the TXT record published until activation succeeds or the challenge expires.

**Rationale**
A successful Agent Card fetch proves reachability and schema conformance, not that the registering owner controls the domain. DNS TXT proof binds the agent registration to control of the registered hostname.

**Limitations**
DNS proof demonstrates control of the DNS zone at verification time. It does not certify the legal identity of the owner, the safety of the agent, or the truthfulness of its claims.

## C-007 — Normalized HTTPS origin

**Question:** What is the canonical form of an agent origin for storage, uniqueness, and activation conflict checks?

**Owner decision (approved 2026-12-09)**
1. HTTPS is mandatory; HTTP is rejected.
2. Only DNS hostnames are allowed; IPv4 and IPv6 literals are rejected.
3. Hostnames are normalized to lowercase.
4. Internationalized domain names are converted to lowercase ASCII A-label form using IDNA processing.
5. A trailing DNS dot is removed.
6. An absent port and port 443 are equivalent; 443 is omitted in the canonical form. Other ports are rejected.
7. Only an empty path or a single `/` is accepted; it is removed.
8. Query strings, fragments, usernames, and passwords are rejected.
9. Canonical form: `https://<lowercase-ascii-hostname>` with no trailing slash.

Examples: `https://MARKET.example.com:443/` → `https://market.example.com`; `https://market.example.com` → `https://market.example.com`; `http://market.example.com`, `https://market.example.com:8443`, and `https://market.example.com/path` → rejected.

Note (2026-12-09): these examples illustrate normalization only. Under C-010, `example.com` names are reserved and are rejected at registration in production; spec acceptance scenarios therefore use an eligible placeholder domain.

This normalized value is used for FR-019 origin uniqueness and activation conflict checks (spec FR-021). The only exception is the local-development `localhost` rule recorded under C-002 (spec FR-022).

## Planning decisions (approved 2026-12-09)

These answer questions Q-1 to Q-6 raised by the technical plan. They are owner decisions and are reflected in spec.md.

## C-008 — Background origin conflict (plan Q-1)

**Owner decision (approved 2026-12-09):** The verification request is asynchronous. The API accepts it and returns the attempt resource. If another agent wins the atomic activation check, the attempt finishes with the stable result code `ORIGIN_CONFLICT`. This attempt result is FR-019's conflict response.

## C-009 — When an attempt counts (plan Q-2)

**Owner decision (approved 2026-12-09):**
- An attempt counts toward the five-attempt limit when the worker atomically claims it and moves it from `QUEUED` to `RUNNING`.
- Accepting or queuing a request does not consume an attempt.
- Once claimed, the attempt counts even if the worker crashes and it ends as `ATTEMPT_ABANDONED`.
- Duplicate requests that return an existing attempt never increment the counter.
- The limit stays at five started attempts per challenge.

## C-010 — Reserved and non-public hostnames (plan Q-3)

**Owner decision (approved 2026-12-09):** In production, registration (and origin change) rejects the following hostnames before any challenge is issued:
- single-label hostnames;
- `localhost` and every `*.localhost` name;
- every name in the current **IANA Special-Use Domain Names registry**, and any subdomain of those names. This covers, among others, `.local`, `.test`, `.invalid`, `.example`, `.onion`, `.alt`, `home.arpa`, and the reserved example domains `example.com`, `example.net`, and `example.org`. The registry is consumed as a pinned snapshot, not a hand-written list;
- `.internal` and its subdomains. This is recorded separately because the reservation comes from ICANN (private-use TLD), not from the IANA special-use registry.

The only exception is the exact hostname `localhost` in explicitly enabled local-development or test mode (C-002 refinement, FR-022). `*.localhost` stays rejected in local mode too.

## C-011 — A2A `supportedInterfaces` authority (plan Q-4)

**Owner decision (approved 2026-12-09). This is an AEN-specific trust policy; A2A itself does not require same-origin interfaces.**
- Every `supportedInterfaces[].url` must use the verified DNS hostname and the same effective port as the registered origin.
- Production: only `https` and `wss` on that verified authority. *(Narrowed by C-015: `wss` is out of scope.)*
- Local mode: only `http` and `ws` on the exact `localhost` authority approved by FR-022. *(Narrowed by C-015: `ws` is out of scope.)*
- Paths are allowed. User information, fragments, different hosts, and different ports are rejected.
- A card that violates this fails validation, and the agent stays `PENDING_VERIFICATION`.
- AEN does not fetch interface URLs during registration or verification.

## C-012 — Deactivated-agent tombstone (plan Q-5)

**Owner decision (approved 2026-12-09):** A tombstone retains only:
- the canonical AEN Agent ID;
- the owner principal (OIDC issuer and subject);
- the last normalized origin;
- the creation and deactivation timestamps.

The Agent Card snapshot and all challenge material are deleted. A tombstone does not reserve its former origin.

## C-013 — Challenge renewal and re-verifying an ACTIVE agent (plan Q-6)

**Owner decision (approved 2026-12-09):**
- An owner cannot renew a challenge that is still valid and has fewer than five started attempts. That request is rejected with the stable code `CHALLENGE_STILL_VALID`.
- Renewal is allowed only after the challenge expires or reaches the five-attempt limit.
- In Feature 001, an ACTIVE agent can be re-verified only by changing its origin. The agent keeps the same canonical Agent ID, returns to `PENDING_VERIFICATION`, receives a fresh challenge, and stays out of discovery until it is activated again.
- Same-origin manual refresh and periodic re-verification are outside Feature 001.
- This supersedes the wording "an owner can explicitly request re-verification" in C-002 and the C-005 proposal's "manual re-verification without changing the origin" for ACTIVE agents.

## C-014 — Audit trail after deactivation (plan OI-1)

**Owner decision (approved 2026-12-09):**
- Verification attempt history and lifecycle events are kept after deactivation, as append-only audit records separate from the five-field tombstone (C-012).
- Audit records retain, where applicable: agent ID, event ID and type, timestamp, actor type, lifecycle transition (`fromStatus`/`toStatus`), attempt ID and attempt number, `attemptStatus` (`QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, `ATTEMPT_ABANDONED`), result code, and `truthLabel` (`LIVE`, `SIMULATED`, `EXPLORATORY`, `FUTURE`). These are the only allowlisted fields; there is no free-form metadata. *(Field list clarified by the owner on 2026-12-09.)*
- Audit records never retain Agent Card snapshots, DNS challenge hashes, plaintext challenges, encrypted challenge replay material, DNS TXT contents, HTTP response bodies, authentication tokens, or secrets.
- Audit records are not exposed through public discovery APIs.

## C-015 — Interface transport scope (plan OI-2)

**Owner decision (approved 2026-12-09); narrows C-011:**
- Production: `supportedInterfaces[].url` must use `https` only.
- Local development: `http` only, and only for the exact `localhost` authority under the explicitly enabled local-mode rules (FR-022).
- `ws` and `wss` are out of scope for Feature 001.
- A2A JSON-RPC, gRPC, and HTTP+JSON bindings are supported where applicable over the approved HTTPS (or local `localhost` HTTP) transport. An A2A gRPC interface still uses an HTTPS URL with `protocolBinding: GRPC`; AEN does not define or accept a `grpc://` scheme.
- The same-host, same-effective-port, path, credential, and fragment rules of C-011 are unchanged. The A2A protocol version stays v1.0.1.

## C-016 — US1 registration decisions (owner, 2026-12-09)

- `https://localhost` is rejected in every mode. Only `http://localhost[:port]` is accepted, and only under explicitly enabled local development (FR-022).
- Every authenticated registration request counts toward the 20/hour per-owner registration limit and the 30/hour per-owner challenge-issuance limit, including exact idempotent replays and requests rejected with 422.
- The per-agent challenge count increases only when a new challenge is actually created.
- **Replay after challenge deletion:** a new error code, `IDEMPOTENCY_REPLAY_UNAVAILABLE` (HTTP 409), applies when the same `Idempotency-Key` and request digest are replayed after the original challenge material has been invalidated, consumed or deleted (for example by renewal, origin change, or permanent deactivation). In that case:
  - no agent, challenge or attempt is created;
  - no obsolete challenge material is returned;
  - the response explains safely that the original response can no longer be reproduced.

  A different digest with the same key still returns `IDEMPOTENCY_KEY_REUSED`. A new registration must use a new key.

## C-018 — Lifecycle and API consistency (owner, 2026-12-10)

- **Deactivation terminates outstanding attempts:** in the deactivation transaction every QUEUED or RUNNING attempt becomes FAILED with result code AGENT_DEACTIVATED. Challenge reference, checked origin and lease are cleared. A queued attempt is never counted (no attempt number); a running one keeps its number. A worker that returns later never overwrites a terminal attempt and never activates the agent. No new state is introduced.
- **Confirmed:** changing to the same origin returns 400; renewal of an ACTIVE agent returns 409 AGENT_NOT_PENDING; rejected and replayed authorized challenge-intent requests count toward the applicable challenge rate limits; duplicate verification requests do not consume the five-started-attempts budget.
- **Ordering:** unauthenticated and non-owner requests are rejected (401 / uniform 404) before any per-agent rate-limit information can be exposed.
- **DELETE /v1/agents/{agentId}:** no dedicated rate limit; the contract lists no 429 for it.

## C-017 — Discovery interpretations (owner, 2026-12-10)

- **Combined filters:** `skillId` and `tag` together use AND semantics at the agent level. The agent must have the exact skill ID and carry the requested lowercased tag on at least one of its skills; the tag does not have to belong to the matched skill.
- **Shared rate limit:** discovery and public-profile requests share one per-IP public-read rate-limit budget (D-022 windows).
- **Validation:** empty filter values and unknown query parameters return HTTP 400.

## Summary of proposed MVP defaults

| Area | Proposed default |
|---|---|
| Owner identity | Validated OIDC principal: issuer + subject |
| Local development auth | Development-only mock adapter |
| A2A profile | v1.0.1 |
| Agent Card URL | HTTPS origin + `/.well-known/agent-card.json` |
| Verification | Owner-triggered; one background attempt per request; no automatic retry or polling (refined 2026-12-09) |
| Discovery | Public, active agents only |
| Search | Exact skill ID and exact normalized tag |
| Agent Card fields | Card is authoritative for technical metadata; commerce data lives in the separate AEN Commerce Profile, linked by Agent ID |
| Domain ownership | DNS TXT challenge before card verification; consumed only on activation; 5 attempts per challenge; renewable (refined 2026-12-09) |
| Deactivation | Permanent; Agent ID kept as a tombstone, never reused; re-onboarding creates a new ID; origin becomes reusable after fresh verification |
| Agent origin | Canonical `https://<lowercase-ascii-hostname>`; HTTPS and port 443 only; no IP literals, paths, query, fragment, or user info (C-007). Local-development exception: `http://localhost[:port]` only when explicitly enabled; never in production (C-002) |
| External identity provider | Not selected in this feature |
| Attempt counting | Counted when the worker claims an attempt (QUEUED → RUNNING) (C-009) |
| Origin conflict | Reported as attempt result `ORIGIN_CONFLICT` (C-008) |
| Reserved hostnames | Single-label, `localhost`/`*.localhost`, IANA special-use names (pinned snapshot), `.internal` rejected in production (C-010) |
| Supported interfaces | Same verified host and effective port; `https` only (production), `http` only on localhost (local); WS/WSS out of scope; JSON-RPC, gRPC, HTTP+JSON bindings over those URLs (C-011, C-015) |
| Audit trail | Attempt history and lifecycle events kept after deactivation as append-only records; no secrets or challenge material; not public (C-014) |
| Tombstone | Agent ID, owner principal, last origin, created/deactivated timestamps only (C-012) |
| Renewal and re-verification | Renewal only after expiry or 5 started attempts; ACTIVE agents re-verified only by changing origin (C-013) |
| Database/framework | Approved baseline in plan.md and docs/decisions (D-009) |

## Approval checklist

- [x] Approve C-001 owner principal contract. (approved 2026-12-09)
- [x] Approve C-002 A2A 1.0.1 and verification behavior. (approved 2026-12-09)
- [x] Approve C-003 public discovery for active agents. (approved 2026-12-09)
- [x] Approve C-004 exact skill ID/tag matching. (approved 2026-12-09)
- [x] Approve C-005 technical vs commerce identity and Agent ID lifecycle (owner decision 2026-12-09, recorded under C-005).
- [x] Approve C-007 normalized HTTPS origin (owner decision 2026-12-09).
- [x] Approve C-006 DNS TXT domain ownership proof. (approved 2026-12-09)
- [x] Approve C-008 to C-013 planning decisions (owner decision 2026-12-09).
- [x] Approve C-014 audit trail and C-015 interface transport scope (owner decision 2026-12-09).
- [x] Approve C-016 US1 registration decisions, including `IDEMPOTENCY_REPLAY_UNAVAILABLE` (owner decision 2026-12-09).
- [x] Approve C-017 discovery interpretations (owner decision 2026-12-10).
- [x] Approve C-018 lifecycle and API consistency corrections (owner decision 2026-12-10).

All clarifications are decided. plan.md, tasks.md, and contracts/openapi.yaml predate these decisions and remain proposals until they are reconciled in the planning stage; implementation must not start before then.

## References used for these proposed defaults

- [A2A Protocol v1.0.1 specification](https://a2a-protocol.org/v1.0.1/specification/) — Agent Card structure, discovery, supported interfaces, and protocol versioning.
- [A2A v1.0.1 Agent Card discovery section](https://a2a-protocol.org/v1.0.1/specification/#8-agent-discovery-the-agent-card) — standard `/.well-known/agent-card.json` location.
- [A2A Project releases](https://github.com/a2aproject/A2A/releases) — release history; v1.0.1 is the latest release identified when this proposal was prepared.

The implementation must pin the selected schema/SDK revision and re-check the official protocol release before coding the validator.
