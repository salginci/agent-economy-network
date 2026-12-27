# Validating Feature 006

Prerequisites: Node 26.13.1, Docker, `npm ci`, free ports 8080–8082, 8091, 8092 and 55432. Run from the
repository root.

| Command | Proves |
|---|---|
| `npm test -w packages/agent-sdk` | Receiver limits and their ranges, selection, protocol vectors |
| `npm test -w services/agents` | SDK interoperability, SEC-2 scenarios, existing features |
| `npm test -w services/registry` | Shared protocol code unchanged for the Registry |
| `npm test -w examples/e2e` | The example agents as separate processes, including failures |
| `./scripts/sdk-consumer-check.sh` | The SDK installs and runs outside the repository |
| `./scripts/byoa-check.sh`, `./scripts/quickstart-check.sh` | The documented commands work |
