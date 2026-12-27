// SPDX-License-Identifier: Apache-2.0
// T023: JSON-RPC and A2A helpers (FR-006, D-034; contracts/a2a-mapping.md). Built shapes are
// validated against the vendored A2A v1.0.1 schema bundle (checksum-pinned, shared with Feature 001).
import { describe, expect, it } from 'vitest';
import {
  A2A_ERROR,
  A2A_VERSION,
  RpcError,
  buildAgentMessage,
  buildTask,
  buildUserMessage,
  checkA2AHeaders,
  errorResponse,
  extractNegotiationData,
  parseJsonRpc,
  successResponse,
  validateA2A,
} from '../../src/shared/a2a/index.js';
import { NEGOTIATION_EXTENSION_URI } from '../../src/shared/negotiation/contract.js';

const payload = {
  contract: 'aen.negotiation',
  version: '1.0',
  type: 'QUOTE_REQUEST',
  negotiationId: '0193f4e0-0000-7000-8000-000000000001',
  truthLabel: 'LIVE',
  productId: 'test-item',
  quantity: 1,
};

function rpcErrorOf(fn: () => unknown): RpcError {
  try {
    fn();
  } catch (e) {
    if (e instanceof RpcError) return e;
    throw e;
  }
  throw new Error('expected an RpcError');
}

describe('JSON-RPC envelope', () => {
  it('parses a valid request', () => {
    expect(
      parseJsonRpc(
        JSON.stringify({ jsonrpc: '2.0', id: 'r1', method: 'SendMessage', params: { a: 1 } }),
      ),
    ).toEqual({
      id: 'r1',
      method: 'SendMessage',
      params: { a: 1 },
    });
    expect(
      parseJsonRpc(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'GetTask', params: {} })).id,
    ).toBe(7);
  });

  it('maps invalid JSON to -32700 and invalid envelopes to -32600', () => {
    expect(rpcErrorOf(() => parseJsonRpc('{not json')).code).toBe(-32700);
    for (const body of [
      '[]',
      '"x"',
      JSON.stringify({ id: 1, method: 'SendMessage' }),
      JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'SendMessage' }),
      JSON.stringify({ jsonrpc: '2.0', method: 'SendMessage' }), // notification (no id)
      JSON.stringify({ jsonrpc: '2.0', id: 1 }),
      JSON.stringify({ jsonrpc: '2.0', id: { x: 1 }, method: 'SendMessage' }),
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: [1] }),
    ]) {
      expect(rpcErrorOf(() => parseJsonRpc(body)).code, body).toBe(-32600);
    }
  });
});

describe('A2A headers', () => {
  const ok = { 'a2a-version': '1.0', 'a2a-extensions': NEGOTIATION_EXTENSION_URI };

  it('requires A2A-Version 1.0 (-32009 otherwise)', () => {
    expect(() => checkA2AHeaders(ok)).not.toThrow();
    expect(A2A_VERSION).toBe('1.0');
    for (const v of [undefined, '', '0.3', '1.1', '2.0']) {
      expect(rpcErrorOf(() => checkA2AHeaders({ ...ok, 'a2a-version': v })).code, String(v)).toBe(
        -32009,
      );
    }
  });

  it('requires the negotiation extension in A2A-Extensions (-32008 otherwise)', () => {
    expect(() =>
      checkA2AHeaders({
        ...ok,
        'a2a-extensions': `urn:example:other, ${NEGOTIATION_EXTENSION_URI}`,
      }),
    ).not.toThrow();
    for (const v of [undefined, '', 'urn:example:other', `${NEGOTIATION_EXTENSION_URI}x`]) {
      expect(
        rpcErrorOf(() => checkA2AHeaders({ ...ok, 'a2a-extensions': v })).code,
        String(v),
      ).toBe(-32008);
    }
  });
});

