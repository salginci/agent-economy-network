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
