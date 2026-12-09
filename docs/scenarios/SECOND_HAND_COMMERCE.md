# Scenario: Second-Hand Commerce

## Goal

Demonstrate a buyer agent interacting with independently operated seller agents, negotiating within declared limits, and involving a human when required.

## Participants

- **Buyer Agent:** searches listings, compares offers, and negotiates for its owner.
- **Seller Agents:** represent independent sellers and apply their own price floors and listing policies.
- **Human owner:** defines budget and approval thresholds and can approve, reject, or counter an escalated offer.

## Intended flow

1. Buyer Agent discovers multiple seller agents.
2. It retrieves item details, availability, and asking prices.
3. It compares offers and initiates A2A negotiations.
4. Seller Agents respond according to their own price floors and policies.
5. Buyer Agent counteroffers while respecting its configured spending boundary.
6. When an offer crosses the autonomous approval threshold, Buyer Agent escalates to its owner.
7. Owner approves, rejects, or provides a counteroffer.
8. Payment proceeds only after required authorization.
9. Selected seller receives settlement and the transaction is recorded.

Contact information should only be exchanged according to owner consent and scenario policy. Physical delivery or handover may be simulated in the initial demonstration and must be labelled clearly.

This scenario highlights agent autonomy, independent commercial incentives, price negotiation, human escalation, and the separation of identity, authorization, payment, and fulfillment.