describe('negotiation message extraction', () => {
  const message = buildUserMessage(payload, { messageId: 'm-1' });

  it('accepts exactly one data part with mediaType application/json', () => {
    const r = extractNegotiationData({
      message,
      configuration: { acceptedOutputModes: ['application/json'] },
    });
    expect(r.data).toEqual(payload);
    expect(r.message.messageId).toBe('m-1');
  });

  const reasonOf = (params: unknown) => {
    const e = rpcErrorOf(() => extractNegotiationData(params));
    return [e.code, e.reason];
  };

  it('refuses wrong part counts and kinds with -32602 NEGOTIATION_CONTRACT_INVALID', () => {
    const invalid = [-32602, 'NEGOTIATION_CONTRACT_INVALID'];
    expect(
      reasonOf({ message: { ...message, parts: [...message.parts, ...message.parts] } }),
    ).toEqual(invalid);
    expect(reasonOf({ message: { ...message, parts: [] } })).toEqual(invalid);
    expect(
      reasonOf({ message: { ...message, parts: [{ text: 'hi', mediaType: 'text/plain' }] } }),
    ).toEqual(invalid);
    expect(
      reasonOf({ message: { ...message, parts: [{ data: payload, mediaType: 'text/plain' }] } }),
    ).toEqual(invalid);
    expect(reasonOf({ message: { ...message, parts: [{ data: payload }] } })).toEqual(invalid);
    expect(reasonOf({ message: { ...message, role: 'ROLE_AGENT' } })).toEqual(invalid);
    expect(reasonOf({ message: { ...message, messageId: '' } })).toEqual(invalid);
    expect(reasonOf({ message: { ...message, unknownField: 1 } })).toEqual(invalid);
    expect(reasonOf({})).toEqual(invalid);
  });

  // Corrected in Feature 003 (owner, 2026-12-12): with the header present, a message that does not
  // declare the negotiation extension is a message-level contract violation (-32602), not -32008.
  it('refuses a message that does not list the extension (-32602 NEGOTIATION_CONTRACT_INVALID)', () => {
    const invalid = [-32602, 'NEGOTIATION_CONTRACT_INVALID'];
    expect(reasonOf({ message: { ...message, extensions: [] } })).toEqual(invalid);
    const withoutExtensions: Record<string, unknown> = { ...message };
    delete withoutExtensions['extensions'];
    expect(reasonOf({ message: withoutExtensions })).toEqual(invalid);
  });
});

describe('error mapping', () => {
  it('uses the A2A and JSON-RPC codes', () => {
    expect(A2A_ERROR).toMatchObject({
      TASK_NOT_FOUND: -32001,
      TASK_NOT_CANCELABLE: -32002,
      UNSUPPORTED_OPERATION: -32004,
      EXTENSION_SUPPORT_REQUIRED: -32008,
      VERSION_NOT_SUPPORTED: -32009,
      INVALID_PARAMS: -32602,
      INVALID_REQUEST: -32600,
      PARSE_ERROR: -32700,
    });
  });

  it('carries google.rpc.ErrorInfo reasons for AEN errors', () => {
    const r = errorResponse(
      'r1',
      new RpcError(A2A_ERROR.INVALID_PARAMS, 'Invalid params', 'OFFER_SUPERSEDED'),
    );
    expect(r).toEqual({
      jsonrpc: '2.0',
      id: 'r1',
      error: {
        code: -32602,
        message: 'Invalid params',
        data: [
          {
            '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
            reason: 'OFFER_SUPERSEDED',
            domain: 'aen.negotiation',
          },
        ],
      },
    });
    expect(
      errorResponse(null, new RpcError(A2A_ERROR.TASK_NOT_FOUND, 'Task not found')).error,
    ).toEqual({
      code: -32001,
      message: 'Task not found',
    });
  });
});

describe('A2A v1.0.1 shapes', () => {
  it('builds a Message that validates', () => {
    expect(
      validateA2A(
        'Message',
        buildUserMessage(payload, { messageId: 'm-1', taskId: 't-1', contextId: 'c-1' }),
      ),
    ).toEqual({
      ok: true,
    });
    expect(
      validateA2A('Message', { ...buildUserMessage(payload, { messageId: 'm' }), bogus: 1 }).ok,
    ).toBe(false);
  });

  it('builds a Task and SendMessageResponse that validate, for every used state', () => {
    for (const state of [
      'TASK_STATE_INPUT_REQUIRED',
      'TASK_STATE_COMPLETED',
      'TASK_STATE_REJECTED',
      'TASK_STATE_CANCELED',
      'TASK_STATE_FAILED',
    ] as const) {
      const task = buildTask({
        id: 't-1',
        contextId: 'c-1',
        state,
        timestamp: '2026-12-10T12:00:00.000Z',
        statusMessage: buildAgentMessage(payload, {
          messageId: 'm-2',
          taskId: 't-1',
          contextId: 'c-1',
        }),
      });
      expect(validateA2A('Task', task), state).toEqual({ ok: true });
      expect(validateA2A('Send Message Response', { task })).toEqual({ ok: true });
      expect(task.status.message?.role).toBe('ROLE_AGENT');
    }
  });

  it('validates SendMessage, GetTask and CancelTask request parameters', () => {
    expect(
      validateA2A('Send Message Request', {
        message: buildUserMessage(payload, { messageId: 'm' }),
        configuration: { acceptedOutputModes: ['application/json'] },
      }),
    ).toEqual({ ok: true });
    expect(validateA2A('Get Task Request', { id: 't-1' })).toEqual({ ok: true });
    expect(validateA2A('Cancel Task Request', { id: 't-1' })).toEqual({ ok: true });
  });

  it('wraps results in a JSON-RPC success envelope', () => {
    expect(successResponse(3, { ok: 1 })).toEqual({ jsonrpc: '2.0', id: 3, result: { ok: 1 } });
  });
});
