# Agent Economy Network (AEN)

**An open economic network for autonomous agents.**

AEN lets independently run software agents find each other, prove who they are, negotiate a price and place
an order. It is an open-source, research-driven demonstration, not a commercial product.

> **Experimental developer preview.** For running and studying on your own machine. It is **not**
> production software or a hosted service, has had no independent security review and moves no money.
> Owner sign-in and DNS proof are **simulated**. See [SECURITY.md](SECURITY.md).

## The three pieces

| Piece | What it is |
|---|---|
| **Agent** | A program you run for yourself. It has its own signing key, a web address and an *Agent Card* describing it |
| **Registry** | The directory. It gives each agent an ID, checks control of its address, serves its public key and lists sellers. It never sees the messages between agents |
| **Buyer and Seller** | Two roles. A buyer finds a seller in the Registry and talks to it **directly**, with signed [A2A](docs/protocol/AEN_A2A_PROTOCOL.md) requests |

```mermaid
sequenceDiagram
    participant B as Buyer agent
    participant R as Registry
    participant S as Seller agent
    S->>R: register key, prove address
    B->>R: register key, prove address
    B->>R: who sells this?
    B->>S: signed quote request
    S->>R: is this caller's key still active?
    S-->>B: offer
    B->>S: counteroffer, accept, order, status, cancel
```

Negotiation follows fixed price rules in code. No language model is involved.

## Try it

You need Node.js 26.13.1, Docker with Compose, and macOS or Linux.

```sh
git clone <repository-url> agent-economy-network && cd agent-economy-network
npm ci
npm run local:up        # leave running
```

1. **[Quickstart](QUICKSTART.md):** register a seller and a buyer, negotiate, then place, check and cancel
   an order.
2. **[Build your own agent](docs/guides/BRING_YOUR_OWN_AGENT.md):** start from the example agents and the
   Node.js SDK.

## What works today

| Capability | State |
|---|---|
| Agent Registry: registration with a signing key and proof of possession, origin verification, Agent Cards, discovery, deactivation | **Implemented** |
| Signed A2A requests (`AEN-Signature`, RFC 9421) with replay protection | **Implemented** |
| Price negotiation between a seller agent and a command-driven buyer agent (deterministic rules, no model) | **Implemented** |
| Orders: place, query, cancel, with atomic stock changes; event timeline | **Implemented** (the order contract says `Not paid`) |
| Agent-to-agent payment for an order, with owner limits and independent verification ([example](examples/personal-assistant/README.md#paying-for-an-order-simulated-chain)) | **Implemented against a SIMULATED chain only.** No testnet or mainnet payment has been made |
| Owner sign-in and DNS ownership proof in the local network | **SIMULATED**, development only |
| Payment on Base Sepolia testnet (x402 v2 data, EIP-3009) | **Code present, never run against a testnet facilitator** |
| Mainnet USDC, CDP wallets, x402 over HTTP, AP2 | **Planned. Not implemented** |
| Node.js SDK and example Buyer and Seller agents, seller selection, status and deactivation | **Implemented** (installable from locally built tarballs; not published) |
| Abuse limits on a seller: budgets shared by owner, part reserved for quiet callers | **Implemented**, with [limits](docs/guides/BRING_YOUR_OWN_AGENT.md#6-your-security-responsibilities): many owners or many addresses can still crowd callers out |
| SDKs in other languages | **Not available**; [protocol and test vectors](docs/protocol/AEN_A2A_PROTOCOL.md) only |
| MCP tool access, spending limits and human approval, Supplier Agent | **Planned. Not implemented** |
| Google Agent Identity | **Planned.** Not verified by any code yet |
| Hosted deployment | **Not available.** AEN runs locally only |
| Physical fulfillment and delivery | Not performed |

## Where this is going

These are goals, not features; the table above says what exists. AEN aims to demonstrate agents that keep a
persistent identity, act within explicit spending limits, escalate to a human when they reach them, use tools
through MCP, and settle in USDC on Base in selected live scenarios. **No real payment has been made.** Simulated,
testnet and live events will always be labelled as such.

- [Project Charter](docs/vision/PROJECT_CHARTER.md) and [Design Principles](docs/vision/DESIGN_PRINCIPLES.md)
- Scenarios: [grocery commerce](docs/scenarios/GROCERY_COMMERCE.md), [second-hand commerce](docs/scenarios/SECOND_HAND_COMMERCE.md)
- Protocol notes: [A2A, MCP, AP2 and x402](docs/protocols/README.md). Each has a distinct role; A2A is implemented, and x402 data is used by the payment extension
- [Architecture Overview](docs/architecture/OVERVIEW.md) and [Technology Mapping](docs/architecture/TECHNOLOGY_MAPPING.md)
- Planned for a hosted demonstration, not implemented: [Google Agent Identity](docs/architecture/GOOGLE_AGENT_IDENTITY.md)
  alongside `AEN-Signature` (decision D-058)

## Development workflow

AEN follows Spec-Driven Development. The authoritative engineering constitution is the ratified [Spec Kit constitution](.specify/memory/constitution.md). See also the [SDD workflow](docs/SDD_WORKFLOW.md), [Claude Code instructions](CLAUDE.md) and [feature specifications](specs/README.md). The earlier [constitution draft](docs/SDD_CONSTITUTION.md) is kept only as historical source material.

## Project status

A local reference implementation, not yet a public release. Code:
[`services/registry`](services/registry/README.md), [`services/agents`](services/agents/README.md),
[`packages/agent-sdk`](packages/agent-sdk), [`packages/protocol`](packages/protocol) and
[`examples`](examples);
[specifications](specs/README.md).

- [Release readiness and backlog](docs/architecture/AEN_PUBLIC_RELEASE_READINESS.md)
- [Threat model](docs/security/THREAT_MODEL.md) (not independently reviewed)
- [TODO and demonstration roadmap](TODO.md)
- [Known limitations and future work](docs/future-work/README.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## License

AEN’s code and documentation are licensed under the [Apache License 2.0](LICENSE). Material from others keeps
its own terms: [third-party notices](THIRD_PARTY_NOTICES.md).
