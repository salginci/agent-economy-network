# AP2 — Agent Payments Protocol

AEN will evaluate AP2 concepts for verifiable payment authorization and mandate exchange. This is relevant when an agent acts on behalf of a human or organization and needs to demonstrate that a purchase is within explicitly granted authority.

## Demo example

A Personal Agent has a spending policy with a maximum purchase amount and approved asset/network. Before purchase, the agent obtains or presents the required authorization evidence. The payment execution component transfers funds only after policy and authorization checks succeed.

AP2 is not a wallet, bank, fiat on-ramp, or blockchain settlement network. It does not itself move USDC. AEN must keep authorization evidence distinct from payment execution and the transaction receipt.

Validate the current AP2 specification and reference implementation before selecting a concrete flow. Label any simplified demo mandate that does not implement the full standard.
