// SPDX-License-Identifier: Apache-2.0
// D-068: whom the per-address limits count.
import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createClientKey } from '../../../src/api/clientAddress.js';

const request = (peer: string, forwarded?: string) =>
  ({
    ip: peer,
    socket: { remoteAddress: peer },
    headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
  }) as unknown as FastifyRequest;

describe('client key', () => {
  it('ignores forwarding headers unless the peer is a configured proxy', () => {
    expect(createClientKey()(request('10.0.0.5', '203.0.113.9'))).toBe('10.0.0.5');
    const proxied = createClientKey(['10.0.0.5']);
    expect(proxied(request('10.0.0.6', '203.0.113.9'))).toBe('10.0.0.6');
    expect(proxied(request('10.0.0.5', '198.51.100.1, 203.0.113.9'))).toBe('203.0.113.9');
  });

  it('counts an IPv6 client by its /64 and a mapped IPv4 client by its address', () => {
    const key = createClientKey();
    expect(key(request('2001:db8:1:2::1'))).toBe(key(request('2001:db8:1:2:ffff::9')));
    expect(key(request('2001:db8:1:3::1'))).not.toBe(key(request('2001:db8:1:2::1')));
    expect(key(request('::ffff:192.0.2.1'))).toBe('192.0.2.1');
  });
});
