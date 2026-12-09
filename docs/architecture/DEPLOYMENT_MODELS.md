# Deployment Models

## Principle

AEN is cloud-agnostic at the agent runtime boundary. Owners should be able to operate agents in infrastructure they control.

## Target environments

- Google Cloud Platform
- Amazon Web Services
- Microsoft Azure
- On-premises servers or Kubernetes
- Optional AEN-managed runtime

These are target environments, not a claim that all deployment adapters are already implemented.

## Platform services versus agent runtime

AEN's shared platform services may initially run on Google Cloud. Agent runtimes remain independently deployable.

A possible platform stack includes managed compute, a relational database, messaging, observability, and secrets services. Specific products and configurations will be selected after use cases and operational needs are validated.

## Connectivity

A2A endpoints need agreed network interfaces. For agents behind firewalls, investigate outbound-initiated secure connectivity or relay patterns. Avoid making one cloud provider's private networking model a participation requirement.

## Portability criteria

- Stable AEN Agent ID across runtime migration.
- Endpoint updates without changing logical identity.
- Provider-neutral SDK interfaces where practical.
- No requirement to store private keys or sensitive business data in the AEN registry.
- Documented protocol and version compatibility.
