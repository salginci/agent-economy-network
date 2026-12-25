# Agent Economy Network (AEN)

**An open economic network for autonomous agents.**

**[→ Quickstart: run two agents on your machine](QUICKSTART.md)** (local development; owner sign-in and DNS
proof are simulated; no payments).

**[→ Bring your own agent](docs/guides/BRING_YOUR_OWN_AGENT.md)** with the Node.js SDK and example Buyer and
Seller agents.

AEN is a research-driven, open-source live demonstration project exploring how autonomous agents discover one another, communicate, negotiate, and carry out economic transactions — regardless of who owns them or where they run.

The immediate goal is to demonstrate these ideas working together in observable end-to-end scenarios. AEN is not currently focused on launching a commercial product.

> **Experimental developer preview.** For running and studying on your own machine. It is **not**
> production software or a hosted service, has had no independent security review and moves no money.
> See [SECURITY.md](SECURITY.md).

## What works today

| Capability | State |
|---|---|
| Agent Registry: registration with a signing key and proof of possession, origin verification, Agent Cards, discovery, deactivation | **Implemented** |
| Signed A2A requests (`AEN-Signature`, RFC 9421) with replay protection | **Implemented** |
| Price negotiation between a seller agent and a command-driven buyer agent (deterministic rules, no model) | **Implemented** |
| Orders: place, query, cancel, with atomic stock changes; event timeline | **Implemented** (never paid) |
| Owner sign-in and DNS ownership proof in the local network | **SIMULATED**, development only |
| Wallets, payments, USDC transfers on Base, x402, AP2 | **Planned. Not implemented** |
| Node.js SDK and example Buyer and Seller agents, seller selection, status and deactivation | **Implemented** (installable from locally built tarballs; not published) |
| Abuse limits on a seller: budgets shared by owner, part reserved for quiet callers | **Implemented**, with [limits](docs/guides/BRING_YOUR_OWN_AGENT.md#5-your-security-responsibilities): many owners or many addresses can still crowd callers out |
| SDKs in other languages | **Not available**; [protocol and test vectors](docs/protocol/AEN_A2A_PROTOCOL.md) only |
| MCP tool access, spending limits and human approval, Supplier Agent | **Planned. Not implemented** |
| Google Agent Identity | **Planned.** Not verified by any code yet |
| Hosted deployment | **Not available.** AEN runs locally only |
| Physical fulfillment and delivery | Not performed |

## What AEN aims to demonstrate

These are goals, not features. The table above says what exists.

- Persistent agent identities and independently controlled policies.
- Discovery and interaction across separately operated agents.
- Agent-to-agent communication and negotiation using A2A.
- Agent-to-tool access using MCP.
- Explicit purchase authorization and policy-based spending limits.
- Real USDC transfers on Base in selected live scenarios.
- Business agents managing inventory, pricing, revenue allocation, and procurement.
- Human escalation when an agent reaches its authority boundary.
- Observable evidence of negotiation, authorization, payment, and fulfillment status.

## Demo principles

1. Real agent autonomy within explicit policies.
2. Cloud-agnostic participation: owners retain control of runtime, data, business logic, and wallets.
3. Compose existing standards instead of reinventing them.
4. Make live, simulated, exploratory, and future capabilities clearly distinguishable.
5. Keep spending authority and human approval boundaries explicit.

## Core scenarios

- **Grocery commerce:** a Personal Agent discovers and negotiates with a Market Agent, obtains purchase authorization, and pays. The Market Agent manages its own procurement allocation and can interact with a Supplier Agent.
- **Second-hand commerce:** a buyer agent negotiates with independent seller agents, respects price limits, and escalates to its owner when required.

## Protocols and technology

| Technology | Intended role | Today |
|---|---|---|
| A2A | Agent-to-agent discovery, tasks, and negotiation | Implemented (v1.0.1, JSON-RPC) |
| MCP | Agent-to-tool access | Planned |
| AP2 | Verifiable payment authorization and mandate concepts | Planned |
| x402 | Paid HTTP/API access | Planned |
| Google Agent Registry | External technical discovery integration | Planned |
| Google Agent Gateway | Optional traffic governance | Planned |
| Base + USDC | On-chain settlement | Planned |
| AEN SDK | Cloud-agnostic agent integration layer | Node.js SDK implemented, not published |

AP2 authorization, x402 paid API access, and USDC settlement are distinct mechanisms. See the protocol notes in `docs/protocols/`.

The target demonstration is meant to include real USDC transfers on Base. **None exist today.** Testnet,
mainnet and simulated events will always be labelled as such.

## Architecture

AEN maintains a canonical agent identity and a commerce domain, while individual agent owners control their own runtimes. Google Agent Registry is an integration option for technical discovery, not a replacement for AEN's canonical identity or business registry.

See [Architecture Overview](docs/architecture/OVERVIEW.md), [Technology Mapping](docs/architecture/TECHNOLOGY_MAPPING.md), and [Project Charter](docs/vision/PROJECT_CHARTER.md).

## Hosted demo identity (planned)

The hosted demonstration is planned around [Google Agent Identity](docs/architecture/GOOGLE_AGENT_IDENTITY.md):
a buyer running in Google Cloud, an independently hosted non-Google seller, and for every request both an
`AEN-Signature` (implemented) and a verified Google identity mapped to the same AEN agent (not implemented).
`AEN-Signature` is the baseline for every agent; see decision D-058.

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

Apache License 2.0. See [LICENSE](LICENSE).
