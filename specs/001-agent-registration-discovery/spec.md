# Feature Specification: Agent Registration & Discovery

**Feature ID:** 001  
**Status:** Proposed baseline — owner approval required  
**Priority:** P0 foundation capability  
**Target:** Initial AEN live demonstration  
**Clarification record:** [clarifications.md](clarifications.md)  
**Technical proposal:** [plan.md](plan.md)  
**Draft API contract:** [contracts/openapi.yaml](contracts/openapi.yaml)

## 1. Problem statement

AEN's economic scenarios require independently operated agents to find one another and establish a protocol-level interaction. Before negotiation, commerce, or payments can happen, an agent owner needs a way to register an agent and make its technical identity and capabilities discoverable to other participants.

The current repository describes this capability architecturally but does not yet define testable behavior or an implementation contract.

## 2. Goal

Allow an authenticated agent owner to register and maintain an AEN agent profile, and allow another participating agent or user to discover eligible agents and retrieve the public information needed to initiate an A2A interaction.

The AEN Agent ID is the canonical identity. External registry IDs and runtime endpoints are attributes or mappings associated with that identity.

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
- Wallet creation, wallet custody, payment authorization, and blockchain settlement.
- Full multi-tenant organization administration and delegated owner roles.
- Production-grade trust scoring or agent certification.

These are separate features or future integrations.

## 5. Actors

### Agent Owner

An authenticated human or organization principal that creates and manages one or more agents. The owner identity is supplied by the platform authentication context; callers cannot establish ownership by submitting an arbitrary owner_id.

### Discovering Participant

An AEN participant that searches for agents and reads their discoverable technical profile. The final authentication requirement for discovery is an open question; public and unlisted visibility semantics must be clarified.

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

### US-002 — Verify and activate an agent (P0)

As an Agent Owner, I want AEN to verify the registered agent endpoint before it becomes discoverable so consumers receive a usable A2A destination.

**Acceptance scenarios**

1. Given an agent awaiting verification, when the owner proves control of the registered hostname using the issued DNS TXT challenge and its Agent Card is successfully validated against the pinned A2A v1.0.1 profile, then its status becomes ACTIVE.
2. Given an unreachable, malformed, or incompatible Agent Card endpoint, when verification runs, then the agent remains PENDING_VERIFICATION and a safe, bounded failure code is recorded.
3. Given an agent that has not passed verification, when a consumer searches the registry, then the agent is not returned.
4. Given an active agent's origin changes, when the owner submits the update, then the agent returns to PENDING_VERIFICATION and is excluded from discovery until the new endpoint passes verification.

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
2. Given an authenticated owner and an agent they own, when they change its origin, then AEN records the new origin and queues verification.
3. Given an authenticated owner and an agent they own, when they request re-verification, then AEN queues a new verification attempt without creating another agent identity.
4. Given an authenticated owner and an agent they own, when they deactivate it, then AEN excludes it from public discovery.
5. Given an authenticated owner attempting to modify another owner's agent, then AEN rejects the operation without changing the record.
6. Given an owner deactivates an agent, then the canonical agent_id is not reassigned to another agent.

## 7. Functional requirements

