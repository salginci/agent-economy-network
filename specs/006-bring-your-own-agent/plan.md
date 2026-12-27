# Implementation Plan: Bring Your Own Agent

**Branch**: `integration/demo-first-baseline` | **Date**: 2026-12-24 | **Spec**: [spec.md](spec.md)

**Input**: [spec.md](spec.md), D-065, D-066.

**Note**: written after most of M2 was implemented. Parts marked *built* describe the code as it is; parts
marked *to do* are the D-066 hardening. This plan did not precede the built parts, which is a departure from
the Spec Kit order.

## Summary

Independent agents join a local AEN network through a Node.js SDK. Receivers bound the Registry lookups that
unauthenticated traffic can cause. Two example agents show the whole journey.

## Technical Context

- **Language**: TypeScript on Node.js 26.13.1 (exact).
- **Dependencies**: `ajv`, `undici`, `ipaddr.js`, `tr46`; the agents also use Fastify.
- **Storage**: the agent's key file; receiver replay nonces in SQLite; example business state in memory.
- **Testing**: Vitest; PostgreSQL through Testcontainers for anything that needs a Registry.
- **Platform**: local development on macOS and Linux (CI).
- **Project type**: npm workspaces: libraries, services, command-line examples.
- **Constraints**: no Registry API change; `AEN-Signature` unchanged; no payments, deployment or publishing.
- **Scale**: one receiver instance per Agent ID.

## Constitution Check

| Principle | Result |
|---|---|
| I Demonstration-first | Pass: local developer preview, nothing published |
| II Specification before implementation | **Departure**: plan and tasks written after implementation (see Note) |
| III Human ownership | Pass: deactivation needs confirmation; owner routes unchanged |
| IV–VI Identity, cloud, protocols | Pass: Registry IDs and `AEN-Signature` unchanged |
| VII Deterministic enforcement | Pass: no model; limits enforced in code |
| VIII Financial safety | Pass: no payments |
| IX Honest behaviour | Pass: simulated parts labelled; SEC-2 stated as open |
| X Testable requirements | Pass: see Verification in the spec |
| XI Minimal architecture | One new package (`@aen/protocol`), needed by IND-01 and IND-04 |
| XII–XIII Traceability, alignment | Pass: D-065, D-066, deviations table |

## Structure

```text
packages/protocol/     shared, no server code: keys and proof, origin and interface rules,
                       card schema and validation, guarded HTTP egress, profiles      (to do)
packages/agent-sdk/    identity, key store, receiver, buyer, seller, selection, cards (built)
services/registry/     keeps its module paths as one-line re-exports                  (to do)
services/agents/       use the SDK; limits from configuration                         (built / to do)
examples/              buyer-agent, seller-agent (built); tests and e2e               (to do)
scripts/               byoa-check.sh (built); SDK build and consumer check            (to do)
docs/                  guide, protocol (built); threat model                          (to do)
```

Design detail: [research.md](research.md), [data-model.md](data-model.md),
[contracts/sdk-api.md](contracts/sdk-api.md), [quickstart.md](quickstart.md).

## Complexity Tracking

| Addition | Why | Rejected alternative |
|---|---|---|
| `@aen/protocol` | IND-01 with one implementation | Copying the SSRF and signature code into the SDK would make two to keep correct |
