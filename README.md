# Agent Economy Network (AEN)

**An open economic network for autonomous agents.**

AEN is a research-driven, open-source live demonstration project exploring how autonomous agents discover one another, communicate, negotiate, and carry out economic transactions — regardless of who owns them or where they run.

The immediate goal is to demonstrate these ideas working together in observable end-to-end scenarios. AEN is not currently focused on launching a commercial product.

## What AEN demonstrates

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

| Technology | Intended role |
|---|---|
| A2A | Agent-to-agent discovery, tasks, and negotiation |
| MCP | Agent-to-tool access |
| AP2 | Verifiable payment authorization and mandate concepts |
| x402 | Paid HTTP/API access |
| Google Agent Registry | External technical discovery integration |
| Google Agent Gateway | Optional traffic governance |
| Base + USDC | On-chain settlement |
| AEN SDK | Cloud-agnostic agent integration layer (planned) |

AP2 authorization, x402 paid API access, and USDC settlement are distinct mechanisms. See the protocol notes in `docs/protocols/`.

## What is live and what is simulated?

The target demonstration includes real agent interactions and real USDC transfers on Base. Physical fulfillment and delivery may be simulated and will be labelled as such. Testnet, mainnet, and simulated events must always be distinguished.

## Architecture

AEN maintains a canonical agent identity and a commerce domain, while individual agent owners control their own runtimes. Google Agent Registry is an integration option for technical discovery, not a replacement for AEN's canonical identity or business registry.

See [Architecture Overview](docs/architecture/OVERVIEW.md), [Technology Mapping](docs/architecture/TECHNOLOGY_MAPPING.md), and [Project Charter](docs/vision/PROJECT_CHARTER.md).

## Initial demo identity and security (planned, not implemented)

The first demonstration is centred on [Google Agent Identity](docs/architecture/GOOGLE_AGENT_IDENTITY.md):

1. A buyer's Personal Agent runs in Google Cloud with its own Google Agent Identity, mapped to its AEN Agent ID.
2. It finds an independently hosted, non-Google Market Agent in the AEN Registry and checks that agent's live
   Agent Card.
3. It signs every request with `AEN-Signature` (RFC 9421). The seller verifies the signature and the Google
   identity, and that both belong to the same AEN agent.
4. The two negotiate, order, check and cancel.

`AEN-Signature` is the baseline for every AEN agent; other providers can be added through their own trust
profiles. See decision D-058.

## Development workflow

AEN follows Spec-Driven Development. The authoritative engineering constitution is the ratified [Spec Kit constitution](.specify/memory/constitution.md). See also the [SDD workflow](docs/SDD_WORKFLOW.md), [Claude Code instructions](CLAUDE.md) and [feature specifications](specs/README.md). The earlier [constitution draft](docs/SDD_CONSTITUTION.md) is kept only as historical source material.

## Project status

The repository contains the project definition and architecture, plus three implemented features. All run locally and are covered by automated tests:

- **Feature 001, Agent Registration & Discovery** ([`services/registry`](services/registry/README.md)): the AEN Agent Registry, which handles registration, endpoint ownership verification and discovery.
- **Feature 002, A2A Agent Interaction & Negotiation** ([`services/agents`](services/agents/README.md)): a minimal Personal Agent, a Market Agent and a local token issuer, running as separate processes. They discover each other through the Registry, negotiate over A2A, and record a negotiation event timeline. Physical delivery and fulfillment are `SIMULATED` and are not performed.
- **Feature 003, Order Management** ([`services/agents`](services/agents/README.md); implemented on the `feature/003-order-management` branch): the buyer's owner turns an agreed negotiation into one order (`order place`), queries and reconciles it (`order status`) and may cancel it (`order cancel`). The Market Agent keeps the authoritative order record, and changes its stock atomically: exactly once on placement, and exactly once on cancellation. The seller's owner lists orders (`orders list`), and the timeline shows the order lifecycle. Orders are `LIVE` but **never paid**: payment, settlement, shipping and fulfillment are not part of it, and physical fulfillment remains `SIMULATED`.

Wallets, payments and purchase authorization, AP2, x402, MCP, Base/USDC settlement, independently hosted agents, Supplier Agent procurement and physical fulfillment are not implemented yet. SDKs, infrastructure and dashboard components will also be added incrementally. See the [feature specifications](specs/README.md).

- [TODO and demonstration roadmap](TODO.md)
- [Known limitations and future work](docs/future-work/README.md)
- [Contributing](CONTRIBUTING.md)

## License

Apache License 2.0. See [LICENSE](LICENSE).
