# Base Sepolia test USDC: what was verified (2026-12-27)

The verifier relies on one property of the token: an authorization's "used" flag only ever goes from false to
true. This holds for the code below. It is **not** a promise about the future: the proxy's admin can replace it.

## Evidence

All chain reads are read-only, from `https://sepolia.base.org`.

| Item | Value |
|---|---|
| Proxy `FiatTokenProxy` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, code hash `0xedc5281a85c0efecd49999a1ef668390c59b88702f2d4a07029d7f5d63059d6c`; [Sourcify](https://sourcify.dev/server/v2/contract/84532/0x036CbD53842c5426634e7929541eC2318f3dCF7e) `exact_match` |
| Implementation slot | `0x7050c9e0…ed3f8c3` (ZeppelinOS; the EIP-1967 slot is empty); `implementation()` agrees |
| Proxy admin | `0xd48f3032f64e3127883fda62bc2c47c698d6baf7` |
| Implementation `FiatTokenV2_2` | `0xd74cc5d436923b8ba2c179b4bca2841d8a52c5b5`, code hash `0x1254951e5483b882fd5def9452f58fe786eb3380c0bf9bb2744fa21a0a97a16c`; [Sourcify](https://sourcify.dev/server/v2/contract/84532/0xd74cc5d436923b8ba2c179b4bca2841d8a52c5b5) `match` (partial) |
| Library `SignatureChecker` (delegate-called) | `0xba3b60c21e28c41df4babd90f228e1d368627da6`, code hash `0x0855e691adf48a1a47437ec347119ebfea7d3997af9a17f253178569753665c0`; Sourcify `exact_match` |

- **Partial match, explained:** the deployed and recompiled implementation have the same length and differ in 31
  bytes, all inside the compiler's metadata trailer (from byte 23411). The executable code is identical. Solidity
  0.6.12, optimizer on. The recompilation is Sourcify's; it was not repeated locally.
- **Source:** the 19 Circle files of the implementation and the 3 of the library are byte-identical to
  [circlefin/stablecoin-evm](https://github.com/circlefin/stablecoin-evm) `v2.2.0` (commit
  `405efc100c016ed1a437063b6274b4e24ea7b8b1`); its 4 OpenZeppelin files to `openzeppelin-contracts` `v3.4.0`.
- **The flag:** `_authorizationStates` is private and written in two places in `EIP3009.sol`, both `= true`
  (use and cancellation). There is no `delete` and no other assignment.
- **No way around it in this code:** the implementation has two `DELEGATECALL`s, to the library named above,
  whose code has no `SSTORE`, `CALL`, `DELEGATECALL` or `SELFDESTRUCT`. Neither has `CALLCODE` or `SELFDESTRUCT`.
- **Events:** `AuthorizationUsed` or `AuthorizationCanceled`, authorizer and nonce indexed. In an existing
  testnet transfer (`0xcbde3f5e…8cf10`) `AuthorizationUsed` precedes `Transfer`, and `authorizationState` is
  false one block before and true at its block and now.
- **Validity:** `validAfter < block.timestamp < validBefore`, both bounds excluded.

## At runtime

The buyer checks immediately before signing and again before it sends the authorization; the seller immediately
before it calls the facilitator; the probe before it signs. Each check reads the chain ID, the implementation
slot and the code of proxy, implementation and library. If any read fails or differs, nothing is signed or sent.
`payments -- preflight` reports the same.

**Limit:** the proxy can be upgraded after a check, including between the check and the block that mines the
transfer. The check narrows that window; it does not close it.

## By hand

```bash
npx tsx examples/personal-assistant/testnetCheck.ts contract
```

Read-only. Every line must say `ok`. On any `FAIL`, **do not pay**: the implementation was replaced or the
endpoint answers differently, and this review must be repeated.

## To repeat the review

1. `eth_getStorageAt` of the proxy at the implementation slot, and `eth_getCode` of proxy, implementation and each
   linked library; hash each with keccak256.
2. Fetch `https://sourcify.dev/server/v2/contract/84532/<address>?fields=all`. Require a runtime match, compare
   `onchainBytecode` with the RPC's answer and explain every difference from `recompiledBytecode`.
3. Compare every source file with the tagged release it claims to be.
4. Search all sources for writes to `_authorizationStates`, `sstore`, `delegatecall` and `selfdestruct`, and scan
   the deployed opcodes.
5. Update `VERIFIED_TOKEN` in `packages/payments/src/network.ts` only after this passes and the owner accepts it.
