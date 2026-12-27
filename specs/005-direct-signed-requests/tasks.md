# Tasks

- [x] T1 Key and proof primitives; signature module; specification vectors and negative vectors (AC-04 to 07, 21)
- [x] T2 Registry: migration, challenge, registration with proof, lookup, rate limits (AC-01 to 03, 37 to 40)
- [x] T3 Registry: deactivation revokes; origin change refused for keyed agents
- [x] T4 Receiver: ordered checks, replay store, 401/503, revocation window (AC-08, 09, 16, 17, 19)
- [x] T5 Sender: sign each attempt; unconfirmed handling; live card before every message (AC-18, 20)
- [x] T6 Agent Cards, configuration, registration command; remove Bearer and issuer
- [x] T7 Local end-to-end journey; independent A2A SDK check (AC-23); full regression (AC-24, 25)

## Evidence (2026-12-24)

| Task | Evidence |
|---|---|
| T1–T3 | `services/agents/test/unit/httpSignature.test.ts`, `rfc9421Example.test.ts`; `services/registry/test/integration/signingKeys.test.ts` |
| T4–T6 | `services/agents/test/security/marketAuth.test.ts`; `test/integration/orderCardCheck.test.ts`; contract tests |
| T7 | `npm run demo:local -w services/agents`; `services/agents/test/interop/sdkCheck.ts` (8/8, `a2a-sdk` 1.4.1, `http-message-signatures` 3.1.0) |

Partly covered: AC-23 was run against send, get and cancel of a negotiation, not the order extension or the
SDK as receiver. Not run: AC-22 (TLS-terminating proxy). Deferred with their features: rotation, recovery,
signed origin changes, restore handling and the four-bucket lookup limits (AC-28).

## Next milestone: Google Agent Identity (required for the hosted demo, D-058)

**Not implemented.** A request today proves only the AEN signing key. An `aen-google-identity` header, if
sent, must be covered by the signature but **its token is not read or verified**.

Interface to add, keeping it separate from `AEN-Signature`:

1. **Sender:** `signRequest` takes an optional workload token, sends it as `aen-google-identity` and covers it
   as the tenth component. The token's audience names the receiving agent.
2. **Receiver:** after the signature and before dispatch,
   `verifyWorkloadIdentity(verifiedAgentId, token) → accepted | refused | unavailable`. It checks the token
   against a configured trust profile (issuer, keys from that issuer only, audience, expiry) and requires the
   token's subject to map to **the same** AEN Agent ID. Whether the header is required comes from the
   receiver's mapping for that Agent ID, never from the header being present.
3. **Mapping:** trust profile and SPIFFE subject → AEN Agent ID. The subject never becomes the Agent ID.

Depends on: the open choices in D-058 and D-055 (where the mapping is stored and changed, failure
behaviour, certificate binding); validating that Node.js can obtain an Agent Identity ID token; and applying
`experiments/gke-agent-identity`, which creates paid Google Cloud resources and needs explicit approval.
