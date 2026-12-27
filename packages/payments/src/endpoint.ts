// SPDX-License-Identifier: Apache-2.0
// The two places payments call out to: an RPC endpoint and a facilitator, both chosen by the owner. The mode
// is explicit and the URL must agree with it, so a fake chain is never reported as the testnet or the reverse.
import type { PaymentTruthLabel } from '@aen/agent-sdk';
import { PaymentError } from './network.js';

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function checkEndpoint(url: string, mode: PaymentTruthLabel): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PaymentError('BAD_ENDPOINT', 'not a URL');
  }
  const loopback = LOOPBACK.has(parsed.hostname);
  if (mode === 'SIMULATED' ? !loopback : loopback || parsed.protocol !== 'https:')
    throw new PaymentError(
      'BAD_ENDPOINT',
      mode === 'SIMULATED'
        ? 'a simulated run uses the local fake chain only'
        : 'a testnet endpoint must be a public https URL',
    );
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new PaymentError('BAD_ENDPOINT');
  return parsed.href.replace(/\/$/, '');
}

const MAX_RESPONSE_BYTES = 1024 * 1024;

/** One JSON request with a time limit, a size limit and no redirects. The URL may hold a key: never log it. */
async function requestJson(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new PaymentError('HTTP_ERROR', `HTTP ${response.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_RESPONSE_BYTES) throw new PaymentError('RESPONSE_TOO_LARGE');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

export const postJson = (url: string, body: unknown, timeoutMs: number): Promise<unknown> =>
  requestJson(
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );

export const getJson = (url: string, timeoutMs: number): Promise<unknown> =>
  requestJson(url, {}, timeoutMs);
