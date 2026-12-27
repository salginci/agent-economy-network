// SPDX-License-Identifier: Apache-2.0
// T059 (Feature 003, US6): order events are labelled, contain no secrets and imply no payment or
// fulfillment (Q19, SC-007, FR-019, FR-027, FR-028). A full order scenario on both agents (placement,
// status, a business refusal, a duplicate replay, the owner listing) is exported, merged into the
// timeline and swept together with both stores and every captured log.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runEventsCommand } from '../../src/cli/eventsCommand.js';
import { runOrderCommand } from '../../src/cli/orderCommand.js';
import { runOrdersCommand } from '../../src/cli/ordersCommand.js';
import { runTimelineCommand } from '../../src/cli/timelineCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { ORDER_EVENT_TYPES } from '../../src/shared/eventTypes.js';
import { ORDER_NOTICE } from '../../src/shared/order/contract.js';
import { buyerCaller, putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { agreedNegotiation, orderMessage, sendOrder } from '../support/order.js';

let h: Harness;
const outputs: string[] = [];
const known: string[] = [];
let events: { eventType: string; truthLabel: string; summary: Record<string, unknown> }[] = [];

const io = {
  stdout: (t: string) => outputs.push(t),
  stderr: (t: string) => outputs.push(t),
  shellEnv: {},
};

beforeAll(async () => {
  h = await startHarness();
  const store = openPersonalStore(h.personal.config);
  const agree = async (productId: string, quantity: number, stock: number) => {
    await putProduct(h, productId, {
      listPriceCents: 600,
      floorPriceCents: 500,
      stockQuantity: stock,
    });
    setLimit(store, { productId, currency: 'USD', targetCents: 600, maxCents: 600 });
    const r = await createPersonalNegotiator({ config: h.personal.config, store }).negotiate({
      productId,
      quantity,
    });
    if (!r.ok || r.outcome !== 'AGREED') throw new Error('not agreed');
    return r.negotiationId;
  };
  let placed: string;
  let refused: string;
  try {
    placed = await agree('oe-item', 2, 5);
    refused = await agree('oe-short', 2, 3);
  } finally {
    store.close();
  }
  const order = (...args: string[]) =>
    runOrderCommand(['--config', h.personal.configPath, ...args], io);
  expect(await order('place', placed)).toBe(0);
  expect(await order('status', placed)).toBe(0);
  expect(await order('list')).toBe(0);
  await putProduct(h, 'oe-short', { listPriceCents: 600, floorPriceCents: 500, stockQuantity: 1 });
  expect(await order('place', refused)).toBe(0); // a confirmed refusal

  // A duplicate replay and an ALREADY_ORDERED answer at the seller (raw requests).
  const token = await buyerCaller(h);
  const ids = await agreedNegotiation(h, { productId: 'oe-item', quantity: 1, token });
  const body = orderMessage('PLACE_ORDER', ids);
  await sendOrder(h, token, body);
  await sendOrder(h, token, body);
  await sendOrder(h, token, orderMessage('PLACE_ORDER', ids));

  // The seller owner's listing.
  const credential = await h.ownerCredential(h.market.ownerSubject);
  const catalogFile = h.writeConfig('oe-catalog.env', {
    AEN_ENVIRONMENT_PROFILE: 'test',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_MARKET_AGENT_URL: `http://localhost:${h.market.port}`,
    AEN_OWNER_CREDENTIAL: credential,
  });
  expect(await runOrdersCommand(['--config', catalogFile, 'list'], io)).toBe(0);

  const m: string[] = [];
  const p: string[] = [];
  await runEventsCommand(['--config', h.market.configPath, 'export'], {
    ...io,
    stdout: (t) => m.push(t),
  });
  await runEventsCommand(['--config', h.personal.configPath, 'export'], {
    ...io,
    stdout: (t) => p.push(t),
  });
  const mFile = path.join(h.dir, 'oe-m.ndjson');
  const pFile = path.join(h.dir, 'oe-p.ndjson');
  writeFileSync(mFile, m.join(''));
  writeFileSync(pFile, p.join(''));
  outputs.push(m.join(''), p.join(''));
  expect(await runTimelineCommand([mFile, pFile], io)).toBe(0);
  events = [...m, ...p]
    .join('')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as (typeof events)[number]);

  known.push(
    credential.replace(/^Bearer\s+/i, ''),
    (await h.ownerCredential(h.personal.ownerSubject)).replace(/^Bearer\s+/i, ''),
    String(h.keys.get(h.personal.agentId)?.privateKey.export({ format: 'jwk' }).d),
  );
  const personalCredential = h.personal.config.ownerCredential?.reveal();
  if (personalCredential !== undefined) known.push(personalCredential.replace(/^Bearer\s+/i, ''));
});
afterAll(async () => h?.close());

