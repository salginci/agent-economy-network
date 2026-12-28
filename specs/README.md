# AEN Specifications

This directory contains feature-level specifications and their implementation artifacts.

## Conventions

- Use one numbered directory per bounded feature: NNN-short-feature-name/.
- spec.md describes what to build and why.
- plan.md describes the proposed technical design.
- tasks.md breaks the approved plan into dependency-ordered work.
- contracts/ contains API, event, and schema contracts where needed.
- checklists/ contains requirements-quality reviews and acceptance evidence.
- Keep open questions explicit. Do not treat a draft plan or recommendation as an accepted architecture decision.

## Feature index

| ID | Feature | Status |
|---|---|---|
| 001 | [Agent Registration & Discovery](001-agent-registration-discovery/spec.md) | Implemented, verified and merged |
| 002 | [A2A Agent Interaction & Negotiation](002-a2a-agent-interaction-negotiation/spec.md) | Implemented, verified and merged |
| 003 | [Order Management](003-order-management/spec.md) | Implemented and verified locally on branch `feature/003-order-management` (T001–T075; decisions D-047–D-052 and OD-9 accepted); not yet merged |
| 004 | [Independent Agent Hosting](004-independent-agent-hosting/spec.md) | Draft; not implemented |
| 005 | [Direct Signed Requests](005-direct-signed-requests/spec.md) | Implemented and tested locally; not yet merged to `main` |
| 006 | [Bring Your Own Agent](006-bring-your-own-agent/spec.md) | Implemented (D-065 to D-067); awaiting review |
| 008 | [Multi-Capability Personal Assistant](008-multi-capability-assistant/spec.md) | Implemented, tested locally and merged (PR #7) |
| 009 | [Agent-to-Agent Payments](009-agent-payments/spec.md) | Implemented against a simulated chain; testnet run not approved |

## Design inputs, not yet specifications

| Document | Status |
|---|---|
| [Generic multi-capability Agent and Personal Assistant](../docs/features/FEATURE_GENERIC_MULTI_CAPABILITY_AGENT.md) (D-070) | Phase 1 specified in [008](008-multi-capability-assistant/spec.md); later phases are proposals |

## Lifecycle

A feature normally moves through:

Draft → Clarifying → Spec Ready → Planned → Tasks Ready → Implementing → Verified

A feature may return to an earlier state when analysis or implementation reveals a requirements gap.

## Source of truth

The authoritative engineering constitution is the ratified Spec Kit constitution at [`.specify/memory/constitution.md`](../.specify/memory/constitution.md). Project-wide principles are also in the [project charter](../docs/vision/PROJECT_CHARTER.md) and [design principles](../docs/vision/DESIGN_PRINCIPLES.md). [`docs/SDD_CONSTITUTION.md`](../docs/SDD_CONSTITUTION.md) is kept only as historical draft source material.
