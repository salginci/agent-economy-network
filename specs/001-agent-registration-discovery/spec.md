# Feature Specification: Agent Registration & Discovery

**Feature ID:** 001  
**Status:** Clarified baseline — owner decisions recorded 2026-12-09\
**Priority:** P0 foundation capability  
**Target:** Initial AEN live demonstration  
**Clarification record:** [clarifications.md](clarifications.md)  
**Technical proposal:** [plan.md](plan.md)  
**API contract:** [contracts/openapi.yaml](contracts/openapi.yaml)

## 1. Problem statement

AEN's economic scenarios require independently operated agents to find one another and establish a protocol-level interaction. Before negotiation, commerce, or payments can happen, an agent owner needs a way to register an agent and make its technical identity and capabilities discoverable to other participants.

The current repository describes this capability architecturally but does not yet define testable behavior or an implementation contract.

## 2. Goal

Allow an authenticated agent owner to register and maintain an AEN agent profile, and allow another participating agent or user to discover eligible agents and retrieve the public information needed to initiate an A2A interaction.

The AEN Agent ID is the canonical identity. External registry IDs and runtime endpoints are attributes or mappings associated with that identity.

## Clarifications

### Session 2026-12-09

- Q: Do you approve the six proposed defaults in clarifications.md (C-001 to C-006) as the accepted behaviour for Feature 001? → A: Approve C-001, C-002, C-003, C-004, and C-006 as written. C-005 remains a proposal and is unresolved: (1) the A2A Agent Card's authority over technical agent metadata must be kept separate from AEN's commerce profile, which belongs to the separate commerce registry; (2) the rule that re-onboarding creates a new AEN Agent ID must be reconciled with the stable canonical identity principle. Requirements that depend on C-005 are marked "Pending C-005".
- Q: After an owner registers an agent and publishes the DNS TXT record, what starts the verification check? → A: Owner-triggered only (refines C-002's "asynchronous on registration" wording). Registration creates the PENDING_VERIFICATION record and issues the DNS TXT challenge; it does not start a verification attempt. Each explicit owner verification request queues exactly one background attempt: DNS TXT proof first, then Agent Card fetch and validation only if DNS proof succeeds. No automatic retries, polling, or scheduled outbound requests. The owner may request further attempts, subject to challenge validity and retry policy.
- Q: Can more than one agent record exist at the same time for the same HTTPS origin? → A: Multiple PENDING_VERIFICATION registrations for the same normalized HTTPS origin are allowed, including from different owners; a pending or unverified registration does not reserve or block the origin. At most one agent may be ACTIVE per normalized HTTPS origin. The winner is the first registration to complete the entire verification (DNS TXT proof and Agent Card retrieval and validation); DNS proof alone never reserves the origin. Activation atomically checks that no other agent is ACTIVE for that origin; once one is, any later activation for that origin fails with a conflict. No new lifecycle state is introduced. Reuse of a deactivated agent's origin remains open under C-005.
- Q: What limits apply when an owner requests verification attempts, and what happens once the 60-minute DNS challenge expires? → A: At most one queued or running attempt per agent; a request made while one is queued or running returns the existing attempt and creates no new job or outbound request. At most five started attempts per challenge; each completed unsuccessful attempt counts, and duplicate requests returning an existing attempt do not. *(Superseded by C-009: an attempt counts when the worker claims it, QUEUED → RUNNING; see FR-020.)* No automatic retries, polling, or scheduled verification. When the challenge expires or reaches the five-attempt limit, the agent remains PENDING_VERIFICATION and the owner may explicitly request a fresh 60-minute challenge for the same agent, which invalidates the previous challenge and does not create a new AEN Agent ID (C-005 re-onboarding remains open). Challenge issuance and renewal are protected by server-side rate limiting so renewal cannot bypass the per-challenge cap; exact thresholds are a plan-level detail. The point at which a challenge is consumed is clarified by the next answer.
- Q: When exactly is a DNS challenge used up, in particular when the DNS check passes but fetching or validating the Agent Card then fails? → A: "Single-use" means one successful activation, not one successful DNS check. A challenge is consumed only when its agent becomes ACTIVE. If DNS proof succeeds but Agent Card retrieval or validation fails, or activation loses the atomic origin-conflict check, the challenge remains valid for its remaining attempts and original 60-minute period. Every attempt re-checks the DNS TXT record; a previous DNS result is never cached or reused. The challenge is invalidated when the agent becomes ACTIVE, the owner requests a fresh challenge, the agent's origin changes, or the 60-minute expiry is reached. Every started attempt counts toward the five-attempt limit, including attempts that pass DNS but fail at Agent Card validation or activation. The owner must keep the TXT record published until activation succeeds or the challenge expires.
- Owner decision (C-005): The A2A Agent Card is authoritative for technical agent metadata (A2A endpoint and protocol-facing information, technical name and description, skills, capabilities, and other A2A technical metadata). The AEN Commerce Profile is authoritative for commercial information (products and service offerings, prices and commercial terms, seller-facing presentation, fulfillment information). They are separate registry concerns, neither overwrites the other, and both are associated through the stable canonical AEN Agent ID. The Agent ID stays the same when the agent's origin changes (fresh verification required). Explicit owner deactivation is permanent and terminal; the deactivated Agent ID is kept as a tombstone and is never reused or reactivated; re-onboarding creates a new Agent ID. A deactivated agent's origin becomes available to new registrations, which must complete fresh DNS proof and full verification. Temporary endpoint changes or verification failures are never treated as deactivation.
- Owner decision (normalized origin): HTTPS only; DNS hostnames only (IPv4/IPv6 literals rejected); hostname lowercased; internationalized names converted to lowercase ASCII A-labels via IDNA processing; trailing DNS dot removed; absent port and port 443 are equivalent and 443 is omitted, other ports rejected; only an empty path or a single "/" accepted and removed; query, fragment, username, and password rejected. Canonical form: `https://<lowercase-ascii-hostname>` with no trailing slash. Used for FR-019 uniqueness and activation conflict checks.
- Owner decision (local development, reconciling C-002 with FR-021): The C-002 local-development exception is preserved. HTTP is permitted only for the exact hostname `localhost`, with an optional explicit port, in an explicitly enabled local-development or test environment that is disabled by default and never available in production. The exception does not extend to other hostnames, IPv4 or IPv6 literals, or private network addresses. In that environment DNS TXT verification may use a deterministic mock adapter whose results are labelled Simulated, while the Agent Card is still fetched and validated from the local endpoint. Production HTTPS, normalization, DNS ownership verification, and SSRF protections are unchanged.
- Owner decision (deactivation and challenges): Permanent deactivation invalidates all outstanding DNS challenges for the agent. A queued or running verification attempt checks the agent's lifecycle status before activation, and a deactivated agent never becomes ACTIVE again, even if a previously queued attempt completes successfully. No new lifecycle state is introduced.
- Owner decisions on planning questions (C-008 to C-013 in clarifications.md): (Q-1) an origin conflict at activation is reported as the asynchronous attempt result `ORIGIN_CONFLICT`; (Q-2) an attempt counts toward the five-attempt limit only when the worker claims it (QUEUED → RUNNING), including if it is later abandoned, while queued-but-unclaimed and duplicate requests do not count; (Q-3) in production, single-label names, `localhost`/`*.localhost`, names in the IANA Special-Use Domain Names registry and their subdomains, and `.internal` are rejected at registration, with only exact `localhost` allowed in local mode; (Q-4) every Agent Card `supportedInterfaces[].url` must use the verified host and effective port, as an AEN trust policy; (Q-5) a tombstone keeps only agent_id, owner principal, last origin, and created/deactivated timestamps; (Q-6) a challenge can be renewed only after expiry or five started attempts (otherwise `CHALLENGE_STILL_VALID`), and an ACTIVE agent is re-verified only by changing its origin.
- Owner decisions closing the plan's open issues (C-014, C-015 in clarifications.md): attempt history and lifecycle events are kept after deactivation as append-only audit records that contain no secrets or challenge material and are not publicly exposed; interface URLs are limited to `https` in production and `http` on exact `localhost` in local mode, with `ws`/`wss` out of scope and A2A JSON-RPC, gRPC (HTTPS URL with `protocolBinding: GRPC`), and HTTP+JSON bindings supported over those URLs. The illustrative hostname `market.shop-demo.net` is confirmed; automated tests never contact it or perform real external DNS or HTTP requests.
- Owner decisions on US1 behaviour (C-016, 2026-12-09): `https://localhost` stays rejected in every mode, and only `http://localhost[:port]` is accepted under explicitly enabled local development. Every authenticated registration request counts toward the 20/hour registration and 30/hour owner challenge-issuance limits, including exact replays and 422 rejections; per-agent challenge counts increase only when a challenge is actually created. An exact replay whose original challenge material is no longer available returns 409 `IDEMPOTENCY_REPLAY_UNAVAILABLE` (FR-014).
- Owner-confirmed lifecycle and API interpretations (C-018, 2026-12-10): deactivation terminates queued and running attempts (FAILED, AGENT_DEACTIVATED); a same-origin change returns 400; renewal of an ACTIVE agent returns 409 AGENT_NOT_PENDING; rejected and replayed authorized challenge-intent requests count toward the challenge rate limits; duplicate verification requests never consume the five-started-attempts budget; unauthenticated and non-owner requests are rejected before any per-agent rate-limit information is exposed; DELETE has no dedicated rate limit.
- Owner-confirmed discovery interpretations (C-017, 2026-12-10): combined `skillId` + `tag` filters use agent-level AND semantics (the tag may be on any of the agent's skills); discovery and public-profile reads share one per-IP public-read budget; empty filter values and unknown query parameters return 400.

## 3. In scope

- Create an AEN agent record for an authenticated owner.
- Generate and return a stable, unique AEN Agent ID.
- Store the minimum technical profile required for discovery.
- Associate an A2A Agent Card URL with the registered agent.
- Track registration and verification lifecycle state.
- Allow an owner to read, update, and deactivate agents they own.
- Allow consumers to search discoverable agents using declared capabilities.
- Return only information intended for public discovery.
- Provide deterministic validation and authorization behavior.
- Record important registration, verification, and lifecycle events.

## 4. Out of scope

- User sign-up, identity-provider selection, and full owner account management.
- Google Cloud Agent Registry publishing or synchronization.
- Google Agent Gateway traffic governance.
- Commerce catalog, product inventory, pricing, negotiation, or reputation.
- The AEN Commerce Profile registry (products, service offerings, prices, commercial terms, seller-facing presentation, fulfillment information). It is a separate registry associated with the agent through the canonical agent_id.
- Wallet creation, wallet custody, payment authorization, and blockchain settlement.
- Full multi-tenant organization administration and delegated owner roles.
- Production-grade trust scoring or agent certification.
- Same-origin manual refresh or periodic re-verification of ACTIVE agents (an ACTIVE agent is re-verified only by changing its origin).

These are separate features or future integrations.

## 5. Actors

### Agent Owner

An authenticated human or organization principal that creates and manages one or more agents. The owner identity is supplied by the platform authentication context; callers cannot establish ownership by submitting an arbitrary owner_id.

### Discovering Participant

An AEN participant that searches for agents and reads their public technical profile. Public discovery of ACTIVE agents is approved (C-003); owner management operations require an authenticated principal.

### AEN Registry

The service that owns canonical AEN Agent IDs, stores technical registration metadata, applies lifecycle rules, and serves discovery queries.

## 6. User stories

### US-001 — Register an agent (P0)

As an Agent Owner, I want to register an agent using its HTTPS origin so AEN can retrieve and validate its standard A2A Agent Card and assign it a persistent AEN identity.

**Acceptance scenarios**

1. Given an authenticated owner and a valid registration request, when the owner creates an agent, then AEN returns a new stable agent_id and records the agent as PENDING_VERIFICATION.
2. Given a request with a missing or invalid origin, when registration is attempted, then AEN returns a deterministic validation error and creates no agent.
3. Given a request containing a caller-supplied owner_id, when registration is attempted, then AEN ignores or rejects that field and associates the record only with the authenticated principal.
4. Given an unauthenticated request, when registration is attempted, then AEN rejects it without creating a record.
5. Given an eligible origin such as `https://MARKET.shop-demo.net:443/`, when registration succeeds, then AEN stores the canonical origin `https://market.shop-demo.net`; given `http://market.shop-demo.net`, `https://market.shop-demo.net:8443`, `https://market.shop-demo.net/path`, an IP-address literal, or an origin with a query, fragment, or user information, then AEN returns a validation error and creates no agent.
6. Given the local-development environment is explicitly enabled, when an owner registers `http://localhost:8080`, then AEN accepts it with the canonical origin `http://localhost:8080`; given the same environment, `http://127.0.0.1:8080`, `http://[::1]:8080`, `http://192.168.1.10:8080`, or `http://dev.example.test:8080` is rejected with a validation error.
7. Given the local-development environment is not enabled (the default, and always in production), when an owner registers any `http://localhost` origin, then AEN returns a validation error and creates no agent.
8. Given production, when an owner registers a single-label hostname, `https://localhost`, any `*.localhost` name, a name under an IANA special-use domain (for example `shop.local`, `a.test`, `x.invalid`, `market.example`, `www.example.com`), or a name under `.internal`, then AEN returns a validation error, creates no agent, and issues no challenge; given local mode, `http://app.localhost:8080` is also rejected.

### US-002 — Verify and activate an agent (P0)

As an Agent Owner, I want AEN to verify the registered agent endpoint before it becomes discoverable so consumers receive a usable A2A destination.

**Acceptance scenarios**

1. Given an agent awaiting verification, when the owner proves control of the registered hostname using the issued DNS TXT challenge and its Agent Card is successfully validated against the pinned A2A v1.0.1 profile, then its status becomes ACTIVE.
2. Given an unreachable, malformed, or incompatible Agent Card endpoint, when verification runs, then the agent remains PENDING_VERIFICATION and a safe, bounded failure code is recorded.
3. Given an agent that has not passed verification, when a consumer searches the registry, then the agent is not returned.
4. Given an active agent's origin changes, when the owner submits the update, then the agent returns to PENDING_VERIFICATION and is excluded from discovery until the new endpoint passes verification.
5. Given an agent that is already ACTIVE for a normalized HTTPS origin, when a different agent registered for the same origin completes DNS proof and Agent Card validation, then its activation fails with a conflict response and it does not become ACTIVE.
6. Given several PENDING_VERIFICATION agents for the same origin, when two of them complete verification concurrently, then exactly one becomes ACTIVE and the other's activation fails with a conflict response.
7. Given a valid challenge, when an attempt passes DNS proof but Agent Card retrieval or validation fails, then the agent remains PENDING_VERIFICATION, the attempt counts toward the five-attempt limit, and the same challenge remains usable for later attempts until it expires; the next attempt re-checks DNS.
8. Given an Agent Card whose `supportedInterfaces` include a URL on a different host or port, with a disallowed scheme (including `ws`, `wss`, or `grpc://`), user information, or a fragment, when an attempt validates the card, then validation fails, the agent remains PENDING_VERIFICATION, and AEN does not fetch any interface URL.
9. Given another agent wins the atomic activation check for the same origin, when the owner reads the attempt, then it has finished with the result `ORIGIN_CONFLICT`.
10. Given an Agent Card that declares JSON-RPC, gRPC (`protocolBinding: GRPC`), and HTTP+JSON interfaces, each with an `https` URL on the verified host and port, when an attempt validates the card, then the interfaces are accepted.

**Important security constraint:** fetching owner-supplied endpoints creates an SSRF risk. Verification must not be implemented as an unrestricted server-side HTTP request. The technical plan defines safe outbound-fetch controls, including private/reserved address blocking, redirect policy, DNS rebinding protection, timeouts, and response-size limits.

### US-003 — Discover agents by skill or tag (P0)

As a Discovering Participant, I want to search active agents by declared A2A skill ID or tag so I can identify agents able to participate in a scenario.

**Acceptance scenarios**

1. Given active agents with different A2A skill IDs, when a consumer searches for an exact skillId, then only matching agents are returned.
2. Given active agents with different skill tags, when a consumer searches for an exact normalized tag, then only matching agents are returned.
3. Given PENDING_VERIFICATION or DEACTIVATED agents, when a consumer searches, then those agents are excluded.
4. Given no matching agent, when a consumer searches, then AEN returns an empty result with a valid response shape.
5. Given a result set larger than the page limit, when a consumer requests subsequent pages, then results are paginated without duplicates under the documented cursor consistency model.

### US-004 — Read an agent's public profile (P0)

As a Discovering Participant, I want to retrieve an active agent's public technical profile so I can decide whether and how to initiate an A2A interaction.

**Acceptance scenarios**

1. Given an ACTIVE agent, when its public profile is requested, then AEN returns its canonical ID, public A2A Agent Card fields, Agent Card URL, and verification timestamp.
2. Given a non-active or unknown agent ID, when a public profile is requested, then AEN returns the same not-found response without disclosing private owner or internal registry information.
3. Given a public profile response, then it does not include owner identifiers, tokens, private keys, internal verification details, or other owner-only fields.

### US-005 — Manage an owned agent (P0)

As an Agent Owner, I want to list, update the origin of, re-verify, and deactivate agents I own so the Registry reflects their current endpoint and lifecycle.

**Acceptance scenarios**

1. Given an authenticated owner, when they list their agents, then AEN returns only records associated with the trusted issuer + subject principal.
2. Given an authenticated owner and an agent they own, when they change its origin, then AEN records the new origin, returns the agent to PENDING_VERIFICATION, and issues a new DNS TXT challenge; no verification attempt starts until the owner requests one.
3. Given an authenticated owner and a PENDING_VERIFICATION agent they own, when they request verification, then AEN queues a new verification attempt without creating another agent identity, or returns the existing attempt if one is already queued or running. Given an ACTIVE agent, re-verification is done only by changing its origin (scenario 2); a verification request for an ACTIVE agent starts no attempt.
4. Given an authenticated owner and an agent they own, when they deactivate it, then AEN excludes it from public discovery.
5. Given an authenticated owner attempting to modify another owner's agent, then AEN rejects the operation without changing the record.
6. Given an owner deactivates an agent, then the canonical agent_id is not reassigned to another agent, and only the tombstone fields (agent_id, owner principal, last origin, created and deactivated timestamps) are retained; the Agent Card snapshot and challenge material are deleted; the agent's attempt history and lifecycle events remain as audit records (FR-025) and are not shown in public discovery.
7. Given a PENDING_VERIFICATION agent whose challenge has expired or has had five started attempts, when the owner requests verification, then no attempt starts; when the owner requests a fresh challenge, then AEN issues a new 60-minute challenge for the same agent_id and invalidates the previous one. Given a challenge that is still valid with fewer than five started attempts, a renewal request is rejected with `CHALLENGE_STILL_VALID`.
8. Given an agent with an outstanding challenge and a queued or running verification attempt, when the owner deactivates it, then the challenge is invalidated (its record is deleted, C-012), and the queued or running attempt immediately ends FAILED with result code AGENT_DEACTIVATED in the same operation. If a worker later returns from DNS proof or Agent Card validation, it cannot overwrite that terminal status or activate the agent; the agent remains DEACTIVATED and does not appear in discovery. A worker crash after deactivation leaves no attempt permanently RUNNING. The attempts and their lifecycle events are retained as audit history (FR-025, C-018).

## 7. Functional requirements

- **FR-001:** AEN MUST generate a unique, stable, opaque canonical agent_id for each successfully created agent record.
- **FR-002:** AEN MUST associate each record with the authenticated owner principal. A caller-supplied owner identifier MUST NOT grant ownership.
- **FR-003:** Registration MUST accept an HTTPS agent origin (or, only where FR-022 applies, a local-development `localhost` origin), normalize it as defined in FR-021, and derive the Agent Card URL from the canonical origin using the A2A v1.0.1 well-known path. The validated Agent Card is authoritative for technical agent metadata: A2A endpoint and protocol-facing information, technical name and description, supported interfaces, capabilities, modes, skills, and other A2A technical metadata. Commercial information (products, service offerings, prices, commercial terms, seller-facing presentation, fulfillment information) belongs to the separate AEN Commerce Profile; the Registry MUST NOT store it as Agent Card data, and neither registry MUST overwrite the other's data. Both are associated through the canonical agent_id. **Amendment (D-060-A, 2026-12-24; approved, not implemented):** registration MUST also include a public signing key and a valid proof of possession. The agent and its first ACTIVE signing key MUST be created atomically; if validation or any step fails, neither is committed. No new keyless agent may be registered. Existing keyless agents are not enrolled; they are retired and registered again, only after the environment inventory is verified and the action separately authorized (D-060-C). An agent that has never had signing-key history is not eligible for signing-key recovery; re-registration gives it a new agent_id (D-061). The proof format is not yet decided.
- **FR-004:** Newly registered agents MUST be non-discoverable until verification succeeds.
- **FR-005:** AEN MUST validate Agent Card content against the pinned A2A v1.0.1 schema/profile before activation.
- **FR-006:** Registry verification MUST apply SSRF-safe outbound request controls. Untrusted endpoints MUST NOT access loopback, private, link-local, multicast, reserved, or cloud metadata addresses. The only exception is the local-development `localhost` origin defined in FR-022, which MUST NOT be available in production.
- **FR-007:** Public discovery MUST return only ACTIVE agents. Public read endpoints expose a sanitized profile; private/unlisted visibility modes are out of the MVP.
- **FR-008:** Discovery MUST support exact skill ID and normalized tag filtering with bounded cursor pagination. When both filters are given they combine with AND at the agent level: the agent must have the exact skill ID and carry the requested (lowercased) tag on at least one of its skills, not necessarily the matched skill. Empty filter values and unknown query parameters MUST be rejected with HTTP 400. Discovery and public-profile reads share one per-IP public-read rate-limit budget (C-017).
- **FR-009:** Public profile reads MUST exclude owner-only data, secrets, and internal verification details.
- **FR-010:** Only the associated owner principal may update the agent origin, request verification, or deactivate an agent in the MVP.
- **FR-011:** Deactivation MUST preserve the canonical identity and prevent the agent from appearing in discovery. (Deactivation rules in full: FR-015.)
- **FR-012:** Important lifecycle transitions MUST produce traceable events without exposing secrets.
- **FR-013:** Validation and authorization failures MUST have deterministic, documented response behavior.
- **FR-014:** State-changing requests MUST define retry/idempotency behavior before implementation. For registration, an exact replay (same owner, `Idempotency-Key` and request digest) within 24 h returns the original response; the same key with a different request returns 409 `IDEMPOTENCY_KEY_REUSED`. If the original challenge has since been invalidated, consumed, or deleted (for example by renewal, origin change, or permanent deactivation), an exact replay MUST return 409 `IDEMPOTENCY_REPLAY_UNAVAILABLE`, MUST NOT create any agent, challenge or verification attempt, and MUST NOT return the obsolete challenge material; a new registration requires a new `Idempotency-Key`.
- **FR-015:** Explicit owner deactivation MUST be permanent and terminal. A deactivated agent_id MUST be retained as a tombstone and MUST NOT be reused or reactivated. The tombstone MUST retain only the agent_id, the owner principal (issuer and subject), the last normalized origin, and the creation and deactivation timestamps; the Agent Card snapshot and all challenge material MUST be deleted. A tombstone MUST NOT reserve its former origin. Re-onboarding after deactivation creates a new agent with a new agent_id. The canonical agent_id MUST remain unchanged when the agent's origin changes (FR-017). Temporary endpoint changes and verification failures MUST NOT be treated as deactivation. Deactivation MUST invalidate all outstanding DNS challenges for the agent (FR-016); in this feature a challenge is invalidated on deactivation by deleting its record, so it can never be used again (C-012), and the AGENT_DEACTIVATED lifecycle event records the deactivation in the audit trail. (Renewal and origin change instead keep the old challenge as INVALIDATED with a reason.) A queued or running verification attempt MUST check the agent's lifecycle status before activation, and a DEACTIVATED agent MUST NOT become ACTIVE, even if a previously queued attempt completes its checks successfully. In the deactivation transaction, every QUEUED or RUNNING attempt for the agent MUST end FAILED with result code AGENT_DEACTIVATED, and no later worker result may change a terminal attempt (C-018). SUSPENDED and reactivation workflows are out of scope.
- **FR-016:** Before an agent becomes ACTIVE, AEN MUST verify control of the registered hostname using a single-use DNS TXT challenge bound to the authenticated owner registration. "Single-use" means the challenge can complete at most one successful activation: it is consumed only when its agent becomes ACTIVE, not when a DNS check succeeds. A challenge is invalidated when its agent becomes ACTIVE, when the owner requests a fresh challenge, when the agent's origin changes, when the agent is permanently deactivated (which invalidates all of the agent's outstanding challenges by deleting them; FR-015), or when its 60-minute expiry is reached. Every verification attempt MUST re-check the DNS TXT record; a previous DNS result MUST NOT be cached or reused. The owner is expected to keep the TXT record published until activation succeeds or the challenge expires.
- **FR-017:** A changed agent origin MUST require a new domain ownership challenge and a fresh Agent Card verification. (Challenge invalidation and single-use rules: FR-016.) **Amendment (D-059, D-060-B, 2026-12-24; approved, not implemented):** every origin change MUST be authorized by the agent's current ACTIVE signing key, in addition to owner authentication, including while the agent is PENDING_VERIFICATION and before its first activation. If the key is lost, the owner first completes key recovery at the existing verified origin and authorizes the change with the new key. An agent without an ACTIVE key cannot change its origin. See the [D-055 specification](../identity-security/D-055-direct-signed-requests-technical-specification.md) §8.5.
- **FR-018:** Verification attempts MUST start only from an explicit request by the owning principal. Registration and origin changes issue a challenge but MUST NOT start an attempt. Each accepted request queues at most one background attempt (see FR-020) that checks the DNS TXT proof first and fetches and validates the Agent Card only if the DNS proof succeeds. AEN MUST NOT automatically retry, poll, or make scheduled outbound verification requests. Further owner requests are subject to challenge validity and the attempt limits in FR-020.
- **FR-019:** At most one agent MAY be ACTIVE for a given normalized origin (FR-021, or FR-022 in local development). Multiple PENDING_VERIFICATION registrations for the same origin, from the same or different owners, MUST be allowed, and a pending registration or a successful DNS TXT proof alone MUST NOT reserve the origin. Activation MUST atomically confirm that the agent is still PENDING_VERIFICATION (not DEACTIVATED) and that no other agent is ACTIVE for that origin after both DNS proof and Agent Card validation succeed; otherwise the activation MUST fail with a conflict response. Because verification is asynchronous, this conflict response is the attempt's terminal result code `ORIGIN_CONFLICT`, exposed on the attempt resource. Only ACTIVE agents hold an origin for this purpose: a DEACTIVATED agent's origin is available to new registrations, which MUST complete fresh DNS TXT proof and full verification before activation.
- **FR-020:** Each agent MUST have at most one queued or running verification attempt. A verification request made while an attempt is queued or running MUST return that attempt and MUST NOT create another job or outbound request. Each challenge MUST allow at most five started attempts. An attempt is started, and counts, when the worker atomically claims it and moves it from QUEUED to RUNNING; accepting or queuing a request MUST NOT count. Every started attempt counts, including attempts that pass DNS proof but fail Agent Card validation or the activation conflict check, and attempts abandoned after a worker crash; duplicate requests that return an existing attempt MUST NOT count. When a challenge expires or reaches its attempt limit, the agent MUST remain PENDING_VERIFICATION, and the owning principal MAY request a fresh 60-minute challenge for the same agent_id, which MUST invalidate the previous challenge. A renewal request for a challenge that is still valid and has fewer than five started attempts MUST be rejected with `CHALLENGE_STILL_VALID`. Challenge issuance and renewal MUST be subject to server-side rate limiting so that renewal cannot bypass the per-challenge attempt limit; thresholds are defined in the technical plan. A failed attempt (including DNS success followed by Agent Card failure or an activation conflict) MUST leave the challenge valid for its remaining attempts and validity period (FR-016).
- **FR-021:** AEN MUST normalize every submitted agent origin to a canonical form and use it for storage, Agent Card URL derivation, FR-019 uniqueness, and activation conflict checks. The scheme MUST be HTTPS; HTTP MUST be rejected. The host MUST be a DNS hostname; IPv4 and IPv6 literals MUST be rejected. The hostname MUST be lowercased, internationalized domain names MUST be converted to lowercase ASCII A-label form using IDNA processing, and a trailing DNS dot MUST be removed. An absent port and port 443 are equivalent and 443 MUST be omitted; any other port MUST be rejected. Only an empty path or a single `/` is accepted and it MUST be removed. Query strings, fragments, usernames, and passwords MUST be rejected. The canonical form is `https://<lowercase-ascii-hostname>` with no trailing slash (for example, `https://MARKET.shop-demo.net:443/` → `https://market.shop-demo.net`; the owner's original C-007 examples used `example.com`, which illustrates normalization only and is itself rejected by FR-023). The only exception is the local-development rule in FR-022. Hostnames are additionally subject to the eligibility rules in FR-023.
- **FR-022:** A local-development or test environment MAY permit HTTP agent origins only for the exact hostname `localhost`, optionally with an explicit port (canonical form `http://localhost` or `http://localhost:<port>`; the FR-021 rules for case, path, query, fragment, and user information still apply). This environment MUST be explicitly enabled, MUST be disabled by default, and MUST NOT be available in production. The exception MUST NOT extend to any other hostname (including `*.localhost`), to IPv4 or IPv6 literals, or to private network addresses. In this environment, DNS TXT ownership verification MAY use a deterministic mock adapter, and its verification results, events, and records MUST be labelled Simulated. The Agent Card MUST still be fetched from the local endpoint and validated against the A2A v1.0.1 profile. Production HTTPS, origin normalization, DNS ownership verification, and SSRF controls MUST remain unchanged. The configuration mechanism is defined in the technical plan.
- **FR-023:** In production, registration and origin changes MUST reject, before any challenge is issued: single-label hostnames; `localhost` and every `*.localhost` name; every name in the IANA Special-Use Domain Names registry and any subdomain of those names (consumed from a pinned registry snapshot; this includes `.local`, `.test`, `.invalid`, `.example`, `example.com`, `example.net`, and `example.org`); and `.internal` and its subdomains (reserved for private use by ICANN). The only exception is the exact hostname `localhost` under FR-022; `*.localhost` MUST be rejected in every environment.
- **FR-024:** *(AEN trust policy, not an A2A requirement.)* Agent Card validation MUST require every `supportedInterfaces[].url` to use the verified hostname and the same effective port as the canonical origin. In production only `https` is allowed; under FR-022 only `http` on the exact `localhost` authority is allowed. `ws` and `wss` are out of scope for Feature 001 and MUST be rejected. A2A JSON-RPC, gRPC, and HTTP+JSON bindings are accepted where applicable over these URLs; a gRPC interface uses an HTTPS URL with `protocolBinding: GRPC`, and no other URL scheme (such as `grpc://`) is accepted. Paths are allowed; user information, fragments, other hosts, and other ports MUST be rejected. A violation fails validation and leaves the agent PENDING_VERIFICATION. AEN MUST NOT fetch interface URLs during registration or verification.
- **FR-025:** Verification attempt history and lifecycle events MUST be kept after deactivation as append-only audit records, separate from the tombstone (FR-015). Where applicable they retain only these allowlisted fields: agent_id, event ID and type, timestamp, actor type, `fromStatus` and `toStatus` for agent lifecycle transitions, attempt ID and attempt number, `attemptStatus` (QUEUED, RUNNING, SUCCEEDED, FAILED, ATTEMPT_ABANDONED), result code, and `truthLabel` (LIVE, SIMULATED, EXPLORATORY, FUTURE). Free-form metadata MUST NOT be stored. They MUST NOT contain Agent Card snapshots, DNS challenge hashes, plaintext challenges, encrypted challenge replay material, DNS TXT contents, HTTP response bodies, authentication tokens, or secrets, and they MUST NOT be exposed through public discovery APIs.

## 8. Data concepts (logical, not final schema)

| Concept | Description |
|---|---|
| agent_id | Stable canonical AEN identity; unchanged by origin changes; retained as a tombstone after deactivation (agent_id, owner principal, last origin, created/deactivated timestamps only) and never reused; association key to the separate AEN Commerce Profile |
| owner_issuer, owner_subject | Trusted identity pair from validated principal |
| agent_origin | Canonical HTTPS origin of the A2A server (`https://<lowercase-ascii-hostname>`, FR-021; local-development `http://localhost[:port]` only per FR-022); unique among ACTIVE agents (FR-019) |
| domain_verification | DNS TXT challenge proving control of the registered hostname; single-use = consumed only on successful activation (FR-016); 60-minute expiry; five started attempts, counted when the worker claims an attempt; renewable only after expiry or the limit (FR-020); deleted on deactivation |
| agent_card_url | Derived standard Agent Card URL |
| card_snapshot | Validated A2A Agent Card snapshot used for public discovery; technical metadata only, no commercial data |
| skills | Indexed A2A skills and normalized tags |
| status | PENDING_VERIFICATION, ACTIVE, or DEACTIVATED |
| created_at, updated_at | Lifecycle timestamps |
| last_verified_at | Timestamp of successful endpoint/profile verification |
| audit_records | Append-only verification attempt history and lifecycle events, kept after deactivation, with only the allowlisted fields of FR-025 (no secrets or challenge material); not exposed by public discovery |

The physical database schema, identifier format, and indexes belong in the technical plan. The proposed A2A profile and capability matching rules are recorded in [clarifications.md](clarifications.md).

## 9. Non-functional requirements

- **Security:** enforce owner isolation and safe outbound endpoint verification.
- **Interoperability:** use a documented A2A Agent Card compatibility profile; avoid hard-coding an unversioned assumption.
- **Portability:** registry contracts must not require an agent runtime to run on a particular cloud.
- **Reliability:** transient endpoint verification failure must not accidentally activate an agent.
- **Observability:** lifecycle changes and verification outcomes must be auditable, including after deactivation (FR-025).
- **Performance:** discovery queries must have bounded page sizes and documented filtering semantics. Numeric performance targets remain to be set after initial scale assumptions are clarified.
- **Privacy:** discovery responses disclose only the fields needed to initiate an agent interaction.

## 10. Lifecycle model

PENDING_VERIFICATION → ACTIVE → DEACTIVATED

- New registrations start as PENDING_VERIFICATION.
- Only verified ACTIVE records are eligible for public discovery.
- A change to the registered agent origin returns the record to PENDING_VERIFICATION until re-verification succeeds.
- A change to the registered origin keeps the same agent_id; it is not a deactivation.
- Verification failures leave the record in PENDING_VERIFICATION; they are not a deactivation.
- DEACTIVATED is permanent and terminal; the agent_id is retained as a tombstone (agent_id, owner principal, last origin, created/deactivated timestamps only) and never reused or reactivated. Re-onboarding creates a new agent_id.
- Deactivation invalidates all of the agent's outstanding DNS challenges; a verification attempt that completes after deactivation cannot move the agent to ACTIVE.
- A DEACTIVATED agent's origin is available to new registrations, subject to fresh DNS proof and full verification.
- SUSPENDED and reactivation workflows are out of scope.
- Status transition authority is defined in the technical plan (plan.md §2), and audit requirements in FR-025.

These states and transitions were approved by the project owner on 2026-12-09 (C-002, C-005, and the clarifications above). No other lifecycle states are defined.

## 11. Open questions for owner approval

Six proposed defaults are documented in [clarifications.md](clarifications.md). On 2026-12-09 the project owner approved C-001 (owner principal), C-002 (A2A v1.0.1 and verification), C-003 (public discovery of active agents), C-004 (exact skill ID/tag matching), and C-006 (DNS TXT domain ownership proof). C-005 was resolved by owner decision on the same date (technical vs commerce identity and the Agent ID lifecycle), together with the normalized-origin rules (FR-021). All six clarifications are now decided. Six further planning questions were decided on the same date (C-008 to C-013: attempt-result conflicts, attempt counting, reserved hostnames, supportedInterfaces authority, tombstone contents, renewal and re-verification). plan.md, research.md, data-model.md, quickstart.md, and contracts/openapi.yaml are reconciled with these decisions; C-014 and C-015 close the plan's remaining open issues. tasks.md is regenerated from the reconciled artifacts.

## 12. Definition of Ready

This feature is ready for technical planning when:
- the six proposed clarifications have explicit answers or approved defaults; *(met 2026-12-09)*
- actor identity and access boundaries are clear;
- Agent Card compatibility and endpoint verification behavior are selected;
- discovery access and capability matching are defined;
- acceptance scenarios are testable without inventing missing behavior.

## 13. Definition of Done

This feature is done when:
- all in-scope user stories are implemented;
- acceptance scenarios have automated or recorded verification evidence;
- owner isolation and SSRF protections are tested;
- discovery excludes non-active and non-discoverable records;
- API and data contracts are documented;
- observability and failure behavior are covered;
- Spec Kit convergence reports no outstanding requirement gaps.
