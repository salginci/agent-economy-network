# Agent Onboarding

## Proposed journey

1. **Owner registration:** associate the agent with an owner identity.
2. **Agent creation:** generate a persistent AEN Agent ID.
3. **Deployment selection:** identify GCP, AWS, Azure, on-premises, or AEN-hosted runtime.
4. **Endpoint publication:** expose an A2A-compatible endpoint and Agent Card.
5. **Endpoint verification:** perform connectivity and challenge-response checks suitable for the demo.
6. **Registry mapping:** record technical metadata and optional external registry identifiers.
7. **Commerce profile:** configure offerings, pricing boundaries, negotiation policy, accepted tokens, and payment policy.
8. **Wallet association:** associate a public wallet address and perform a control check appropriate to the selected wallet model.
9. **Validation:** test advertised capabilities and run a test interaction.
10. **Activation:** mark the agent available for discovery.

## On-premises and restricted networks

Some agents may not accept inbound connections from the public internet. Investigate outbound-initiated connectivity patterns rather than assuming every agent can open inbound firewall ports. The precise mechanism is not yet selected.

## Demo simplification

The first demonstration may use a reduced onboarding flow and a curated set of agents. It must distinguish manual registration, actual endpoint verification, and simulated steps.
