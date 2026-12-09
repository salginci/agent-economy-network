# Spec-Driven Development Workflow

AEN uses GitHub Spec Kit with Claude Code as the initial SDD workflow.

## Why Spec Kit?

Spec Kit provides structured stages and agent skills for project constitution, feature specification, clarification, technical planning, task generation, consistency analysis, implementation, and convergence review.

The project keeps feature specifications in specs/. The Spec Kit scaffolding is shared project configuration and is committed to the repository:

- `.specify/` — the ratified constitution (`.specify/memory/constitution.md`), templates, scripts, workflow definitions, and the Specify CLI's installation records (`init-options.json`, `integration.json`, `integrations/*.manifest.json`).
- `.claude/skills/speckit-*/` — the Claude Code skills that provide the `/speckit-*` commands.

Machine-local Spec Kit state is excluded by `.specify/.gitignore` (for example `.specify/feature.json`, the pointer to the active feature directory). Do not commit it.

The scaffolding was generated with Specify CLI 1.4.9 using the Claude integration (see `.specify/init-options.json`). Do not hand-edit generated skills, scripts, or templates; the installation manifests record their hashes, and Spec Kit reports edited files as modified.

## Working on an existing clone

This is the normal case for contributors. The scaffolding is already committed, so do not run `specify init` (and never `specify init --here --force`) in an existing clone: it would regenerate and may overwrite committed scaffolding.

Prerequisites: install Claude Code, Python 3.11+, Git, and uv. Then install the Specify CLI:

    uv tool install specify-cli

Create a feature branch for your work from the main branch. Branch names are not prescribed by the workflow; Spec Kit locates the active feature by its directory, not by the branch name (see "Selecting the active feature directory").

Verify the CLI and the committed scaffolding from the repository root:

    specify version
    specify self check
    specify check
    specify integration status

- `specify version` shows the installed CLI version and system information.
- `specify self check` reports whether a newer CLI release is available. It is read-only.
- `specify check` confirms that the required tools are installed.
- `specify integration status` reports the project's integration status without changing files. Expect `Integration status: OK`, `Default integration: claude`, and zero modified, missing, or invalid managed files.

If `specify integration status` reports modified or missing managed files, inspect the differences with Git before doing anything else. Upgrading Spec Kit (for example with `specify integration upgrade`) regenerates managed files and must be done as a separate, reviewed change, not as part of feature work.

Claude invokes the installed skills in chat using names such as /speckit-specify and /speckit-clarify; these are not terminal commands.

## Selecting the active feature directory

Spec Kit's scripts resolve the active feature directory in this order:

1. The `SPECIFY_FEATURE_DIRECTORY` environment variable, if set.
2. The `feature_directory` value in `.specify/feature.json`, a machine-local file written by `/speckit-specify` when it creates a feature and excluded from Git.
3. Otherwise, the scripts stop with an error asking you to set `SPECIFY_FEATURE_DIRECTORY`.

To work on an existing feature, set the variable to its directory under specs/ before starting Claude Code from the repository root. Relative paths are resolved against the repository root. For example, for the first feature:

    export SPECIFY_FEATURE_DIRECTORY=specs/001-agent-registration-discovery

When the variable is set, Spec Kit also records the value in `.specify/feature.json` so later sessions on the same machine find the feature without it. To resolve paths without writing that file, also set `SPECIFY_FEATURE_NO_PERSIST=1`.

To confirm which feature is active without changing any files:

    .specify/scripts/bash/check-prerequisites.sh --paths-only

## Initial setup for a new Spec Kit project

This applies only when introducing Spec Kit to a project that does not have it yet. It is not needed for AEN clones, where this step has already been done and committed.

    specify init my-new-project --integration claude

`my-new-project` is an example name; replace it with the desired project name.

or, inside an existing directory:

    specify init --here --integration claude

The `--force` flag skips confirmation and permits merging into a non-empty directory; it may replace conflicting Spec Kit-managed files. Use it only when deliberately initializing a non-empty repository, and review the generated diff before committing it.

Official references:
- https://github.com/github/spec-kit/blob/main/docs/installation.md
- https://github.github.io/spec-kit/integrations/claude.html
- https://github.github.io/spec-kit/how-to/existing-projects.html
- https://github.github.io/spec-kit/quickstart.html
- https://github.github.io/spec-kit/env-vars.html
- https://github.github.io/spec-kit/reference/agentic-sdd.html

For Claude Code, the installed skills are invoked as `/speckit-specify`, `/speckit-clarify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-implement`, `/speckit-analyze`, `/speckit-checklist`, `/speckit-constitution`, and `/speckit-converge`. Invoke them in Claude's chat, not in the terminal.

## Workflow for each feature

Run each skill in Claude Code's chat, one stage at a time. Review the output before moving to the next stage.

1. /speckit-constitution — amend the ratified project constitution at .specify/memory/constitution.md, only when a governance change is approved. docs/SDD_CONSTITUTION.md is the superseded historical draft.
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
