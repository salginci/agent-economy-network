# Validation guide

The commands are in the
[Personal Assistant README](../../examples/personal-assistant/README.md#paying-for-an-order-simulated-chain).
Results are recorded in [acceptance](checklists/acceptance.md). Everything but the last row is `SIMULATED`.

| Scenario | Where | Expected |
|---|---|---|
| Happy path | `scripts/payment-check.sh`, `examples/e2e/test/payment.test.ts` | Both sides `SETTLED`, one transfer |
| Limits and allowlist | `paymentFailures.test.ts`, `policy.test.ts` | Refusals with nothing signed |
| Lost answer, killed buyer | `paymentFailures.test.ts`, `recovery.test.ts` | Same authorization, one transfer |
| Unpaid order, cancel race | `personal-assistant/test/payment.test.ts`, `recovery.test.ts` | Stock returned once, only when nothing can settle |
| Read-only testnet checks | `scripts/payment-preflight.sh` | All `ok`; signs nothing |
| Testnet payment | [testnet runbook](testnet-runbook.md), only after explicit approval | **Not run** |

Criteria: [spec](spec.md). Messages: [contract](contracts/payment-extension.md).
