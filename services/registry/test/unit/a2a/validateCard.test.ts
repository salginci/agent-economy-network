// SPDX-License-Identifier: Apache-2.0
// T049: A2A v1.0.1 Agent Card validation and the supportedInterfaces policy (FR-005, FR-024, C-015).
import { describe, expect, it } from 'vitest';
import { checkSupportedInterfaces } from '../../../src/a2a/interfacePolicy.js';
import {
  CARD_LIMITS,
  loadAgentCardSchema,
  validateAgentCard,
} from '../../../src/a2a/validateCard.js';
import { normalizeOrigin, type NormalizedOrigin } from '../../../src/domain/origin/normalize.js';
import { buildCard } from '../../support/agentFixtures.js';

const ORIGIN = 'https://market.shop-demo.net';

function origin(input: string, local = false): NormalizedOrigin {
  const r = normalizeOrigin(input, { localDevelopmentEnabled: local });
  if (!r.ok) throw new Error(r.reason);
  return r.origin;
}

const validate = (card: unknown) => validateAgentCard(JSON.stringify(card));

describe('schema bundle', () => {
  it('loads with a verified checksum and resolves every reference', () => {
    expect(typeof loadAgentCardSchema()).toBe('function');
  });
});

describe('valid v1.0.1 cards', () => {
  it.each([['JSONRPC'], ['GRPC'], ['HTTP+JSON']])(
    'accepts a %s interface over HTTPS',
    (binding) => {
      const r = validate(
        buildCard(ORIGIN, {}, [{ url: `${ORIGIN}/a2a`, protocolBinding: binding }]),
      );
      expect(r.ok).toBe(true);
    },
  );

  it('accepts all three bindings together and produces a technical-only snapshot', () => {
    const card = buildCard(
      ORIGIN,
      {
        provider: { organization: 'Commercial Co', url: 'https://commercial.invalid' },
        securitySchemes: {},
      },
      [
        { url: `${ORIGIN}/a2a/jsonrpc`, protocolBinding: 'JSONRPC' },
        { url: `${ORIGIN}/a2a/grpc`, protocolBinding: 'GRPC' },
        { url: `${ORIGIN}/a2a/rest?tenant=x`, protocolBinding: 'HTTP+JSON' },
      ],
    );
    const r = validate(card);
    if (!r.ok) throw new Error(r.code);
    expect(Object.keys(r.snapshot).sort()).toEqual([
      'capabilities',
      'defaultInputModes',
      'defaultOutputModes',
      'description',
      'name',
      'skills',
      'supportedInterfaces',
      'version',
    ]);
    expect(JSON.stringify(r.snapshot)).not.toContain('Commercial Co');
    expect(r.skills).toEqual([
      { skillId: 'grocery-search', tags: ['groceries', 'search'] },
      { skillId: 'price-quote', tags: ['pricing'] },
    ]);
    expect(r.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(r.protocolVersion).toBe('1.0.1');
    expect(checkSupportedInterfaces(r.snapshot.supportedInterfaces, origin(ORIGIN))).toEqual({
      ok: true,
    });
  });
});

describe('interface protocol version (D-024)', () => {
  it('accepts a card when at least one interface declares exactly "1.0", alongside other versions', () => {
    const r = validate(
      buildCard(ORIGIN, {}, [
        { url: `${ORIGIN}/a2a/v03`, protocolBinding: 'JSONRPC', protocolVersion: '0.3' },
        { url: `${ORIGIN}/a2a/v1`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
      ]),
    );
    expect(r.ok).toBe(true);
  });
});

describe('invalid cards', () => {
  it('rejects non-JSON bodies', () => {
    expect(validateAgentCard('<html>')).toEqual({ ok: false, code: 'CARD_INVALID_JSON' });
  });

  it.each([
    ['missing name', { name: undefined }],
    ['empty name', { name: '' }],
    ['missing version', { version: undefined }],
    ['missing capabilities', { capabilities: undefined }],
    ['missing skills', { skills: undefined }],
    ['missing default modes', { defaultInputModes: undefined }],
    ['no interfaces', { supportedInterfaces: [] }],
    ['unknown top-level field', { unexpectedField: true }],
    ['wrong type', { name: 42 }],
    ['skill without id', { skills: [{ name: 'x' }] }],
    [
      'duplicate skill ids',
      {
        skills: [
          { id: 'a', name: 'A' },
          { id: 'a', name: 'B' },
        ],
      },
    ],
    [
      'interface without binding',
      { supportedInterfaces: [{ url: `${ORIGIN}/a2a`, protocolVersion: '1.0' }] },
    ],
    [
      'only unsupported protocol versions',
      {
        supportedInterfaces: [
          { url: `${ORIGIN}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '0.3' },
        ],
      },
    ],
    [
      'protocolVersion 1.0.1 is not "1.0" (D-024)',
      {
        supportedInterfaces: [
          { url: `${ORIGIN}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '1.0.1' },
        ],
      },
    ],
    [
      'protocolVersion 1.0.0 is not "1.0" (D-024)',
      {
        supportedInterfaces: [
          { url: `${ORIGIN}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '1.0.0' },
        ],
      },
    ],
    ['array instead of object', []],
  ])('%s → CARD_SCHEMA_INVALID', (_label, overrides) => {
    const card = Array.isArray(overrides)
      ? overrides
      : JSON.parse(JSON.stringify(buildCard(ORIGIN, overrides as Record<string, unknown>)));
    expect(validate(card)).toEqual({ ok: false, code: 'CARD_SCHEMA_INVALID' });
  });

  it.each([
    ['name too long', { name: 'n'.repeat(CARD_LIMITS.nameMax + 1) }],
    ['description too long', { description: 'd'.repeat(CARD_LIMITS.descriptionMax + 1) }],
    [
      'too many skills',
      {
        skills: Array.from({ length: CARD_LIMITS.skillsMax + 1 }, (_, i) => ({
          id: `s${i}`,
          name: 'S',
        })),
      },
    ],
    [
      'too many tags',
      { skills: [{ id: 's', name: 'S', tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }] },
    ],
    ['tag too long', { skills: [{ id: 's', name: 'S', tags: ['t'.repeat(65)] }] }],
    ['skill id too long', { skills: [{ id: 'i'.repeat(129), name: 'S' }] }],
  ])('%s → CARD_LIMITS_EXCEEDED', (_label, overrides) => {
    expect(validate(buildCard(ORIGIN, overrides))).toEqual({
      ok: false,
      code: 'CARD_LIMITS_EXCEEDED',
    });
  });
});

describe('supportedInterfaces policy (FR-024, C-015)', () => {
  const prod = origin(ORIGIN);
  const local = origin('http://localhost:8080', true);
  const check = (url: string, o = prod) =>
    checkSupportedInterfaces([{ url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }], o).ok;

  it('accepts https on the verified host and effective port, with any path or query', () => {
    expect(check(`${ORIGIN}/a2a/v1`)).toBe(true);
    expect(check('https://market.shop-demo.net:443/a2a')).toBe(true);
    expect(check('https://MARKET.shop-demo.net/a2a?x=1')).toBe(true);
  });

  it.each([
    ['http on a production origin', 'http://market.shop-demo.net/a2a'],
    ['ws', 'ws://market.shop-demo.net/a2a'],
    ['wss', 'wss://market.shop-demo.net/a2a'],
    ['grpc://', 'grpc://market.shop-demo.net:443'],
    ['another host', 'https://other.shop-demo.net/a2a'],
    ['a subdomain', 'https://api.market.shop-demo.net/a2a'],
    ['another port', 'https://market.shop-demo.net:8443/a2a'],
    ['user info', 'https://user@market.shop-demo.net/a2a'],
    ['fragment', 'https://market.shop-demo.net/a2a#x'],
    ['IP literal', 'https://198.51.100.7/a2a'],
    ['garbage', 'not a url'],
  ])('rejects %s', (_label, url) => {
    expect(check(url)).toBe(false);
  });

  it('allows only http on the exact localhost authority in local mode', () => {
    expect(check('http://localhost:8080/a2a', local)).toBe(true);
    expect(check('http://localhost:9090/a2a', local)).toBe(false);
    expect(check('https://localhost:8080/a2a', local)).toBe(false);
    expect(check('ws://localhost:8080/a2a', local)).toBe(false);
    expect(check('http://127.0.0.1:8080/a2a', local)).toBe(false);
  });

  it('fails the whole card when any interface violates the policy', () => {
    expect(
      checkSupportedInterfaces(
        [
          { url: `${ORIGIN}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
          {
            url: 'https://evil.shop-demo.net/a2a',
            protocolBinding: 'GRPC',
            protocolVersion: '1.0',
          },
        ],
        prod,
      ),
    ).toEqual({ ok: false, code: 'CARD_INTERFACE_NOT_ALLOWED' });
  });
});
