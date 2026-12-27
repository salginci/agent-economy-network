// SPDX-License-Identifier: Apache-2.0
// T057 (US4): observe the lifecycle (FR-024, FR-024a, FR-025, FR-026, SC-004, SC-007). Each agent
// exports its own events (read-only); the timeline merges them by occurredAt, then agent role, then
// seq, with a truth label on every line.
// Feature 003 T058 (US6; SC-006, SC-008; FR-024–FR-027): order events from both stores follow the
// negotiation in the same merge; the table gains an ORDER ID column; `--order <id>` keeps only the
// events that carry that order ID; `--negotiation <id>` includes the negotiation's order events.
// Feature 002 output is unchanged apart from the added column (pinned below against the output the
// pre-Feature 003 timeline produced for a fixed Feature 002 export).
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runEventsCommand } from '../../src/cli/eventsCommand.js';
import { runOrderCommand } from '../../src/cli/orderCommand.js';
import { runTimelineCommand } from '../../src/cli/timelineCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
let nid: string;
let marketExport: string;
let personalExport: string;
const io = (out: string[], err: string[] = out) => ({
  stdout: (t: string) => out.push(t),
  stderr: (t: string) => err.push(t),
  shellEnv: {},
});

beforeAll(async () => {
  h = await startHarness();
  await putProduct(h, 't-item', { listPriceCents: 1000, floorPriceCents: 800 });
  const store = openPersonalStore(h.personal.config);
  setLimit(store, { productId: 't-item', currency: 'USD', targetCents: 700, maxCents: 950 });
  const r = await createPersonalNegotiator({ config: h.personal.config, store }).negotiate({
    productId: 't-item',
    quantity: 2,
  });
  store.close();
  if (!r.ok) throw new Error('negotiation did not run');
  nid = r.negotiationId;
  const m: string[] = [];
  const p: string[] = [];
  expect(
    await runEventsCommand(
      ['--config', h.market.configPath, 'export', '--negotiation', nid],
      io(m),
    ),
  ).toBe(0);
  expect(
    await runEventsCommand(
      ['--config', h.personal.configPath, 'export', '--negotiation', nid],
      io(p),
    ),
  ).toBe(0);
  marketExport = path.join(h.dir, 'market.ndjson');
  personalExport = path.join(h.dir, 'personal.ndjson');
  writeFileSync(marketExport, m.join(''));
  writeFileSync(personalExport, p.join(''));
});
afterAll(async () => h?.close());

const lines = (file: string) =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe('events export', () => {
  it('exports camelCase NDJSON filtered by negotiation, from each agent’s own store', () => {
    const m = lines(marketExport);
    const p = lines(personalExport);
    expect(m.length).toBeGreaterThan(3);
    expect(p.length).toBeGreaterThan(3);
    expect(m.every((e) => e['agentRole'] === 'MARKET_AGENT' && e['negotiationId'] === nid)).toBe(
      true,
    );
    expect(p.every((e) => e['agentRole'] === 'PERSONAL_AGENT' && e['negotiationId'] === nid)).toBe(
      true,
    );
    expect(Object.keys(m[0] as object)).toContain('occurredAt');
  });

  it('is read-only: the store is unchanged by an export', async () => {
    const count = () =>
      (
        h.market.runtime.store.db.prepare('SELECT COUNT(*) AS c FROM agent_event').get() as {
          c: number;
        }
      ).c;
    const before = count();
    await runEventsCommand(['--config', h.market.configPath, 'export'], io([]));
    expect(count()).toBe(before);
  });

  it('exits 2 on usage errors', async () => {
    expect(await runEventsCommand(['--config', h.market.configPath, 'dump'], io([]))).toBe(2);
    expect(await runEventsCommand(['export'], io([]))).toBe(2);
  });
});

