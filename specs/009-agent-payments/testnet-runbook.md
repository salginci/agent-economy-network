# Testnet demonstration runbook (T021)

**Status 2026-12-27: prepared, not run.** No wallet or key exists, no faucet request was made, nothing was
signed for a public network and no transaction was sent. Every step marked **[APPROVAL]** needs the owner's
explicit yes for that step. Base Sepolia test USDC only: this is not mainnet support or production readiness.

## Defects found during preparation, fixed 2026-12-27

| # | Defect | Fix |
|---|---|---|
| D1 | The verifier searched logs 1,900 blocks at a time; the public RPC refuses more than about 200. Any check made more than 200 blocks (about 40 s) after the terms would have failed | Queries of at most 200 blocks, bounded in number ([below](#rpc-use-and-late-checks)); the fake chain enforces the limit |
| D2 | A testnet payment line was prefixed `SIMULATED` | Payment lines carry `TESTNET` or `SIMULATED` and name the chain |
| D3 | The facilitator's refusal reason was discarded | Kept as a short code on the seller's record and audit trail; printed by `serve` and `payments status` |
| D4 | No explorer link | Testnet records print it |

Base Sepolia makes a block about every 0.2 s (measured 2026-12-27). The buyer is
not told the facilitator's reason: the message contract is unchanged, so read it on the shop's side.

## Configuration reference

| Item | Value | Status and source |
|---|---|---|
| Chain ID | `84532` | Verified: [Base docs](https://docs.base.org/base-chain/quickstart/connecting-to-base), and the RPC itself |
| RPC | `https://sepolia.base.org` | Verified, same page ("rate limited", not for production). Serves about 200 blocks per log query |
| Token | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | Verified: [Circle](https://developers.circle.com/stablecoins/usdc-contract-addresses) |
| Token name, version, decimals | `USDC`, `2`, `6` | Verified by reading the contract (preflight) |
| Facilitator | `https://x402.org/facilitator` | Lists x402 v2 `exact` on `eip155:84532` ([supported](https://x402.org/facilitator/supported)). The [docs](https://docs.x402.org/core-concepts/facilitator.md) name it for testnet use but do not print the URL. No published terms, limits or uptime |
| Explorer | `https://sepolia.basescan.org` | Verified: Base docs |
| Faucet | <https://faucet.circle.com>: 20 USDC, once per 2 hours per address | Verified: faucet page |
| Block interval | about 0.2 s | Measured: 1,000 blocks in 200 s |
| Confirmation depth | 25 L2 blocks, about 5 s (not L1 finality) | Fixed in code |
| Authorization expiry | order time + 900 s | Fixed in code |
| Amount | 2.60 USDC expected from the demo items (limit 5.00 per payment, 10.00 per 24 h, wallet 20.00) | Fixed in code and items |
| Buyer address | `<BUYER_ADDRESS>` | Environment: from `create-wallet` |
| Seller address | `<SELLER_ADDRESS>` | Environment: the owner's |
| Seller Agent ID | `<SELLER_AGENT_ID>` | Environment: from registration |
| Facilitator accepts AEN's nonce and lifetime | | **Unconfirmed** |

The published facilitator code ([eip3009.ts](https://raw.githubusercontent.com/x402-foundation/x402/main/typescript/packages/mechanisms/evm/src/exact/facilitator/eip3009.ts))
has no rule on how a nonce is made and no maximum lifetime; it requires `validBefore` at least 6 s ahead and
simulates the transfer in `/verify`. The hosted service may run other code.

Settings live under `examples/personal-assistant/data/` (git-ignored). Buyer, `data/testnet-buyer/.env`, added to
a copy of `.env.example` (port 8094):

```bash
AEN_ASSISTANT_ITEMS=../../items.pay-buyer.json
AEN_PAYMENT_MODE=testnet
AEN_PAYMENT_RPC_URL=https://sepolia.base.org
AEN_PAYMENT_POLICY=payment-policy.json
```

Shop, `data/testnet-shop/.env` (port 8095):

```bash
AEN_ASSISTANT_ITEMS=../../items.pay-shop.json
AEN_PAYMENT_MODE=testnet
AEN_PAYMENT_RPC_URL=https://sepolia.base.org
AEN_PAYMENT_FACILITATOR_URL=https://x402.org/facilitator
AEN_PAYMENT_ADDRESS=<SELLER_ADDRESS>
```

## Wallets

Two separate wallets. The same key works on every EVM chain: **never send either address anything of value.**

| | Buyer | Seller |
|---|---|---|
| Needs a key in AEN | Yes: it signs | No: AEN only needs the address |
| Created by **[APPROVAL]** | `create-wallet` (below) | Recommended: an address from the owner's own wallet app, a new account used for nothing else, so no key is on this machine. Alternative: `create-wallet` with the shop settings (leaves an unused key file) |
| Address check | `create-wallet` prints it; the buyer preflight derives it again from the key file and must show the same | Compare `AEN_PAYMENT_ADDRESS` character by character with the wallet app. It must differ from the buyer's and from `0x…dEaD` |
| Key storage | `data/testnet-buyer/data/wallet.key`, mode 600, **unencrypted**, git-ignored | In the wallet app |
| Funding | Faucet, once, 20 USDC | None |

- Never `cat`, open, copy or screen-share `wallet.key`. No command here prints it.
- No ETH is needed: the facilitator pays gas.
- Only test funds: `testnetCheck.ts wallet <address>` shows Base Sepolia USDC and ETH. It cannot show other
  networks; the owner can look up the address in a mainnet explorer, where it should be empty.
- Mainnet is refused in code: network, token and chain ID are constants, and the policy file rejects others.
- **Do not run `npm run local:reset` or delete `examples/personal-assistant/data`** (the README's cleanup step)
  while anything is unsettled: it destroys the key, the payment records and the Agent IDs.

## Preflight checklist

All read-only. Run from the repository root, with no `AEN_PAYMENT_*` variable set in the shell (it would
override the files).

- [ ] Node 26.13.1, Docker running, `npm ci` done, `scripts/payment-check.sh` passes (simulated)
- [ ] `npx tsx examples/personal-assistant/testnetCheck.ts contract`: all `ok`, otherwise **stop**
      ([what it checks](usdc-verification.md))
- [ ] `npx tsx examples/personal-assistant/testnetCheck.ts rpc` prints `ok`
- [ ] `AEN_AGENT_SETTINGS=data/testnet-shop/.env scripts/payment-preflight.sh`: all `ok` (chain, token,
      facilitator)
- [ ] `AEN_AGENT_SETTINGS=data/testnet-buyer/.env scripts/payment-preflight.sh`: all `ok` (chain, token,
      policy, wallet), and the printed address is `<BUYER_ADDRESS>`
- [ ] `git status --short` shows no file under `data/`
- [ ] The policy names exactly `<SELLER_AGENT_ID>` with `<SELLER_ADDRESS>`, both taken from the shop's owner

## Run

Commands are from the repository root. Lines marked "own terminal" keep running.

**Token check** (FR-029). The agents and the facilitator probe run it themselves immediately before they sign,
send or submit, and refuse if it fails. Run it by hand too, before steps 6, 7, 8, 11 and any buyer `resume`, so
that a problem shows before anything is ordered:

```bash
npx tsx examples/personal-assistant/testnetCheck.ts contract   # all ok, otherwise stop
```

The token is behind an upgradeable proxy. The check shows what was deployed at the moment it ran, nothing more:
the proxy's admin can replace the implementation right after it, or before the transaction is mined. Passing it,
by hand or inside an agent, is not a guarantee ([details](usdc-verification.md)).

### 1. Registry

```bash
npm run local:up   # own terminal
```

Expect `AEN local network is ready`. Sign-in and DNS stay **SIMULATED**; only the payment is on testnet. Data is
kept across restarts.

### 2. Settings

```bash
P=examples/personal-assistant
mkdir -p $P/data/testnet-buyer $P/data/testnet-shop
cp $P/.env.example $P/data/testnet-buyer/.env
sed 's/8094/8095/g' $P/.env.example > $P/data/testnet-shop/.env
chmod 600 $P/data/testnet-buyer/.env $P/data/testnet-shop/.env
npm run -s local:owner -- assistant >> $P/data/testnet-buyer/.env
npm run -s local:owner -- shop >> $P/data/testnet-shop/.env
```

Then append the two settings blocks above with an editor.

### 3. Agents **[APPROVAL: creates two Agent signing keys, not wallets]**

```bash
export BUYER=data/testnet-buyer/.env SHOP=data/testnet-shop/.env
AEN_AGENT_SETTINGS=$SHOP npm run register -w examples/personal-assistant -- --approve-registration
AEN_AGENT_SETTINGS=$BUYER npm run register -w examples/personal-assistant -- --approve-registration
AEN_AGENT_SETTINGS=$SHOP npm run serve -w examples/personal-assistant -- --approve-settlement    # own terminal
AEN_AGENT_SETTINGS=$BUYER npm run serve -w examples/personal-assistant   # own terminal
npm run -s local:dns -- examples/personal-assistant/data/testnet-shop/data/registration.json
npm run -s local:dns -- examples/personal-assistant/data/testnet-buyer/data/registration.json
AEN_AGENT_SETTINGS=$SHOP npm run verify -w examples/personal-assistant
AEN_AGENT_SETTINGS=$BUYER npm run verify -w examples/personal-assistant
```

Each `verify` answers `ACTIVE`. The shop's `serve` prints `Payment: Base Sepolia TESTNET USDC`. If it prints
`SIMULATED local chain`, stop: the mode is wrong. `REGISTRY_UNAVAILABLE`: wait ten seconds.

### 4. Allowlist

```bash
node -p "require('./examples/personal-assistant/data/testnet-shop/data/registration.json').agentId"
```

Copy `payment-policy.example.json` to `data/testnet-buyer/payment-policy.json` and, in an editor, set the
payee's `agentId` to that value and `address` to `<SELLER_ADDRESS>`.

### 5. Buyer wallet and funding **[APPROVAL: key creation] [APPROVAL: faucet]**

```bash
AEN_AGENT_SETTINGS=$BUYER npm run payments -w examples/personal-assistant -- create-wallet --approve-wallet
```

Expect `This CREATES A WALLET` and `Address: 0x…`. The owner requests **once**, by hand, 20 USDC on Base Sepolia
for that address at the faucet. A second request would exceed the cap, and then nothing is signed.

```bash
npx tsx examples/personal-assistant/testnetCheck.ts wallet <BUYER_ADDRESS>
```

Expect `test USDC: 20`. Then run both preflights (checklist).

### 6. Facilitator probe **[APPROVAL: signing]**

Run the token check first.

See [below](#facilitator-compatibility-test). Continue only on `verdict: ACCEPTED`.

### 7. Refusals first **[APPROVAL: a buy command; nothing is signed if the limit holds]**

Run the token check first.

Set `maxPerPaymentCents` to `100` in the policy, run the buy command of step 8, and expect
`no order placed: paying would be refused (… over your limit …)`. Restore `500`. The command carries
`--approve-payment`: if the limit was not lowered correctly, it pays.

### 8. Order and pay **[APPROVAL: signing and a testnet transaction]**

Run the token check first.

```bash
AEN_AGENT_SETTINGS=$BUYER npm run buy -w examples/personal-assistant -- --product sticker-pack --approve-payment
```

Negotiation, terms, signature and submission follow without further prompts. Expect, in order:

```text
as buyer: seller <SELLER_AGENT_ID> selected
SIMULATED as buyer: … negotiation AGREED
SIMULATED as buyer: order PLACED <ORDER_ID>: sticker-pack at 2.60 USD
SIMULATED as buyer: order notice (order contract v1, not the payment status): Not paid. …
TESTNET as buyer: payment: paid 2.60 USDC on Base Sepolia TESTNET (eip155:84532), transaction 0x… https://sepolia.basescan.org/tx/0x…. Not delivered
```

The `SIMULATED` lines describe the goods and the order, which are simulated. 25 blocks take about 5 s and the
buyer waits up to 60 s, so `paid` is the expected result. On `2.60 USDC not confirmed`, wait a minute, then:

```bash
AEN_AGENT_SETTINGS=$BUYER npm run payments -w examples/personal-assistant -- resume --approve-resume   # [APPROVAL]: may resend
```

`resume` reads the chain first. If the seller holds nothing or reports a proven failure it sends the **same**
authorization again.

### 9. Verify on both sides

```bash
AEN_AGENT_SETTINGS=$BUYER npm run payments -w examples/personal-assistant -- status
AEN_AGENT_SETTINGS=$SHOP npm run payments -w examples/personal-assistant -- status
npx tsx examples/personal-assistant/testnetCheck.ts records examples/personal-assistant/data/testnet-buyer/data
npx tsx examples/personal-assistant/testnetCheck.ts records examples/personal-assistant/data/testnet-shop/data
npx tsx examples/personal-assistant/testnetCheck.ts tx <HASH>
```

Pass only if all hold:

- Buyer says `paid`, shop says `SETTLED (TESTNET, eip155:84532)`: each from its own chain read, not the
  facilitator's word.
- Both show the same transaction hash and explorer link; `records` shows them labelled `TESTNET`, with events carrying the
  same order and negotiation IDs.
- `tx` shows `status success`, `from` the buyer, `to` the seller, `value 2.6`, and the `nonce` and `validBefore`
  of the records.

### 10. Final state

The order stays `PLACED`, and `order-v1` still says `Not paid`: payment is a separate record (D-072). Paid never
means delivered. Orders are in memory, so stopping the shop forgets the order but not the payment.

### 11. Lost answer (AC-04) **[APPROVAL: a second testnet transaction]**

Run the token check, before `buy` and again before `resume`. Buy again, press Ctrl+C as soon as the `order notice` line appears, wait a minute and run `payments resume --approve-resume`.
If the `payment:` line was already printed, the interruption came too late and nothing was tested: repeating
needs a new approval. Expect `paid`, one transaction for the order, and one `PAYMENT_AUTHORIZED` event.

### 12. Record and stop

Put hashes, labels, times and results in [acceptance](checklists/acceptance.md). Run `scripts/payment-check.sh`,
gitleaks, and `git status` (AC-06). Stop the three terminals with Ctrl+C. Keep `data/`.

## Facilitator compatibility test

| Stage | What | Needs | Shows |
|---|---|---|---|
| A (done) | `/supported` and the published source | Read-only | Network and scheme are listed; no nonce or lifetime rule in the published code |
| B | `/verify` only, with AEN's nonce derivation and 900 s lifetime | **[APPROVAL: signing]**, funded wallet (verify simulates the transfer) | Whether it accepts them, and why not |
| C | Step 8 | **[APPROVAL: transaction]** | Submission, preservation and independent verification |

```bash
AEN_AGENT_SETTINGS=examples/personal-assistant/data/testnet-buyer/.env \
AEN_PAYMENT_FACILITATOR_URL=https://x402.org/facilitator \
npx tsx examples/personal-assistant/facilitatorProbe.ts --pay-to <SELLER_ADDRESS> --approve-signing
```

It signs 0.01 USDC to an allowlisted address and calls `/verify`, never `/settle`. The signature is live for 15
minutes and the facilitator holds it: the worst case is 0.01 test USDC moving to the seller, outside the 24-hour
count.

**Balance (FR-024).** Before signing, the probe reads the wallet's test USDC from the chain. It signs nothing if
the balance is over 20 USDC or cannot be read.

**Output.** As soon as it has signed, and before it sends anything, the probe prints `payer`, `recipient`,
`amount`, `nonce`, `validAfter` and `validBefore`; then `verdict` and `reason` (a short code, or the HTTP status).
No key, signature or signed payload is printed or saved. The probe writes nothing to disk, so **copy this
output** into the T021 record, also when the run was interrupted. Once the values are printed, treat the
authorization as usable until `validBefore`, whatever follows.

| `verdict` | When | Meaning |
|---|---|---|
| `ACCEPTED` | A successful reply with `isValid: true` | `/verify` accepted it |
| `NOT_ACCEPTED` | A readable `isValid: false` below status 500 | An explicit refusal by `/verify`. It does not revoke the signature |
| `UNCERTAIN` | A 5xx, an unreadable reply, a reply with no verdict (for example a rate limit), a timeout or network failure (`NO_ANSWER`) | Neither accepted nor refused. The signature may have reached the facilitator |

Continue only on `ACCEPTED`. On either of the others, stop.

**What `ACCEPTED` proves:** at that moment the facilitator's `/verify` accepted this one authorization: AEN's
signature format, an order-derived nonce, a 900-second lifetime, Base Sepolia and the USDC contract.

**What it does not prove:** that `/settle` accepts it, that the facilitator has gas or will broadcast, that a
transaction is mined, or that AEN's own check of the chain passes. Only step 8 shows those.

**What a rejection cannot tell you.** The published facilitator's verification code checks neither the nonce's
format nor a maximum lifetime, so it has no reason code for either. If the hosted service refuses for one of
them, it may give a general code, or fail in a way that shows here as `UNCERTAIN`. `…valid_before` means expired
or about to expire (under 6 s), not "too long". `…nonce_already_used` means spent, not badly formed. Do not
conclude that the nonce or the lifetime is incompatible from an outcome that does not say so.

**Repeating the probe** needs a new, explicit approval: each run signs a fresh authorization with a new nonce and
expiry, and the earlier one stays usable until its own `validBefore`.

**Checking an authorization afterwards** (read-only, no key). The explorer's page and tab names below have not
been checked.

1. Wait until a minute after `validBefore`.
2. On the [token contract](https://sepolia.basescan.org/address/0x036CbD53842c5426634e7929541eC2318f3dCF7e), read
   through the proxy: `authorizationState(authorizer, nonce)` with the printed `payer` and `nonce`.
3. `false`: it was not used, and after `validBefore` it no longer can be. Done.
4. `true`: it was **used or canceled**, and this call does not say which. A canceled authorization moves no
   tokens, so it **never appears in the payer's transfer history**; an empty history settles nothing.
5. Find the event, in the token contract's event logs, filtered by these topics:
   - topic0, `AuthorizationUsed`: `0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5`
   - topic0, `AuthorizationCanceled`: `0x1cdd46ff242716cdaa72d159d339a485b3438398348d68f09d7c8c0a59353d81`
   - topic1: the payer address, left-padded to 32 bytes; topic2: the nonce

   `AuthorizationCanceled` means canceled: nothing moved under this authorization. `AuthorizationUsed` means used:
   the same transaction has the `Transfer`.
6. For a used one, `testnetCheck.ts tx <HASH>` prints `from`, `to`, `value`, `validBefore` and `nonce` **only for
   a direct USDC `transferWithAuthorization` call**. For any other transaction it stops before them and says to
   check the logs: then compare the `AuthorizationUsed` topics and the `Transfer` log in the explorer.
7. If neither event can be found, record "used or canceled, not determined". Do not infer either from balances or
   transfer history.

- **Nonce and expiry preserved:** both are inside the signed data, so a changed one makes the token refuse the
  transfer. Stage C confirms it: `tx <HASH>` shows the same `nonce` and `validBefore`.
- **Expected transfer:** `tx` shows the sender (compare with the `signers` in `/supported`), payer, payee, value.
- **Claim against proof:** a facilitator success leaves the record `SUBMITTED`, with the hash shown as `claimed by
  the facilitator, unproven`. Only the agent's own chain read makes it `SETTLED`.
- **If refused: stop.** Record the probe output. Do not run a seller-side facilitator or fund a facilitator
  wallet without a new owner decision.

## If something is uncertain or fails

| Symptom | Do | Do not |
|---|---|---|
| `not confirmed (SUBMITTED` or `UNKNOWN)` | Stop buying. Look first with `testnetCheck.ts records` (read-only): authorization used or not, and any claimed hash | Work around the refusal of `buy` (another data directory or wallet): a second authorization could pay twice |
| Still not used | Wait until "usable until" plus a minute, then the token check and `payments resume` on both sides (buyer: `--approve-resume`); expect `not paid` | Submit anything by hand |
| Used, but not `SETTLED` | Stop the agents with Ctrl+C. Check the transaction in the explorer and record it | Treat it as unpaid |
| `the seller reports FACILITATOR_REFUSED` | Stop and report, with the reason from the shop's `payments status`. Nothing was broadcast by that call | Run `resume`: it sends the authorization again |
| `not paid, nothing signed: the USDC contract …` or `Not sent: the USDC contract …` | Stop. Run the token check. A read failure: retry later. A changed value: repeat the review | Change the pinned values to make it pass |
| Shop's `status`: `not sent to the facilitator: the USDC contract check failed` | The same. The buyer sees `FACILITATOR_REFUSED`; after the check passes, `resume` may send the same authorization | Sign a new one |
| `REVERTED` | Check balance and the transaction; `resume` sends the same authorization | Sign a new one |
| `VERIFICATION_PENDING`, `CHECKS_STOPPED`, RPC errors or rate limit | Everything stays held. Wait, then run `payments resume` | Treat it as unpaid; change records or delete `data/` |
| Order canceled or expired locally | Remember the signature is still usable until expiry | Call it revoked |

Stopping the agents stops AEN from submitting. It does not revoke a signature already sent.

## RPC use and late checks

| Bound | Value |
|---|---|
| Log queries for one check | at most 4, each at most 200 blocks |
| State reads for one check | about 1 + log2 of the blocks since the terms (about 25 after a day) |
| HTTP 429 | 3 retries after 0.5, 1 and 2 s, or the server's `Retry-After` up to 5 s; then the check fails |
| Seller's automatic checks of one payment | after a failure or incomplete search: 5 s, doubling to 5 min; stop after 10 in a row (about 20 min) |
| Buyer's wait | 60 s, pausing longer after each incomplete check |
| Unpaid order with nothing submitted | two reads to release stock, retried no more than every 5 min until they succeed |

An incomplete check changes nothing: the record keeps its state and counts against the limit, the seller keeps
the stock and refuses cancellation, and no other authorization is signed for the order. Only token state read at
depth, or a logged event, can end it. `payments resume` or a restart checks again.

The trade-off: a payment or revocation logged more than 40 s after the terms is located with old token state. An
endpoint that does not keep it leaves that check pending (`testnetCheck.ts rpc` tests for about a day).

## One unresolved purchase per seller and product

While a payment for a product from a seller is not proven settled or expired, `buy` places no other order for
that product from that seller (`no order placed: … could pay twice`), and no second authorization is signed. It
reads the chain first. This includes a facilitator refusal: the signed authorization can still be used until it
expires. Other products and other sellers are unaffected. `payments -- status` names the order.

## Approval flags

A testnet command below refuses to do anything without its own flag. Add it only after the owner approved that
action. A flag lets a command start and nothing more: network, limit, allowlist and verification checks still apply.

| Command | Flag |
|---|---|
| `register` | `--approve-registration` |
| `serve` of an agent that takes payment (it submits to the facilitator when a buyer pays) | `--approve-settlement` |
| `payments -- create-wallet` | `--approve-wallet` |
| `buy` by an agent with a payment policy | `--approve-payment` |
| `payments -- resume` by an agent with a payment policy (may resend a signed authorization) | `--approve-resume` |
| `facilitatorProbe.ts` | `--approve-signing` |

Free: `payments -- status` and `preflight`, a seller-only `resume` (reads), `status`, `verify`, `testnetCheck.ts`.
A payment marked `VERIFICATION_PENDING` is listed, with its order ID, by `payments -- status` on either side.

## Actions that need the owner's explicit approval

1. Registering the two Agents (creates their signing keys).
2. Creating the buyer wallet; creating or naming the seller address.
3. The faucet request.
4. The facilitator probe (signs).
5. The first testnet payment (step 8).
6. The second payment for AC-04 (step 11).
7. Any change of facilitator or RPC provider, any commit, push or merge.
