// T057 (US4): observe the lifecycle (FR-024, FR-024a, FR-025, FR-026, SC-004, SC-007). Each agent
// exports its own events (read-only); the timeline merges them by occurredAt, then agent role, then
// seq, with a truth label on every line.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runEventsCommand } from '../../src/cli/eventsCommand.js';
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
    expect(text).toMatch(/TIME\s+AGENT ROLE\s+NEGOTIATION ID\s+EVENT TYPE\s+SUMMARY\s+TRUTH LABEL/);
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
