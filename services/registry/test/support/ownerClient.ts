// SPDX-License-Identifier: Apache-2.0
// Small helpers for US5 owner-operation tests.
import type { RegistryTestApp } from './registryApp.js';
import { newIdempotencyKey } from './registryApp.js';

export interface OwnerResponse {
  readonly statusCode: number;
  readonly body: string;
  readonly headers: Record<string, unknown>;
  json: () => unknown;
}

export type OwnerCall = (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  subject: string,
  options?: { payload?: unknown; idempotencyKey?: string | null; remoteAddress?: string },
) => Promise<OwnerResponse>;

/** Sends an owner-authenticated request. A fresh Idempotency-Key is added unless null is given. */
export function ownerClient(api: RegistryTestApp): OwnerCall {
  return async (method, url, subject, options = {}) => {
    const key = options.idempotencyKey === undefined ? newIdempotencyKey() : options.idempotencyKey;
    return api.app.inject({
      method,
      url,
      headers: {
        authorization: await api.bearer(subject),
        ...(key === null ? {} : { 'idempotency-key': key }),
      },
      ...(options.payload === undefined
        ? {}
        : { payload: options.payload as Record<string, unknown> }),
      ...(options.remoteAddress === undefined ? {} : { remoteAddress: options.remoteAddress }),
    });
  };
}

/** Response fingerprint for byte-identity checks: status, body and headers apart from request IDs. */
export function fingerprint(res: OwnerResponse): string {
  const headers = Object.fromEntries(
    Object.entries(res.headers).filter(
      ([k]) => !['x-request-id', 'date', 'request-id'].includes(k.toLowerCase()),
    ),
  );
  return JSON.stringify({ status: res.statusCode, body: res.body, headers });
}

let port = 41_000;
/** A fresh, unused localhost origin (nothing listens there; only the origin string matters). */
export const freshLocalOrigin = (): string => `http://localhost:${++port}`;
