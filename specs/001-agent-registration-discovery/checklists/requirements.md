# Requirements Quality Checklist — 001 Agent Registration & Discovery

**Status:** Needs review  
**Owner:** Human project owner  
**Use:** Review requirements quality, not implementation completion.

## Scope and actors
- [x] The problem and business/demo value are stated.
- [x] The primary actors are identified.
- [x] In-scope and out-of-scope behavior is separated.
- [ ] Owner authentication source is defined.
- [ ] Discovery audience and visibility model are defined.

## Behavior
- [x] Core user stories are independently understandable.
- [x] Registration, verification, discovery, profile read, and owner management flows are covered.
- [ ] Agent Card verification trigger and exact validation profile are defined.
- [ ] Capability identifier and matching semantics are defined.
- [ ] Update, suspension, deactivation, and reactivation transitions are complete.
- [ ] Pagination ordering and consistency behavior are defined.

## Security and privacy
- [x] Caller-supplied owner identity is not trusted.
- [x] Owner isolation is a requirement.
- [x] Non-public records are excluded from public discovery.
- [x] SSRF is identified as a key risk for endpoint verification.
- [ ] Outbound URL validation and egress control are designed.
- [ ] Error responses are checked for information leakage.
- [ ] Abuse/rate-limit expectations are defined for verification and discovery.

## Testability
- [x] Acceptance scenarios are expressed in observable Given/When/Then form.
- [x] Invalid input and unauthorized access are covered.
- [ ] Concurrency and retry behavior are specified.
- [ ] Numeric performance targets are agreed.
- [ ] Test fixtures and A2A compatibility profile are selected.

## Decision quality
- [x] Proposals and lifecycle states are labelled as draft.
- [ ] All five open questions in spec.md are resolved or explicitly deferred.
- [ ] No unresolved decision is silently embedded in the technical plan.

**Review outcome:** Not ready for implementation. Clarify the unchecked items before /speckit-plan.
