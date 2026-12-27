# A2A Extension Specification — AEN Negotiation v1

| Item | Value |
|---|---|
| **Extension URI** | `urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72` |
| **Version** | 1.0 (payload fields `contract: "aen.negotiation"`, `version: "1.0"`) |
| **Status** | Approved 2026-12-10 (D-035) |
| **A2A base** | A2A v1.0.1, extension mechanism §4.6 (`a2a.proto` pinned by D-024) |
| **Payload schema** | [negotiation-v1.schema.json](negotiation-v1.schema.json) (JSON Schema 2020-12) |
| **Hosting** | None. The URI is a stable identifier only; no domain or endpoint is required or implied |

This one identifier is used, byte for byte, in every Agent Card, every `A2A-Extensions` header, every
`Message.extensions` entry, the payload schema `$id`, and the tests. Any other identifier is
**not** this extension.

## 1. Purpose

The extension carries AEN commercial negotiation semantics between agents over standard A2A
messages:
- the message types: quote request, offer, counteroffer, acceptance, decline and outcome;
- the money format: integer US cents;
- the round rules: round 0 is the quote, rounds 1–3 are buyer counteroffers, and the seller gives one
  final response;
- offer validity: five minutes.

It defines no A2A methods, fields or task states (FR-006).

## 2. Declaration (server)

A server that supports the extension declares it in its Agent Card. Market Agents MUST declare it with
`required: true`:

```json
"capabilities": {
  "extensions": [
    { "uri": "urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72",
      "description": "AEN negotiation contract v1 (quote, offer, counteroffer, acceptance, outcome).",
      "required": true }
  ]
}
```

## 3. Activation (client)

On every request, the client:
- sends the header `A2A-Extensions: urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72` (A2A §3.2.6);
- lists the same URI in `Message.extensions`.

A server answers a request that does not activate the extension with `ExtensionSupportRequiredError`
(`-32008`).

## 4. Message rules

- **Parts:** each negotiation message contains exactly one `Part`, with `mediaType:
  "application/json"` and `data` holding one payload valid against `negotiation-v1.schema.json`.
- **Direction:** buyer → seller payload types are `QUOTE_REQUEST`, `COUNTER_OFFER`, `ACCEPT` and
  `DECLINE`. Seller → buyer types are `OFFER` and `OUTCOME`, carried in the task's `status.message`.
- **Identity:** the caller's identity is the validated bearer token's subject, never a payload field.
- **Validation:** payloads are validated strictly (no unknown fields) before any state change.
  Validation failures return `InvalidParamsError` (`-32602`) with `ErrorInfo.reason =
  NEGOTIATION_CONTRACT_INVALID`.
- **Truth label:** every payload carries `truthLabel: "LIVE"` (C-010).

## 5. Security requirement bound to this extension (D-039)

Since D-071, `commerce-negotiation` identifies this same contract, and the rule below applies to it too.

An agent advertising the negotiation skill (`grocery-price-negotiation`) with this extension MUST
require the bearer scheme `aenAgentToken` (HTTP Bearer, JWT) in its card's `securitySchemes` and
`securityRequirements`. The Registry's verified card copy omits these fields (Feature 001, unchanged),
so clients rely on this specification for them. The served card MUST match it, and consistency tests
enforce that.

**Amendment (D-058, 2026-12-22; approved, not implemented):** the client no longer relies on this
specification alone: before every message it also verifies the requirements on the live card
([security bootstrap](agent-cards.md#security-bootstrap-d-058)). The required scheme becomes `AEN-Signature`
when the prerequisite feature replaces the bearer token (D-054, D-056).

## 6. Versioning

- **Strict v1:** v1 receivers accept only payloads with `version: "1.0"` and no unknown fields. Any
  change to the payload, even an added optional field, therefore produces a new version that v1
  receivers reject.
- **New versions:** a new payload version is introduced under a new extension identifier (a new
  `urn:uuid:`) with its own schema. During a transition, agents declare both extensions side by side
  (A2A §4.6.3), and clients activate the one both sides support.
