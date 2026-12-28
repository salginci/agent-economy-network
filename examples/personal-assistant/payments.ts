// SPDX-License-Identifier: Apache-2.0
// This agent's payment settings (Feature 009 T014). Off unless AEN_PAYMENT_MODE is set. Testnet or a local
// SIMULATED chain only. The owner writes the policy and funds the wallet; nothing here does either.
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { PaymentRef, PaymentRequest, PaymentResponsePayload } from '@aen/agent-sdk';
import {
  MAX_WALLET_ATOMIC,
  PaymentError,
  USDC_DOMAIN,
  assertVerifiedToken,
  checkEndpoint,
  createBuyerPayments,
  createSellerPayments,
  ephemeralSigner,
  loadKeySigner,
  loadPolicy,
  modeOf,
  openPaymentStore,
  rpcChain,
  supportsBaseSepolia,
  x402Facilitator,
  type PaymentStore,
} from '@aen/payments';
import { isAddress } from 'viem';
import type { ForSaleItem } from './items.js';

/** Payment demo products are priced 1.00 to 5.00 (FR-022). Prices are never scaled. */
const MIN_PRICE_CENTS = 100;
const MAX_PRICE_CENTS = 500;

export type Setting = (name: string) => string | undefined;

export interface PaymentSettings {
  readonly truthLabel: 'LIVE' | 'SIMULATED';
  readonly rpcUrl: string;
  /** Present on an agent that is paid. */
  readonly seller?: { readonly payTo: string; readonly facilitatorUrl: string };
  /** Present on an agent that pays. */
  readonly buyer?: { readonly policyFile: string };
}

/** Undefined when payments are off. A half-configured agent does not start. */
export function paymentSettings(setting: Setting, baseDir: string): PaymentSettings | undefined {
  const mode = setting('AEN_PAYMENT_MODE');
  if (mode === undefined || mode === '') return undefined;
  if (mode !== 'simulated' && mode !== 'testnet')
    throw new PaymentError('BAD_MODE', 'AEN_PAYMENT_MODE is simulated or testnet');
  const truthLabel = mode === 'testnet' ? 'LIVE' : 'SIMULATED';
  const required = (name: string): string => {
    const value = setting(name)?.trim();
    if (value === undefined || value === '')
      throw new PaymentError('MISSING_SETTING', `${name} is required when payments are on`);
    return value;
  };
  const payTo = setting('AEN_PAYMENT_ADDRESS')?.trim();
  const policy = setting('AEN_PAYMENT_POLICY')?.trim();
  if (payTo !== undefined && payTo !== '' && !isAddress(payTo))
    throw new PaymentError('BAD_ADDRESS', 'AEN_PAYMENT_ADDRESS is not a valid address');
  return {
    truthLabel,
    rpcUrl: checkEndpoint(required('AEN_PAYMENT_RPC_URL'), truthLabel),
    ...(payTo === undefined || payTo === ''
      ? {}
      : {
          seller: {
            payTo,
            facilitatorUrl: checkEndpoint(required('AEN_PAYMENT_FACILITATOR_URL'), truthLabel),
          },
        }),
    ...(policy === undefined || policy === ''
      ? {}
      : { buyer: { policyFile: path.resolve(baseDir, policy) } }),
  };
}

/**
 * What `serve` prints about its own truth. Goods and delivery are always simulated; payment is labelled by the
 * mode of an agent that pays or is paid.
 */
export function serveBanner(settings: PaymentSettings | undefined, takesPayment: boolean): string {
  if (settings === undefined || (settings.buyer === undefined && !takesPayment))
    return 'SIMULATED goods, payment and delivery. "LIVE" in protocol messages describes the exchange only.';
  const payment =
    settings.truthLabel === 'LIVE'
      ? 'Base Sepolia TESTNET USDC, no real value'
      : 'SIMULATED local chain';
  return `SIMULATED goods and delivery. Payment: ${payment}. Not mainnet.`;
}

export function checkDemoPrices(forSale: readonly ForSaleItem[]): void {
  for (const item of forSale)
    if (item.floorCents < MIN_PRICE_CENTS || item.listCents > MAX_PRICE_CENTS)
      throw new PaymentError(
        'PRICE_OUT_OF_RANGE',
        `${item.productId}: an agent that takes payment sells from 1.00 to 5.00 only`,
      );
}

