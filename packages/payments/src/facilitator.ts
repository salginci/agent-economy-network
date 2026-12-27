// SPDX-License-Identifier: Apache-2.0
// The facilitator port and its x402 v2 HTTP implementation (Feature 009 T011). Nothing it says is evidence.
// The one thing that is certain without the chain is that `settle` was never asked for.
import type { PaymentPayload, PaymentRequirements } from '@aen/agent-sdk';
import { getJson, postJson } from './endpoint.js';
import { NETWORK } from './network.js';

export type Submission =
  /** `settle` was not called: certainly nothing was broadcast. */
  | { readonly kind: 'NOT_SUBMITTED' }
  | { readonly kind: 'ACCEPTED'; readonly transaction: string }
  /** It may or may not have been broadcast. Never resubmit; read the chain. */
  | { readonly kind: 'UNKNOWN'; readonly transaction?: string };

export interface Facilitator {
  submit(payload: PaymentPayload, requirements: PaymentRequirements): Promise<Submission>;
}

const TRANSACTION = /^0x[0-9a-fA-F]{64}$/;

export function x402Facilitator(url: string, timeoutMs = 15_000): Facilitator {
  return {
    async submit(paymentPayload, paymentRequirements) {
      const body = { x402Version: 2, paymentPayload, paymentRequirements };
      try {
        const verified = (await postJson(`${url}/verify`, body, timeoutMs)) as {
          isValid?: unknown;
        };
        if (verified.isValid !== true) return { kind: 'NOT_SUBMITTED' };
      } catch {
        return { kind: 'NOT_SUBMITTED' };
      }
      try {
        const settled = (await postJson(`${url}/settle`, body, timeoutMs)) as {
          success?: unknown;
          transaction?: unknown;
        };
        const transaction =
          typeof settled.transaction === 'string' && TRANSACTION.test(settled.transaction)
            ? settled.transaction
            : undefined;
        if (settled.success === true && transaction !== undefined)
          return { kind: 'ACCEPTED', transaction };
        return { kind: 'UNKNOWN', ...(transaction === undefined ? {} : { transaction }) };
      } catch {
        return { kind: 'UNKNOWN' };
      }
    },
  };
}

/** Whether the facilitator says it handles x402 v2 `exact` on Base Sepolia. A claim, checked before use. */
export async function supportsBaseSepolia(url: string, timeoutMs = 10_000): Promise<boolean> {
  const answer = (await getJson(`${url}/supported`, timeoutMs)) as {
    kinds?: { x402Version?: unknown; scheme?: unknown; network?: unknown }[];
  };
  return (answer.kinds ?? []).some(
    (k) => k.x402Version === 2 && k.scheme === 'exact' && k.network === NETWORK,
  );
}