describe('US-4.1 and US-4.2: the combined timeline', () => {
  it('merges both exports chronologically (occurredAt, agent role, seq) with LIVE on every line', async () => {
    const out: string[] = [];
    expect(
      await runTimelineCommand([marketExport, personalExport, '--format', 'ndjson'], io(out)),
    ).toBe(0);
    const merged = out
      .join('')
      .trim()
      .split('\n')
      .map(
        (l) =>
          JSON.parse(l) as {
            occurredAt: string;
            agentRole: string;
            seq: number;
            truthLabel: string;
            eventType: string;
          },
      );
    expect(merged.length).toBe(lines(marketExport).length + lines(personalExport).length);
    for (let i = 1; i < merged.length; i++) {
      const [a, b] = [merged[i - 1], merged[i]] as [
        (typeof merged)[number],
        (typeof merged)[number],
      ];
      const key = (e: typeof a) =>
        `${e.occurredAt}|${e.agentRole}|${String(e.seq).padStart(12, '0')}`;
      expect(key(a) <= key(b)).toBe(true);
    }
    expect(merged.every((e) => e.truthLabel === 'LIVE')).toBe(true);
    // The buyer discovers before the seller receives anything.
    expect(merged[0]?.agentRole).toBe('PERSONAL_AGENT');
  });

  it('prints a table with time, role, negotiation ID, event type, summary and truth label', async () => {
    const out: string[] = [];
    expect(
      await runTimelineCommand([personalExport, marketExport, '--negotiation', nid], io(out)),
    ).toBe(0);
    const text = out.join('\n');
    expect(text).toMatch(
      /TIME\s+AGENT ROLE\s+NEGOTIATION ID\s+ORDER ID\s+EVENT TYPE\s+SUMMARY\s+TRUTH LABEL/,
    );
    const rows = text.split('\n').filter((l) => l.includes(nid));
    expect(rows.length).toBeGreaterThan(6);
    expect(rows.every((r) => r.trimEnd().endsWith('LIVE'))).toBe(true);
  });

  it('SC-007: the outcome and agreed terms are readable from the timeline alone', async () => {
    const out: string[] = [];
    await runTimelineCommand([marketExport, personalExport], io(out));
    const finished = out
      .join('\n')
      .split('\n')
      .filter((l) => l.includes('NEGOTIATION_FINISHED'));
    expect(finished).toHaveLength(2); // one per agent
    for (const row of finished) {
      expect(row).toMatch(/outcome=AGREED/);
      expect(row).toMatch(/agreed 8\.50 USD each x 2 each = 17\.00 USD/);
    }
  });

  it('reports a missing or unknown truth label as an error instead of displaying it', async () => {
    const bad = path.join(h.dir, 'bad.ndjson');
    const good = lines(marketExport);
    writeFileSync(
      bad,
      [
        JSON.stringify({ ...good[0], truthLabel: 'SIMULATED' }),
        JSON.stringify({ ...good[1], truthLabel: undefined }),
      ].join('\n'),
    );
    const out: string[] = [];
    const err: string[] = [];
    expect(await runTimelineCommand([bad, personalExport], io(out, err))).toBe(1);
    expect(err.join('\n')).toMatch(/bad\.ndjson:1: unknown truth label/);
    expect(err.join('\n')).toMatch(/bad\.ndjson:2: missing truth label/);
    expect(out.join('\n')).not.toContain('SIMULATED');
  });

  it('exits 2 without input files', async () => {
    expect(await runTimelineCommand([], io([]))).toBe(2);
  });
});

