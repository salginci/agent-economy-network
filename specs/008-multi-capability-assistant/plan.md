# Implementation Plan: Multi-Capability Personal Assistant (Phase 1)

**Branch**: none created (feature `008-multi-capability-assistant`) | **Date**: 2026-12-27 | **Spec**: [spec.md](spec.md)

## Summary

One assistant program uses `createBuyer` and `createSeller` with one Agent ID and key. The SDK gains a second
negotiation skill identifier, additively. Limits are enforced in the example. Coexistence is verified
([research.md](research.md) R1); no Registry, database or protocol change.

## Technical Context

**Language/Version**: TypeScript, Node.js 26.13.1 (pinned)
**Primary Dependencies**: `@aen/agent-sdk` only, plus `tsx`; no new third-party package
**Storage**: in memory (negotiations, orders, stock); existing SDK files for key, registration, nonces
**Testing**: Vitest; testcontainers PostgreSQL for the journey
**Target Platform**: local network on macOS and Linux
**Project Type**: SDK change and example program
**Constraints**: additive only; simulated sign-in and DNS; no money
**Scale/Scope**: three agents, one item each way

## Constitution Check

| Principle | Result |
|---|---|
| I Demonstration first; XI Minimal architecture | Pass: one example, small SDK change |
| II Specification first | Pass: implementation waits for approval |
| III Human ownership, explicit limits, escalation | Pass: limits in code; a refusal is reported to the owner (clarification 2) |
| IV Portable identity | Pass: Registry-assigned ID |
| VII Deterministic enforcement; VIII Financial safety | Pass: no model, wallet or payment |
| IX Honest behaviour | Pass with a note: payloads say `LIVE` for the exchange; goods are labelled simulated (FR-018) |
| X Testable requirements | Pass: tasks map each requirement to a test |
| XII Decision traceability | Pass if D-071 records `commerce-negotiation` (T001) |
| XIII Documentation aligned | Pass if protocol and Feature 002 notes are updated with the code (T005) |

No violation to justify. Re-checked after design: unchanged.

## Design

1. **SDK** ([contracts/sdk-changes.md](contracts/sdk-changes.md)): constant, optional skill `id`, optional
   `skillId` in selection, `agentStatus` recognises both. `buyer.ts`, `seller.ts`, receiver: unchanged.
2. **Example** ([contracts/cli.md](contracts/cli.md), [data-model.md](data-model.md)):
   `items.ts` (load and validate), `limits.ts` (pure checks), `shop.ts` (seller handlers), `buy.ts` (buyer
   flow), `card.ts` (seller or buyer card plus capability skills), `agent.ts` (commands).
3. **Verification**: unit tests in the example; a journey in `examples/e2e`; `scripts/assistant-check.sh`; CI.

## Reuse

| Existing | Use |
|---|---|
| `loadAgentHome`, `agentCredentials`, `runLifecycleCommand`, `fileKeyStore` | Identity and lifecycle, unchanged |
| `createBuyer`, `createSeller`, `serveAgent`, `openNonceStore` | Both roles, unchanged |
| `selectSeller` | With `skillId` |
| `buildSellerCard`, `buildBuyerCard` | Card base |
| `examples/seller-agent/shop.ts`, `messages.ts`; `buyer-agent/strategy.ts` | Patterns to follow, not imported |
| `examples/e2e` harness; `scripts/byoa-check.sh` | Test and check patterns |

## Project Structure

```text
packages/agent-sdk/src/{negotiation/contract,card,selection,identity}.ts   # changed
packages/agent-sdk/test/                                                  # new cases
examples/personal-assistant/                                              # new workspace
├── agent.ts  buy.ts  shop.ts  limits.ts  items.ts  card.ts  messages.ts
├── items.json  items.shop.json  items.purchaser.json  .env.example
├── README.md  package.json  tsconfig.json  eslint.config.js
└── test/
examples/e2e/test/assistant.test.ts                                       # new
scripts/assistant-check.sh                                                # new
.github/workflows/ci.yml  scripts/linux/run.sh  package-lock.json         # list the new workspace
docs/decisions/ARCHITECTURE_DECISIONS.md  docs/protocol/AEN_A2A_PROTOCOL.md
```

## Risks

| Risk | Mitigation |
|---|---|
| Old buyers cannot find commerce-only sellers | Intended; existing sellers keep the old identifier |
| Two processes on one data directory misbehave | T014 exercises it; only `serve` writes nonces |
| Product IDs must be agreed beforehand | Documented demo limit |
| State lost on restart, including "sold" | Documented demo limit |
| The assistant receives requests: SEC-2, T21 | Local only in this phase |
