# AEN Demonstration Roadmap

The immediate objective is a coherent, observable live demonstration. Production hardening and commercialization are tracked separately under [Future Work](docs/future-work/README.md).

## Phase 0 — Foundation

- [x] Create repository and project overview.
- [ ] Add architecture and sequence diagrams.
- [x] Record architecture decisions as they are made (D-001 through D-052 in [ARCHITECTURE_DECISIONS.md](docs/decisions/ARCHITECTURE_DECISIONS.md)).
- [x] Add SDD workflow guidance and Claude Code project instructions (on sdd/bootstrap).
- [x] Draft the first feature specification: Agent Registration & Discovery.
- [x] Initialize Spec Kit locally and generate Claude Code skills.
- [x] Clarify and approve specification 001 before creating the implementation plan.

## Phase 1 — Minimal agent network

- [x] Define canonical AEN Agent ID and metadata schema.
- [x] Define the technical registry / commerce profile boundary.
- [x] Specify the minimum A2A interaction contract.
- [ ] Define MCP tools for catalog, inventory, pricing, and orders.
- [x] Implement agent registration and discovery (Feature 001).
- [x] Build a minimal Personal Agent and Market Agent (Feature 002).
- [x] Run the agents as separate processes with their own endpoints (Feature 002, local loopback).
- [ ] Demonstrate separately hosted agent endpoints on independently operated infrastructure.

## Phase 2 — Economic interaction

- [ ] Select a wallet provider and wallet model behind an adapter.
- [ ] Define agent wallet funding and owner-control flow.
- [ ] Implement spending policies outside the LLM decision loop.
- [ ] Demonstrate human approval and policy boundaries.
- [ ] Execute a small USDC transfer on Base testnet.
- [ ] Execute a controlled small-value USDC transfer on Base mainnet.
- [ ] Correlate transaction hashes with AEN events.

## Phase 3 — Protocol composition

- [x] Demonstrate A2A discovery, tasks, and negotiation (Feature 002, A2A v1.0.1).
- [ ] Demonstrate MCP access to business tools.
- [ ] Evaluate an AP2 payment authorization flow.
- [ ] Demonstrate x402 for a paid HTTP/API request.
- [ ] Validate Google Agent Registry integration.
- [ ] Evaluate Google Agent Gateway for selected governed paths.

## Phase 4 — End-to-end scenarios

- [ ] Implement grocery commerce.
- [ ] Implement the Market Agent's 20% sales-revenue procurement allocation.
- [ ] Demonstrate Market Agent procurement from a Supplier Agent.
- [ ] Implement second-hand commerce.
- [x] Add a negotiation event timeline (Feature 002).
- [x] Place, query and cancel orders from agreed negotiations, with atomic stock changes and an owner order listing (Feature 003; orders are never paid).
- [x] Add order events and an order filter to the event timeline (Feature 003).
- [ ] Add transaction observability.
- [ ] Label simulated fulfillment clearly.
- [ ] Prepare a repeatable live demo walkthrough.

## Phase 5 — Open-source readiness

- [x] Add local development and configuration instructions.
- [x] Add automated tests for agent authorization, negotiation policies and local persistence transaction boundaries.
- [ ] Add tests for payment and settlement transaction boundaries (with the future wallet/payment implementation).
- [x] Add sample environment configuration with placeholders only.
- [ ] Add operator guide and architecture diagrams.
- [x] Document protocol and SDK versions used by the implementation.

## Explicitly outside the initial demo

Production compliance, full dispute/refund/escrow workflows, production reputation, high availability, and commercial marketplace operations. These remain visible in [Future Work](docs/future-work/README.md); they do not block starting the demonstration.
