# SDK public interface

Entry point: `@aen/agent-sdk`. The wire contract is
[the protocol document](../../../docs/protocol/AEN_A2A_PROTOCOL.md) (added by the last commit of the
Feature 006 series).

| Group | Exports | Guarantees |
|---|---|---|
| Keys | `KeyStore`, `AgentSigner`, `fileKeyStore`, `signerFromKey`, `loadOrCreateKey` | See [persistence.md](persistence.md) |
| Identity | `register`, `requestVerification`, `agentStatus`, `deactivate` | Owner credential is never stored or logged; the key file is owner-only |
| Settings | `loadAgentHome(file, { keyStore })`, `agentCredentials` (async), `runLifecycleCommand`, `receiverLimits` | Production rules unless a local profile is set; limits validated |
| Cards | `buildSellerCard`, `buildBuyerCard`, `checkLiveCard`, `serveAgent` | A2A v1.0.1; no redirects |
| Selection | `selectSeller` | At most 10 candidates; a named seller is never replaced |
| Buying | `createBuyer` with a `signer` (`quote`, `counter`, `accept`, `reject`, `cancel`, `getTask`, `placeOrder`, `orderStatus`, `cancelOrder`) | Bootstrap before every message; `BuyerError.resend` repeats the identical message |
| Selling | `createSeller` (`SellerHandlers`, `MessageStore`), `openNonceStore` | Every accepted request authenticated by a fresh key lookup |

The application supplies strategy, business state and authorization of its own resources. Subpath imports
(`@aen/agent-sdk/card` and so on) exist for the repository's agents and are not a stability promise.
