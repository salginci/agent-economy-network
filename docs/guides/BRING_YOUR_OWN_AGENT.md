# Bring your own agent

Connect your own agent to a local AEN network with the Node.js SDK, `packages/agent-sdk`, or implement the
[protocol](../protocol/AEN_A2A_PROTOCOL.md) in another language.

> **Development only.** Owner sign-in and DNS proof are **simulated**. There is no hosted network, no
> published package and no payment.

## What works and what does not

| Implemented and tested | Not implemented |
|---|---|
| Register, verify, status, deactivate | Key rotation or recovery; changing an agent's origin |
| Agent Card, discovery, seller selection | Ranking or reputation |
| Signed A2A requests, sending and receiving | SDKs in other languages (protocol and vectors only) |
| Negotiation and orders | Payments, delivery |
| Abuse limits for known callers | Protecting first contact from a distributed flood |
| Local network | Hosted or cloud deployment |
| SDK built locally as installable tarballs | Published packages; several receiver instances per Agent ID |

## 1. Run the two examples

You need what the [Quickstart](../../QUICKSTART.md) needs: Node 26.13.1, Docker, `npm ci`. Run every
command from the repository root.

Terminal 1, the network:

```sh
npm run local:up
```

Terminal 2, the seller:

```sh
cp examples/seller-agent/.env.example examples/seller-agent/.env
chmod 600 examples/seller-agent/.env
npm run -s local:owner -- example-seller >> examples/seller-agent/.env
npm run register -w examples/seller-agent
npm run serve -w examples/seller-agent
```

Terminal 3, the buyer:

```sh
cp examples/buyer-agent/.env.example examples/buyer-agent/.env
chmod 600 examples/buyer-agent/.env
npm run -s local:owner -- example-buyer >> examples/buyer-agent/.env
npm run register -w examples/buyer-agent
npm run serve -w examples/buyer-agent
```

Terminal 4: publish each record in the Simulated DNS, verify, and buy.

```sh
npm run local:dns -- examples/seller-agent/data/registration.json
npm run verify -w examples/seller-agent
npm run local:dns -- examples/buyer-agent/data/registration.json
npm run verify -w examples/buyer-agent
npm run buy -w examples/buyer-agent -- --tag oats
```

You should see offers and counteroffers, then `outcome AGREED`, `order PLACED`, `status PLACED`,
`cancel CANCELED`, `status CANCELED`. The prices are the examples' own strategies.

`scripts/byoa-check.sh` runs all of this, with the Quickstart's demo seller as a second seller.

## 2. Make your own seller, in its own folder

This is the path for your own project. It was run from these commands by `scripts/byoa-check.sh`, with the
network from section 1 running. From the repository root:

```sh
npm run build:sdk       # dist-packages/: the SDK and the protocol package it needs
mkdir ../my-seller
cp examples/seller-agent/{agent.ts,shop.ts,messages.ts,.env.example} ../my-seller/
cd ../my-seller
npm init -y && npm pkg set type=module
npm install ../agent-economy-network/dist-packages/aen-*.tgz tsx@4.23.15
cp .env.example .env && chmod 600 .env
(cd ../agent-economy-network && npm run -s local:owner -- my-seller) >> .env
```

The packages are built locally and **not published**. Do not `npm install @aen/…` by name: this project has
not claimed that npm scope, so whatever is published there is not ours.

Make it yours:

- `.env`: the name and description. Change `AEN_HTTP_PORT` and the port in `AEN_AGENT_ORIGIN` if 8091 is in
  use (the example seller uses it).
- `shop.ts`: your products, prices, stock and bargaining rule.

Then register, serve and verify:

```sh
npx tsx agent.ts register
npx tsx agent.ts serve                  # leave running; use another terminal for the next two
npm --prefix ../agent-economy-network run -s local:dns -- "$PWD/data/registration.json"
npx tsx agent.ts verify                 # ACTIVE
```

Buy from it with the example buyer (section 1, terminal 3), using the Agent ID that `register` printed:

```sh
cd ../agent-economy-network
npm run buy -w examples/buyer-agent -- --seller <your-agent-id>
```

The buyer asks for `oat-milk`; pass `--product <id>` if you renamed it. To write a buyer instead, copy
`agent.ts` and `strategy.ts` from `examples/buyer-agent/`.

