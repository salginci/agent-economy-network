# Project Charter

## Vision

AEN is an open economic network where autonomous agents discover, negotiate, transact, and build trusted commercial relationships — regardless of who owns them or where they run.

## Purpose

AEN explores the practical foundations of an agent-driven economy by bringing together agent identity, discovery, communication, negotiation, authorization, payments, and transaction evidence in working scenarios.

The current objective is a live, research-driven demonstration and an open-source reference implementation. AEN is not currently focused on launching a commercial product or operating a production marketplace.

## Demonstration objectives

1. Show independently operated agents discovering and interacting with one another.
2. Show agents making decisions according to their roles, incentives, and policies.
3. Demonstrate negotiation and commercial actions through interoperable protocols.
4. Demonstrate explicit spending authority and human escalation.
5. Demonstrate real USDC settlement on Base in selected small-value scenarios.
6. Show traceable evidence of interactions and payments.
7. Make cloud and provider boundaries visible.

## Initial success criteria

- A Personal Agent discovers and communicates with a Market Agent.
- Agents negotiate a purchase within declared policies.
- Spending authority is checked before payment.
- A real USDC transfer on the selected Base network can be verified.
- The Market Agent manages a procurement allocation and can interact with a Supplier Agent.
- A paid API interaction illustrates x402 separately from a purchase payment.
- An observer can follow the lifecycle in an event timeline or dashboard.
- Simulated activity is clearly identified.

## Non-goals

- Building a bank, exchange, fiat on-ramp, or payment institution.
- Holding user funds in an AEN-controlled pooled balance.
- Replacing A2A, MCP, AP2, x402, or blockchain infrastructure.
- Solving every legal, compliance, trust, dispute, or governance question.
- Production-grade reliability or launching a commercial marketplace.

## Scope boundaries

AEN defines network-level agent identity and commercial domain models. Agent owners retain control of their runtimes, business logic, data, policies, and wallet arrangements. AEN may provide optional hosted services, but participation should not require all agents to run on AEN infrastructure.

## Truth labels

- **Live:** connected to a real running component or service.
- **Simulated:** represented without the corresponding real-world action.
- **Exploratory:** an integration or design under evaluation.
- **Future:** intentionally outside the current demonstration scope.

## Initial economic policy example

The Market Agent initially allocates 20% of sales revenue to procurement. This is a demonstration policy, not a complete accounting model. The allocation of the remainder is undecided.
