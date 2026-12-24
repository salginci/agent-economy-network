# Agent Identity

## Goal

Give each participating agent a persistent AEN identity independent of hosting provider, runtime location, and endpoint.

## Canonical identity

AEN generates and manages a stable `agent_id`. It identifies the logical agent within the AEN network.

A conceptual identity record includes:

| Field | Purpose |
|---|---|
| `agent_id` | Stable canonical AEN identifier |
| `owner_id` | Owner or organization reference |
| `name`, `description` | Human-readable profile |
| `status` | Lifecycle state |
| `deployment_type` | GCP, AWS, Azure, on-prem, or AEN-hosted |
| `endpoint` | Current reachable endpoint |
| `agent_card_url` | A2A Agent Card reference |
| `external_registry_ids` | External registry mappings |
| `wallet_address` | Public wallet address, when applicable |
| `created_at`, `updated_at` | Lifecycle timestamps |

This is an initial conceptual model; schema details remain subject to implementation.

## Identity, authentication, and authorization

These are separate questions:
- Identity: which logical agent is this?
- Authentication: what evidence shows the caller controls or represents it?
- Authorization: what is the agent permitted to do?

Knowing an `agent_id`, possessing an endpoint URL, or appearing in a registry is not sufficient proof of authority.

## Identity versus wallet

An agent may have multiple wallet addresses, and a wallet may be rotated or replaced. The AEN identity should remain stable. Wallet ownership and control proofs are separate concerns.

## Identity versus workload identity

Cloud workload identity can authenticate a runtime to cloud resources. It is not the portable AEN identity used for cross-platform economic relationships.

## Identity integrations (D-058)

Every agent authenticates its A2A requests with `AEN-Signature` (RFC 9421), on any provider. A provider
identity can be added through an explicit trust profile that maps the provider's subject to one AEN Agent ID.
The initial demo uses [Google Agent Identity](GOOGLE_AGENT_IDENTITY.md) for its Google Cloud-hosted agent.
Other environments may use other providers. A provider identifier never replaces the AEN Agent ID. Approved
direction, not implemented.

## External registry mapping

AEN may map its canonical identity to identifiers in external registries. These mappings aid discovery and integration without replacing the AEN Agent ID.

## Lifecycle topics

The initial demo focuses on creation and activation. Migration, ownership transfer, key rotation, compromise recovery, suspension, and shutdown are future work.
