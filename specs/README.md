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
| 001 | [Agent Registration & Discovery](001-agent-registration-discovery/spec.md) | Draft specification; clarification required |

## Lifecycle

A feature normally moves through:

Draft → Clarifying → Spec Ready → Planned → Tasks Ready → Implementing → Verified

A feature may return to an earlier state when analysis or implementation reveals a requirements gap.

## Source of truth

Project-wide principles are in the [project charter](../docs/vision/PROJECT_CHARTER.md), [design principles](../docs/vision/DESIGN_PRINCIPLES.md), and [engineering constitution draft](../docs/SDD_CONSTITUTION.md). The active Spec Kit constitution will live at .specify/memory/constitution.md after local Spec Kit initialization.
