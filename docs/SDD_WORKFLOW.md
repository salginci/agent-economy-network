# Spec-Driven Development Workflow

AEN uses GitHub Spec Kit with Claude Code as the initial SDD workflow.

## Why Spec Kit?

Spec Kit provides structured stages and agent skills for project constitution, feature specification, clarification, technical planning, task generation, consistency analysis, implementation, and convergence review.

The project keeps feature specifications in specs/. Spec Kit project configuration, templates, scripts, and Claude skills are generated locally by the Specify CLI.

## One-time setup for a local checkout

Start from a clean checkout of the sdd/bootstrap branch:

    git fetch origin
    git switch sdd/bootstrap

Prerequisites: install Claude Code, Python 3.11+, Git, and uv. Then install the Specify CLI:

    uv tool install specify-cli

Initialize Spec Kit for this existing repository with Claude Code:

    specify init --here --force --integration claude

Verify the CLI installation:

    specify version
    specify self check

The initialization command adds Spec Kit's .specify/ project scaffolding and Claude Code skills under .claude/skills/. Claude invokes those skills in chat using names such as /speckit-specify and /speckit-clarify; these are not terminal commands. Review the generated diff before committing it. The --force flag permits initialization in a non-empty repository and may replace conflicting Spec Kit-managed files; review the diff carefully.

For Claude Code, the installed skills are invoked as `/speckit-specify`, `/speckit-clarify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-implement`, `/speckit-analyze`, `/speckit-checklist`, `/speckit-constitution`, and `/speckit-converge`. Invoke them in Claude's chat, not in the terminal.

Official references:
- https://github.com/github/spec-kit/blob/main/docs/installation.md
- https://github.github.io/spec-kit/integrations/claude.html
- https://github.github.io/spec-kit/how-to/existing-projects.html
- https://github.github.io/spec-kit/quickstart.html
- https://github.github.io/spec-kit/env-vars.html
- https://github.github.io/spec-kit/reference/agentic-sdd.html

## Workflow for each feature

Run each skill in Claude Code's chat, one stage at a time. Review the output before moving to the next stage.

1. /speckit-constitution — establish or update the project constitution using docs/SDD_CONSTITUTION.md.
2. /speckit-specify — create or refine the feature specification.
3. /speckit-clarify — resolve material ambiguity before planning.
4. /speckit-plan — produce the technical design and implementation plan.
5. /speckit-checklist — create a reviewer-owned requirements quality checklist where useful.
6. /speckit-tasks — generate dependency-ordered implementation tasks.
7. /speckit-analyze — inspect consistency across specification, plan, and tasks.
8. /speckit-implement — implement in reviewable stages.
9. /speckit-converge — compare implementation against the spec and identify remaining gaps.

Do not skip clarification or analysis for features involving identity, authorization, wallets, payments, external endpoints, or agent-to-agent trust.

## First feature

The initial feature is 001 — Agent Registration & Discovery:
specs/001-agent-registration-discovery/spec.md

The first artifact is intentionally a draft specification. The open questions must be resolved before finalizing the technical plan and implementation tasks. Do not start coding this feature just because a draft exists.

## Human approval gates

Explicit human review is required before:
- accepting a material architecture or security decision;
- accessing production credentials or external accounts;
- provisioning paid infrastructure;
- creating/funding wallets;
- enabling mainnet transactions or transferring real funds;
- changing the project scope or truth labels for live versus simulated behavior.

## Change hygiene

- One feature should have one focused specification directory.
- Keep specification, plan, tasks, contracts, and tests together or link them clearly.
- Update the spec when requirements change; do not rely on chat history as the only source of truth.
- Record lasting architecture decisions in docs/decisions/.
- Use feature branches and reviewable commits.
