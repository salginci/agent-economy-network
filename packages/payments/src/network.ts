// SPDX-License-Identifier: Apache-2.0
// The only network and token there are (Feature 009 T002; D-073). Nothing here is configurable: another
// network needs a code change and a new decision. Base Sepolia test USDC has no intended real value.
export const NETWORK = 'eip155:84532';
export const CHAIN_ID = 84532;
export const USDC_ADDRESS = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
/** The token's EIP-712 domain, confirmed by a read-only chain query (research.md). */
export const USDC_DOMAIN = {
  name: 'USDC',
  version: '2',
  chainId: CHAIN_ID,
  verifyingContract: USDC_ADDRESS,
} as const;
/** L2 blocks that must be on top of a block before it counts (FR-025). Not Ethereum L1 finality. */
export const CONFIRMATION_DEPTH = 25n;

export class PaymentError extends Error {
  public constructor(
    public readonly code: string,
    message: string = code,
  ) {
    super(message);
    this.name = 'PaymentError';
  }
}

export const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function assertNetwork(network: string, asset: string): void {
  if (network !== NETWORK) throw new PaymentError('NETWORK_MISMATCH', 'only Base Sepolia');
  if (!sameAddress(asset, USDC_ADDRESS))
    throw new PaymentError('ASSET_MISMATCH', 'only Base Sepolia test USDC');
}

/** What payment output is labelled with. The contract's `LIVE` means the public testnet, never mainnet. */
export type PaymentMode = 'TESTNET' | 'SIMULATED';
export const modeOf = (truthLabel: 'LIVE' | 'SIMULATED'): PaymentMode =>
  truthLabel === 'LIVE' ? 'TESTNET' : 'SIMULATED';
export const chainText = (truthLabel: 'LIVE' | 'SIMULATED'): string =>
  truthLabel === 'LIVE'
    ? `Base Sepolia TESTNET (${NETWORK})`
    : `the SIMULATED chain (stand-in for ${NETWORK})`;
/** Only a testnet transaction has a public record to link to. */
export const explorerUrl = (
  truthLabel: 'LIVE' | 'SIMULATED',
  transaction: string,
): string | undefined =>
  truthLabel === 'LIVE' ? `https://sepolia.basescan.org/tx/${transaction}` : undefined;

/**
 * What the test USDC proxy ran when its source was verified (2026-12-27, specs/009-agent-payments/
 * usdc-verification.md). The verifier's reasoning holds for this code; the proxy's admin can replace it.
 */
export const VERIFIED_TOKEN = {
  /** The proxy that was reviewed: the configured token address must be this one. */
  proxy: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  /** keccak256 of the deployed bytecode at each address. */
  proxyCodeHash: '0xedc5281a85c0efecd49999a1ef668390c59b88702f2d4a07029d7f5d63059d6c',
  implementation: '0xd74cc5d436923b8ba2c179b4bca2841d8a52c5b5',
  implementationCodeHash: '0x1254951e5483b882fd5def9452f58fe786eb3380c0bf9bb2744fa21a0a97a16c',
  library: '0xba3b60c21e28c41df4babd90f228e1d368627da6',
  libraryCodeHash: '0x0855e691adf48a1a47437ec347119ebfea7d3997af9a17f253178569753665c0',
  /** Where the proxy (ZeppelinOS) keeps its implementation's address. */
  implementationSlot: '0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3',
} as const;
