# Agent Registry and Commerce Registry

## Why separate them?

A technical registry answers:
- Which agents exist?
- What capabilities do they advertise?
- Where can their Agent Cards or protocol endpoints be found?

A commerce registry answers:
- What does this agent sell or buy?
- What prices and negotiation boundaries apply?
- Which assets and networks does it accept?
- What commercial policies and service conditions apply?

AEN treats these as distinct domains.

## AEN technical identity and registry

AEN maintains the canonical AEN Agent ID, owner association, lifecycle status, and AEN-facing endpoint mappings.

## AEN commerce registry

AEN maintains or references commercial profiles, offerings, pricing policies, accepted assets, service regions, and other domain-specific information.

## Google Cloud integration

Google Cloud Agent Registry is an integration candidate for technical agent discovery and catalog interoperability. AEN's canonical identity and commerce registry remain AEN responsibilities.

Where supported, AEN can synchronize technical metadata and external identifiers with Google Agent Registry. The exact API, availability, and registration model must be validated against current Google Cloud documentation during implementation.

Google Agent Gateway may provide policy and traffic governance for selected paths. AEN does not assume every external A2A interaction must traverse it.

## Initial conceptual mapping

| AEN concept | Meaning |
|---|---|
| `agent_id` | Canonical AEN identity |
| `external_registry_ids.google` | Google Agent Registry mapping |
| `agent_card_url` | A2A Agent Card reference |
| `endpoint` | Current network endpoint |
| Commerce profile | AEN-owned business-domain data |

## Discovery flow

1. Owner registers an agent with AEN.
2. AEN creates its canonical `agent_id`.
3. Agent publishes a reachable A2A Agent Card endpoint.
4. AEN validates endpoint connectivity using the demo's onboarding checks.
5. AEN records technical metadata and optional external registry mapping.
6. Owner configures the commerce profile separately.
7. Buyer agent discovers the agent and retrieves relevant technical and commercial information.

This is a proposed flow, not a claim that every integration step is implemented.