- **FR-001:** AEN MUST generate a unique, stable, opaque canonical agent_id for each successfully created agent record.
- **FR-002:** AEN MUST associate each record with the authenticated owner principal. A caller-supplied owner identifier MUST NOT grant ownership.
- **FR-003:** Registration MUST accept an HTTPS agent origin and derive the Agent Card URL using the A2A v1.0.1 well-known path. The validated Agent Card is authoritative for name, description, supported interfaces, protocol capabilities, modes, and skills.
- **FR-004:** Newly registered agents MUST be non-discoverable until verification succeeds.
- **FR-005:** AEN MUST validate Agent Card content against the pinned A2A v1.0.1 schema/profile before activation.
- **FR-006:** Registry verification MUST apply SSRF-safe outbound request controls. Untrusted endpoints MUST NOT access loopback, private, link-local, multicast, reserved, or cloud metadata addresses.
- **FR-007:** Public discovery MUST return only ACTIVE agents. Public read endpoints expose a sanitized profile; private/unlisted visibility modes are out of the MVP.
- **FR-008:** Discovery MUST support exact skill ID and normalized tag filtering with bounded cursor pagination.
- **FR-009:** Public profile reads MUST exclude owner-only data, secrets, and internal verification details.
- **FR-010:** Only the associated owner principal may update the agent origin, request verification, or deactivate an agent in the MVP.
- **FR-011:** Deactivation MUST preserve the canonical identity and prevent the agent from appearing in discovery.
- **FR-012:** Important lifecycle transitions MUST produce traceable events without exposing secrets.
- **FR-013:** Validation and authorization failures MUST have deterministic, documented response behavior.
- **FR-014:** State-changing requests MUST define retry/idempotency behavior before implementation.\n- **FR-015:** Deactivation MUST be terminal in the MVP. Re-onboarding creates a new agent identity; SUSPENDED and reactivation workflows are out of scope.\n- **FR-016:** Before an agent becomes ACTIVE, AEN MUST verify control of the registered hostname using a single-use DNS TXT challenge bound to the authenticated owner registration.\n- **FR-017:** A changed agent origin MUST require a new domain ownership challenge and a fresh Agent Card verification.

## 8. Data concepts (logical, not final schema)

| Concept | Description |
|---|---|
| agent_id | Stable canonical AEN identity |
| owner_issuer, owner_subject | Trusted identity pair from validated principal |
| agent_origin | Owner-provided HTTPS origin of the A2A server |\n| domain_verification | Single-use DNS TXT challenge proving control of the registered hostname |
| agent_card_url | Derived standard Agent Card URL |
| card_snapshot | Validated A2A Agent Card snapshot used for public discovery |
| skills | Indexed A2A skills and normalized tags |
| status | PENDING_VERIFICATION, ACTIVE, or DEACTIVATED |
| created_at, updated_at | Lifecycle timestamps |
| last_verified_at | Timestamp of successful endpoint/profile verification |

The physical database schema, identifier format, and indexes belong in the technical plan. The proposed A2A profile and capability matching rules are recorded in [clarifications.md](clarifications.md).

## 9. Non-functional requirements

- **Security:** enforce owner isolation and safe outbound endpoint verification.
- **Interoperability:** use a documented A2A Agent Card compatibility profile; avoid hard-coding an unversioned assumption.
- **Portability:** registry contracts must not require an agent runtime to run on a particular cloud.
- **Reliability:** transient endpoint verification failure must not accidentally activate an agent.
- **Observability:** lifecycle changes and verification outcomes must be auditable.
- **Performance:** discovery queries must have bounded page sizes and documented filtering semantics. Numeric performance targets remain to be set after initial scale assumptions are clarified.
- **Privacy:** discovery responses disclose only the fields needed to initiate an agent interaction.

## 10. Lifecycle model (proposed)

PENDING_VERIFICATION → ACTIVE → DEACTIVATED

- New registrations start as PENDING_VERIFICATION.
- Only verified ACTIVE records are eligible for public discovery.
- A change to the registered agent origin returns the record to PENDING_VERIFICATION until re-verification succeeds.
- DEACTIVATED is terminal in the MVP; the old agent_id remains reserved.
- SUSPENDED and reactivation workflows are deferred.
- Status transition authority and audit requirements are detailed in the proposed plan.

This is a proposed model for review, not an accepted implementation contract yet.

## 11. Open questions for owner approval

Five recommended defaults are documented in [clarifications.md](clarifications.md): owner principal, A2A version and verification, public discovery, exact skill/tag matching, and update/deactivation behavior. They remain proposals until the project owner approves or edits them. The technical plan and tasks are conditional on that approval.

## 12. Definition of Ready

This feature is ready for technical planning when:
- the five questions above have explicit answers or approved defaults;
- actor identity and access boundaries are clear;
- Agent Card compatibility and endpoint verification behavior are selected;
- visibility and capability matching are defined;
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