describe('US-4.3: no secrets', () => {
  it('contains no tokens, credentials or keys in exports or timeline output', async () => {
    const out: string[] = [];
    await runTimelineCommand([marketExport, personalExport], io(out));
    for (const text of [
      readFileSync(marketExport, 'utf8'),
      readFileSync(personalExport, 'utf8'),
      out.join('\n'),
    ]) {
      expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}\./);
      expect(text).not.toMatch(/Bearer\s/i);
      expect(text).not.toMatch(/PRIVATE KEY|"d":/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Feature 003 T058 (US6): the order lifecycle in the timeline.

interface Ev {
  seq: number;
  occurredAt: string;
  agentRole: string;
  agentId: string;
  negotiationId: string | null;
  orderId: string | null;
  eventType: string;
  truthLabel: string;
  summary: Record<string, unknown>;
}

describe('US6: order events in the combined timeline', () => {
  let placedNid: string;
  let otherNid: string;
  let refusedNid: string;
  let orderId: string;
  let otherOrderId: string;
  let allMarket: string;
  let allPersonal: string;

  const run = async (cmd: typeof runOrderCommand, args: string[]) => {
    const out: string[] = [];
    const code = await cmd(['--config', h.personal.configPath, ...args], io(out));
    return { code, text: out.join('\n') };
  };
  const exportAll = async (configPath: string, file: string, extra: string[] = []) => {
    const out: string[] = [];
    expect(await runEventsCommand(['--config', configPath, 'export', ...extra], io(out))).toBe(0);
    const target = path.join(h.dir, file);
    writeFileSync(target, out.join(''));
    return target;
  };
  const timeline = async (args: string[]) => {
    const out: string[] = [];
    const code = await runTimelineCommand(args, io(out));
    return { code, text: out.join('\n'), out };
  };
  const merged = async (args: string[]): Promise<Ev[]> => {
    const r = await timeline([...args, '--format', 'ndjson']);
    expect(r.code).toBe(0);
    const text = r.out.join('').trim();
    return text === '' ? [] : text.split('\n').map((l) => JSON.parse(l) as Ev);
  };
  const sellerOrderId = (nid: string) =>
    (
      h.market.runtime.store.db
        .prepare('SELECT order_id FROM market_order WHERE negotiation_id = ?')
        .get(nid) as { order_id: string }
    ).order_id;

  beforeAll(async () => {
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
    try {
      placedNid = await agree('t-order', 2, 5);
      otherNid = await agree('t-order-2', 1, 5);
      refusedNid = await agree('t-refuse', 2, 3);
    } finally {
      store.close();
    }
    expect((await run(runOrderCommand, ['place', placedNid])).code).toBe(0);
    expect((await run(runOrderCommand, ['status', placedNid])).code).toBe(0);
    expect((await run(runOrderCommand, ['place', otherNid])).code).toBe(0);
    // Not enough stock any more: a confirmed refusal on both sides.
    await putProduct(h, 't-refuse', {
      listPriceCents: 600,
      floorPriceCents: 500,
      stockQuantity: 1,
    });
    const refused = await run(runOrderCommand, ['place', refusedNid]);
    expect(refused.text).toMatch(/REFUSED INSUFFICIENT_STOCK/);
    orderId = sellerOrderId(placedNid);
    otherOrderId = sellerOrderId(otherNid);
    allMarket = await exportAll(h.market.configPath, 'all-market.ndjson');
    allPersonal = await exportAll(h.personal.configPath, 'all-personal.ndjson');
  });

  it('events export carries orderId on every record: null for Feature 002 events', () => {
    for (const file of [allMarket, allPersonal]) {
      const events = lines(file);
      expect(events.every((e) => 'orderId' in e)).toBe(true);
      expect(
        events
          .filter((e) => !String(e['eventType']).startsWith('ORDER_') && e['orderId'] !== null)
          .every((e) => ['STOCK_DECREMENTED', 'MESSAGE_SENT'].includes(String(e['eventType']))),
      ).toBe(true);
      expect(
        events
          .filter((e) => e['eventType'] === 'NEGOTIATION_FINISHED')
          .every((e) => e['orderId'] === null),
      ).toBe(true);
    }
  });

  it('each export stays within its own store: the seller’s and the buyer’s order events are separate', () => {
    const m = lines(allMarket);
    const p = lines(allPersonal);
    expect(
      m.every((e) => e['agentRole'] === 'MARKET_AGENT' && e['agentId'] === h.market.agentId),
    ).toBe(true);
    expect(
      p.every((e) => e['agentRole'] === 'PERSONAL_AGENT' && e['agentId'] === h.personal.agentId),
    ).toBe(true);
    const types = (es: Record<string, unknown>[]) => new Set(es.map((e) => e['eventType']));
    expect(types(m)).toContain('ORDER_PLACED');
    expect(types(m)).not.toContain('ORDER_CONFIRMED');
    expect(types(p)).toContain('ORDER_CONFIRMED');
    expect(types(p)).not.toContain('ORDER_PLACED');
  });

  it('SC-006: the order events follow the negotiation, in lifecycle order, merged across both agents', async () => {
    const events = (await merged([allMarket, allPersonal])).filter(
      (e) => e.negotiationId === placedNid,
    );
    const first = (type: string, role?: string) =>
      events.findIndex((e) => e.eventType === type && (role === undefined || e.agentRole === role));
    const lastNegotiationEvent = Math.max(
      ...events
        .map((e, i) => ({ e, i }))
        .filter(({ e }) => e.eventType === 'NEGOTIATION_FINISHED')
        .map(({ i }) => i),
    );
    const requested = first('ORDER_REQUESTED', 'PERSONAL_AGENT');
    const checked = first('STOCK_CHECKED', 'MARKET_AGENT');
    const placed = first('ORDER_PLACED', 'MARKET_AGENT');
    const decremented = first('STOCK_DECREMENTED', 'MARKET_AGENT');
    const confirmed = first('ORDER_CONFIRMED', 'PERSONAL_AGENT');
    for (const i of [requested, checked, placed, decremented, confirmed])
      expect(i).toBeGreaterThan(-1);
    expect(lastNegotiationEvent).toBeLessThan(requested);
    expect(requested).toBeLessThan(checked);
    expect(checked).toBeLessThan(placed);
    expect(placed).toBeLessThan(confirmed);
    expect(decremented).toBeLessThan(confirmed);
    // The status query comes after the placement on both sides.
    expect(first('ORDER_STATUS_REPORTED', 'MARKET_AGENT')).toBeGreaterThan(confirmed);
    expect(first('ORDER_STATUS_OBSERVED', 'PERSONAL_AGENT')).toBeGreaterThan(
      first('ORDER_STATUS_REPORTED', 'MARKET_AGENT'),
    );
    expect(events.every((e) => e.truthLabel === 'LIVE')).toBe(true);
  });

  it('SC-008: both agents record the same result for a placed and for a refused request', async () => {
    const events = await merged([allMarket, allPersonal]);
    const one = (nid: string, type: string, role: string) =>
      events.filter((e) => e.negotiationId === nid && e.eventType === type && e.agentRole === role);
    const placed = one(placedNid, 'ORDER_PLACED', 'MARKET_AGENT');
    const confirmed = one(placedNid, 'ORDER_CONFIRMED', 'PERSONAL_AGENT');
    expect(placed).toHaveLength(1);
    expect(confirmed).toHaveLength(1);
    expect(placed[0]?.orderId).toBe(orderId);
    expect(confirmed[0]?.orderId).toBe(orderId);
    for (const k of ['productId', 'quantity', 'unitPriceCents', 'totalCents'])
      expect(confirmed[0]?.summary[k]).toEqual(placed[0]?.summary[k]);
    expect(confirmed[0]?.summary['status']).toBe('PLACED');

    const sellerRefused = one(refusedNid, 'ORDER_REFUSED', 'MARKET_AGENT');
    const buyerRefused = one(refusedNid, 'ORDER_REFUSED', 'PERSONAL_AGENT');
    expect(sellerRefused).toHaveLength(1);
    expect(buyerRefused).toHaveLength(1);
    expect(sellerRefused[0]?.summary['reason']).toBe('INSUFFICIENT_STOCK');
    expect(buyerRefused[0]?.summary['reason']).toBe('INSUFFICIENT_STOCK');
    expect(events.filter((e) => e.negotiationId === refusedNid && e.orderId !== null)).toEqual([]);
  });

  it('the table has an ORDER ID column: the order ID on order rows, "-" on Feature 002 rows', async () => {
    const r = await timeline([allMarket, allPersonal, '--negotiation', placedNid]);
    expect(r.code).toBe(0);
    const [header, ...rows] = r.text.split('\n');
    expect(header).toMatch(
      /^TIME\s+AGENT ROLE\s+NEGOTIATION ID\s+ORDER ID\s+EVENT TYPE\s+SUMMARY\s+TRUTH LABEL$/,
    );
    const placedRow = rows.find((l) => /\sORDER_PLACED\s/.test(l));
    expect(placedRow).toMatch(new RegExp(`${placedNid}\\s+${orderId}\\s+ORDER_PLACED\\s`));
    const finished = rows.filter((l) => /\sNEGOTIATION_FINISHED\s/.test(l));
    expect(finished.length).toBe(2);
    for (const row of finished)
      expect(row).toMatch(new RegExp(`${placedNid}\\s+-\\s+NEGOTIATION_FINISHED\\s`));
    // The not-paid notice stays readable on the placement row.
    expect(placedRow).toMatch(/notice="Not paid\./);
  });

  it('--negotiation includes that negotiation’s order events and nothing of other negotiations', async () => {
    const events = await merged([allMarket, allPersonal, '--negotiation', placedNid]);
    expect(events.every((e) => e.negotiationId === placedNid)).toBe(true);
    const types = new Set(events.map((e) => e.eventType));
    for (const t of ['NEGOTIATION_FINISHED', 'ORDER_REQUESTED', 'ORDER_PLACED', 'ORDER_CONFIRMED'])
      expect(types).toContain(t);
    expect(events.some((e) => e.orderId === otherOrderId)).toBe(false);
  });

  it('--order keeps exactly the events carrying that order ID, from both agents, in merge order', async () => {
    const all = await merged([allMarket, allPersonal]);
    const selected = await merged([allMarket, allPersonal, '--order', orderId]);
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.every((e) => e.orderId === orderId)).toBe(true);
    expect(selected).toEqual(all.filter((e) => e.orderId === orderId)); // same order, nothing added
    const roles = new Set(selected.map((e) => e.agentRole));
    expect(roles).toEqual(new Set(['MARKET_AGENT', 'PERSONAL_AGENT']));
    const types = new Set(selected.map((e) => e.eventType));
    for (const t of [
      'ORDER_PLACED',
      'STOCK_DECREMENTED',
      'ORDER_CONFIRMED',
      'ORDER_STATUS_REPORTED',
      'ORDER_STATUS_OBSERVED',
    ])
      expect(types).toContain(t);
    // No other order, and no event without an order ID (a request or stock check before placement
    // carries none; those are shown with --negotiation).
    expect(selected.some((e) => e.negotiationId === otherNid)).toBe(false);
    expect(types).not.toContain('NEGOTIATION_FINISHED');

    const table = await timeline([allMarket, allPersonal, '--order', orderId]);
    const rows = table.text.split('\n').slice(1);
    expect(rows).toHaveLength(selected.length);
    expect(rows.every((l) => l.includes(orderId))).toBe(true);
  });

  it('--order combines with --negotiation (both must match); an unknown order selects nothing', async () => {
    expect(
      await merged([allMarket, allPersonal, '--order', orderId, '--negotiation', placedNid]),
    ).toEqual(await merged([allMarket, allPersonal, '--order', orderId]));
    expect(
      await merged([allMarket, allPersonal, '--order', orderId, '--negotiation', otherNid]),
    ).toEqual([]);
    expect(
      await merged([allMarket, allPersonal, '--order', '0193f4e0-0000-7000-8000-00000000ffff']),
    ).toEqual([]);
    const empty = await timeline([
      allMarket,
      allPersonal,
      '--order',
      '0193f4e0-0000-7000-8000-00000000ffff',
    ]);
    expect(empty.code).toBe(0);
    expect(empty.text.split('\n')).toHaveLength(1); // the header only
  });

  it('filtering changes neither the stored events nor the export files', async () => {
    const before = [readFileSync(allMarket, 'utf8'), readFileSync(allPersonal, 'utf8')];
    const count = (db: { prepare: (s: string) => { get: () => unknown } }) =>
      db.prepare('SELECT COUNT(*) AS c, MAX(seq) AS m FROM agent_event').get() as object;
    const store = openPersonalStore(h.personal.config);
    try {
      const counts = [count(h.market.runtime.store.db), count(store.db)];
      await timeline([allMarket, allPersonal, '--order', orderId]);
      await timeline([allMarket, allPersonal, '--negotiation', placedNid, '--format', 'ndjson']);
      expect([count(h.market.runtime.store.db), count(store.db)]).toEqual(counts);
    } finally {
      store.close();
    }
    expect([readFileSync(allMarket, 'utf8'), readFileSync(allPersonal, 'utf8')]).toEqual(before);
  });

  it('usage: --order needs a value (exit 2)', async () => {
    expect((await timeline([allMarket, '--order'])).code).toBe(2);
  });
});

describe('US6: Feature 002 timeline output is unchanged apart from the ORDER ID column', () => {
  // A fixed Feature 002 export (no orderId field, as written before Feature 003; test data only).
  const FIXTURE = [
    '{"seq":1,"eventId":"0193f4e0-0000-7000-8000-000000000a01","occurredAt":"2026-12-01T10:00:00.000Z","agentRole":"PERSONAL_AGENT","agentId":"0193f4e0-0000-7000-8000-0000000000b1","negotiationId":"0193f4e0-0000-7000-8000-0000000000c1","messageId":null,"eventType":"MESSAGE_SENT","truthLabel":"LIVE","summary":{"payloadType":"QUOTE_REQUEST"}}',
    '{"seq":7,"eventId":"0193f4e0-0000-7000-8000-000000000a02","occurredAt":"2026-12-01T10:00:01.000Z","agentRole":"MARKET_AGENT","agentId":"0193f4e0-0000-7000-8000-0000000000b2","negotiationId":"0193f4e0-0000-7000-8000-0000000000c1","messageId":"0193f4e0-0000-7000-8000-0000000000d1","eventType":"NEGOTIATION_FINISHED","truthLabel":"LIVE","summary":{"outcome":"AGREED","agreedTerms":{"productId":"g-item","quantity":2,"unit":"each","unitPrice":{"currency":"USD","amountCents":850},"totalPrice":{"currency":"USD","amountCents":1700}},"notice":"Agreement only; nothing is paid."}}',
    '{"seq":2,"eventId":"0193f4e0-0000-7000-8000-000000000a03","occurredAt":"2026-12-01T10:00:01.000Z","agentRole":"PERSONAL_AGENT","agentId":"0193f4e0-0000-7000-8000-0000000000b1","negotiationId":null,"messageId":null,"eventType":"TOKEN_OBTAINED","truthLabel":"LIVE","summary":{"expiresAt":"2026-12-01T10:05:00.000Z"}}',
  ];
  // Exactly what the Feature 002 timeline printed for FIXTURE (captured before T060 changed it).
  const FEATURE_002_TABLE = [
    'TIME                      AGENT ROLE      NEGOTIATION ID                        EVENT TYPE            SUMMARY  TRUTH LABEL',
    '2026-12-01T10:00:00.000Z  PERSONAL_AGENT  0193f4e0-0000-7000-8000-0000000000c1  MESSAGE_SENT          payloadType=QUOTE_REQUEST  LIVE',
    '2026-12-01T10:00:01.000Z  MARKET_AGENT    0193f4e0-0000-7000-8000-0000000000c1  NEGOTIATION_FINISHED  outcome=AGREED agreed 8.50 USD each x 2 each = 17.00 USD (g-item) notice="Agreement only; nothing is paid."  LIVE',
    '2026-12-01T10:00:01.000Z  PERSONAL_AGENT  -                                     TOKEN_OBTAINED        expiresAt=2026-12-01T10:05:00.000Z  LIVE',
  ];
  // The ORDER ID column (width of its header) is inserted after the NEGOTIATION ID column.
  const AT = 'TIME                      AGENT ROLE      NEGOTIATION ID                        '
    .length;
  const withColumn = (line: string, i: number) =>
    `${line.slice(0, AT)}${(i === 0 ? 'ORDER ID' : '-').padEnd(8)}  ${line.slice(AT)}`;

  let file: string;
  beforeAll(() => {
    file = path.join(h.dir, 'feature-002.ndjson');
    writeFileSync(file, FIXTURE.join('\n') + '\n');
  });

  it('table: identical lines with only the ORDER ID column ("-") added', async () => {
    const out: string[] = [];
    expect(await runTimelineCommand([file], io(out))).toBe(0);
    expect(out).toEqual(FEATURE_002_TABLE.map(withColumn));
  });

  it('ndjson: a record without orderId stays valid and is passed through unchanged', async () => {
    const out: string[] = [];
    expect(await runTimelineCommand([file, '--format', 'ndjson'], io(out))).toBe(0);
    // Merge order: occurredAt, then role (MARKET before PERSONAL), then seq.
    expect(out.join('')).toBe([FIXTURE[0], FIXTURE[1], FIXTURE[2]].join('\n') + '\n');
  });

  it('a record whose orderId is present but not a string or null is rejected, not displayed', async () => {
    const bad = path.join(h.dir, 'bad-order-id.ndjson');
    writeFileSync(bad, JSON.stringify({ ...JSON.parse(FIXTURE[0] as string), orderId: 42 }) + '\n');
    const out: string[] = [];
    const err: string[] = [];
    expect(await runTimelineCommand([bad], io(out, err))).toBe(1);
    expect(err.join('\n')).toMatch(/bad-order-id\.ndjson:1: not an event record/);
    expect(out).toEqual([]);
  });
});
