# Clarification Record — Feature 001: Agent Registration & Discovery

**Status:** Proposed defaults — owner review required  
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

**Rationale**
A fixed A2A version and standard well-known URL remove ambiguity from the first interoperability milestone. Asynchronous verification avoids coupling registration latency to an external agent's availability.

**Security constraints**
- Production verification requires HTTPS.
- The verifier must block loopback, private, link-local, multicast, reserved, and cloud metadata destinations.
- Redirects must be disabled initially or revalidated hop-by-hop under the same egress policy.
- DNS resolution and connection behavior must resist DNS rebinding; use a controlled egress mechanism or pinned resolution.
- Enforce connection/overall timeouts and a strict response-size limit.
- Local HTTP/localhost endpoints may be enabled only by an explicit local-development configuration; never in production.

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

**Rationale**
A successful Agent Card fetch proves reachability and schema conformance, not that the registering owner controls the domain. DNS TXT proof binds the agent registration to control of the registered hostname.

**Limitations**
DNS proof demonstrates control of the DNS zone at verification time. It does not certify the legal identity of the owner, the safety of the agent, or the truthfulness of its claims.

## Summary of proposed MVP defaults

| Area | Proposed default |
|---|---|
| Owner identity | Validated OIDC principal: issuer + subject |
| Local development auth | Development-only mock adapter |
| A2A profile | v1.0.1 |
| Agent Card URL | HTTPS origin + `/.well-known/agent-card.json` |
| Verification | Asynchronous on registration; manual retry |
| Discovery | Public, active agents only |
| Search | Exact skill ID and exact normalized tag |
| Agent Card fields | Card is authoritative; store validated snapshot |\n| Domain ownership | Single-use DNS TXT challenge before card verification |
| Deactivation | Terminal; new registration creates a new ID |
| External identity provider | Not selected in this feature |
| Database/framework | To be proposed in plan; not locked by clarifications |

## Approval checklist

- [ ] Approve C-001 owner principal contract.
- [ ] Approve C-002 A2A 1.0.1 and verification behavior.
- [ ] Approve C-003 public discovery for active agents.
- [ ] Approve C-004 exact skill ID/tag matching.
- [ ] Approve C-005 terminal deactivation and re-onboarding behavior.\n- [ ] Approve C-006 DNS TXT domain ownership proof.

Until approval, plan.md and tasks.md remain proposals and implementation must not start.

## References used for these proposed defaults

- [A2A Protocol v1.0.1 specification](https://a2a-protocol.org/v1.0.1/specification/) — Agent Card structure, discovery, supported interfaces, and protocol versioning.
- [A2A v1.0.1 Agent Card discovery section](https://a2a-protocol.org/v1.0.1/specification/#8-agent-discovery-the-agent-card) — standard `/.well-known/agent-card.json` location.
- [A2A Project releases](https://github.com/a2aproject/A2A/releases) — release history; v1.0.1 is the latest release identified when this proposal was prepared.

The implementation must pin the selected schema/SDK revision and re-check the official protocol release before coding the validator.
