# Requirements Quality Checklist — 001 Agent Registration & Discovery

**Status:** Needs review  
**Owner:** Human project owner  
**Use:** Review requirements quality, not implementation completion.

## Scope and actors
- [x] The problem and business/demo value are stated.
- [x] The primary actors are identified.
- [x] In-scope and out-of-scope behavior is separated.
- [x] Owner principal contract is proposed (OIDC issuer + subject; provider remains open).
- [x] MVP discovery audience and visibility are proposed (public active agents only).

## Behavior
- [x] Core user stories are independently understandable.
- [x] Registration, verification, discovery, profile read, and owner management flows are covered.
- [x] A2A v1.0.1 and asynchronous verification are proposed.
- [x] Exact A2A skill ID and normalized tag matching are proposed.
- [x] MVP update and terminal deactivation transitions are proposed; suspension/reactivation are deferred.
- [x] Pagination ordering and consistency behavior are defined. — Evidence: research.md R-09 (keyset on `agent_id`, HMAC cursor bound to filters, page-independent consistency model); contracts/openapi.yaml `discoverAgents` description; spec US-003.5; tasks T074–T077. (Reviewed 2026-12-09)

## Security and privacy
- [x] Caller-supplied owner identity is not trusted.
- [x] Owner isolation is a requirement.
- [x] Non-public records are excluded from public discovery.
- [x] SSRF is identified as a key risk for endpoint verification.
- [x] Domain ownership proof is added as a separate verification step.
- [x] Outbound URL validation and egress control are designed. — Evidence: research.md R-05 (validation inside undici `connect.lookup`, fail-closed against the IANA special-purpose registries plus the AEN deny list, connection pinning, post-connect peer check, no redirects, proxy variables ignored, limits) and R-06 (localhost resolves only to loopback, loopback peer, no redirects); plan.md §4; D-014; tasks T045–T047, T054–T056. (Reviewed 2026-12-09)
- [x] Error responses are checked for information leakage. — Evidence (design review 2026-12-09):
  - unknown and non-owned IDs give an identical 404, and owner operations resolve ownership before rate-limit or state checks (contracts/openapi.yaml `NotFound` and info description; plan.md §5 information-leak rules; tasks T062, T087–T089; tests T079, T069);
  - every 401 is a uniform `UNAUTHENTICATED` body with no JWT detail (contract `Unauthorized`; T022, T031);
  - unexpected errors return a generic 500 `INTERNAL_ERROR` with no stack, SQL, constraint names, internal messages or upstream details, and diagnostics go only to redacted logs (contract `InternalError`; T031, T090);
  - attempt result codes are bounded and carry no remote content or resolved addresses (data-model.md §3);
  - origin error `reason` values name only the failed validation rule;
  - the challenge plaintext is never returned after issuance, and logs are redacted (T024, T090).
- [x] Abuse/rate-limit expectations are defined for verification and discovery. — Evidence: limits defined in research.md R-11, plan.md §7, and D-017. Each is implemented and behaviour-tested:
  - registration, 20 per owner per hour (T043; T037);
  - challenge issuance per agent and per owner, covering registration, origin change and renewal (T043, T087, T088; T080, T081);
  - verification requests, 60 per owner per hour (T061; T051);
  - public discovery and profile, 60 per IP per minute with burst 20 and `Retry-After` (T071, T077; T069, T073);
  - worker concurrency, 4 global and 1 per hostname (T067; T052). (Reviewed 2026-12-09)

## Testability
- [x] Acceptance scenarios are expressed in observable Given/When/Then form.
- [x] Invalid input and unauthorized access are covered.
- [x] Registration and verification idempotency requirements are identified.
- [x] Concurrency behavior and exact retry policy are specified.
- [x] Numeric performance targets are agreed, or their deferral is explicitly documented by the owner. — Evidence: the owner deferred numeric targets (spec §9 Performance); plan.md Technical Context marks `p95 < 300 ms at 20 req/s` as informational and non-binding, with no mandatory performance acceptance test (owner decision 2026-12-09). *(Item wording amended 2026-12-09 at the owner's request.)*
- [x] Test fixtures and A2A compatibility profile are selected. — Evidence: A2A v1.0.1 profile (C-002, D-009, research R-13); fixture strategy in research.md R-21 (valid JSON-RPC/gRPC/HTTP+JSON cards, invalid and unsupported-version cards, interface authority and transport violations, localhost with Simulated DNS, SSRF and redirect cases). The fixture files are created in T049, T058, and T093. (Reviewed 2026-12-09)

## Decision quality
- [x] Proposals and lifecycle states are labelled as draft.
- [x] All six proposed clarifications are approved or explicitly deferred.
- [x] No unresolved decision is silently embedded in the technical plan. — Evidence: plan.md §9.1 (Q-1 to Q-6 → C-008 to C-013) and §9.2 (OI-1/OI-2 → C-014/C-015) record owner decisions; the remaining items are explicitly labelled (§9.3 OI-3 config key names, OI-4 version lines, IV-1 to IV-3; research R-05 limits and R-13 size bounds marked "proposal"; data-model AES-256-GCM marked "proposal"; plan performance figure marked informational); `pg` and `node-pg-migrate` are approved and recorded in D-009 (2026-12-09). (Reviewed 2026-12-09)

**Review outcome:** Not ready for implementation. Review the proposed clarifications and resolve the remaining unchecked items before /speckit-implement.