/** Simulated and testnet records are never mixed, nor counted against each other's limits. */
export const paymentStore = (dataDir: string, settings: PaymentSettings): PaymentStore =>
  openPaymentStore(
    path.join(
      dataDir,
      settings.truthLabel === 'LIVE' ? 'payments.sqlite' : 'payments-simulated.sqlite',
    ),
  );

export const walletKeyFile = (dataDir: string): string => path.join(dataDir, 'wallet.key');

export function sellerPayments(
  settings: PaymentSettings & { seller: NonNullable<PaymentSettings['seller']> },
  store: PaymentStore,
  agentId: string,
) {
  return createSellerPayments({
    store,
    chain: rpcChain(settings.rpcUrl),
    facilitator: x402Facilitator(settings.seller.facilitatorUrl),
    payTo: settings.seller.payTo,
    truthLabel: settings.truthLabel,
    agentId,
    onFacilitatorProblem: (orderId, state, reason) =>
      process.stderr.write(
        `${modeOf(settings.truthLabel)} payment for order ${orderId} is ${state}: facilitator says ${reason}\n`,
      ),
    onError: (error) =>
      process.stderr.write(
        `payment error: ${error instanceof Error ? error.message : 'unknown'}\n`,
      ),
  });
}

export function buyerPayments(
  settings: PaymentSettings & { buyer: NonNullable<PaymentSettings['buyer']> },
  store: PaymentStore,
  agentId: string,
  dataDir: string,
  send: (ref: PaymentRef, request: PaymentRequest) => Promise<PaymentResponsePayload>,
) {
  return createBuyerPayments({
    store,
    chain: rpcChain(settings.rpcUrl),
    // A simulated run never touches the wallet file: nothing it signs can move funds.
    signer:
      settings.truthLabel === 'SIMULATED'
        ? ephemeralSigner()
        : loadKeySigner(walletKeyFile(dataDir)),
    send,
    policyFile: settings.buyer.policyFile,
    truthLabel: settings.truthLabel,
    buyerAgentId: agentId,
  });
}

/**
 * Reads only: checks what a run would depend on and signs nothing (T020). False if any check failed. Endpoint
 * URLs and error details that could hold a key are not printed.
 */
export async function preflight(
  settings: PaymentSettings,
  dataDir: string,
  say: (line: string) => void,
): Promise<boolean> {
  let ok = true;
  const check = async (what: string, run: () => Promise<boolean> | boolean) => {
    let passed = false;
    let why = '';
    try {
      passed = await run();
    } catch (error) {
      why = error instanceof PaymentError ? `: ${error.message}` : ': not reachable';
    }
    ok &&= passed;
    say(`${passed ? 'ok  ' : 'FAIL'} ${what}${why}`);
  };
  const chain = rpcChain(settings.rpcUrl, 10_000);
  say(`Preflight for ${settings.truthLabel === 'LIVE' ? 'Base Sepolia TESTNET' : 'SIMULATED'}`);
  await check('the RPC endpoint is chain 84532', async () => (await chain.head()).number > 0n);
  await check('the token is USDC, version 2, 6 decimals', async () => {
    const token = await chain.token();
    return (
      token.name === USDC_DOMAIN.name &&
      token.version === USDC_DOMAIN.version &&
      token.decimals === 6
    );
  });
  await check('the USDC contract is the reviewed one', async () => {
    await assertVerifiedToken(chain, settings.truthLabel);
    return true;
  });
  const { seller, buyer } = settings;
  if (seller !== undefined)
    await check('the facilitator lists x402 v2 exact on eip155:84532', () =>
      supportsBaseSepolia(seller.facilitatorUrl),
    );
  if (buyer !== undefined) {
    await check('the payment policy is valid and names at least one payee', () => {
      return loadPolicy(buyer.policyFile).payees.length > 0;
    });
    const file = walletKeyFile(dataDir);
    if (settings.truthLabel === 'LIVE' && !existsSync(file))
      await check('a wallet key exists (payments -- create-wallet)', () => false);
    else if (settings.truthLabel === 'LIVE')
      await check('the wallet holds test USDC, at most 20', async () => {
        const { address } = loadKeySigner(file);
        const balance = await chain.balanceOf(address);
        say(`     wallet ${address}: ${Number(balance) / 1e6} test USDC`);
        return balance > 0n && balance <= MAX_WALLET_ATOMIC;
      });
  }
  return ok;
}
