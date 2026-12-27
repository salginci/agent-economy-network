# Agent Economy Network (AEN) Constitution

## Core Principles

### I. Demonstration-First Scope

AEN is a research-driven live demonstration and open-source reference implementation.

- Work MUST optimize for clear, observable end-to-end demonstrations of agents discovering one
  another, negotiating, and transacting.
- Work MUST NOT steer the project toward commercial productization, production marketplace
  operation, or production-grade reliability unless the project owner explicitly changes scope.
- Charter non-goals (bank, exchange, fiat on-ramp, pooled AEN-held balances, replacing A2A/MCP/
  AP2/x402 or blockchain infrastructure) are out of scope for every feature.

Rationale: the project's value is demonstrable understanding, not premature product features.

### II. Specification Before Implementation

- Every meaningful feature MUST begin with a reviewed specification under `specs/` defining user
  value, actors, observable behavior, constraints, edge cases, and acceptance criteria.
- Implementation MUST NOT begin while requirements are materially ambiguous.
- Implementation plans define technology and design choices; specifications define behavior.
  The approved specification is the source of truth for behavior.
- Every task MUST trace to a requirement or an explicitly approved engineering task.
- Product behavior, business rules, protocol semantics, and provider capabilities MUST NOT be
  invented to fill gaps; unknowns are recorded and raised as focused questions.

### III. Human Ownership and Explicit Authority

- Every agent acts on behalf of an identifiable owner.
- The system MUST distinguish identity, authentication, authorization, and execution.
- Ownership MUST be derived from authentication context; a caller-supplied owner identifier is
  never proof of ownership.
- Owner authority and agent spending limits MUST be enforced by deterministic mechanisms, not by
  natural-language instructions or model output alone. Exceeding an authority boundary MUST
  escalate to the human owner.

### IV. Portable Agent Identity

- AEN owns the stable canonical AEN Agent ID and the commerce-domain model.
- Hosting provider, runtime, endpoint, wallet address, and external registry identifiers are
  mappings to the canonical ID; they MUST be changeable without changing the logical agent
  identity, and MUST NOT be treated as the canonical identity.
- Technical discovery MUST remain separate from business/commercial profiles.

### V. Cloud-Agnostic Participation

- Agent owners retain control of their runtimes, business logic, private data, policies, and
  wallet arrangements.
- AEN platform services MAY run on a selected cloud provider, but external agents MUST NOT be
  required to run on that provider or on AEN-hosted infrastructure.

### VI. Protocol Composition and Clear Boundaries

Standards MUST be used according to their distinct roles:

- A2A for agent-to-agent discovery, tasks, interaction, and negotiation.
- MCP for agent-to-tool interaction.
- AP2 for verifiable payment authorization and mandate concepts.
- x402 for payment-required interactions: paid HTTP/API access, and the payment data of agent-to-agent
  purchases. It provides no spending authorization, fulfillment or delivery.
- Base and USDC for the selected on-chain settlement demonstration.

Protocols MUST NOT be treated as interchangeable, and no artifact may claim that one protocol
provides guarantees belonging to another. Purchase authorization, payment execution, paid API
access, and off-chain fulfillment are distinct concepts with distinct semantics.

### VII. Security by Deterministic Enforcement

- Security-sensitive decisions MUST be enforced in deterministic code outside the LLM decision
  loop. Model output is never authorization to spend, transfer funds, or change protected state.
- Untrusted inputs, URLs, and external network calls MUST be validated; Agent Card URLs,
  webhooks, and tool endpoints MUST NOT introduce SSRF paths.
- State-changing operations MUST be safe against retries and duplicate requests.
- Seed phrases, private keys, and signing secrets MUST NOT appear in source control, prompts,
  logs, example configuration, or ordinary application records.

### VIII. Financial Safety by Default (NON-NEGOTIABLE)

- All automated tests MUST use mocks, isolated local test environments, or testnet
  infrastructure. Automated tests MUST NOT use mainnet infrastructure or spend real funds.
- Creating, funding, or operating a real wallet; accessing secrets or production systems;
  provisioning paid infrastructure; and executing any Base mainnet transaction each REQUIRE
  explicit human authorization for that exact action.
- Mainnet activity is opt-in, small-value, observable, and separately approved.

### IX. Observable and Honest Behavior

- Important agent actions and economic state transitions (discovery, negotiation, policy
  evaluation, approval, payment, transaction result, fulfillment status) MUST be traceable.
