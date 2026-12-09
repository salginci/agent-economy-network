# AEN — Claude Code Project Instructions

## Project intent

Agent Economy Network (AEN) is a research-driven, open-source live demonstration and reference implementation. The immediate goal is to demonstrate autonomous agents discovering one another, negotiating, and carrying out observable economic interactions. Do not steer the project toward commercial productization unless the owner explicitly changes the scope.

Read these first:
1. README.md
2. docs/vision/PROJECT_CHARTER.md
3. docs/vision/DESIGN_PRINCIPLES.md
4. .specify/memory/constitution.md (the ratified engineering constitution; authoritative. docs/SDD_CONSTITUTION.md is retained only as historical source material.)
5. The active feature specification under specs/

## Required development method

AEN uses Spec-Driven Development.

- Treat the approved feature specification as the source of truth for behavior.
- Do not begin feature implementation while requirements are materially ambiguous.
- Follow the Spec Kit stages: specify, clarify, plan, tasks, analyze, implement, and converge.
- Execute one stage at a time. Present artifacts for review before moving forward when a human decision is required.
- Do not invent product behavior, business rules, protocol semantics, or provider capabilities to fill gaps. Record unknowns and ask focused questions.
- Keep specifications, plans, tasks, architecture decisions, code, and tests consistent.
- Every implementation task must trace to a requirement or an explicitly approved engineering task.
- Do not mark acceptance criteria complete unless supported by tests or verifiable evidence.

## Architecture guardrails

- AEN owns the canonical AEN Agent ID and its commerce-domain model.
- External registry IDs and runtime endpoints are mappings; they are not the canonical AEN identity.
- Keep agent runtime deployment cloud-agnostic. AEN platform services may use a selected cloud, but agents must not require all runtimes to run there.
- Compose A2A, MCP, AP2, and x402 according to their distinct responsibilities. Do not treat them as interchangeable.
- Keep technical discovery separate from business/commercial profiles.
- Prefer provider adapters for wallets, registries, and infrastructure where practical.
- Do not introduce distributed microservices merely for appearance. Choose service boundaries based on independently deployable capabilities and demonstrated needs.
- Record material architecture choices and trade-offs in decision records.

## Security and economic safety

- Never treat model output as authorization to spend, transfer funds, or change protected state.
- Enforce spending limits and action permissions in deterministic code outside the LLM decision loop.
- Never store seed phrases, private keys, or signing secrets in source control, prompts, logs, or ordinary application records.
- Never create, fund, or operate a real wallet; provision paid cloud resources; access production systems; or execute a Base mainnet transaction without explicit human authorization for that exact action.
- All automated tests must use mocks, isolated local test environments, or testnet infrastructure. Automated tests must not use mainnet infrastructure or spend real funds. Mainnet activity is opt-in and must be small-value, observable, and separately approved.
- Validate untrusted URLs and external network calls. Do not introduce SSRF paths through arbitrary Agent Card URLs, webhooks, or tool endpoints.
- Use authentication context for ownership. Never trust a caller-supplied owner_id as proof of ownership.
- Do not claim a protocol/provider integration is live until it has been connected and verified.

## Engineering quality

- Define API contracts and data models before relying on them across components.
- Use versioned external APIs and explicit validation/error behavior.
- Make state-changing operations safe against retries and duplicate requests.
- Test success paths, invalid input, authorization boundaries, failure paths, and concurrency where relevant.
- Add or update observability for important state transitions and economic events.
- Keep secrets out of example configuration; use clearly named placeholders.
- Pin and document important protocol/SDK versions when implementing integrations.

## Working with uncertainty

For each unresolved point, classify it as:
- Decision required: a product or architecture owner must choose.
- Implementation detail: Claude may recommend an option with rationale, but must label it as a proposal.
- External validation: requires checking current protocol/provider documentation or a working integration.

Do not silently turn proposals into accepted decisions.

## Completion report

At the end of a task, report:
- Specification and requirements addressed.
- Files changed.
- Tests and commands run, with actual results.
- Acceptance criteria verified and remaining gaps.
- Any new decisions or unresolved questions.

Never state that tests passed, integrations work, or a transaction settled unless the evidence exists.
