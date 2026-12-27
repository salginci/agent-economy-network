// SPDX-License-Identifier: Apache-2.0
// T017: event records and logging (FR-024, FR-025, FR-026; data-model.md §1.5, §3).
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { MARKET_MIGRATIONS } from '../../src/market/store/schema.js';
import { EVENT_TYPES, FEATURE_002_EVENT_TYPES } from '../../src/shared/eventTypes.js';
import {
  EventError,
  appendEvent,
  assertNonSecretSummary,
  exportEvents,
  exportEventsReadOnly,
  toNdjson,
} from '../../src/shared/events.js';
import { createLogger } from '../../src/shared/logger.js';
import { openStore } from '../../src/shared/store/sqlite.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-events-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const agentId = randomUUID();
function store() {
  return openStore({
    path: path.join(dir, `e${++n}.sqlite`),
    role: 'MARKET_AGENT',
    agentId,
    migrations: MARKET_MIGRATIONS,
  });
}

describe('appendEvent', () => {
  it('records LIVE events with the store role and agent ID', () => {
    const s = store();
    const e = appendEvent(s, {
      type: 'DECISION',
      negotiationId: 'n-1',
      summary: { rule: 'SELLER_ACCEPT_AT_FLOOR' },
    });
    expect(e).toMatchObject({
      agentRole: 'MARKET_AGENT',
      agentId,
      truthLabel: 'LIVE',
      eventType: 'DECISION',
    });
    expect(e.eventId).toMatch(/^[0-9a-f-]{36}$/);
    s.close();
  });

  it('accepts only LIVE as the truth label', () => {
    const s = store();
    expect(() =>
      appendEvent(s, {
        type: 'DECISION',
        summary: {},
        truthLabel: 'SIMULATED' as unknown as 'LIVE',
      }),
    ).toThrow(EventError);
    s.close();
  });

  it('accepts only the data-model.md §3 event types', () => {
    const s = store();
    for (const type of EVENT_TYPES)
      expect(() => appendEvent(s, { type, summary: {} })).not.toThrow();
    expect(() => appendEvent(s, { type: 'PAYMENT_SETTLED' as never, summary: {} })).toThrow(
      EventError,
    );
    s.close();
  });

  it('refuses token-, credential- and key-shaped summaries', () => {
    const jwt = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZS1zaWduYXR1cmU';
    const bad: Record<string, unknown>[] = [
      { token: 'abc' },
      { authorization: 'Bearer abc' },
      { ownerCredential: 'x' },
      { nested: { privateKey: 'x' } },
      { note: `Bearer ${jwt}` },
      { value: jwt },
      { list: ['ok', jwt] },
      { pem: '-----BEGIN PRIVATE KEY-----\nMIGHAgEA\n-----END PRIVATE KEY-----' },
      { jwk: { kty: 'EC', crv: 'P-256', d: 'secret-d', x: 'x', y: 'y' } },
      { note: 'mock.eyJpc3MiOiJodHRwczovL2lzc3VlciIsInN1YiI6Im93bmVyIn0' },
    ];
    for (const summary of bad)
      expect(() => assertNonSecretSummary(summary), JSON.stringify(summary)).toThrow(EventError);
    expect(() =>
      assertNonSecretSummary({
        amountCents: 450,
        state: 'OFFERED',
        reason: 'OFFER_SUPERSEDED',
        offerId: randomUUID(),
      }),
    ).not.toThrow();
    const s = store();
    expect(() => appendEvent(s, { type: 'TOKEN_OBTAINED', summary: { token: jwt } })).toThrow(
      EventError,
    );
    expect((s.db.prepare('SELECT COUNT(*) AS c FROM agent_event').get() as { c: number }).c).toBe(
      0,
    );
    s.close();
  });
});

describe('export', () => {
  it('produces camelCase NDJSON, optionally filtered by negotiation', () => {
    const s = store();
    appendEvent(s, {
      type: 'MESSAGE_RECEIVED',
      negotiationId: 'n-1',
      messageId: 'm-1',
      summary: { payloadType: 'QUOTE_REQUEST' },
    });
    appendEvent(s, { type: 'DECISION', negotiationId: 'n-2', summary: { rule: 'X' } });
    const all = exportEvents(s);
    expect(all).toHaveLength(2);
    expect(Object.keys(all[0] as object).sort()).toEqual(
      [
        'agentId',
        'agentRole',
        'eventId',
        'eventType',
        'messageId',
        'negotiationId',
        'occurredAt',
        'orderId',
        'seq',
        'summary',
        'truthLabel',
      ].sort(),
    );
    expect(all[0]?.summary).toEqual({ payloadType: 'QUOTE_REQUEST' });
    expect(exportEvents(s, { negotiationId: 'n-2' }).map((e) => e.eventType)).toEqual(['DECISION']);
    const lines = toNdjson(all).trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] as string)).toMatchObject({
      truthLabel: 'LIVE',
      negotiationId: 'n-2',
    });
    s.close();
  });

  it('reads through a read-only connection that checks the store identity', () => {
    const s = store();
    appendEvent(s, { type: 'DECISION', negotiationId: 'n-1', summary: {} });
    const p = s.path;
    s.close();
    const exported = exportEventsReadOnly({ path: p, role: 'MARKET_AGENT', agentId });
    expect(exported).toHaveLength(1);
    expect(() =>
      exportEventsReadOnly({ path: p, role: 'MARKET_AGENT', agentId: randomUUID() }),
    ).toThrow();
    expect(() => exportEventsReadOnly({ path: p, role: 'PERSONAL_AGENT', agentId })).toThrow();
    expect(() =>
      exportEventsReadOnly({
        path: path.join(dir, 'missing.sqlite'),
        role: 'MARKET_AGENT',
        agentId,
      }),
    ).toThrow();
  });
});

