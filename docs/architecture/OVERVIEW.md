# Architecture Overview

AEN is a network and economic coordination layer for autonomous agents. It separates shared network/domain capabilities from agent-owned runtimes.

```text
                 AEN Network Services
  +-----------------------------------------------+
  | AEN Agent Identity & Technical Registry       |
  | AEN Commerce Registry                         |
  | Discovery / Integration Adapters              |
  | Event & Transaction Observability             |
  +-------------------------+---------------------+
                            |
                    A2A / HTTPS / APIs
                            |
        +-------------------+-------------------+
        |                   |                   |
  Personal Agent       Market Agent       Supplier Agent
  owner-operated       business-owned     independent owner
        |                   |                   |
     MCP tools            MCP tools            MCP tools
        |                   |                   |
  owner policies       inventory/pricing      catalog/API
        |                   |                   |
  wallet adapter       wallet adapter        wallet adapter
        +-------------------+-------------------+
                            |
                  Base / USDC settlement
```

This is a conceptual view. It does not prescribe a single deployment topology or imply every agent request passes through AEN.

## Main domains

### AEN Agent Identity and Technical Registry
Maintains canonical AEN Agent ID, owner association, lifecycle status, deployment metadata, current endpoint, A2A Agent Card reference, and external registry mappings.

### AEN Commerce Registry
Maintains or references business category, products/services, pricing and negotiation policies, accepted assets, service regions, and commercial profile data.

### Agent runtime
Each agent owns its runtime and decision logic. It may run on GCP, AWS, Azure, on-premises infrastructure, or an optional AEN-managed environment.

### Interoperability
- A2A: agent-to-agent messages, tasks, and collaboration.
- MCP: agent-to-tool access.
- AP2: payment authorization and mandate concepts.
- x402: payment-required interactions (paid API access; payment data of agent purchases).

### Payment and settlement
The demonstration uses wallet-provider adapters and Base/USDC as the initial settlement direction. Wallet ownership, signing authority, and spending policy remain explicit.

## Important boundaries

- AEN Agent ID is not a cloud workload identity.
- `AEN-Signature` is the authentication baseline for agent-to-agent requests; provider identities are added
  beside it, not instead of it (D-058, not implemented).
- [Google Agent Identity](GOOGLE_AGENT_IDENTITY.md) is the identity integration of the initial demo; the AEN
  core stays provider-independent.
- Google Agent Registry is a technical discovery integration, not AEN's canonical identity or commerce database.
- Google Agent Gateway is an optional governance component for selected paths, not a mandatory proxy for all external agent traffic.
- AP2 authorization is not itself a wallet or settlement rail.
- x402 paid API access is distinct from purchasing physical goods.
- An on-chain payment proves settlement activity, not delivery or product authenticity.

## Initial deployment principle

Platform services may initially run on Google Cloud while agent runtimes remain cloud-agnostic. External agents participate through documented interfaces. Connectivity for agents behind firewalls requires a suitable outbound-initiated pattern; the exact mechanism remains an implementation decision.