const JWS = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const SECRET_SHAPES = [
  JWS,
  /Bearer\s+[A-Za-z0-9._~+/-]{8,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /"d"\s*:\s*"/,
];

function assertClean(label: string, text: string): void {
  for (const shape of SECRET_SHAPES)
    expect(shape.test(text), `${label} matches ${String(shape)}`).toBe(false);
  for (const secret of known) {
    expect(text.includes(secret), `${label} contains a known secret`).toBe(false);
    const sig = secret.split('.')[2];
    if (sig !== undefined && sig.length > 16)
      expect(text.includes(sig), `${label} contains a JWS fragment`).toBe(false);
  }
}

const ORDER_TYPES: readonly string[] = ORDER_EVENT_TYPES;
/** Order events, plus message events about order payloads. */
const orderEvents = () =>
  events.filter(
    (e) =>
      ORDER_TYPES.includes(e.eventType) ||
      ['PLACE_ORDER', 'CANCEL_ORDER', 'GET_ORDER', 'ORDER_RESPONSE'].includes(
        String(e.summary['payloadType']),
      ),
  );

describe('FR-027: every order event is LIVE', () => {
  it('the scenario produced the order events, all labelled LIVE', () => {
    const types = new Set(orderEvents().map((e) => e.eventType));
    for (const t of [
      'ORDER_REQUESTED',
      'STOCK_CHECKED',
      'ORDER_PLACED',
      'STOCK_DECREMENTED',
      'ORDER_CONFIRMED',
      'ORDER_REFUSED',
      'ORDER_STATUS_REPORTED',
      'ORDER_STATUS_OBSERVED',
    ])
      expect(types).toContain(t);
    expect(events.some((e) => e.eventType === 'DUPLICATE_MESSAGE_REPLAYED')).toBe(true);
    expect(orderEvents().length).toBeGreaterThan(10);
    expect(orderEvents().every((e) => e.truthLabel === 'LIVE')).toBe(true);
    expect(events.every((e) => e.truthLabel === 'LIVE')).toBe(true);
  });
});

describe('FR-028: no token-, key- or credential-shaped strings anywhere', () => {
  it('in both stores, including their WAL files', () => {
    for (const file of [h.market.config.storePath, h.personal.config.storePath]) {
      for (const f of [file, `${file}-wal`]) {
        if (existsSync(f)) assertClean(f, readFileSync(f).toString('latin1'));
      }
    }
  });

  it('in the exports, the order, orders and timeline output', () => {
    expect(outputs.join('\n')).toMatch(/ORDER_PLACED/);
    assertClean('CLI output', outputs.join('\n'));
  });

  it('in the captured logs of every agent process', () => {
    const logs = {
      market: h.market.logs.text(),
      personal: h.personal.logs.text(),
    };
    expect(logs.market).toMatch(/incoming request/);
    for (const [name, text] of Object.entries(logs)) assertClean(`${name} log`, text);
  });
});

describe('FR-019, SC-007: nothing says or implies paid, shipped or delivered', () => {
  const IMPLIES = /paid|payment|settle|ship|deliver|fulfil/i;

  /** Every key and every string value of a summary, except the fixed not-paid notice. */
  function words(value: unknown, out: string[] = []): string[] {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach((v) => words(v, out));
    else if (value !== null && typeof value === 'object')
      for (const [k, v] of Object.entries(value)) {
        out.push(k);
        if (!(k === 'notice' && v === ORDER_NOTICE)) words(v, out);
      }
    return out;
  }

  it('no order event type implies it', () => {
    for (const t of ORDER_TYPES) expect(t).not.toMatch(IMPLIES);
  });

  it('no order event summary key or value implies it (the fixed not-paid notice aside)', () => {
    for (const e of orderEvents())
      for (const w of words(e.summary)) expect(w, `${e.eventType}: ${w}`).not.toMatch(IMPLIES);
  });

  it('where a notice is carried, it is the not-paid notice', () => {
    const notices = orderEvents()
      .map((e) => e.summary['notice'])
      .filter((n) => n !== undefined);
    expect(notices.length).toBeGreaterThan(0);
    expect(notices.every((n) => n === ORDER_NOTICE)).toBe(true);
  });

  it('no order status other than PLACED or CANCELED appears in any order event', () => {
    for (const e of orderEvents()) {
      const status = e.summary['status'];
      if (status !== undefined) expect(['PLACED', 'CANCELED', 'NO_ORDER']).toContain(status);
    }
  });
});
