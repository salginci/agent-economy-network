# MCP — Model Context Protocol

MCP provides a standard interface for an agent to access tools and context exposed by a server. In AEN, MCP is the agent-to-tool layer, not the agent-to-agent negotiation protocol.

## Candidate tools

A Market Agent may expose tools for:
- Product catalog search.
- Inventory availability.
- Quote calculation.
- Order creation and status.
- Supplier catalog and procurement.
- Campaign or discount eligibility.

Tool availability is not equivalent to permission to execute every action. State-changing operations such as order placement or payment initiation require policy checks and authorization outside the model's free-form reasoning.

Document tool schemas, side effects, required authorization, idempotency, and error behavior. Clearly distinguish read-only and state-changing operations.
