// SPDX-License-Identifier: Apache-2.0
// T017 (Feature 003): A2A extension activation, classification and order message extraction
// (D-047, D-048, OD-10; contracts/a2a-order-mapping.md §2–§3). Authority: pinned A2A v1.0.1
// (§3.2.6, §3.3.2, §3.3.4, §4.6.1, §9.2; proto Message.extensions = 7, reference_task_ids = 8).
//
// Error distinction (owner, 2026-12-12):
//   1. required negotiation URI missing from the HTTP A2A-Extensions header → -32008;
//   2. header present but Message.extensions omits the negotiation URI (negotiation message) →
//      -32602 NEGOTIATION_CONTRACT_INVALID;
//   3. order URI missing from the header (order request) → -32602 ORDER_EXTENSION_NOT_ACTIVATED;
//   4. order URI missing or inconsistent in Message.extensions → -32602 ORDER_EXTENSION_NOT_ACTIVATED.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ORDER_A2A_EXTENSIONS_HEADER,
  RpcError,
  buildOrderAgentMessage,
  buildOrderUserMessage,
  checkA2AHeaders,
  checkOrderActivation,
  extractNegotiationData,
  extractOrderData,
  isOrderRequest,
  routeByExtension,
  validateA2A,
} from '../../src/shared/a2a/index.js';
import { NEGOTIATION_EXTENSION_URI } from '../../src/shared/negotiation/contract.js';
import { ORDER_EXTENSION_URI } from '../../src/shared/order/contract.js';

const NEG = NEGOTIATION_EXTENSION_URI;
const ORD = ORDER_EXTENSION_URI;
const nid = '0193f4e0-0000-7000-8000-000000000001';
const taskId = '0193f4e0-0000-7000-8000-0000000000aa';
const contextId = '0193f4e0-0000-7000-8000-0000000000bb';
const orderData = {
  contract: 'aen.order',
  version: '1.0',
  type: 'PLACE_ORDER',
  negotiationId: nid,
  truthLabel: 'LIVE',
};
const negotiationData = {
  contract: 'aen.negotiation',
  version: '1.0',
  type: 'QUOTE_REQUEST',
  negotiationId: nid,
  truthLabel: 'LIVE',
  productId: 'test-item',
  quantity: 1,
};

function msg(
  extensions: readonly string[] | undefined,
  data: unknown,
  extra: Record<string, unknown> = {},
) {
  return {
    message: {
      role: 'ROLE_USER',
      messageId: 'm-1',
      contextId,
      referenceTaskIds: [taskId],
      ...(extensions !== undefined ? { extensions } : {}),
      parts: [{ mediaType: 'application/json', data }],
      ...extra,
    },
    configuration: { acceptedOutputModes: ['application/json'] },
  };
}

function rpcErrorOf(fn: () => unknown): RpcError {
  try {
    fn();
  } catch (e) {
    if (e instanceof RpcError) return e;
    throw e;
  }
  throw new Error('expected an RpcError');
}
const codeReason = (fn: () => unknown) => {
  const e = rpcErrorOf(fn);
  return [e.code, e.reason ?? null, e.toJson().data?.[0]?.domain ?? null];
};
const hdr = (a2aExtensions: string | undefined) => ({
  'a2a-version': '1.0',
  'a2a-extensions': a2aExtensions,
});

describe('the single header value clients send', () => {
  it('is the negotiation URI then the order URI, comma-separated, no spaces (§9.2)', () => {
    expect(ORDER_A2A_EXTENSIONS_HEADER).toBe(`${NEG},${ORD}`);
  });
});

describe('case 1: required negotiation extension missing from the HTTP header → -32008', () => {
  it.each([undefined, '', ORD, 'urn:example:other'])('header %s', (h) => {
    expect(rpcErrorOf(() => checkA2AHeaders(hdr(h))).code).toBe(-32008);
  });
  it('applies to order requests and negotiation requests alike (checkA2AHeaders runs first)', () => {
    expect(() => checkA2AHeaders(hdr(ORDER_A2A_EXTENSIONS_HEADER))).not.toThrow();
    expect(() => checkA2AHeaders(hdr(NEG))).not.toThrow();
  });
});

describe('case 2: negotiation header present, Message.extensions omits the negotiation URI → -32602 NEGOTIATION_CONTRACT_INVALID (regression)', () => {
  it.each([[[]], [undefined], [['urn:example:other']]])('Message.extensions = %j', (ext) => {
    expect(codeReason(() => extractNegotiationData(msg(ext, negotiationData)))).toEqual([
      -32602,
      'NEGOTIATION_CONTRACT_INVALID',
      'aen.negotiation',
    ]);
  });
  it('a valid negotiation message is still accepted', () => {
    expect(extractNegotiationData(msg([NEG], negotiationData)).data).toEqual(negotiationData);
  });
});

describe('classification: what is an order request', () => {
  it.each([
    ['[order] + order payload', [ORD], orderData, true],
    ['[] + order payload', [], orderData, true],
    ['absent + order payload', undefined, orderData, true],
    ['[negotiation] + order payload', [NEG], orderData, true],
    ['[order] + negotiation payload', [ORD], negotiationData, true],
    ['[negotiation, order] + negotiation payload', [NEG, ORD], negotiationData, true],
    ['[negotiation] + negotiation payload', [NEG], negotiationData, false],
    ['[] + negotiation payload', [], negotiationData, false],
  ])('%s → order request: %s', (_l, ext, data, expected) => {
    expect(isOrderRequest(msg(ext, data))).toBe(expected);
    expect(routeByExtension(msg(ext, data))).toBe(expected ? 'order' : 'negotiation');
  });

  it('never throws on malformed params', () => {
    for (const p of [undefined, null, 1, {}, { message: null }, { message: { parts: 'x' } }])
      expect(() => isOrderRequest(p)).not.toThrow();
  });

  it('the header alone never makes a negotiation message an order request', () => {
    expect(isOrderRequest(msg([NEG], negotiationData))).toBe(false);
  });
});

