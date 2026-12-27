# Implementation Plan: Agent-to-Agent Payments

**Spec**: [spec.md](spec.md) · **Tasks**: [tasks.md](tasks.md) · **Contract**:
[payment-extension](contracts/payment-extension.md) · **Date**: 2026-12-27 · **Status**: ready for review;
nothing implemented.

## Technical context

Node 26.13.1, TypeScript, `node:sqlite`, Vitest. One new dependency: `viem` (pin 2.58.15, confirm on Node 26).
No `@x402/*` package at run time ([research](research.md)). No Registry, database-schema or `services/agents`
change.

## Structure

```text
packages/payments/            new, private: constants, amounts, policy, store, authorization,
                              chain reader, facilitator client, buyer and seller flows, fake chain
packages/agent-sdk/src/payment/   new: aen.payment v1 contract and schema (no viem here)
examples/personal-assistant/  payment wiring, 1 to 5 USDC item files, `payments` command
```

## Integration points (read from the code at `3e3c19a`)

| Where | Today | Change |
|---|---|---|
| `agent-sdk/src/seller.ts` `sendMessage` | Routes order, else negotiation | Add a payment branch and optional `SellerHandlers.payment` |
| `agent-sdk/src/a2a/envelope.ts`, `messages.ts` | Order activation and data extraction | The same for payment |
| `agent-sdk/src/buyer.ts` `order()`, `exchange`, `bootstrap` | Needs an agreed `Session`; live card check knows orders | `payment(ref, request)` taking stored IDs, so it works after a restart; card check for payment |
| `agent-sdk/src/card.ts` | Seller card lists signed-request, negotiation, order | Optional payment extension, `required: false` |
| `seller.ts` `once` / `MessageStore` | Replays the stored answer for a repeated `messageId` | Retries use a new message (contract rule) |
| `personal-assistant/shop.ts` | In-memory negotiations, orders, stock | Order gate, cancel refusal with `rpcErrors.unsupported()`, unpaid release |
| `personal-assistant/buy.ts`, `agent.ts` | Buy ends after the order | Pay after `PLACED` when payment is configured and advertised |
| `agent-sdk/src/agentHome.ts` `dataDir` | Holds keys, nonces, registration | Also holds `payments.sqlite` and the wallet key, owner-only |
| `.github/workflows/ci.yml` | Lists each workspace | Add `packages/payments` and `payment-check.sh` |

## Design choices

- **Three ports only** (signer, facilitator, chain reader), one real implementation each.
- **No separate simulated code path.** A local fake server speaks the RPC subset and `/verify`, `/settle`; the
  real adapters point at it. A loopback endpoint means every record and message says `SIMULATED`.
- **Ceilings in code:** 5 USDC per payment, 10 per rolling 24 hours, sign nothing if the wallet holds more than
  20. The owner's policy may only lower the limits.
- **Payment store is the source of truth**, written before any signature or facilitator call. The seller's gate
  is one synchronous transaction.
- **Bounded log search:** first the 200 blocks (the public RPC's limit) from the block recorded when terms were
  issued; if the event is not there, halve the rest on `authorizationState` to the one block where the nonce was
  used and query only that. At most four log queries, however late.
- **Confirmation depth** is one constant: 25 L2 blocks (approved). Not L1 finality.
- **Payment requests answer at once.** Facilitator calls and chain reads run in the background; the buyer polls.
- **The seller needs no private key:** only a receiving address.
- **One unresolved purchase per seller and product** (FR-028): checked before ordering, after reading the chain,
  and again inside the reservation transaction, so concurrent purchases cannot both sign.
- **Token check** (FR-029): one function in the payments package, built into both flows so that no caller can
  leave it out. A simulated run is held to the fake chain's stand-in values by the same code; there is no switch
  to turn it off.

## Kinds of work

| Kind | Tasks | External access |
|---|---|---|
| Documentation-only validation | Done (research) | Public docs and read-only queries |
| Local implementation | T001 to T008 | npm install only |
| Simulated integration | T009 to T019 | None |
| Testnet integration | T020, T021 | Base Sepolia, facilitator; **approval required** |
| Cloud deployment | Not in this plan | Final milestone; separate approval |

## Sequencing and milestones

| Milestone | Tasks | What can be shown |
|---|---|---|
| **M1 first local demonstration** | T001 to T015 | Two processes: agree, order, pay, both verify against the fake chain. `SIMULATED` |
| M2 safe under failure | T016 to T019 | Expiry, cancel race, lost answers, unknown outcomes, existing buyers |
| Before testnet | T022, T023 | No second purchase while one is unresolved; token checked before signing or submitting |
| M3 testnet | T020, T021 | A real test-USDC transaction |

Limits, allowlist, testnet guard and one-authorization rule are inside M1; only failure handling follows it.

**Critical path:** T001 → T002 → T003 → T009 → T010 → T013 → T014 → T016 → T017 → T018 → T019 → T020 → T021.
T006 → T007 → T008 can run beside T003 to T011. M1 branches off after T014 (T015).

## Complexity

**Medium to large.** 23 tasks: 7 small, 12 medium, 4 large (T013, T014, T017, T018). The hard parts are
agreement between two stores under failure (T013, T017) and the release rule (T016); signing and HTTP
adapters are small.

## Constitution check

| Principle | Result |
|---|---|
| II | Clarified; analyzed 2026-12-27 ([findings](checklists/analysis.md)) |
| VI | x402 purchase use allowed by 1.2.0 (D-074) |
| VII, VIII | Limits in code before M1; offline tests; approval for wallets and testnet |
| IX | `SIMULATED` and testnet always distinct; paid is never delivered |
| XI | One package, three ports, no service |

## Risks

- The hosted facilitator may differ from its published code (checked first in T021; alternative in research).
- Public RPC limits can delay verification; delay must hold stock and limit, never release them.
- Abandoned orders make review finding L1 (20 orders per buyer) easier to reach; T016 lets canceled unpaid
  negotiations be dropped.
- With 1 to 5 USDC prices, the example seller's fixed 10 USD closing step agrees almost any counteroffer at or
  above its floor. Negotiation is shorter; limits and floor still hold.
- SEC-2 and T21 remain open.
