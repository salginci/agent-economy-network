# Analyze: Feature 009 (2026-12-27)

Run by the author of the artifacts, so it is a consistency check, **not an independent review**.
CRITICAL: none (no constitution conflict, no requirement without a task).

| ID | Severity | Finding | Correction |
|---|---|---|---|
| A1 | HIGH | The seller took the order gate before checking the submission, so a bad one could block the order and the real payment | Check everything first, then gate and record together |
| A2 | HIGH | "Only the listed transitions" listed none; no task stored the gate | Transition table; gate in T004 |
| A3 | HIGH | Settlement ran inside the request, which times out in seconds | Answer `PENDING`, settle in the background, buyer polls |
| A4 | HIGH | "A resubmission returns the state" contradicted "a reverted one may be sent again"; unknown outcomes undefined | Facilitator called again only from `FAILED` |
| A5 | HIGH | A crash between reserving and storing the signature could lead to a second signature | Never sign again; store before sending |
| A6 | HIGH | Cancel refusal arrived in T016, after the first demo (T015) | Moved into T014 |
| A7 | HIGH | A restarted seller could accept payment for an order it had forgotten | Refused |
| A8 | MEDIUM | A facilitator refusal was `REFUSED` (nothing accepted) although the authorization was held | Now `FAILED` |
| A9 | MEDIUM | What proves a failure, a canceled nonce, or a used nonce without a found transfer was unstated | Stated |
| A10 | MEDIUM | Signed data could have taken the token name and version from the seller | Constants only |
| A11 | MEDIUM | T016 and T017 were parallel but edit the same files | T017 depends on T016 |
| A12 | MEDIUM | No polling bound, busy retry, distinct demo tags, `--cancel` behaviour or schema packaging check | Added to tasks |
| A13 | LOW | Stale wording about open depth and Phase 0 | Updated |

## Coverage

All 25 requirements and 10 acceptance criteria are linked to at least one of the 21 tasks. FR-001 and FR-004
rest partly on owner procedure; FR-020 ("never delivered") is checked by T014 and T018 output tests.

## Remaining risks

- The hosted facilitator is unproven with our nonce and 15-minute lifetime (T021).
- Limits do not hold against a compromised agent process; losing the payment store resets the 24-hour total.
- A seller holding an authorization can submit it after reporting a cancellation (threat P15).
- An unallowlisted or over-limit purchase is refused only at payment, after the order holds stock for 15 minutes.
- 25 L2 blocks is not L1 finality. SEC-2 and T21 remain open.
