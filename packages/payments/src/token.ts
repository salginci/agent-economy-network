// SPDX-License-Identifier: Apache-2.0
// Is the token still the code that was reviewed? Asked immediately before anything is signed or submitted
// (FR-029). It fails closed. It says what was deployed when it was read and nothing about later: the proxy's
// admin can replace the implementation right afterwards.
import type { PaymentTruthLabel } from '@aen/agent-sdk';
import { keccak256 } from 'viem';
import type { ChainReader } from './chain.js';
import { CHAIN_ID, PaymentError, USDC_ADDRESS, VERIFIED_TOKEN, sameAddress } from './network.js';

export type TokenPins = Record<keyof typeof VERIFIED_TOKEN, string>;

/** What the SIMULATED chain serves as code. It is not bytecode: only its hash matters. */
export const STAND_IN_CODE = {
  proxy: '0x5100',
  implementation: '0x5101',
  library: '0x5102',
} as const;

/**
 * Testnet is held to the reviewed values. A simulated run, which can only reach a chain on this machine, is
 * held to the stand-in's: the same check, with no way to turn it off.
 */
export const tokenPins = (truthLabel: PaymentTruthLabel): TokenPins =>
  truthLabel === 'LIVE'
    ? VERIFIED_TOKEN
    : {
        ...VERIFIED_TOKEN,
        proxyCodeHash: keccak256(STAND_IN_CODE.proxy),
        implementationCodeHash: keccak256(STAND_IN_CODE.implementation),
        libraryCodeHash: keccak256(STAND_IN_CODE.library),
      };

export interface TokenFinding {
  readonly what: string;
  readonly found: string;
  readonly ok: boolean;
}

/** Reads the chain ID, the implementation the proxy points to and the three code hashes. Throws if any read fails. */
export async function inspectToken(chain: ChainReader, pins: TokenPins): Promise<TokenFinding[]> {
  const compare = (what: string, found: string, wanted: string): TokenFinding => ({
    what,
    found,
    ok: found.toLowerCase() === wanted.toLowerCase(),
  });
  // Asked afresh, not remembered from an earlier read.
  const chainId = await chain.chainId();
  const slot = await chain.storageAt(USDC_ADDRESS, pins.implementationSlot);
  const implementation = `0x${slot.slice(-40)}`;
  const codeHash = async (address: string) =>
    keccak256((await chain.codeAt(address)) as `0x${string}`);
  const [proxy, code, library] = await Promise.all([
    codeHash(USDC_ADDRESS),
    codeHash(pins.implementation),
    codeHash(pins.library),
  ]);
  return [
    compare('chain ID', String(chainId), String(CHAIN_ID)),
    {
      what: 'proxy address',
      found: USDC_ADDRESS,
      ok: sameAddress(USDC_ADDRESS, pins.proxy),
    },
    compare('implementation', implementation, pins.implementation),
    compare('proxy code hash', proxy, pins.proxyCodeHash),
    compare('implementation code hash', code, pins.implementationCodeHash),
    compare('library code hash', library, pins.libraryCodeHash),
  ];
}

/** Throws TOKEN_UNVERIFIED unless every value matches. The message never holds the RPC URL or its answer. */
export async function assertVerifiedToken(
  chain: ChainReader,
  truthLabel: PaymentTruthLabel,
): Promise<void> {
  let findings: TokenFinding[];
  try {
    findings = await inspectToken(chain, tokenPins(truthLabel));
  } catch {
    throw new PaymentError('TOKEN_UNVERIFIED', 'the USDC contract could not be read');
  }
  const wrong = findings.filter((f) => !f.ok).map((f) => f.what);
  if (wrong.length > 0)
    throw new PaymentError(
      'TOKEN_UNVERIFIED',
      `the USDC contract is not the reviewed one (${wrong.join(', ')})`,
    );
}
