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
- [ ] Pagination ordering and consistency behavior are defined.

## Security and privacy
- [x] Caller-supplied owner identity is not trusted.
- [x] Owner isolation is a requirement.
- [x] Non-public records are excluded from public discovery.
- [x] SSRF is identified as a key risk for endpoint verification.\n- [x] Domain ownership proof is added as a separate verification step.
- [ ] Outbound URL validation and egress control are designed.
- [ ] Error responses are checked for information leakage.
- [ ] Abuse/rate-limit expectations are defined for verification and discovery.

## Testability
- [x] Acceptance scenarios are expressed in observable Given/When/Then form.
- [x] Invalid input and unauthorized access are covered.
- [x] Registration and verification idempotency requirements are identified.\n- [ ] Concurrency behavior and exact retry policy are specified.
- [ ] Numeric performance targets are agreed.
- [ ] Test fixtures and A2A compatibility profile are selected.

## Decision quality
- [x] Proposals and lifecycle states are labelled as draft.
- [ ] All six proposed clarifications are approved or explicitly deferred.
- [ ] No unresolved decision is silently embedded in the technical plan.

**Review outcome:** Not ready for implementation. Review the proposed clarifications and resolve the remaining unchecked items before /speckit-implement.