describe('cases 3 and 4: order-extension activation (OD-10) → -32602 ORDER_EXTENSION_NOT_ACTIVATED, never -32008', () => {
  const NOT_ACTIVATED = [-32602, 'ORDER_EXTENSION_NOT_ACTIVATED', 'aen.order'];

  it('both mechanisms correct → accepted', () => {
    expect(() =>
      checkOrderActivation(hdr(ORDER_A2A_EXTENSIONS_HEADER), msg([ORD], orderData)),
    ).not.toThrow();
    // Surrounding whitespace in the single comma-separated field is tolerated.
    expect(() =>
      checkOrderActivation(hdr(` ${NEG} , ${ORD} `), msg([ORD], orderData)),
    ).not.toThrow();
  });

  it('case 3: order URI missing from the HTTP header', () => {
    expect(codeReason(() => checkOrderActivation(hdr(NEG), msg([ORD], orderData)))).toEqual(
      NOT_ACTIVATED,
    );
  });

  it.each([
    ['empty', []],
    ['absent', undefined],
    ['only the negotiation URI', [NEG]],
    ['both URIs', [ORD, NEG]],
    ['another URI as well', [ORD, 'urn:example:other']],
    ['the order URI twice', [ORD, ORD]],
  ])('case 4: Message.extensions %s', (_l, ext) => {
    expect(
      codeReason(() => checkOrderActivation(hdr(ORDER_A2A_EXTENSIONS_HEADER), msg(ext, orderData))),
    ).toEqual(NOT_ACTIVATED);
  });
});

describe('order message extraction', () => {
  it('returns the message, data and correlation fields', () => {
    const r = extractOrderData(msg([ORD], orderData));
    expect(r.data).toEqual(orderData);
    expect(r.message.contextId).toBe(contextId);
    expect(r.message.referenceTaskIds).toEqual([taskId]);
  });

  const CONTRACT = [-32602, 'ORDER_CONTRACT_INVALID', 'aen.order'];
  const CORRELATION = [-32602, 'ORDER_CORRELATION_MISMATCH', 'aen.order'];

  it.each([
    ['ROLE_AGENT', { role: 'ROLE_AGENT' }],
    ['empty messageId', { messageId: '' }],
    [
      'two parts',
      {
        parts: [
          { mediaType: 'application/json', data: orderData },
          { mediaType: 'application/json', data: orderData },
        ],
      },
    ],
    ['no parts', { parts: [] }],
    ['a text part', { parts: [{ text: 'hi', mediaType: 'text/plain' }] }],
    ['wrong media type', { parts: [{ data: orderData, mediaType: 'text/plain' }] }],
    ['an unknown message field', { unknownField: 1 }],
  ])('refuses %s with ORDER_CONTRACT_INVALID', (_l, extra) => {
    expect(codeReason(() => extractOrderData(msg([ORD], orderData, extra)))).toEqual(CONTRACT);
  });

  it.each([
    ['taskId present (a new task is always created)', { taskId }],
    ['contextId missing', { contextId: undefined }],
    ['referenceTaskIds missing', { referenceTaskIds: undefined }],
    ['referenceTaskIds empty', { referenceTaskIds: [] }],
    ['two referenced tasks', { referenceTaskIds: [taskId, contextId] }],
  ])('refuses %s with ORDER_CORRELATION_MISMATCH', (_l, extra) => {
    expect(codeReason(() => extractOrderData(msg([ORD], orderData, extra)))).toEqual(CORRELATION);
  });
});

describe('order message builders', () => {
  it('build valid A2A v1.0.1 Messages with the order extension and correlation fields', () => {
    const user = buildOrderUserMessage(orderData, {
      messageId: 'm-2',
      contextId,
      referenceTaskIds: [taskId],
    });
    expect(validateA2A('Message', user).ok).toBe(true);
    expect(user).toMatchObject({
      role: 'ROLE_USER',
      extensions: [ORD],
      contextId,
      referenceTaskIds: [taskId],
    });
    expect(user).not.toHaveProperty('taskId');
    const agent = buildOrderAgentMessage(
      { ...orderData, type: 'ORDER_RESPONSE' },
      { messageId: 'm-3', taskId: 't-new', contextId, referenceTaskIds: [taskId] },
    );
    expect(validateA2A('Message', agent).ok).toBe(true);
    // The response-side report of the extension (proto field 7); v1.0.1 defines no response header.
    expect(agent.extensions).toEqual([ORD]);
    expect(agent).toMatchObject({
      role: 'ROLE_AGENT',
      taskId: 't-new',
      contextId,
      referenceTaskIds: [taskId],
    });
  });
});

describe('source scan', () => {
  it('-32008 (rpcErrors.extensionRequired) is raised only by checkA2AHeaders', () => {
    const src = path.resolve(import.meta.dirname, '../../src');
    const sdk = path.resolve(import.meta.dirname, '../../../../packages/agent-sdk/src');
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith('.ts')) {
          readFileSync(p, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              if (line.includes('extensionRequired()'))
                hits.push(`${path.relative(src, p)}:${i + 1}`);
            });
        }
      }
    };
    walk(src);
    walk(sdk);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/packages\/agent-sdk\/src\/a2a\/envelope\.ts:/);
    const envelope = readFileSync(path.join(sdk, 'a2a/envelope.ts'), 'utf8');
    const fn = envelope.slice(envelope.indexOf('export function checkA2AHeaders'));
    expect(fn.slice(0, fn.indexOf('\n}\n'))).toContain('extensionRequired()');
  });
});
