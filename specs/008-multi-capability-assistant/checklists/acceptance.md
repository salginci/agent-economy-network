# Acceptance evidence: Feature 008

Run on 2026-12-27, macOS (arm64), Node 26.13.1, Docker 29.9.3. Local network only; sign-in, DNS, goods,
payment and delivery are simulated. Not run: GitHub CI (nothing pushed), the Linux check
(`scripts/linux/check.sh`), any hosted deployment.

Test files: `unit` = `examples/personal-assistant/test/`, `journey` = `examples/e2e/test/assistant.test.ts`,
`sdk` = `packages/agent-sdk/test/commerceSkill.test.ts`, `check` = `scripts/assistant-check.sh`.

| Requirement | Met | Evidence |
|---|---|---|
| FR-001 one ID, registration, key | Yes | journey: registration and key bytes unchanged by buying, selling and restart; second `register` refused |
| FR-002 role per transaction | Yes | journey: same agent is buyer in one order and seller in another, concurrently |
| FR-003 `buy` beside `serve` | Yes | journey: separate processes on one data directory |
| FR-004 four capabilities | Yes | journey (served card), unit `card` |
| FR-005 seller under `commerce-negotiation` | Yes | journey: purchaser finds the assistant |
| FR-006 select by identifier and tag | Yes | sdk, journey |
| FR-007 old identifier unchanged | Yes | sdk: default card byte-identical; existing suites and checks pass unchanged |
| FR-008 no self-selection | Yes | journey |
| FR-009 a capability permits nothing | Yes | Limits come only from the items file (unit `buy`, `shop`); no code reads a capability to allow an action |
| FR-010 local items file | Yes | unit `items`, journey |
| FR-011 one item sold once; cancel returns it | Yes | unit `shop`; journey: two purchasers |
| FR-012 only the verified caller | Yes | unit `shop`; signature verification is the SDK's, unchanged |
| FR-013 never above the maximum | Yes | unit `limits`, `buy` (hostile seller); journey; check |
| FR-014 never below the floor | Yes | unit `limits`, `shop`; journey |
| FR-015 limits in code, from owner settings | Yes | `limits.ts`, `buy.ts`, `shop.ts` |
| FR-016 missing or invalid limit refuses | Yes | unit `items`; journey |
| FR-017 refusal names item, price, limit | Yes | unit `buy`, `shop`; journey |
| FR-018 simulated labels | Yes | Output lines and README; unit `shop` |
| FR-019 one line per decision | Yes | unit `shop`; journey output. Lines go to standard output only |

| Success criterion | Result |
|---|---|
| SC-001 one sequence from a fresh copy | `check` passed from a fresh clone |
| SC-002 same Agent ID and key ID | Passed (journey, check) |
| SC-003 no commitment outside a limit | None in any test |
| SC-004 two purchasers, one order | Passed (journey) |
| SC-005 earlier tests still pass | Passed, no assertion changed |

## Results

| Suite or check | Result |
|---|---|
| `services/registry` | 581 passed |
| `services/agents` | 793 passed |
| `packages/agent-sdk` | 79 passed (75 before this feature) |
| `examples/seller-agent`, `buyer-agent` | 11 and 3 passed |
| `examples/personal-assistant` | 43 passed |
| `examples/e2e` | 23 passed (13 existing, 10 new) |
| Typecheck, lint, format (all workspaces), licence headers, OpenAPI lint | Passed |
| `assistant-check`, `quickstart-check`, `byoa-check`, `sdk-consumer-check`, `compose-check`, local demo | Passed |
| gitleaks 8.30.0 over the branch's commits | No leaks |

## Limits of this evidence

- The end-to-end file also holds a same-process dual-role test (T006), 3 of the 10 new tests.
- Restart was tested for identity and registration. Negotiations, orders and stock are lost by design.
- Concurrency was tested with a few processes on one machine, not under load.
