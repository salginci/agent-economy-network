# Scenario: Autonomous Grocery Commerce

## Goal

Demonstrate a buyer agent and an independently operated seller agent completing a negotiated purchase, settling payment, and triggering an agent-to-agent procurement action.

## Participants

- **Personal Agent:** represents the buyer and applies owner-defined spending policies.
- **Market Agent:** operates as an independent seller, manages inventory and pricing, and controls procurement decisions.
- **Supplier Agent:** provides stock or supplier services.
- **Human owner:** funds and configures the Personal Agent and approves actions that cross its autonomy boundary.

## Intended flow

1. Personal Agent discovers Market Agent through the AEN discovery path.
2. It retrieves catalog and availability through the agreed tool interface.
3. Agents negotiate basket, price, and terms using A2A.
4. Market Agent may propose an add-on; Personal Agent decides whether it fits the buyer's needs and policy.
5. Personal Agent checks spending authority and obtains required authorization evidence.
6. Personal Agent transfers the agreed USDC amount to Market Agent on Base.
7. Transaction hash and receipt are associated with the commerce event.
8. Market Agent allocates 20% of sales revenue to procurement.
9. Market Agent checks stock and may request a supplier inventory API.
10. The supplier API may use x402 for a paid request.
11. Market Agent negotiates with Supplier Agent over A2A and uses tools to create a procurement order.
12. Market Agent pays Supplier Agent using a real USDC transfer in the selected live flow.
13. An event timeline shows negotiation, policy evaluation, authorization, transaction, and order events.

## Identity and security in the initial demo (planned, D-058)

The Personal Agent is hosted in Google Cloud and uses Google Agent Identity; the Market Agent is hosted outside
Google Cloud. Before each message the buyer checks the seller's live Agent Card, and every request carries an
`AEN-Signature`. The demo shows the verified Google identity, the AEN Agent ID it maps to, and the signature
result. A wrong subject, altered request or weakened card is refused and visibly recorded. Details:
[Google Agent Identity](../architecture/GOOGLE_AGENT_IDENTITY.md).

## Economic policy

For a 100 USDC sale, the initial demonstration policy allocates 20 USDC to procurement. The remaining 80 USDC has no finalized accounting allocation at this project stage.

## Live versus simulated

Intended live components include agent negotiation, policy evaluation, selected authorization integration, Base USDC transfers, and transaction verification. The x402 supplier API interaction is live only when connected to a real supported implementation.

Physical picking, packing, delivery, and off-chain proof of handover may be simulated. Every simulation must be labelled.

## Questions to validate

- Which Base USDC contract and wallet provider will be used?
- Which AP2 flow is supported by the chosen implementation?
- Which x402 facilitator/network combination will be used?
- How are retries and duplicate order requests correlated?
