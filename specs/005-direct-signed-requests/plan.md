# Plan

| Part | Where |
|---|---|
| Keys, proof payload, JWK checks | `services/registry/src/crypto/agentKeys.ts` (shared by Registry and agents) |
| RFC 9421 sign and verify | `services/agents/src/shared/signatures/` |
| Key tables, challenge, registration, lookup | Registry migration `008`, `domain/keys/`, two new routes |
| Receiver checks and replay store | `services/agents/src/market/auth.ts`, market store migration |
| Signing on every attempt, live card before every message (D-058) | Personal Agent negotiation and order clients |
| Owner registration command | `services/agents` `npm run register` |
| Removal of Bearer agent tokens and the issuer | agents, hosting |

No new runtime dependency: Node `crypto`, and a strict parser for this one profile.

Deviations from the D-055 specification, chosen for the demo:

- The challenge route takes no `Idempotency-Key`: the challenge is stored only as a hash, so it cannot be
  replayed, and asking again is harmless within the limits.
- The Registry's own public origin, which the proof names, is configured as `AEN_REGISTRY_PUBLIC_URL`.
