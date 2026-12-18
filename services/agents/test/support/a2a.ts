// Test helpers for talking to the Market Agent over real HTTP A2A JSON-RPC with real issuer tokens.
import { randomUUIDv7 } from 'node:crypto';
import { buildUserMessage, sendMessageParams } from '../../src/shared/a2a/messages.js';
import {
  NEGOTIATION_EXTENSION_URI,
  OUTCOME_NOTICE,
} from '../../src/shared/negotiation/contract.js';
import type { Harness } from './harness.js';

export const headers = (token: string): Record<string, string> => ({
  'content-type': 'application/json',
  authorization: `Bearer ${token}`,
  'a2a-version': '1.0',
  'a2a-extensions': NEGOTIATION_EXTENSION_URI,
});

export async function issueToken(
  h: Harness,
  agentId: string,
  audienceAgentId: string,
  ownerSubject: string,
): Promise<string> {
  const res = await fetch(`${h.issuerUrl}/v1/agent-tokens`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: await h.ownerCredential(ownerSubject),
    },
    body: JSON.stringify({ agentId, audienceAgentId }),
  });
  if (res.status !== 200) throw new Error(`token refused: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { token: string }).token;
}

/** A token for the harness Personal Agent calling the harness Market Agent. */
export const buyerToken = (h: Harness): Promise<string> =>
  issueToken(h, h.personal.agentId, h.market.agentId, h.personal.ownerSubject);

export interface RpcResult {
  readonly status: number;
  readonly text: string;
  readonly json: Record<string, unknown>;
}

export async function rpc(
  h: Harness,
  token: string,
  body: unknown,
  extraHeaders: Record<string, string | undefined> = {},
): Promise<RpcResult> {
  const merged: Record<string, string | undefined> = { ...headers(token), ...extraHeaders };
  const hs = Object.fromEntries(
    Object.entries(merged).filter((e): e is [string, string] => e[1] !== undefined),
  );
  const res = await fetch(`http://localhost:${h.market.port}/a2a/jsonrpc`, {
    method: 'POST',
    headers: hs,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

const base = (negotiationId: string) => ({
  contract: 'aen.negotiation',
  version: '1.0',
  negotiationId,
  truthLabel: 'LIVE',
});

export const payloads = {
  quote: (negotiationId: string, productId: string, quantity: number) => ({
    ...base(negotiationId),
    type: 'QUOTE_REQUEST',
    productId,
    quantity,
  }),
  counter: (
    negotiationId: string,
    inResponseTo: string,
    round: number,
    unitCents: number,
    quantity: number,
    nowMs = Date.now(),
  ) => ({
    ...base(negotiationId),
    type: 'COUNTER_OFFER',
    counterOfferId: randomUUIDv7(),
    inResponseTo,
    round,
    unitPrice: { currency: 'USD', amountCents: unitCents },
    totalPrice: { currency: 'USD', amountCents: unitCents * quantity },
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + 300_000).toISOString(),
  }),
  accept: (negotiationId: string, acceptsOfferId: string) => ({
    ...base(negotiationId),
    type: 'ACCEPT',
    acceptsOfferId,
  }),
  decline: (
    negotiationId: string,
    inResponseTo: string,
    reason: 'ROUNDS_EXHAUSTED' | 'BUYER_DECLINED',
  ) => ({
    ...base(negotiationId),
    type: 'DECLINE',
    inResponseTo,
    reason,
  }),
};

export { OUTCOME_NOTICE };

let rpcCounter = 0;
export function sendMessage(
  payload: unknown,
  ids: { messageId?: string; taskId?: string; contextId?: string } = {},
) {
  return {
    jsonrpc: '2.0',
    id: `rpc-${++rpcCounter}`,
    method: 'SendMessage',
    params: sendMessageParams(
      buildUserMessage(payload, {
        messageId: ids.messageId ?? randomUUIDv7(),
        taskId: ids.taskId,
        contextId: ids.contextId,
      }),
    ),
  };
}

export interface TaskView {
  readonly id: string;
  readonly contextId: string;
  readonly state: string;
  readonly payload: Record<string, unknown>;
}

/** Extracts the task and its status-message payload from a SendMessage/GetTask/CancelTask result. */
export function taskOf(r: RpcResult): TaskView {
  const result = r.json['result'] as Record<string, unknown> | undefined;
  if (result === undefined) throw new Error(`no result: ${r.text}`);
  const task = (result['task'] ?? result) as {
    id: string;
    contextId: string;
    status: { state: string; message: { parts: { data: Record<string, unknown> }[] } };
  };
  return {
    id: task.id,
    contextId: task.contextId,
    state: task.status.state,
    payload: task.status.message.parts[0]?.data ?? {},
  };
}

/**
 * Puts a test-only product through the owner catalog interface, setting the stock (default 10) as
 * before. Feature 003 OD-9: for an existing product the current stock is read first and sent as
 * `expectedStockQuantity` (a test convenience; OD-9 itself is tested with raw requests in
 * catalogExpectedStock.test.ts).
 */
export async function putProduct(
  h: Harness,
  productId: string,
  p: {
    listPriceCents: number;
    floorPriceCents: number;
    stockQuantity?: number;
    name?: string;
    unit?: string;
  },
): Promise<void> {
  const current = h.market.runtime.store.db
    .prepare('SELECT stock_quantity FROM catalog_product WHERE product_id = ?')
    .get(productId) as { stock_quantity: number } | undefined;
  const res = await fetch(
    `http://localhost:${h.market.port}/owner/v1/catalog/products/${productId}`,
    {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        authorization: await h.ownerCredential(h.market.ownerSubject),
      },
      body: JSON.stringify({
        name: p.name ?? `Test item ${productId}`,
        unit: p.unit ?? 'each',
        currency: 'USD',
        listPriceCents: p.listPriceCents,
        floorPriceCents: p.floorPriceCents,
        stockQuantity: p.stockQuantity ?? 10,
        ...(current !== undefined ? { expectedStockQuantity: current.stock_quantity } : {}),
      }),
    },
  );
  if (res.status !== 200) throw new Error(`putProduct failed: ${res.status} ${await res.text()}`);
}

export async function removeProduct(h: Harness, productId: string): Promise<void> {
  const res = await fetch(
    `http://localhost:${h.market.port}/owner/v1/catalog/products/${productId}`,
    {
      method: 'DELETE',
      headers: { authorization: await h.ownerCredential(h.market.ownerSubject) },
    },
  );
  if (res.status !== 200) throw new Error(`removeProduct failed: ${res.status}`);
}

export const count = (h: Harness, table: string): number =>
  (h.market.runtime.store.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number })
    .c;
