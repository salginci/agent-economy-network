# Specification Quality Checklist: Independent Agent Hosting & Live Connectivity

**Purpose**: Validate specification completeness and quality before proceeding to clarification and planning
**Created**: 2026-12-18
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] Focused on user value and the demonstration goal (independent operators, trust, honest labelling)
- [x] All mandatory sections completed (User Scenarios, Requirements, Success Criteria, Assumptions)
- [ ] No implementation details (languages, frameworks, APIs) — **partial**: this project's
      specifications cite inherited decisions and pinned versions (D-0xx, `jose`, Node, A2A) as binding
      constraints, as Features 001–003 do. New requirements (FR-001 to FR-048) avoid prescribing
      mechanisms; the TLS-termination, supervision and issuer mechanisms are left to the plan.
- [ ] Written for non-technical stakeholders — **partial**: the subject is network trust and hosting;
      §1, §3, §4 and §12 are written to be readable by the owner as decision material.

## Requirement Completeness

- [ ] No [NEEDS CLARIFICATION] markers remain — **2 remain by design:** FR-011 / OD-1 (OIDC provider) and
      OD-3 (who owns the Registry, domains, certificates and infrastructure). The owner asked that these not
      be chosen silently.
- [ ] All owner decisions resolved — **OD-2 (D, D-054) and OD-7 (A) are approved; OD-1, OD-3, OD-4, OD-5,
      OD-6 and OD-8 are not accepted**
- [ ] Requirements are testable and unambiguous — **partial**: the OD-2 signature profile's parameters are
      not specified and the prerequisite feature (D-055) is specified in draft only (FR-015, FR-016, FR-018), and the
      FR-041 same-origin boundary stands until OD-8 is approved or changed
- [x] Success criteria are measurable (SC-001 to SC-028); SC-019 and SC-023 need the D-054 mechanism to be
      specified and built before they can be executed
- [x] Success criteria are technology-agnostic where they describe outcomes (SC-010 cites existing
      suite counts as a regression bound, not an implementation choice)
- [x] All acceptance scenarios are defined (8 user stories)
- [x] Edge cases are identified (13)
- [x] Scope is clearly bounded (§2 non-goals, §7 out of scope, §9 deferred)
- [x] Dependencies and assumptions identified (§5, Assumptions, §6)

## Feature Readiness

- [ ] All functional requirements have clear acceptance criteria — **partial**: see the two notes under
      Requirement Completeness
- [x] User scenarios cover primary flows (host and prove, discover, trust, end to end, label, fail, repeat, deploy portably)
- [x] Specification defines measurable outcomes in its Success Criteria
- [ ] No implementation details leak into the specification — see the first Content Quality note

## Refinement checks (2026-12-19)

- [x] No Feature 001–003 contract change is introduced by this text (FR-024, FR-028); the approved OD-2
      direction's amendments are authorized for the prerequisite feature only (D-055), and OD-8 has an option
      that would need another
- [x] No Preview or Limited Preview service is a mandatory dependency (FR-042)
- [x] The provider-independent AEN core is explicit (§1, FR-040, FR-041)
- [x] Last City constraints are recorded without adding Feature 004 scope (§14)
- [x] OD-2 and OD-7 are approved; OD-1, OD-3, OD-4, OD-5, OD-6 and OD-8 are unresolved; OD-6 and OD-8 are
      marked as proposed decisions; the OD-8 deferral is recorded as a proposal awaiting approval
- [x] The approved target mechanism (D-054) is distinguished from the implemented D-036 mechanism
- [x] The dependency on the approved, not yet implemented prerequisite feature is stated, with its A2A gate (passed,
      D-057); key rotation and recovery follow the D-055 specification and D-059 to D-062
- [x] Documented findings are separated from inferences and undocumented behaviour (§6, §15)
- [x] Existing `truthLabel` meaning is preserved and deployment evidence is a separate status (§4,
      FR-028, SC-010, SC-026)
- [x] `truthLabel`, `implementationStatus` and `connectivityStatus` are separate; `TEST` is not a
      `truthLabel` value (§4, FR-044)
- [x] The approved LIVE demonstration target is specified as a whole journey across two providers, not a
      single operation; one seller and one buyer suffice (§2, US8, FR-040, SC-004, SC-011, D-053)
