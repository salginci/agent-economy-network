// SPDX-License-Identifier: Apache-2.0
// Asks the facilitator whether it would accept an authorization built exactly as AEN builds it (Feature 009
// T021). It calls /verify ONLY, never /settle, and prints only
// a verdict, a safe reason code and the payer address.
//
// IT SIGNS with the buyer's wallet key: run it only with the owner's approval (--approve-signing). The signed
// authorization is real and usable for up to 15 minutes by whoever holds it, including the facilitator. That is
// why the amount is fixed at 0.01 test USDC and the payee must be in the owner's payment policy. It is not
// counted against the policy's 24-hour limit.
//   AEN_AGENT_SETTINGS=<buyer .env> tsx facilitatorProbe.ts --pay-to <seller address> --approve-signing
import type { PaymentPayload, PaymentRequirements, TransferAuthorization } from '@aen/agent-sdk';
import {
  NETWORK,
  PaymentError,
  USDC_ADDRESS,
  USDC_DOMAIN,
  assertVerifiedToken,
  atomicFromCents,
  loadKeySigner,
  loadPolicy,
  orderNonce,
  reasonCode,
  rpcChain,
  sameAddress,
  validBeforeOf,
  type PaymentSigner,
} from '@aen/payments';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { paymentSettings, walletKeyFile } from './payments.js';

const PROBE_CENTS = 1;

export async function probe(input: {
  readonly facilitatorUrl: string;
  readonly signer: PaymentSigner;
  readonly payTo: string;
  readonly say: (line: string) => void;
  /** Throws if the token is not the reviewed one. Called immediately before signing (FR-029). */
  readonly checkToken: () => Promise<void>;
  readonly now?: () => number;
}): Promise<boolean> {
  const { signer, payTo, say } = input;
  const orderId = randomUUID();
  const validBefore = validBeforeOf(new Date((input.now ?? Date.now)()).toISOString());
  const amount = String(atomicFromCents(PROBE_CENTS));
  const authorization: TransferAuthorization = {
    from: signer.address,
    to: payTo,
    value: amount,
    validAfter: '0',
    validBefore: String(validBefore),
    nonce: orderNonce({
      payer: signer.address,
      buyerAgentId: randomUUID(),
      sellerAgentId: randomUUID(),
      orderId,
    }),
  };
  const requirements: PaymentRequirements = {
    scheme: 'exact',
    network: NETWORK,
    amount,
    asset: USDC_ADDRESS,
    payTo,
    maxTimeoutSeconds: 900,
    extra: { name: USDC_DOMAIN.name, version: USDC_DOMAIN.version },
  };
  await input.checkToken();
  let signature: string;
  try {
    signature = await signer.sign(authorization);
  } catch {
    // A signing error could quote what was being signed.
    throw new Error('signing failed');
  }
  const paymentPayload: PaymentPayload = {
    x402Version: 2,
    resource: { url: `urn:aen:order:${orderId}` },
    accepted: requirements,
    payload: { signature, authorization },
  };

  // Nothing the facilitator sends is printed except a reason that passes `reasonCode`: its text could quote
  // the signature, whole or in parts.
  let verdict: 'ACCEPTED' | 'NOT_ACCEPTED' | 'NO_ANSWER' = 'NO_ANSWER';
  let reason = 'NONE';
  try {
    const response = await fetch(`${input.facilitatorUrl}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: requirements }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    verdict = 'NOT_ACCEPTED';
    reason = `HTTP_${response.status}`;
    const body = (await response.json()) as { isValid?: unknown; invalidReason?: unknown } | null;
    if (response.ok && body?.isValid === true) {
      verdict = 'ACCEPTED';
      reason = 'NONE';
    } else reason = reasonCode(body?.invalidReason) ?? reason;
  } catch {
    if (reason === 'NONE') reason = 'NO_ANSWER';
  }
  say(`verdict: ${verdict}`);
  say(`reason: ${reason}`);
  say(`payer: ${signer.address}`);
  return verdict === 'ACCEPTED';
}

if (process.argv[1] === import.meta.filename) {
  const say = (line: string) => process.stdout.write(`${line}\n`);
  try {
    const { values } = parseArgs({
      options: {
        'pay-to': { type: 'string' },
        'approve-signing': { type: 'boolean', default: false },
      },
    });
    const payTo = values['pay-to'];
    if (!values['approve-signing'])
      throw new Error('this signs with the wallet key: get approval, then add --approve-signing');
    const file = process.env['AEN_AGENT_SETTINGS'];
    if (file === undefined || payTo === undefined)
      throw new Error('set AEN_AGENT_SETTINGS to the buyer settings and give --pay-to');
    const env = parseEnv(readFileSync(file, 'utf8')) as Record<string, string | undefined>;
    const settings = paymentSettings((n) => process.env[n] ?? env[n], path.dirname(file));
    if (settings?.truthLabel !== 'LIVE' || settings.buyer === undefined)
      throw new Error('the settings must be a testnet buyer (mode testnet, with a policy)');
    const facilitatorUrl = (process.env['AEN_PAYMENT_FACILITATOR_URL'] ?? '').replace(/\/$/, '');
    if (!facilitatorUrl.startsWith('https://'))
      throw new Error('set AEN_PAYMENT_FACILITATOR_URL to the https facilitator for this command');
    if (!loadPolicy(settings.buyer.policyFile).payees.some((p) => sameAddress(p.address, payTo)))
      throw new Error('--pay-to is not an address your payment policy allows');
    const dataDir = path.resolve(path.dirname(file), env['AEN_AGENT_DATA_DIR']?.trim() || 'data');
    const signer = loadKeySigner(walletKeyFile(dataDir));
    const chain = rpcChain(settings.rpcUrl, 10_000);
    const checkToken = () => assertVerifiedToken(chain, 'LIVE');
    if (!(await probe({ facilitatorUrl, signer, payTo, say, checkToken }))) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(
      `${error instanceof PaymentError ? error.message : String((error as Error).message)}\n`,
    );
    process.exitCode = 1;
  }
}
