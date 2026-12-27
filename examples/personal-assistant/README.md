# Personal Assistant example

One agent that buys and sells for one owner, with one Agent ID, one registration and one signing key
([Feature 008](../../specs/008-multi-capability-assistant/spec.md), D-070, D-071). Goods and delivery
are **simulated**, and so is payment unless you [turn it on](#paying-for-an-order-simulated-chain). Sign-in and
DNS are simulated on the local network.

| Command                                              | What it does                                                                  |
| ---------------------------------------------------- | ----------------------------------------------------------------------------- |
| `npm run register`, `verify`, `status`, `deactivate` | The agent's lifecycle                                                         |
| `npm run serve`                                      | Receives requests and sells. Keep it running                                  |
| `npm run buy -- --product <id> [--cancel]`           | Buys, while `serve` runs or not. `--cancel` cancels the order in the same run |

Settings are read from `.env` beside the program, or from the file named by `AEN_AGENT_SETTINGS`; copy
`.env.example`. The key and registration are kept in `data/` beside the settings file.

## What it trades, and its limits

`items.json`, or the file named by `AEN_ASSISTANT_ITEMS` (relative to the settings file):

- `forSale`: asking price `listCents`, and `floorCents`, below which nothing is offered, agreed or confirmed.
- `wanted`: `targetCents` to aim for, and `maxCents`, above which nothing is countered, accepted or ordered.

A missing or invalid file trades nothing. A refusal names the item, the price and the limit; to change a limit,
edit the file (`serve` reads it at start, `buy` at each run).

The Agent Card advertises `commerce-negotiation`, `buy`, `sell` and `manage-orders`, from what the file
holds. A capability permits nothing; the limits do.

## Try it

Three agents, all this program with different settings: the **assistant** (port 8094), a **laptop shop** (8095,
`items.shop.json`) and a **purchaser** (8096, `items.purchaser.json`). You need the prerequisites of the
[Quickstart](../../QUICKSTART.md) and `npm ci`. Run every command from the repository root. Lines marked
"own terminal" keep running; open a new terminal for each.

Relative paths in `AEN_AGENT_SETTINGS` start at `examples/personal-assistant`, and those in
`AEN_ASSISTANT_ITEMS` at the folder of the settings file.

### 1. Start the local network

```bash
npm run local:up   # own terminal
```

### 2. Create the settings files

Each file must be readable by you alone (`chmod 600`), and each gets its own owner credential (`>>`).

```bash
mkdir -p examples/personal-assistant/data/shop examples/personal-assistant/data/purchaser
cp examples/personal-assistant/.env.example examples/personal-assistant/.env
sed 's/8094/8095/g' examples/personal-assistant/.env.example > examples/personal-assistant/data/shop/.env
sed 's/8094/8096/g' examples/personal-assistant/.env.example > examples/personal-assistant/data/purchaser/.env
chmod 600 examples/personal-assistant/.env examples/personal-assistant/data/shop/.env examples/personal-assistant/data/purchaser/.env
echo 'AEN_ASSISTANT_ITEMS=../../items.shop.json' >> examples/personal-assistant/data/shop/.env
echo 'AEN_ASSISTANT_ITEMS=../../items.purchaser.json' >> examples/personal-assistant/data/purchaser/.env
npm run -s local:owner -- assistant >> examples/personal-assistant/.env
npm run -s local:owner -- shop >> examples/personal-assistant/data/shop/.env
npm run -s local:owner -- purchaser >> examples/personal-assistant/data/purchaser/.env
```

### 3. Register and serve

```bash
npm run register -w examples/personal-assistant
AEN_AGENT_SETTINGS=data/shop/.env npm run register -w examples/personal-assistant
AEN_AGENT_SETTINGS=data/purchaser/.env npm run register -w examples/personal-assistant
```

```bash
npm run serve -w examples/personal-assistant   # own terminal
AEN_AGENT_SETTINGS=data/shop/.env npm run serve -w examples/personal-assistant   # own terminal
AEN_AGENT_SETTINGS=data/purchaser/.env npm run serve -w examples/personal-assistant   # own terminal
```

### 4. Verify (simulated DNS)

```bash
npm run -s local:dns -- examples/personal-assistant/data/registration.json
npm run -s local:dns -- examples/personal-assistant/data/shop/data/registration.json
npm run -s local:dns -- examples/personal-assistant/data/purchaser/data/registration.json
npm run verify -w examples/personal-assistant
AEN_AGENT_SETTINGS=data/shop/.env npm run verify -w examples/personal-assistant
AEN_AGENT_SETTINGS=data/purchaser/.env npm run verify -w examples/personal-assistant
```

Each `verify` answers `ACTIVE`.

### 5. Trade

If a command answers `REGISTRY_UNAVAILABLE` when you run them quickly, wait ten seconds (a local rate limit).

The assistant buys. Expect `order PLACED`, at or below 1,300.00 USD:

```bash
npm run buy -w examples/personal-assistant -- --product laptop-new
```

The assistant sells. Expect `order PLACED`, at or above 350.00 USD, and `as seller: order PLACED` in the
assistant's `serve` terminal. The Agent ID and key ID there are the ones it bought with:

```bash
AEN_AGENT_SETTINGS=data/purchaser/.env npm run buy -w examples/personal-assistant -- --product laptop-old
```

Run that last command again: the one used laptop is sold, so the answer is `PRODUCT_NOT_AVAILABLE`.

### 6. See a limit refuse

The shop never goes below 1,150.00 USD. Give the assistant a maximum of 1,000.00, in a copy of its items. Both
`targetCents` and `maxCents` change, because a target above the maximum is refused as invalid:

```bash
sed 's/"targetCents": 110000/"targetCents": 90000/; s/"maxCents": 130000/"maxCents": 100000/' examples/personal-assistant/items.json > examples/personal-assistant/data/items.low.json
AEN_ASSISTANT_ITEMS=data/items.low.json npm run buy -w examples/personal-assistant -- --product laptop-new
```

Expect `is over your maximum 1000.00 USD; nothing was bought`.

### 7. Clean up

Stop the four terminals with Ctrl+C, then remove the local database, settings, keys and registrations:

```bash
npm run local:reset
rm -rf examples/personal-assistant/.env examples/personal-assistant/data
```

[`scripts/assistant-check.sh`](../../scripts/assistant-check.sh) runs this journey unattended.

## If the answer to an order is lost

`buy` sends the same order message again. If it still cannot learn the result, it prints `ORDER OUTCOME
UNKNOWN` with the item, price, seller and negotiation ID. An order may exist: check with the seller before
buying again. This demo has no later command to look it up.

A `buy` also ends after one decline, even if the seller answers it with another offer.

## Paying for an order (simulated chain)

A shop takes payment and a buyer pays it, on a **local fake chain**
([Feature 009](../../specs/009-agent-payments/spec.md)). No wallet, funds or public network: every line about
money says `SIMULATED`. Run it from a clean state (step 7 above) and from the repository root.

```bash
npm run local:up   # own terminal
```

Settings for the buyer (port 8094) and the shop (port 8095):

```bash
mkdir -p examples/personal-assistant/data/shop
cp examples/personal-assistant/.env.example examples/personal-assistant/.env
sed 's/8094/8095/g' examples/personal-assistant/.env.example > examples/personal-assistant/data/shop/.env
chmod 600 examples/personal-assistant/.env examples/personal-assistant/data/shop/.env
npm run -s local:owner -- assistant >> examples/personal-assistant/.env
npm run -s local:owner -- shop >> examples/personal-assistant/data/shop/.env
cat >> examples/personal-assistant/.env <<'EOF'
AEN_ASSISTANT_ITEMS=items.pay-buyer.json
AEN_PAYMENT_MODE=simulated
AEN_PAYMENT_RPC_URL=http://127.0.0.1:8545
AEN_PAYMENT_POLICY=data/payment-policy.json
EOF
cat >> examples/personal-assistant/data/shop/.env <<'EOF'
AEN_ASSISTANT_ITEMS=../../items.pay-shop.json
AEN_PAYMENT_MODE=simulated
AEN_PAYMENT_RPC_URL=http://127.0.0.1:8545
AEN_PAYMENT_FACILITATOR_URL=http://127.0.0.1:8545
AEN_PAYMENT_ADDRESS=0x000000000000000000000000000000000000dEaD
EOF
```

The fake chain, then both agents:

```bash
npm run fake-chain -w examples/personal-assistant   # own terminal
```

```bash
npm run register -w examples/personal-assistant
AEN_AGENT_SETTINGS=data/shop/.env npm run register -w examples/personal-assistant
```

```bash
npm run serve -w examples/personal-assistant   # own terminal
AEN_AGENT_SETTINGS=data/shop/.env npm run serve -w examples/personal-assistant   # own terminal
```

```bash
npm run -s local:dns -- examples/personal-assistant/data/registration.json
npm run -s local:dns -- examples/personal-assistant/data/shop/data/registration.json
npm run verify -w examples/personal-assistant
AEN_AGENT_SETTINGS=data/shop/.env npm run verify -w examples/personal-assistant
```

As the buyer's owner, allow this shop and its address. You get both from the shop's owner, never from a
message:

```bash
SHOP=$(node -p "require('./examples/personal-assistant/data/shop/data/registration.json').agentId")
sed "s/<the seller's Agent ID, from its owner>/$SHOP/" examples/personal-assistant/payment-policy.example.json > examples/personal-assistant/data/payment-policy.json
```

Buy and look at the record. Expect `payment: paid ... on the SIMULATED chain`, after a few seconds:

```bash
npm run buy -w examples/personal-assistant -- --product sticker-pack
npm run payments -w examples/personal-assistant -- status
```

To see a refusal, lower `maxPerPaymentCents` in `data/payment-policy.json` to 100 and buy again: no order is
placed. Clean up as in step 7. [`scripts/payment-check.sh`](../../scripts/payment-check.sh) runs the automated
payment tests.

### Rules you should know

- The policy allows at most 5 USDC per payment, 10 per rolling 24 hours, and nothing is signed while the wallet
  holds more than 20. These checks run inside the agent process: they do not protect against a compromised one.
- An order is paid only when each side has read it from the chain, 25 L2 blocks deep. That is **not** Ethereum
  L1 finality.
- **Cancelling an order does not revoke a signed authorization.** It stays usable until it expires, at most 15
  minutes after the order. AEN sends no on-chain revocation.
- After an unknown outcome the seller never submits again. When the authorization expires, buy with a new order.
- Until a payment is proven settled or expired, the buyer orders nothing more of that product from that seller.
- Before signing or submitting, an agent checks that the token is still the reviewed code, and refuses otherwise.
  This cannot see an upgrade made after the check.
- An unpaid order expires after 15 minutes. `order-v1` still says `Not paid` for a paid order; the payment
  record is the status. Paid never means delivered.
- `npm run payments -- resume` finishes what a restart or a lost answer left open.

### Testnet (not run yet; needs the owner's approval)

`AEN_PAYMENT_MODE=testnet` uses Base Sepolia through public `https` endpoints (for example
`https://sepolia.base.org` and `https://x402.org/facilitator`). Its test USDC has no intended real value; this is
not mainnet support. The buyer's owner creates a wallet with
`npm run payments -- create-wallet --approve-wallet`, funds it by hand with at most 20 test USDC, and runs
`scripts/payment-preflight.sh`, which reads and checks but signs nothing. The key file is unencrypted: use it for
nothing else.

On testnet, `register`, `create-wallet`, `buy`, a buyer's `payments -- resume` and a paid seller's `serve` do
nothing without their own `--approve-…` flag: see the
[testnet runbook](../../specs/009-agent-payments/testnet-runbook.md#approval-flags).

## Demo limits

- Payment records are kept on disk, orders are not: after a shop restart the record remains and the order does not.
- The items are fixed, and both sides must know the product identifiers beforehand. There is no catalogue.
- Negotiations, orders and stock are in memory. A restart forgets them, and sold items are on sale again.
- An order can be read and cancelled only in the `buy` run that placed it.
- A seller takes about 2 calls per second from one owner (D-066). The buyer waits and sends the same message
  again, at most 5 times.
- Local network only.
