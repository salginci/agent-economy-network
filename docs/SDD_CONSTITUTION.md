> Superseded draft. The ratified project constitution is maintained at `.specify/memory/constitution.md`. This file is retained as the historical source of the original 13 engineering principles.

# AEN Engineering Constitution — Draft for Spec Kit

**Status:** Project-level engineering principles proposed for adoption.

These principles govern specifications, plans, implementation, review, and verification across AEN.

## 1. Demonstration-first scope

AEN is a research-driven live demonstration and open-source reference implementation. Optimize for clear, observable end-to-end demonstrations rather than premature commercial product features.

## 2. Specification before implementation

Every meaningful feature begins with a reviewed specification. The specification defines user value, actors, observable behavior, constraints, edge cases, and acceptance criteria. Implementation plans define technology and design choices. Tasks must be traceable to the specification or an approved engineering requirement.

## 3. Human ownership and explicit authority

Agents act on behalf of identifiable owners. The system distinguishes identity, authentication, authorization, and execution. Owner authority and agent spending limits are enforced by deterministic mechanisms, not by natural-language instructions alone.

## 4. Portable agent identity

AEN owns a stable canonical Agent ID. Hosting provider, runtime, endpoint, wallet address, and external registry identifiers may change without changing the logical agent identity.

## 5. Cloud-agnostic participation

Agent owners retain control of their runtimes, business logic, private data, and wallet arrangements. AEN platform infrastructure may initially run on one cloud provider, but external agents must not require that same provider.

## 6. Protocol composition and clear boundaries

Use standards according to their intended role:
- A2A for agent-to-agent interaction.
- MCP for agent-to-tool interaction.
- AP2 for verifiable payment authorization and mandate concepts.
- x402 for payment-required HTTP/API access.
- Base and USDC for the selected on-chain settlement demonstration.

Do not claim one protocol provides guarantees that belong to another.

## 7. Security by deterministic enforcement

Security-sensitive decisions must be enforced outside the LLM. Protect owner boundaries, validate untrusted inputs and URLs, prevent duplicate state-changing operations, and keep signing secrets out of application prompts, logs, and source control.

## 8. Financial safety by default

All automated tests use mocks or testnet environments. Mainnet transactions, wallet creation/funding, secret access, and paid infrastructure provisioning require explicit human approval for the specific action.

## 9. Observable and honest behavior

Important agent actions and economic state transitions must be traceable. Clearly label capabilities as live, simulated, exploratory, or future. A payment record does not prove physical delivery.

## 10. Testable requirements

Each functional requirement has observable acceptance criteria. Tests cover normal behavior, validation failures, authorization boundaries, and relevant failure/concurrency cases. No acceptance criterion is marked complete without evidence.

## 11. Minimal justified architecture

Prefer clear domain boundaries and replaceable adapters. Introduce independently deployable services when the requirements justify them; do not add infrastructure complexity solely to imitate a large production platform.

## 12. Decision traceability

Material product, architecture, protocol, and provider decisions are recorded with status, rationale, alternatives, and consequences. Unresolved choices remain explicitly open.

## 13. Documentation and implementation stay aligned

When behavior changes, update the specification, API/data contracts, tests, and architecture records in the same change. Avoid documentation that describes unimplemented functionality as live.

---

## Proposed quality gates

A feature is ready for implementation when:
- Its user value and scope are clear.
- Actors, permissions, normal flows, and failure behavior are specified.
- Acceptance criteria are testable.
- Security and data-handling implications are addressed.
- Material decisions are accepted or explicitly isolated behind an interface.
- The implementation plan and tasks are consistent with the specification.

A feature is complete when:
- Required tasks are implemented.
- Relevant automated tests pass.
- Acceptance criteria have evidence.
- Documentation and decision records are updated.
- A convergence review finds no unaddressed requirement gaps.
