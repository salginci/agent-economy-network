# Spike: GKE Agent Identity + AEN-Signature on Node.js

**Throwaway evidence, not production code.** Nothing in `services/` imports it. Results and recommendations:
[`docs/architecture/GKE_AGENT_IDENTITY_NODEJS_SPIKE.md`](../../docs/architecture/GKE_AGENT_IDENTITY_NODEJS_SPIKE.md).

    npm ci --ignore-scripts && npm test     # offline, Node 26.13.1; fake issuer and fake metadata server

`aen-gke.mjs` token source, signer, verifier, minimal Market endpoint · `spike.test.mjs` tests ·
`probe.mjs`, `runner.mjs` live checks inside a GKE pod (**not yet run against Google**) ·
[`infrastructure/`](infrastructure/README.md) Terraform and manifests (**not applied**).
