# Threat and risk analysis: payment flow only

Extends, does not replace, the [threat model](../../docs/security/THREAT_MODEL.md). Written by the designer;
**not independently reviewed**.

**Assets:** the buyer's test funds and signing key, the spending limit, the truth of "paid".
**Bound on loss:** the wallet's balance. The owner alone funds it, with a small amount (at most 20 test
USDC, which has no intended real value).

**The limits are not a strong security boundary.** They are checks inside the Agent process, which also holds the
key. A compromised or faulty process can ignore them.

| # | Threat | Mitigation | Residual risk |
|---|---|---|---|
| P1 | Seller asks for more, or another asset, network or address | Amount from the buyer's order; fixed network and token; owner-listed address (FR-002, 003, 005, 018) | Owner lists a wrong address |
| P2 | Payment terms altered in transit. **Responses are not signed (T20)** | TLS outside loopback; the pinned address and own amount make altered terms fail | A compromised seller host is the seller |
| P3 | Buyer claims payment with someone else's or an old transaction | Seller reads the chain and requires the order nonce (FR-012) | Depends on the seller's RPC being honest |
| P4 | Facilitator lies or fails | Its answer is never evidence; reconcile from chain | It can delay or withhold submission |
| P5 | Replay of a signed payment | On-chain nonce; AEN-Signature replay protection; one record per order | — |
| P6 | Duplicate payment on retry | One authorization per order; chain checked first (FR-008, 009, 011) | Losing the buyer's store resets its limit total; changing the wallet too would defeat its own check, leaving the seller's one-record-per-order |
| P7 | Concurrent purchases pass the limit together | Reserve in one store transaction before signing | Two hosts sharing one wallet each have their own total |
| P8 | The agent process is compromised or buggy and ignores the policy | Policy and signer are one module with a narrow interface; no write path to the policy | **The process can use its own key.** Limits are not a boundary against that; the balance is. A separate signer or on-chain limit is future work |
| P9 | Model output or a counterpart message raises a limit | No such code path (FR-004) | Same as P8 |
| P10 | Key or authorization leaks | Owner-only files; redaction; secret scan; payload removed once final | Keys are unencrypted on disk (T14) |
| P11 | The same key is used on mainnet | Signature is bound to chain ID and contract; guard at start, sign, submit, verify; dedicated throwaway key | AEN cannot stop other software from using the key |
| P12 | Chain reorganization removes a "settled" transfer | Confirmation rule (D-076) | 25 L2 blocks is not L1 finality; accepted on testnet, not acceptable for mainnet |
| P13 | Unpaid orders hold all stock | Released after 15 minutes when nothing can settle (FR-017) | Repeated order-and-abandon still possible (compare PR #7 finding L1) |
| P14 | Callers make a seller spend its facilitator or RPC allowance | Only the order's buyer; one submission per authorization; receiver limits | SEC-2 and T21 stay open |
| P15 | Seller keeps the authorization and transfers after a cancellation | Only the agreed amount to the allowlisted address, and only until `validBefore`; the buyer verifies the chain | Possible. Cancelling an order does not revoke the authorization; AEN sends no on-chain revocation; no refunds here |
| P16 | Seller sets a false `placedAt` to get a long-lived authorization | Buyer bounds `validBefore` by its own clock (FR-010) | Clock skew of about a minute |
| P17 | Seller releases stock while a transfer can still happen | Release only from a confirmed block past `validBefore` with the nonce unused | Depends on the seller's RPC being honest and current |
| P18 | Someone sends tokens to the buyer to push it over the 20 USDC cap | Signing refuses; the owner moves funds | Denial of service on a demo wallet |
| P19 | The hosted facilitator is unavailable or behaves unlike its published code | Its answer is never proof; unknown outcomes hold stock and limit | The demo can stall; no published terms or rate limit |
