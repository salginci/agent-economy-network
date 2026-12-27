# Feature 007 — Developer preview hardening

**Status:** implemented. **Authority:** the owner's remediation mandate of 2026-12-25; decisions D-068 and D-069.
This feature adds no commerce behaviour, payment or new protocol.

## Requirements

| ID | Requirement | Verified by |
|---|---|---|
| HR-01 | Agents of one owner share one receiver budget | SDK `receiver` ("forty agents of one owner…") |
| HR-02 | A quiet caller within its guaranteed rate keeps access while 15 other owners flood | SDK `receiver` ("fifteen busy owners…") |
| HR-03 | A first contact succeeds under a flood from 2 and from 20 addresses; a /64 is one source | SDK `receiver` |
| HR-04 | Every accepted request still needs a fresh Registry lookup | SDK `receiver` ("the cache never decides") |
| HR-05 | Expired temporary records are removed in bounded batches; active and permanent ones stay | Registry `integration/worker/retention` |
| HR-06 | The Registry API and cleanup work with the application database role | Registry suite (`support/registryApp`), retention test |
| HR-07 | Mock sign-in on a non-loopback address refuses to start | Registry `unit/config/startupGuard` |
| HR-08 | Signing keys are required by default, with an explicit `optional` setting | Registry `unit/config/startupGuard`, `integration/signingKeys` |
| HR-09 | Forwarding headers are read only from configured proxies | SDK `receiver`, `agentHome`; Registry `unit/config/startupGuard`, `unit/api/clientAddress` |
| HR-10 | A packaged consumer installs from the two tarballs alone | `scripts/sdk-consumer-check.sh` |
| HR-11 | The hosted-style Compose stack builds, is healthy and keeps its data | `scripts/compose-check.sh` |
| HR-12 | An agent process in local development refuses a non-loopback listen address | Agents `unit/limitConfig` ("listen address") |
| HR-13 | Replaced domain challenges are removed after a week; current ones and attempt history stay | Registry `integration/worker/retention` |
| HR-14 | Container logs are rotated | `scripts/compose-check.sh` |

## Residual risks

Stated in D-068 and the [threat model](../../docs/security/THREAT_MODEL.md).