- [x] Seller-selection and counteroffer preconditions follow existing behaviour; environment independence is
      kept separate from operator independence (OD-3 open) (§2, SC-004, SC-011)
- [x] `READY` and `REMOTE_VERIFIED` are distinct; a placed order implies no payment or fulfillment
      (FR-029, FR-031, FR-038, SC-006, SC-012, SC-026)
- [x] Authentication requirements state the approved OD-2 mechanism and leave its unspecified parameters
      visible (FR-015 to FR-020, D-054)
- [x] Container, Dockerfile and orchestration requirements are distinguished; OD-4 stays unresolved
- [x] FR-018 states the properties of the approved signed-request profile; A2A compatibility of the D-056
      design is validated with the tested Python SDK only (D-057, R-17)
- [ ] External findings independently verified — **partly**: only the two Cloud Run deployment pages cited in
      OD-4 were checked; the rest is from the owner-supplied research report and the owner's Visa TAP
      review

## Requirement traceability (FR-001 to FR-048)

One item per requirement: the observable outcome that accepts it, and the success criteria that measure it.

- [x] **FR-001**: The acceptance outcome is that a Market Agent completes the journey from a host sharing nothing with the others, with its own configuration and store. (SC-001, SC-004)
- [x] **FR-002**: The Personal Agent completes its operations with outbound HTTPS only, no A2A listener, and a verified origin. (SC-002, SC-004)
- [x] **FR-003**: Plain HTTP and certificate bypasses are refused; a bad certificate fails the connection. (SC-001, SC-007, SC-013, SC-025)
- [x] **FR-004**: Each agent is verified at its own hostname on 443; other origins are refused; verified arrangements are documented. (SC-001, SC-017, SC-022)
- [x] **FR-005**: A production-like start with any development switch, `http://` or loopback setting is refused. (SC-013)
- [x] **FR-006**: A public HTTPS Registry with real OIDC, DNS resolver and database verifies an agent, and its shape is documented. (SC-001, SC-017)
- [x] **FR-007**: A correct TXT proof verifies; a missing or wrong one does not; origin and card authority match. Registration needs a key and proof (D-060; tested by the D-055 specification AC-37 to AC-40). (SC-001, SC-022)
- [x] **FR-008**: Real DNS shows `LIVE`, Simulated DNS `SIMULATED`, and historical evidence is unchanged. (SC-015)
- [x] **FR-009**: Redirect, address, certificate and content violations each fail verification. (SC-001, SC-022, SC-025)
- [x] **FR-010**: A second ACTIVE agent on a hostname gets an origin conflict. (SC-015)
- [ ] **FR-011**: Invalid owner credentials are rejected and the owner comes only from `(issuer, subject)` (provider waits on OD-1). (SC-014)
- [x] **FR-012**: The mock principal cannot be enabled; a substitute shows `LOCAL_ONLY`. (SC-006, SC-013)
- [x] **FR-013**: An expired credential gives a clear error and renewal leaks no secret. (SC-009, SC-014)
- [x] **FR-014**: An owner credential presented as an agent credential is rejected. (SC-014)
- [ ] **FR-015**: Only a configured, correctly addressed, unexpired caller is accepted (profile parameters and prerequisite feature pending, D-054, D-055). (SC-003, SC-023)
- [ ] **FR-016**: The trust relationship is documented, explicit and visible in events (profile parameters and prerequisite feature pending, D-054, D-055). (SC-017, SC-023, SC-024)
- [x] **FR-017**: An Agent ID in a message never changes the authenticated caller. (SC-014)
- [ ] **FR-018**: Sender, binding, integrity, audience or context and replay protection are each shown by accept and reject cases (profile parameters and prerequisite feature pending, D-054, D-055). (SC-003, SC-007, SC-023)
- [x] **FR-019**: No private key appears in any output; rotation and remaining validity are documented. (SC-009, SC-017)
- [x] **FR-020**: Each rejection reason produces an event without the credential. (SC-003, SC-009)
- [x] **FR-021**: A deactivated or unknown seller receives nothing; `ACTIVE` is re-checked per message. (SC-002)
- [x] **FR-022**: A card missing an extension or with a mismatched interface stops the send. (SC-002, SC-028)
- [x] **FR-023**: Non-global, redirect, oversized, stalled and proxy cases are refused; test overrides are unreachable. (SC-002, SC-013, SC-025)
- [x] **FR-024**: Remote results, errors and idempotency match loopback with unchanged schemas. (SC-004, SC-010)
- [x] **FR-025**: A lost answer reconciles to one order and one decrement. (SC-005)
- [x] **FR-026**: A message marker is absent from Registry and token-source stores and logs. (SC-016)
- [x] **FR-027**: Exceeding each timeout, retry limit and skew tolerance gives the documented refusal. (SC-007, SC-024)
- [x] **FR-028**: `truthLabel` is unchanged and a local `LIVE` operation is `LOCAL_ONLY`. (SC-010, SC-012, SC-026)
- [x] **FR-029**: A complete setup is `READY`; breaking any check is not; neither is `REMOTE_VERIFIED`. (SC-006)
- [x] **FR-030**: Unperformed checks are `NOT_VERIFIED`, failed ones `FAILED`. (SC-006, SC-015)
- [x] **FR-031**: No output states or implies payment, shipment or delivery. (SC-012)
- [x] **FR-032**: A test per development-only capability shows it is refused. (SC-013)
- [x] **FR-033**: Secret sweeps pass; example files hold placeholders; credential files are ignored and restricted. (SC-009)
- [x] **FR-034**: A mismatched identity, role or store stops the process. (SC-016)
- [x] **FR-035**: Automated suites pass with no real external access; live proof is owner-initiated. (SC-016, SC-022)
- [x] **FR-036**: Each remote failure class records a secret-free event. (SC-002, SC-003, SC-007)
- [x] **FR-037**: A second person completes the journey from the runbook, which states what is verified and the run preconditions. (SC-008, SC-017)
- [x] **FR-038**: The export has every run field, including the initiating agent and each agent's declared environment, with evidence from both sides; no `REMOTE_VERIFIED` without a successful remote A2A operation. (SC-009, SC-011, SC-026)
- [x] **FR-039**: Documentation review finds no unverified claim and lists limitations. (SC-017)
- [x] **FR-040**: The acceptance outcome is the whole journey from one build, Personal Agent in Google Cloud and Market Agent external, every buyer-initiated A2A operation `REMOTE_VERIFIED`; no Google-only core dependency (OD-7, D-053). (SC-004, SC-011)
- [ ] **FR-041**: Identity survives restart, principal-preserving recreation and origin change; claims and unbound replacement identities are rejected as callers; the missing endpoint identity continuity is documented (pending OD-8; D-054 key binding not yet built). (SC-017, SC-019)
- [x] **FR-042**: No Preview item is required or used by the run. (SC-020)
- [x] **FR-043**: State survives restart and redeployment; Market stock and last-unit behaviour hold. (SC-021)
- [x] **FR-044**: Report and export show fulfillment `SIMULATED` and payments `FUTURE` / `NOT_IMPLEMENTED`. (SC-012)
- [x] **FR-045**: A database check is recorded for Cloud SQL, or `NOT APPLICABLE` plus the alternative's result. (SC-018)
- [ ] **FR-046**: Google identity and signature resolve to one AEN Agent ID; mismatches are refused. (SC-027) Open: OD-9 to OD-12 and external validation.
- [ ] **FR-047**: Every agent signs; the external agent needs nothing from Google. (SC-027) Open with FR-046.
- [ ] **FR-048**: The export shows profile, subject, Agent ID and signature result, with no secrets. (SC-027) Open with FR-046.

A checked box means the specification defines an observable acceptance outcome, not that anything was
implemented or tested. Unchecked boxes wait on an owner decision or on what follows from one. The mapping was reviewed by reading each
criterion against its requirement; that is the author's judgement, not an independent review.

## Notes

- Two further items (OD-4 minimum deployment model, OD-5 minimum LIVE demonstration requirements) are
  **proposals** awaiting owner confirmation, not unresolved markers.
- Do not run `/speckit-plan` until OD-1 and OD-3 are answered (`/speckit-clarify` stage). Feature 004
  implementation waits for the prerequisite feature (D-055). OD-6
  also shapes the plan and is proposed for the same stage, as is OD-8. OD-7 and the demonstration target
  (D-053) are approved; the rest of OD-5 stays open.
- Nothing in this specification was verified against a real external service. All "what exists today"
  statements come from the repository at `1a892b5`. External provider and protocol findings (§15) come
  from a separate research report and were not re-checked here, except the two Cloud Run deployment
  pages cited in OD-4.
