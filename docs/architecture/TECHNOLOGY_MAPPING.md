# Technology Mapping

This is an initial direction for the demo. Exact product selections, protocol revisions, and API versions will be validated during implementation.

| Capability | Candidate technology | Intended AEN responsibility |
|---|---|---|
| Canonical agent identity | AEN identity model | Persistent Agent ID and owner mapping |
| Technical discovery | Google Agent Registry + adapter | External discovery integration |
| Traffic governance | Google Agent Gateway (optional) | Governance for selected paths |
| Agent-to-agent interaction | A2A | Discovery handoff, tasks, negotiation |
| Agent-to-tool interaction | MCP | Catalog, inventory, pricing, order tools |
| Payment authorization | AP2 concepts | Verifiable purchase authority |
| Paid access and purchase payment data | x402 | Pay-per-request API interaction; agent-to-agent payment |
| Wallet infrastructure | Coinbase CDP or another provider (TBD) | Wallet adapter |
| Settlement network | Base | On-chain settlement |
| Settlement asset | USDC | Dollar-denominated demo asset |
| Agent integration | AEN SDK (planned) | Cloud-agnostic integration helpers |
| Event visibility | AEN event model/dashboard (planned) | Correlate agent actions and payments |

## Protocol role separation

- **A2A** connects agents to agents.
- **MCP** connects agents to tools and data sources.
- **AP2** addresses verifiable payment authorization and mandate semantics; it does not itself custody a wallet or settle a blockchain transfer.
- **x402** describes payment requests and payments, for paid API access and agent purchases; it is not a physical-goods fulfillment protocol.
- **Base + USDC** provide the on-chain settlement path selected for the live transaction demonstration.

A grocery purchase may use A2A to negotiate, an AP2-style flow to verify purchase authority, and a USDC transfer on Base to settle. Separately, the Market Agent may use x402 to pay for a supplier's protected inventory API. These are distinct economic interactions.

## Provider selection status

Coinbase CDP is a candidate, not a final decision. Wallet provider, wallet type, signing model, and recovery approach require technical evaluation. Keep provider-specific implementation behind an adapter where practical.
