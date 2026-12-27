# Contract — Agent Cards (Feature 002)

Both cards are technical only (D-011, FR-009). They carry no prices, stock, catalog or other
commercial data. Each is served at `<origin>/.well-known/agent-card.json` and must pass Feature 001
card validation (C-002, D-015, D-024).
- **Development:** origins are `http://localhost:<port>` under the guarded local/test profile,
  labelled development-only.
- **Final LIVE demonstration:** origins are real HTTPS origins verified with real DNS TXT records
  (C-016).

Field names follow the normative A2A v1.0.1 proto and schema (`securityRequirements`, not the
`security` field that appears in the specification's sample card; D-034).

**Security metadata and the Registry copy (D-039):** Feature 001's verified card copy omits
`securitySchemes`, `securityRequirements` and `capabilities.extensions`, and stays that way. The
negotiation contract ([negotiation-extension.md](negotiation-extension.md) §5) defines these
requirements, and the Personal Agent relies on that contract. **Consistency tests** check that the
Market Agent's served card declares exactly the contract's scheme name (`aenAgentToken`, HTTP Bearer,
JWT), its `securityRequirements` entry, and the extension
`urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72` with `required: true`. They also check that the card
passes Feature 001 validation.

**Feature 003 amendment (D-047, D-052):**
- **Second extension entry.** The Market Agent card declares a second entry, the order extension
  `urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296`, with `required: false`. Negotiation requests,
  which do not declare it, stay valid (A2A v1.0.1 §3.3.4). No skill is added, and the Registry copy
  still omits `capabilities.extensions` (D-039).
- **Live-card consumption (D-052).** Before every order message, and only then, the Personal Agent
  fetches the live card from the Registry-verified origin through the guarded egress path and
  validates it with Feature 001 `validateAgentCard`.
  - **Checks:** the card's JSON-RPC 1.0 interface URL must equal the endpoint selected from the
    Registry copy, and the order extension must be advertised.
  - **On failure:** the message is not sent (`COUNTERPART_CARD_UNAVAILABLE`,
    `COUNTERPART_CARD_INVALID`, `COUNTERPART_CARD_ENDPOINT_MISMATCH`,
    `ORDER_EXTENSION_NOT_ADVERTISED`).
  - **Always:** URLs from the live card are never contacted. Negotiation keeps C-003 and never
    fetches the live card.

## Security bootstrap (D-058)

**Approved 2026-12-22; not implemented.** It takes effect when the prerequisite feature delivers signed requests
(D-055). Until then the behaviour above is what the code does. It is a technical prerequisite, not a
negotiation action, and is common to Features 002, 003 and 004.

Before **every** outgoing A2A message:
1. Read a fresh `ACTIVE` Registry record of the counterpart.
2. Select the endpoint from the Registry's verified copy (FR-004).
3. `GET <verified origin>/.well-known/agent-card.json` through the SSRF-safe pinned egress. No cache.
4. Validate the card (Feature 001 `validateAgentCard`); its JSON-RPC 1.0 interface URL must equal the endpoint.
5. Require the negotiation extension and the supported version of the signed-request extension; for order
   messages also the order extension. Refuse an unknown extension marked `required`.
6. Require `AEN-Signature` (scheme name compared case-insensitively) in `securitySchemes`, referenced by
   `securityRequirements`.

The card can cause a refusal but never weakens signing: the minimum comes from AEN's contract, not the card.
No other URL in the card is contacted.

**On failure:** nothing is sent, with no fallback to cached data, another method or an earlier result. The buyer
records one bounded reason, observed by the buyer only. Existing codes: `COUNTERPART_CARD_UNAVAILABLE`,
`COUNTERPART_CARD_INVALID`, `COUNTERPART_CARD_ENDPOINT_MISMATCH`, `ORDER_EXTENSION_NOT_ADVERTISED`. New codes
(names proposed): `NEGOTIATION_EXTENSION_NOT_ADVERTISED`, `SIGNED_REQUEST_EXTENSION_NOT_ADVERTISED`,
`UNSUPPORTED_REQUIRED_EXTENSION`, `AEN_SIGNATURE_NOT_REQUIRED_BY_CARD`.

## Market Agent card

```json
{
  "name": "<owner-chosen name>",
  "description": "<owner-chosen description>",
  "version": "<agent release version>",
  "supportedInterfaces": [
    { "url": "<origin>/a2a/jsonrpc", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" }
  ],
  "capabilities": {
    "streaming": false,
    "pushNotifications": false,
    "extensions": [
      {
        "uri": "urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72",
        "description": "AEN negotiation contract v1 (quote, offer, counteroffer, acceptance, outcome).",
        "required": true
      },
      {
        "uri": "urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296",
        "description": "AEN order contract v1 (place, cancel and query orders from agreed negotiations).",
        "required": false
      }
    ]
  },
  "securitySchemes": {
    "aenAgentToken": {
      "httpAuthSecurityScheme": {
        "scheme": "Bearer",
        "bearerFormat": "JWT",
        "description": "Short-lived agent token from the AEN local token issuer; sub = caller's AEN Agent ID, aud = this agent's AEN Agent ID."
      }
    }
  },
  "securityRequirements": [ { "schemes": { "aenAgentToken": { "list": [] } } } ],
  "defaultInputModes": ["application/json"],
  "defaultOutputModes": ["application/json"],
  "skills": [
    {
      "id": "grocery-price-negotiation",
      "name": "Grocery price negotiation",
      "description": "Quotes and negotiates USD prices for products in this seller's catalog.",
      "tags": ["negotiation", "grocery"],
      "inputModes": ["application/json"],
      "outputModes": ["application/json"]
    }
  ]
}
```

- **Discovery key:** the Personal Agent finds Market Agents with
  `GET /v1/agents?skillId=grocery-price-negotiation` (FR-001). The skill identifier is an
  implementation detail fixed here.
- **Placeholders:** the angle-bracket values are filled in by the agent's owner. None is shipped as
  data.

## Personal Agent card (client-only)

```json
{
  "name": "<owner-chosen name>",
  "description": "<owner-chosen description>",
  "version": "<agent release version>",
  "supportedInterfaces": [
    { "url": "<origin>/a2a/jsonrpc", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" }
  ],
  "capabilities": { "streaming": false, "pushNotifications": false },
  "defaultInputModes": ["application/json"],
  "defaultOutputModes": ["application/json"],
  "skills": []
}
```

- **No business capability:** `skills` is empty, so the Personal Agent advertises nothing and does
  not appear in negotiation discovery.
- **Interface:** declared only because Feature 001 registration requires one. It refuses every method
  with `UnsupportedOperationError` (contracts/a2a-mapping.md §6).
