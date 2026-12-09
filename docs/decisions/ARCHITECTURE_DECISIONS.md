# Architecture Decision Log

This file records initial decisions and current directions. More formal ADRs can be added as implementation choices accumulate.

## D-001 — AEN is a live demonstration and reference implementation
**Status:** Accepted

The initial goal is to demonstrate autonomous economic interactions live, not to launch a commercial product. Deferred production concerns are documented as future work.

## D-002 — Canonical AEN Agent ID
**Status:** Accepted direction

AEN owns a stable canonical agent identity. External registry identifiers and runtime endpoints map to it rather than replacing it.

## D-003 — Separate technical registry and commerce registry
**Status:** Accepted direction

Technical discovery metadata and business/commercial profile data are separate domains.

## D-004 — Cloud-agnostic agent runtime
**Status:** Accepted principle

AEN platform services may initially run on one cloud. Participating agent runtimes should remain independently deployable.

## D-005 — Protocol composition
**Status:** Accepted principle

A2A, MCP, AP2, and x402 have distinct roles and should be composed rather than treated as interchangeable.

## D-006 — Base and USDC for selected live settlement
**Status:** Accepted demonstration direction

The demo should include real USDC transfers on Base. Wallet provider, wallet type, signing model, and mainnet rollout controls remain implementation decisions.

## D-007 — Market Agent procurement allocation
**Status:** Accepted for demo scenario

The Market Agent initially allocates 20% of sales revenue to procurement. This is not a finalized accounting or treasury model.

## D-008 — Simulated fulfillment is labelled
**Status:** Accepted

Physical fulfillment can be simulated in the first demonstration. The UI and narrative must identify simulated actions.
