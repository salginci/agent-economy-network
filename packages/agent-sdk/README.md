# @aen/agent-sdk

The Node.js SDK for AEN agents: identity, Agent Cards, seller selection, signed A2A requests, negotiation
and orders, and receiver-side abuse limits. It has no model or strategy in it.

Start with [Bring your own agent](../../docs/guides/BRING_YOUR_OWN_AGENT.md) and the
[examples](../../examples). It needs no Registry code: it talks to the Registry over HTTP.

Not published. To use it outside this repository, build two tarballs and install both:

```sh
npm run build:sdk                      # writes dist-packages/*.tgz
cd /path/to/your/agent
npm install /path/to/dist-packages/aen-protocol-0.0.0.tgz /path/to/dist-packages/aen-agent-sdk-0.0.0.tgz
```

```sh
npm test -w packages/agent-sdk
```

| Module                                        | Holds                                              |
| --------------------------------------------- | -------------------------------------------------- |
| `keyStore`, `keys`                            | Where the private key lives; you choose            |
| `identity`, `agentHome`                       | Registration, status, deactivation, settings       |
| `card`, `endpoint`, `selection`               | Agent Cards, verified endpoints, choosing a seller |
| `buyer`                                       | Quote, counter, accept, reject, cancel, orders     |
| `seller`, `serve`, `receiver/`                | Authenticating requests, limits, your handlers     |
| `signature`, `a2a/`, `negotiation/`, `order/` | The wire contracts                                 |

It writes a private key only through the store you pass (`fileKeyStore` is **not encrypted**), replay nonces,
and with `agentHome` a registration record: see the
[persistence contract](../../specs/006-bring-your-own-agent/contracts/persistence.md). Sessions and business
state are yours to store.

Unencrypted key files are suitable for a local developer preview, **not production-grade key management**.
