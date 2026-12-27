// SPDX-License-Identifier: Apache-2.0
// T034: origin normalization (FR-021, FR-022, R-04).
import { describe, expect, it } from 'vitest';
import { agentCardUrlFor, normalizeOrigin } from '../../../src/domain/origin/normalize.js';

const prod = { localDevelopmentEnabled: false };
const local = { localDevelopmentEnabled: true };

function ok(input: string, options = prod): string {
  const result = normalizeOrigin(input, options);
  if (!result.ok) throw new Error(`expected ${input} to normalize, got ${result.reason}`);
  return result.origin.canonicalOrigin;
}

function reason(input: unknown, options = prod): string {
  const result = normalizeOrigin(input, options);
  if (result.ok) throw new Error(`expected ${String(input)} to be rejected`);
  return result.reason;
}

describe('canonical form (FR-021)', () => {
  it.each([
    ['https://MARKET.shop-demo.net:443/', 'https://market.shop-demo.net'],
    ['https://market.shop-demo.net', 'https://market.shop-demo.net'],
    ['HTTPS://Market.Shop-Demo.NET/', 'https://market.shop-demo.net'],
    ['https://market.shop-demo.net.', 'https://market.shop-demo.net'],
    ['https://market.shop-demo.net./', 'https://market.shop-demo.net'],
    ['https://bücher.shop-demo.net', 'https://xn--bcher-kva.shop-demo.net'],
    ['https://BÜCHER.shop-demo.net', 'https://xn--bcher-kva.shop-demo.net'],
    ['https://xn--bcher-kva.shop-demo.net', 'https://xn--bcher-kva.shop-demo.net'],
  ])('%s → %s', (input, expected) => {
    expect(ok(input)).toBe(expected);
  });

  it('reports the production origin kind and host', () => {
    const r = normalizeOrigin('https://MARKET.shop-demo.net:443/', prod);
    expect(r).toEqual({
      ok: true,
      origin: {
        canonicalOrigin: 'https://market.shop-demo.net',
        originKind: 'PRODUCTION',
        scheme: 'https',
        host: 'market.shop-demo.net',
        port: '',
      },
    });
  });

  it('derives the A2A v1.0.1 well-known Agent Card URL', () => {
    expect(agentCardUrlFor('https://market.shop-demo.net')).toBe(
      'https://market.shop-demo.net/.well-known/agent-card.json',
    );
  });
});

describe('rejections and reason codes', () => {
  it.each([
    ['http://market.shop-demo.net', 'SCHEME_NOT_ALLOWED'],
    ['ftp://market.shop-demo.net', 'SCHEME_NOT_ALLOWED'],
    ['ws://market.shop-demo.net', 'SCHEME_NOT_ALLOWED'],
    ['https://market.shop-demo.net:8443', 'PORT_NOT_ALLOWED'],
    ['https://market.shop-demo.net:80', 'PORT_NOT_ALLOWED'],
    ['https://market.shop-demo.net/path', 'PATH_NOT_ALLOWED'],
    ['https://market.shop-demo.net/.', 'PATH_NOT_ALLOWED'],
    ['https://market.shop-demo.net//', 'PATH_NOT_ALLOWED'],
    ['https://market.shop-demo.net/?', 'QUERY_OR_FRAGMENT'],
    ['https://market.shop-demo.net?x=1', 'QUERY_OR_FRAGMENT'],
    ['https://market.shop-demo.net#frag', 'QUERY_OR_FRAGMENT'],
    ['https://user:pass@market.shop-demo.net', 'USERINFO'],
    ['https://user@market.shop-demo.net', 'USERINFO'],
    ['https://0x7f.1/', 'IP_LITERAL'],
    ['https://2130706433', 'IP_LITERAL'],
    ['https://127.0.0.1', 'IP_LITERAL'],
    ['https://198.51.100.7', 'IP_LITERAL'],
    ['https://[::1]/', 'IP_LITERAL'],
    ['https://[2001:db8::1]', 'IP_LITERAL'],
    ['https://a..b.shop-demo.net', 'IDNA_INVALID'],
    ['https://-bad.shop-demo.net', 'IDNA_INVALID'],
    ['https://ab--cd.shop-demo.net', 'IDNA_INVALID'],
    ['https://a_b.shop-demo.net', 'IDNA_INVALID'],
    ['https://xn--zz.shop-demo.net', 'IDNA_INVALID'],
    ['https://a%62c.shop-demo.net', 'IDNA_INVALID'],
    [`https://${'x'.repeat(64)}.shop-demo.net`, 'IDNA_INVALID'],
    ['market.shop-demo.net', 'MALFORMED'],
    ['https://', 'MALFORMED'],
    ['https:// market.shop-demo.net', 'MALFORMED'],
    ['https://market.shop-demo.net\\', 'MALFORMED'],
    ['https://market.shop-demo.net:abc', 'MALFORMED'],
    ['', 'MALFORMED'],
  ])('%s → %s', (input, expected) => {
    expect(reason(input)).toBe(expected);
  });

  it('rejects control characters and DEL anywhere in the input', () => {
    for (const bad of [
      'https://market.shop-demo.net\u0000',
      'https://mar\u0007ket.shop-demo.net',
      'https://market.shop-demo.net\u007f',
      'https://market.shop-demo.net\t',
    ]) {
      expect(reason(bad)).toBe('MALFORMED');
    }
  });

  it('rejects non-string and oversized input', () => {
    expect(reason(undefined)).toBe('MALFORMED');
    expect(reason(42)).toBe('MALFORMED');
    expect(reason(`https://${'a'.repeat(2050)}.net`)).toBe('MALFORMED');
  });
});

describe('local development localhost rule (FR-022)', () => {
  it('accepts http://localhost[:port] only when local development is enabled', () => {
    expect(ok('http://localhost:8080', local)).toBe('http://localhost:8080');
    expect(ok('http://LOCALHOST:8080/', local)).toBe('http://localhost:8080');
    expect(ok('http://localhost', local)).toBe('http://localhost');
    expect(ok('http://localhost:80', local)).toBe('http://localhost'); // :80 is dropped
    const r = normalizeOrigin('http://localhost:8080', local);
    expect(r.ok && r.origin.originKind).toBe('LOCAL_DEV');
    expect(reason('http://localhost:8080', prod)).toBe('LOCALHOST_NOT_ENABLED');
  });

  it('never extends the exception to IP literals, private addresses or other names', () => {
    expect(reason('http://127.0.0.1:8080', local)).toBe('IP_LITERAL');
    expect(reason('http://[::1]:8080', local)).toBe('IP_LITERAL');
    expect(reason('http://192.168.1.10:8080', local)).toBe('IP_LITERAL');
    expect(reason('http://dev.example.test:8080', local)).toBe('SCHEME_NOT_ALLOWED');
    expect(reason('http://app.localhost:8080', local)).toBe('HOSTNAME_RESERVED');
    expect(reason('http://localhost:8080/path', local)).toBe('PATH_NOT_ALLOWED');
    expect(reason('http://user@localhost:8080', local)).toBe('USERINFO');
  });
});
