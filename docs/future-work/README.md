# Known Limitations and Future Work

These topics are intentionally outside the initial live-demonstration scope. Recording them keeps current boundaries visible and provides a path for future hardening. They are not blockers for starting the demo.

## Security and trust
- Agent authentication and capability-based authorization.
- Owner proof, endpoint ownership, and key lifecycle.
- Prompt injection, tool poisoning, malicious agent behavior, and data exfiltration.
- Replay protection, transaction idempotency, and safe retries.
- Spending policy enforcement independent of LLM output.
- Emergency stop, revocation, and compromised-agent handling.

## Payments and commerce
- Refunds, cancellations, escrow, chargebacks, and dispute resolution.
- Payment failure recovery and reconciliation.
- Taxes, fees, liabilities, and full accounting treatment.
- Fiat on/off ramps and regulated partner responsibilities.
- Separation of agent balances, operating funds, and procurement budgets.

## Legal and compliance
- KYC/KYB, AML, sanctions screening, and jurisdictional obligations.
- GDPR/KVKK and consumer protection requirements.
- Contract formation and liability among owners, agents, platforms, and providers.
- Regulatory assessment before production commercial operation.

## Trust and reputation
- Reputation cold start and portable evidence.
- Fake reviews, Sybil resistance, collusion, and manipulation.
- Dispute-aware reputation updates and evidence quality.

## Agent lifecycle
- Endpoint rotation and runtime migration.
- Owner transfer, key rotation, recovery, suspension, and shutdown.
- Handling open orders, pending payments, and active negotiations during lifecycle changes.
- Agent software updates and compatibility.

## Network governance
- Registry governance and admission policies.
- Abuse reporting, moderation, suspension, and appeal.
- Shared standards governance and self-hosted participation.
- Resilience if a centralized AEN service becomes unavailable.

## Interoperability
- Protocol versioning and conformance testing across A2A, MCP, AP2, and x402.
- External registry synchronization.
- Cross-cloud connectivity and private network participants.
- Capability schemas and backward compatibility.

## Reliability and operations
- Production scalability, availability, disaster recovery, and incident response.
- Monitoring, audit retention, and operational controls.
- Load and economic failure-mode testing.

## Commercial model
- Marketplace liquidity and cold-start strategy.
- Potential managed services or enterprise features.
- Operating costs, pricing, and support model.

Commercialization is a possible future direction, not an objective of the initial demonstration.
