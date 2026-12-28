# Acceptance evidence: Agent-to-Agent Payments

Recorded 2026-12-27 on macOS, Node 26.13.1, on the uncommitted `feature/009-agent-payments` tree. Everything
is `SIMULATED` (a loopback fake chain and facilitator) unless stated. The spec's criteria describe the testnet
demonstration, so their boxes in the spec stay unchecked until T021.

| Criterion | Simulated evidence | Testnet |
|---|---|---|
| AC-01 discover, negotiate, order, pay with test USDC | Same journey: `e2e/payment.test.ts` | **Not run** |
| AC-02 both sides verify for themselves | `e2e/payment.test.ts`, `flows.test.ts` | **Not run** |
| AC-03 limits and allowlist | `e2e/paymentFailures.test.ts`, `policy.test.ts` | **Not run** |
| AC-04 lost answer, one transfer | `e2e/paymentFailures.test.ts`, `recovery.test.ts` | **Not run** |
| AC-05 mainnet refused | `paymentFailures.test.ts`, `flows.test.ts`, assistant preflight tests | Preflight only |
| AC-06 no key or signature in output | `e2e/paymentFailures.test.ts`; gitleaks: no leaks | **Not run** |
| AC-07 audit trails join | `e2e/payment.test.ts`, assistant `payment.test.ts` | **Not run** |
| AC-08 cancel, release, hold | `recovery.test.ts`, `flows.test.ts`, assistant `payment.test.ts` | Offline by definition |
| AC-09 old examples and `order-v1` unchanged | seller 11, buyer 3 tests; `paymentFailures.test.ts` hash | Not applicable |
| AC-10 offline tests | `scripts/payment-check.sh`, passed 5 times in a row | Not applicable |

## Known limitations

This is a local, simulated-chain milestone. It is **not** ready for production.

- Whether a hosted facilitator accepts AEN's nonce and authorization lifetime is **unverified**.
- The signing key is stored unencrypted.
- Spending limits are enforced in the same process that holds the signing key.
- Orders are kept in memory while payment records persist: after a seller restart the order is gone.
- A seller can execute a previously signed authorization after cancelling the order locally, until it expires,
  unless the buyer first revokes it on-chain. AEN does not send that revocation.

## Other evidence

- README payment commands: run as written, in a copy of the working tree after `npm ci` (not a git clone,
  because nothing is committed). Result `payment: paid 2.60 USDC on the SIMULATED chain`.
- One **read-only** testnet preflight (`https://sepolia.base.org`, `https://x402.org/facilitator`): chain 84532,
  token `USDC` version `2` with 6 decimals, facilitator lists x402 v2 `exact` on `eip155:84532`. No wallet,
  signature or transaction. The facilitator's handling of AEN's nonce and lifetime is **unproven**.

## Choices made during implementation

- A simulated run signs with a throwaway key only, and keeps its records apart from testnet records.
- A buyer with less balance than the price is refused (stricter than the spec).
- A facilitator `settle` failure is treated as an unknown outcome; only a refusal by `verify` counts as
  "not submitted".
