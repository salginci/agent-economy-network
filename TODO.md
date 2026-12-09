# AEN Demonstration Roadmap

The immediate objective is a coherent, observable live demonstration. Production hardening and commercialization are tracked separately under [Future Work](docs/future-work/README.md).

## Phase 0 — Foundation

- [x] Create repository and project overview.
- [ ] Add architecture and sequence diagrams.
- [ ] Record implementation decisions as they are made.
- [x] Add SDD workflow guidance and Claude Code project instructions (on sdd/bootstrap).
- [x] Draft the first feature specification: Agent Registration & Discovery.
- [ ] Initialize Spec Kit locally and generate Claude Code skills.
- [ ] Clarify and approve specification 001 before creating the implementation plan.

## Phase 1 — Minimal agent network

- [ ] Define canonical AEN Agent ID and metadata schema.
- [ ] Define the technical registry / commerce profile boundary.
- [ ] Specify the minimum A2A interaction contract.
- [ ] Define MCP tools for catalog, inventory, pricing, and orders.
- [ ] Build a minimal Personal Agent and Market Agent.
- [ ] Demonstrate separately hosted agent endpoints.

## Phase 2 — Economic interaction

- [ ] Select a wallet provider and wallet model behind an adapter.
- [ ] Define agent wallet funding and owner-control flow.
- [ ] Implement spending policies outside the LLM decision loop.
- [ ] Demonstrate human approval and policy boundaries.
- [ ] Execute a small USDC transfer on Base testnet.
- [ ] Execute a controlled small-value USDC transfer on Base mainnet.
- [ ] Correlate transaction hashes with AEN events.

## Phase 3 — Protocol composition

- [ ] Demonstrate A2A discovery, tasks, and negotiation.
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
- [ ] Add an event timeline and transaction observability.
- [ ] Label simulated fulfillment clearly.
- [ ] Prepare a repeatable live demo walkthrough.

## Phase 5 — Open-source readiness

- [ ] Add local development and configuration instructions.
- [ ] Add tests for policy and transaction boundaries.
- [ ] Add sample environment configuration with placeholders only.
- [ ] Add operator guide and architecture diagrams.
- [ ] Document protocol and SDK versions used by the implementation.

## Explicitly outside the initial demo

Production compliance, full dispute/refund/escrow workflows, production reputation, high availability, and commercial marketplace operations. These remain visible in [Future Work](docs/future-work/README.md); they do not block starting the demonstration.