describe('logger redaction', () => {
  it('redacts authorization, tokens, credentials and the owner credential variable', () => {
    let out = '';
    const logger = createLogger({
      level: 'info',
      destination: new Writable({
        write(c: Buffer, _e, cb) {
          out += c.toString();
          cb();
        },
      }),
    });
    logger.info(
      {
        authorization: 'Bearer secret-a',
        headers: { authorization: 'Bearer secret-b' },
        req: { headers: { authorization: 'Bearer secret-c' } },
        token: 'secret-d',
        credential: 'secret-e',
        ownerCredential: 'secret-f',
        AEN_OWNER_CREDENTIAL: 'secret-g',
        env: { AEN_OWNER_CREDENTIAL: 'secret-h' },
        privateKey: 'secret-i',
        body: { token: 'secret-j' },
      },
      'test',
    );
    expect(out).toContain('[REDACTED]');
    for (const c of 'abcdefghij') expect(out).not.toContain(`secret-${c}`);
  });
});

// T007 (Feature 003): order event types and the optional order ID (data-model.md §3; R-8).
const FEATURE_002_LIST = [
  'CATALOG_PRODUCT_UPSERTED',
  'CATALOG_PRODUCT_REMOVED',
  'BUYER_LIMIT_SET',
  'COUNTERPART_DISCOVERED',
  'NO_COUNTERPART_FOUND',
  'COUNTERPART_VALIDATED',
  'COUNTERPART_REJECTED',
  'ACTIVE_CHECK_PASSED',
  'ACTIVE_CHECK_FAILED',
  'TOKEN_OBTAINED',
  'TOKEN_REFUSED',
  'AUTH_ACCEPTED',
  'AUTH_REJECTED',
  'MESSAGE_SENT',
  'MESSAGE_RECEIVED',
  'DECISION',
  'NEGOTIATION_STATE_CHANGED',
  'OFFER_EXPIRED',
  'NEGOTIATION_FINISHED',
  'DUPLICATE_MESSAGE_REPLAYED',
];
const ORDER_EVENT_TYPES = [
  'ORDER_REQUESTED',
  'ORDER_REQUEST_UNCONFIRMED',
  'ORDER_CONFIRMED',
  'ORDER_REFUSED',
  'ORDER_REQUEST_FAILED',
  'ORDER_DISPUTED',
  'ORDER_STATUS_OBSERVED',
  'STOCK_CHECKED',
  'ORDER_PLACED',
  'STOCK_DECREMENTED',
  'ORDER_CANCELED',
  'STOCK_RESTORED',
  'ORDER_STATUS_REPORTED',
];

describe('Feature 003 event types (T007)', () => {
  it('freezes the Feature 002 list and extends it with exactly the 13 order event types', () => {
    expect([...FEATURE_002_EVENT_TYPES]).toEqual(FEATURE_002_LIST);
    expect(Object.isFrozen(FEATURE_002_EVENT_TYPES)).toBe(true);
    expect([...EVENT_TYPES]).toEqual([...FEATURE_002_LIST, ...ORDER_EVENT_TYPES]);
  });

  it('no event type says or implies paid, shipped or delivered', () => {
    for (const t of EVENT_TYPES) expect(t).not.toMatch(/PAID|PAYMENT|SHIPPED|DELIVERED|SETTLE/);
  });

  it('records and exports an optional orderId (null when absent) and filters by it', () => {
    const s = store();
    const placed = appendEvent(s, {
      type: 'ORDER_PLACED',
      negotiationId: 'n-1',
      orderId: 'o-1',
      summary: { quantity: 2, unitPriceCents: 450 },
    });
    expect(placed.orderId).toBe('o-1');
    appendEvent(s, { type: 'DECISION', negotiationId: 'n-1', summary: {} });
    const all = exportEvents(s);
    expect(all.map((e) => e.orderId)).toEqual(['o-1', null]);
    expect(exportEvents(s, { orderId: 'o-1' }).map((e) => e.eventType)).toEqual(['ORDER_PLACED']);
    expect(exportEvents(s, { negotiationId: 'n-1' })).toHaveLength(2);
    const p = s.path;
    s.close();
    expect(
      exportEventsReadOnly({ path: p, role: 'MARKET_AGENT', agentId }).map((e) => e.orderId),
    ).toEqual(['o-1', null]);
  });

  it('refuses secret-shaped order summaries without writing anything', () => {
    const s = store();
    expect(() =>
      appendEvent(s, {
        type: 'ORDER_REQUESTED',
        orderId: 'o-1',
        summary: { authorization: 'Bearer x' },
      }),
    ).toThrow(EventError);
    expect((s.db.prepare('SELECT COUNT(*) AS c FROM agent_event').get() as { c: number }).c).toBe(
      0,
    );
    s.close();
  });
});
