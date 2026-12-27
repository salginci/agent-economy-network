# Data model

All receiver state is per instance.

| Entity | Fields | Bound | Lifetime |
|---|---|---|---|
| Held key | caller Agent ID, key ID, public key, last accepted | cached callers (default 1000, least recently used first out) | Idle expiry (default 900 s); gone on restart, on 404, on key change. Never authorizes |
| Source bucket | address, tokens, refill time | source addresses (default 10,000, least recently used) | In memory |
| Caller bucket | caller Agent ID, tokens, refill time | cached callers | In memory |
| Refusal counter | reason (fixed set), count | 60 stored events a minute, one summary | Per minute |
| Request log budget | minute, written, suppressed | log records per minute (default 120) | Per minute |
| Replay nonce | caller, key ID, nonce, expiry | grows with authenticated traffic; expired rows removed | Durable (SQLite), survives restart |
| Session (buyer) | negotiation, task, context, offer, counteroffer, outcome | caller's | Caller stores it |
| Registration | Agent ID, key ID, DNS record name and value; no secret | one per agent | File, with `agentHome` |
| Signing key | P-256 private key, behind `KeyStore` | one per agent | Until the owner deletes it; revoked on deactivation |

Negotiation and order states are those of the vendored contracts and are unchanged.
