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
