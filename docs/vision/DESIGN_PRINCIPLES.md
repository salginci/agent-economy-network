# Design Principles

## 1. Autonomy within explicit authority
Agents make meaningful decisions according to role-specific incentives and policies. An LLM response alone is never authorization to spend, transfer funds, or exceed an owner's limits.

## 2. Owner-controlled deployment
Agent owners control runtime, business logic, private data, and wallet arrangements. AEN services are network capabilities, not a requirement to run every agent in one cloud.

## 3. Stable identity, movable infrastructure
An agent's canonical AEN identity should survive endpoint rotation, runtime migration, or cloud-provider changes. Endpoints and provider identifiers are mappings, not the identity itself.

## 4. Compose existing protocols
Use A2A for agent-to-agent interaction, MCP for agent-to-tool interaction, AP2 for verifiable payment authorization concepts, and x402 for payment requests: paid HTTP access and agent-to-agent purchases.

## 5. Clear economic boundaries
Distinguish purchase authorization, payment execution, paid API access, and off-chain fulfillment. They have different semantics and guarantees.

## 6. Observable actions
Important events should be inspectable: discovery, negotiation, policy evaluation, approval, payment, transaction result, and fulfillment status.

## 7. Honest demonstration
Never present simulated delivery, mocked providers, testnet transfers, or exploratory integrations as live mainnet operations.

## 8. Provider abstraction
Wallet, registry, cloud, and infrastructure providers should be replaceable behind clear interfaces where practical.

## 9. Explicit future work
Document deferred production concerns so demo shortcuts are not mistaken for production design decisions.
