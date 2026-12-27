# Research and Phase 0 verification (2026-12-27)

Methods: **doc** = vendor or protocol documentation, **source** = published source code, **chain** = a
read-only public RPC query (no wallet, signature or transaction). No payment has been attempted, so nothing
here proves a working integration.

## Verification results

| Assumption | Result | Evidence |
|---|---|---|
| Network | Confirmed: chain ID 84532 | chain; [Base](https://docs.base.org/get-started/connect-to-base) |
| Token `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | Confirmed: name `USDC`, version `2`, 6 decimals, `authorizationState` answers | chain; [Circle addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses.md); [x402 default assets](https://raw.githubusercontent.com/x402-foundation/x402/main/typescript/packages/mechanisms/evm/src/defaultAssets.ts) |
| Transfer authorization | EIP-3009. Valid only while `validAfter < block time < validBefore`, both strict. `AuthorizationUsed` and `AuthorizationCanceled` events; one state per (payer, nonce). Pause and blacklist can revert | source: [EIP3009.sol](https://raw.githubusercontent.com/circlefin/stablecoin-evm/master/contracts/v2/EIP3009.sol), [FiatTokenV2_2.sol](https://raw.githubusercontent.com/circlefin/stablecoin-evm/master/contracts/v2/FiatTokenV2_2.sol); [EIP-3009](https://eips.ethereum.org/EIPS/eip-3009) (draft). Master branch, not matched to the deployed bytecode |
| Facilitator supports the network and scheme | Confirmed: x402 v2 `exact` on `eip155:84532` | [supported](https://x402.org/facilitator/supported); [docs](https://docs.x402.org/core-concepts/facilitator.md) (testnet and development use) |
| Order-derived nonce | Accepted by the published code: no format or randomness check. x402 text and EIP-3009 describe random nonces; ours is unique and needs a signature to use | source: [facilitator eip3009.ts](https://raw.githubusercontent.com/x402-foundation/x402/main/typescript/packages/mechanisms/evm/src/exact/facilitator/eip3009.ts) |
| 15-minute lifetime | Accepted by the published code: no maximum; requires `validBefore ≥ now + 6 s` | same |
| Official x402 client can sign for us | **No**: it chooses a random nonce and its own `validBefore`. AEN signs with an EVM library instead | source: [client eip3009.ts](https://raw.githubusercontent.com/x402-foundation/x402/main/typescript/packages/mechanisms/evm/src/exact/client/eip3009.ts) |
| Facilitator API | `POST /verify`, `POST /settle` with `{x402Version, paymentPayload, paymentRequirements}`. A lost or timed-out settle is indeterminate; `settlement_pending` returns a transaction hash | source: [client](https://raw.githubusercontent.com/x402-foundation/x402/main/typescript/packages/core/src/http/httpFacilitatorClient.ts) |
| Finality | Inclusion about 200 ms (reorg "near 0%"), L1 batch about 2 min (no reorg ever reported), L1 finality about 20 min. `safe` and `finalized` tags exist; observed lag about 80 s and 20 min | [finality](https://docs.base.org/specifications/transactions/transaction-finality), [RPC](https://docs.base.org/base-chain/api-reference/rpc-overview), chain |
| Block time | 200 ms on Base Sepolia since 2026-10-21 | [Denim](https://docs.base.org/upgrades/denim/overview.md) |
| Public RPC | Rate limited, best effort. **Correction (observed 2026-12-27):** `sepolia.base.org` refuses an `eth_getLogs` range over about 200 blocks (HTTP 413, "limited to a 200 range"), not 2,000. The verifier queries at most 200 blocks at a time, and locates a later event by historical `authorizationState` reads (2026-12-27). That needs old state, which this endpoint served 500,000 blocks back; it publishes no promise to | [eth_getLogs](https://docs.base.org/base-chain/api-reference/ethereum-json-rpc-api/eth_getLogs) |
| Library versions | `viem` 2.58.15 latest; `@x402/evm` 2.35.0. Neither declares a Node engine; Node 26 is **unverified** until Phase 1 | [npm viem](https://registry.npmjs.org/viem/latest) |

The deployed token was checked against published source: [USDC verification](usdc-verification.md).

## Not verifiable without a testnet payment

| Item | Risk | Minimal alternative if it fails |
|---|---|---|
| The hosted `x402.org` facilitator behaves like the published code (nonce, lifetime) | It could refuse our payload. No rate limit, terms or uptime is published | A small facilitator run by the seller behind the same port. It needs a test-ETH key on the seller: **an owner decision, not taken** |
| The deployed token accepts our signature | Low: standard EIP-3009 | Adjust signing; no design change |

**Blockers for local and simulated work: none.** Both rows are checked first in the testnet phase.

## Payment evidence a party verifies

For one order, from its own RPC: chain ID 84532; a receipt with status success, at or below the confirmation
depth, containing from the USDC contract **both** `AuthorizationUsed(payer, nonce)` and
`Transfer(payer, payTo, amount)`. Nothing from the facilitator or counterpart counts. A used nonce with no
matching transfer (canceled, or different terms) is not payment.

## Revoking a signed authorization

Source: [EIP3009.sol](https://raw.githubusercontent.com/circlefin/stablecoin-evm/master/contracts/v2/EIP3009.sol),
[FiatTokenV2_2.sol](https://raw.githubusercontent.com/circlefin/stablecoin-evm/master/contracts/v2/FiatTokenV2_2.sol).
Chain (2026-12-27): the deployed Base Sepolia implementation `0xd74cc5d436923b8ba2c179b4bca2841d8a52c5b5`
contains both `cancelAuthorization` forms, the `CancelAuthorization` type hash and the `AuthorizationCanceled`
event.

| Question | Answer |
|---|---|
| Can the buyer revoke? | Yes: `cancelAuthorization(authorizer, nonce, signature)`, while the nonce is unused |
| Permissionless? | **Anyone may send the transaction and pay its gas**, but it needs the payer's signature over `CancelAuthorization(address authorizer,bytes32 nonce)`. Without the payer's key nobody can revoke |
| How is it verified? | `authorizationState` becomes `true` for a used **and** a canceled nonce, so it is not enough alone. An `AuthorizationCanceled(authorizer, nonce)` log at 25 blocks' depth proves revocation |
| Race with submission | Both consume the same nonce. The first included wins and the other reverts. Asking to revoke guarantees nothing until the canceled event is confirmed. The holder of the authorization can submit first |
| Buyer offline | Nothing can be revoked. Only `validBefore` (at most 15 minutes after order placement) ends the risk |

**Not used by AEN in this feature.** The facilitator API has only `verify` and `settle`, and the buyer wallet
holds no ETH for gas. Sending a revocation would need a new broadcast path: a separate owner decision. AEN
does recognize a revocation made by other tools.

## Confirmation depth (approved by the owner)

**25 Base Sepolia L2 blocks** (about 5 seconds) for the initial testnet demo. This is L2 depth, not Ethereum L1
finality, which is not required here. The `safe` tag (about 1 to 2 minutes) was the stronger alternative.

## Fit of x402

x402 gives a standard signed-transfer format and a gas-paying facilitator. It does **not** give the order link,
spending limits, confirmation rules for this method, independent verification, refunds or disputes.
Alternatives considered earlier: x402 over HTTP `402` (a second, unsigned endpoint); the x402 A2A transport
(different task model; published variants disagree); a buyer-broadcast transfer (needs gas, no order link);
escrow (see [lifecycle](payment-lifecycle.md)).

## Deferred

CDP: server-wallet policies show no typed-data or cumulative limits in the pages read
([policies](https://docs.cdp.coinbase.com/server-wallets/v2/using-the-wallet-api/policies/overview)); Spend
Permissions need a smart account. Re-examine when CDP is taken up. AP2: not evaluated; the owner policy is not
an AP2 mandate.