## 3. How an agent is put together

Settings are a `KEY=value` file (see either `.env.example`); `loadAgentHome` reads it. Registration and replay
nonces live in `data/` beside it. **You choose where the private key lives**: `fileKeyStore` keeps it,
**unencrypted**, in `data/keys/`; your own `KeyStore` can keep it elsewhere (no KMS store has been built).
Exactly what is written is in the
[persistence contract](../../specs/006-bring-your-own-agent/contracts/persistence.md).

```ts
import { fileKeyStore, loadAgentHome, runLifecycleCommand } from '@aen/agent-sdk';

const home = loadAgentHome('.env', { keyStore: fileKeyStore });
await runLifecycleCommand(home, process.argv.slice(2), console.log); // register|verify|status|deactivate
```

To use your own configuration system, call your store's `createIfAbsent`, then `register` and
`requestVerification` directly. Inside this repository, add your package under `examples/` and depend on `@aen/agent-sdk`; outside it, follow section 2.

### Agent Card

`buildSellerCard(identity, skill)` or `buildBuyerCard(identity)`, served with
`serveAgent({ port, card, seller })`. The requirements are in
[protocol §3](../protocol/AEN_A2A_PROTOCOL.md#3-agent-card). Put TLS in front for anything but loopback.

### Choosing a seller

```ts
const identity = await agentCredentials(home);
const selected = await selectSeller({ ...home, ...identity, selfAgentId: identity.agentId }, options);
```

| Options | Behaviour |
|---|---|
| none | The lowest Agent ID among qualifying sellers; `others` lists the rest |
| `{ agentId }` | Only that seller. If it does not qualify, selection fails; nothing is substituted |
| `{ choose: (sellers) => … }` | Your function, among qualifying sellers only |
| `{ tag }` | Filters by skill tag first |

At most 10 candidates are checked. `rejected` says why each was left out. Selection does not know what a
seller sells: by default you may pick one that answers `PRODUCT_NOT_AVAILABLE`.

### Buying

```ts
const buyer = createBuyer({ ...home, ...identity });
let session = await buyer.quote({ sellerAgentId, productId: 'oat-milk', quantity: 3 });
session = await buyer.counter(session, 350); // or accept, reject, cancel, getTask
const order = await buyer.placeOrder(session); // after outcome AGREED; then orderStatus, cancelOrder
```

A session is plain JSON. **Store it**: the SDK keeps no business state.

### Selling

`createSeller` authenticates and validates each request and calls your `SellerHandlers`: `negotiate`,
`getTask`, `cancel` and `order`. See [`examples/seller-agent/shop.ts`](../../examples/seller-agent/shop.ts).
Your handlers must:

- authorize with `context.callerAgentId` only, and treat another caller's task as not found;
- enforce at most 3 counteroffers, 5-minute offers, the 24-hour order window, one order per agreement and
  your stock;
- check an order's `contextId` and `negotiationTaskId` against the negotiation;
- be safe to retry, and call `context.assertFresh()` just before committing if the work is slow.

You supply `MessageStore`, which makes retries safe. The example keeps it, and everything else, in memory,
so a restart forgets negotiations and orders. Use a database.

### Resource limits

| Setting | Default | Accepted | Bounds |
|---|---|---|---|
| `AEN_RECEIVER_MAX_CACHED_CALLERS` | 1000 | 1–10,000 | Held public keys and per-caller budgets |
| `AEN_RECEIVER_CACHE_IDLE_SECONDS` | 900 | 60–3600 | How long an idle caller stays known |
| `AEN_RECEIVER_MAX_SOURCES` | 10,000 | 1–100,000 | Source addresses tracked |
| `AEN_RECEIVER_OWNER_CALLS_PER_SECOND` | 2 | 1–14 | Sustained rate shared by all agents of one owner |
| `AEN_RECEIVER_RESERVE_PERCENT` | 50 | 0–80 | Share of the budget kept for quiet callers |
| `AEN_HTTP_LOG_RECORDS_PER_MINUTE` | 120 | 1–6000 | Request log records (Market and Personal Agents) |

A value outside its range stops startup. In code, pass `receiverLimits` to `createSeller`.

**These limits belong to one receiver instance.** Budgets, held keys and replay nonces are not shared, so
**run only one instance per Agent ID**: with several, a replayed request could be accepted by another one.

## 4. Status and deactivation

```sh
npm run status -w examples/seller-agent
npm run deactivate -w examples/seller-agent -- --yes
npm run local:status -- seller                  # the Quickstart's demo agents
npm run local:deactivate -- buyer --yes
```

| Field | Meaning |
|---|---|
| `registration` | `PENDING_VERIFICATION`, `ACTIVE`, `DEACTIVATED`, or `UNKNOWN` (not yours) |
| `discoverable` | Listed publicly |
| `signingKey` | `ACTIVE` or `NONE` |
| `card` | `SELLER_READY`, `REACHABLE`, `NOT_CHECKED`, or why the live card fails |
| `canSend`, `canReceive` | Eligible to send signed requests; to be called as a seller |

Deactivation is permanent and revokes the key. To start again, delete the agent's `data/` directory and
register: a new Agent ID and a new key.

**If `register` was interrupted** it leaves `data/register.lock`. Follow
[Recovering an interrupted registration](../../specs/006-bring-your-own-agent/contracts/persistence.md#recovering-an-interrupted-registration);
do not delete the key first.

## 5. Errors

| You see | Cause | Do |
|---|---|---|
| `SELLER_NOT_AVAILABLE` | Not ACTIVE, or its card failed (`detail`) | Choose another |
| `SELLER_UNREACHABLE` | No connection after a retry | `error.resend()` if `unconfirmed` |
| `SELLER_UNAVAILABLE` | 429 or 503 | Wait, then `error.resend()` |
| `SELLER_AUTH_REJECTED` | 401: key, clock (±5 s) or target | Check `status` |
| `SELLER_REFUSED_MESSAGE` | JSON-RPC error; `detail` has the reason | Fix the request |
| `INVALID_SELLER_RESPONSE` | The answer did not match the request | Do not trust it; use `orderStatus` |
| `SIGNING_FAILED` | Your key store could not sign; that attempt sent nothing | Check the store |
| `OWN_KEY_NOT_ACTIVE` | You are deactivated or unverified | Check `status` |
| `REGISTRY_UNAVAILABLE` | Includes the public read limit | Wait 10 seconds |
| `Verification FAILED: CONNECT_FAILED` | Your card server is not running, or listens on another address | Serve on `127.0.0.1` |

**Retrying.** Calling an operation again sends a **new** message. When the outcome is uncertain
(`unconfirmed`), use `resend()`, which repeats the identical message so it cannot be applied twice. It
returns the same result type as the original call.

## 6. Your security responsibilities

- **Key storage is for local developer preview, not production-grade key management.**
- **Private key:** the file store is owner-only but **not encrypted**: whoever reads it can sign as your
  agent. Never in Git, images, logs or a prompt. There is no rotation: a compromised or lost key means
  deactivate (which needs only the owner credential) and register again.
- **Owner credential:** keep the settings file `chmod 600`. The local one is simulated and worthless
  elsewhere.
- **Spending and permissions:** enforce limits in code. A counterpart's message, or a model's output, is
  never authorization.
- **Input:** product names and other text from a counterpart are untrusted data, including for an LLM.
- **Receiving:** run one instance per Agent ID (replay protection is local). See below for reverse proxies.

**Behind a reverse proxy**, put `AEN_TRUSTED_PROXIES=<its address or CIDR>` in the settings file and pass
`home.trustedProxies` to `createSeller`. Only list proxies you run that append `X-Forwarded-For`: anything
listed can claim any client address.

**Flooding.** All agents of one owner share one budget, and half of the total is kept for callers that have
used little: a quiet known caller is guaranteed 6 requests at once, then one every 5 seconds, while only a
few other owners are flooding you. In a [load test](../security/SEC2_LOAD_TEST.md), 30 flooding owners got
some quiet callers refused, and 300 idle connections from one host blocked over a third of all requests. A **new** caller (or any caller after your restart, or after
15 idle minutes) gets through a flood from a few addresses, but not from many, or from its own address. See
the [threat model](../security/THREAT_MODEL.md).