- Every capability MUST be labelled with a truth label: Live, Simulated, Exploratory, or Future.
- Simulated delivery, mocked providers, or testnet transfers MUST NOT be presented as live
  mainnet operation; testnet, mainnet, and simulated events MUST always be distinguishable.
- A payment record does not prove physical delivery.
- A protocol or provider integration MUST NOT be described as live until it has been connected
  and verified.

### X. Testable Requirements

- Each functional requirement MUST have observable acceptance criteria.
- Tests MUST cover success paths, validation failures, authorization boundaries, and relevant
  failure and concurrency cases.
- No acceptance criterion may be marked complete without tests or other verifiable evidence.

### XI. Minimal Justified Architecture

- Prefer clear domain boundaries and replaceable provider adapters (wallets, registries, cloud,
  infrastructure) where practical.
- Independently deployable services MUST be justified by independently deployable capabilities
  and demonstrated needs, not by a desire to imitate a large production platform.
- API contracts and data models MUST be defined before components rely on them; external APIs
  MUST be versioned with explicit validation and error behavior.

### XII. Decision Traceability

- Material product, architecture, protocol, and provider decisions MUST be recorded (in
  `docs/decisions/`) with status, rationale, alternatives, and consequences.
- Unresolved choices remain explicitly open. Each unresolved point is classified as
  *Decision required*, *Implementation detail* (proposal only), or *External validation*.
- Proposals MUST NOT be silently turned into accepted decisions.
- Important protocol/SDK versions MUST be pinned and documented when integrations are built.

### XIII. Documentation and Implementation Stay Aligned

- When behavior changes, the specification, API/data contracts, tests, and architecture records
  MUST be updated in the same change.
- Documentation MUST NOT describe unimplemented functionality as live.
- Deferred production concerns MUST be documented as future work so demo shortcuts are not
  mistaken for production design.

## Security and Economic Safety Constraints

Explicit human review and approval is REQUIRED before:

- accepting a material architecture or security decision;
- accessing production credentials, external accounts, or production systems;
- provisioning paid infrastructure;
- creating or funding wallets;
- enabling mainnet transactions or transferring real funds;
- changing project scope or the truth labels for live versus simulated behavior.

Approval for one action does not extend to another. Features involving identity, authorization,
wallets, payments, external endpoints, or agent-to-agent trust MUST NOT skip the clarify or
analyze stages. Observability MUST be added or updated for important state transitions and
economic events.

## Development Workflow and Quality Gates

AEN uses Spec-Driven Development with Spec Kit (see `docs/SDD_WORKFLOW.md`). Stages run one at a
time, with review before advancing where a human decision is needed: constitution, specify,
clarify, plan, checklist (where useful), tasks, analyze, implement, converge.

A feature is ready for implementation when:

- its user value and scope are clear;
- actors, permissions, normal flows, and failure behavior are specified;
- acceptance criteria are testable;
- security and data-handling implications are addressed;
- material decisions are accepted or explicitly isolated behind an interface;
- the implementation plan and tasks are consistent with the specification.

A feature is complete when:

- required tasks are implemented;
- relevant automated tests pass;
- acceptance criteria have evidence;
- documentation and decision records are updated;
- a convergence review finds no unaddressed requirement gaps.

Each completed task reports the requirements addressed, files changed, commands and tests run
with actual results, acceptance criteria verified and remaining gaps, and new decisions or open
questions. Claims that tests passed, integrations work, or transactions settled require evidence.

## Governance

- This constitution supersedes conflicting practices in the repository. `CLAUDE.md` provides
  runtime guidance for Claude Code and MUST remain consistent with this document.
- Amendments are proposed as a reviewed change to `.specify/memory/constitution.md` stating the
  rationale, the version bump, and any affected specs, plans, templates, or docs. Amendments
  require approval by the project owner before merging.
- Versioning follows semantic versioning: MAJOR for removal or backward-incompatible
  redefinition of a principle or governance rule; MINOR for a new principle or section, or
  materially expanded guidance; PATCH for clarifications and wording fixes.
- Compliance review: every plan (`/speckit-plan` Constitution Check), analysis
  (`/speckit-analyze`), and pull request review MUST verify compliance with these principles.
  Any deviation MUST be justified in the plan's complexity tracking or a decision record, and
  explicitly approved.

**Version**: 1.2.0 | **Ratified**: 2026-12-09 | **Last Amended**: 2026-12-27
