// T054 (US3, plus US-1.2's CLI exit code): the buyer decision loop end to end between the running
// agents (FR-002, FR-016, FR-019, FR-023, FR-027, C-008; contracts/cli.md).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { buildCard } from '@aen/registry/test-support/agentFixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runNegotiateCommand } from '../../src/cli/negotiateCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { loadConfig, type PersonalConfig } from '../../src/shared/config.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
let store: AgentStore;
const personalEgress: string[] = [];

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
});
afterAll(async () => {
  store?.close();
  await h?.close();
});

async function scenario(
  productId: string,
  list: number,
  floor: number,
  target: number,
  max: number,
  stock = 10,
) {
  await putProduct(h, productId, {
    listPriceCents: list,
    floorPriceCents: floor,
    stockQuantity: stock,
  });
  setLimit(store, { productId, currency: 'USD', targetCents: target, maxCents: max });
}

const negotiator = (config: PersonalConfig = h.personal.config, s: AgentStore = store) =>
  createPersonalNegotiator({
    config,
    store: s,
    onEgress: (m, url) => personalEgress.push(`${m} ${url}`),
  });

const buyerEvents = (nid: string, s: AgentStore = store) => exportEvents(s, { negotiationId: nid });
const sellerEvents = (nid: string) => exportEvents(h.market.runtime.store, { negotiationId: nid });

describe('US-3.3: buyer decisions', () => {
  it('accepts the quote immediately when it is at or below target', async () => {
    await scenario('n-immediate', 400, 300, 450, 500);
    const r = await negotiator().negotiate({ productId: 'n-immediate', quantity: 2 });
    expect(r).toMatchObject({
      ok: true,
      outcome: 'AGREED',
      observedBy: 'BOTH',
      agreedTerms: { unitPrice: { amountCents: 400 }, totalPrice: { amountCents: 800 } },
    });
    if (!r.ok) throw new Error('unreachable');
    expect(
      buyerEvents(r.negotiationId).find((e) => e.eventType === 'DECISION')?.summary,
    ).toMatchObject({
      decision: 'ACCEPT',
      rule: 'BUYER_ACCEPT_QUOTE_AT_OR_BELOW_TARGET',
    });
  });

  it('counters at target otherwise (agreed when the counter reaches the floor)', async () => {
    await scenario('n-target', 1000, 800, 800, 900);
    const r = await negotiator().negotiate({ productId: 'n-target', quantity: 1 });
    expect(r).toMatchObject({
      outcome: 'AGREED',
      agreedTerms: { unitPrice: { amountCents: 800 } },
    });
    if (!r.ok) throw new Error('unreachable');
    expect(
      buyerEvents(r.negotiationId).find((e) => e.eventType === 'DECISION')?.summary,
    ).toMatchObject({
      decision: 'COUNTER',
      rule: 'BUYER_COUNTER_AT_TARGET',
      unitPriceCents: 800,
    });
  });

  it('accepts a later seller offer at or below its maximum', async () => {
    await scenario('n-later', 1000, 900, 700, 950);
    const r = await negotiator().negotiate({ productId: 'n-later', quantity: 1 });
    expect(r).toMatchObject({
      outcome: 'AGREED',
      agreedTerms: { unitPrice: { amountCents: 900 } },
    });
  });

  it('accepts the final response when it is at or below its maximum', async () => {
    await scenario('n-final', 1000, 500, 250, 510);
    const r = await negotiator().negotiate({ productId: 'n-final', quantity: 1 });
    expect(r).toMatchObject({
      outcome: 'AGREED',
      agreedTerms: { unitPrice: { amountCents: 508 } },
    });
    if (!r.ok) throw new Error('unreachable');
    const offers = store.db
      .prepare(
        "SELECT round, is_final FROM offer WHERE negotiation_id = ? AND kind = 'OFFER' ORDER BY round",
      )
      .all(r.negotiationId);
    expect(offers.at(-1)).toEqual({ round: 3, is_final: 1 });
  });

  it('declines the final response above its maximum: NO_AGREEMENT, and never accepts above the maximum (US-3.6)', async () => {
    await scenario('n-none', 1000, 800, 500, 700);
    const r = await negotiator().negotiate({ productId: 'n-none', quantity: 1 });
    expect(r).toMatchObject({
      outcome: 'NO_AGREEMENT',
      reason: 'ROUNDS_EXHAUSTED',
      observedBy: 'BOTH',
    });
    if (!r.ok) throw new Error('unreachable');
    const decisions = buyerEvents(r.negotiationId)
      .filter((e) => e.eventType === 'DECISION')
      .map((e) => e.summary);
    expect(decisions.some((d) => d['decision'] === 'ACCEPT')).toBe(false);
    expect(
      decisions
        .filter((d) => d['decision'] === 'COUNTER')
        .every((d) => (d['unitPriceCents'] as number) <= 700),
    ).toBe(true);
    expect(decisions.at(-1)).toMatchObject({ decision: 'DECLINE', reason: 'ROUNDS_EXHAUSTED' });
  });
});

describe('US-3.7 and SC-003: agreements', () => {
  it('carries the notice, reports no inventory change, and both agents record the same outcome and terms', async () => {
    await scenario('n-notice', 1000, 800, 800, 900, 4);
    const r = await negotiator().negotiate({ productId: 'n-notice', quantity: 3 });
    if (!r.ok) throw new Error('unreachable');
    const buyerFinished = buyerEvents(r.negotiationId).find(
      (e) => e.eventType === 'NEGOTIATION_FINISHED',
    )?.summary;
    const sellerFinished = sellerEvents(r.negotiationId).find(
      (e) => e.eventType === 'NEGOTIATION_FINISHED',
    )?.summary;
    expect(buyerFinished).toMatchObject({
      outcome: 'AGREED',
      inventoryChanged: false,
      notice: expect.stringContaining('No inventory was reserved'),
    });
    expect(buyerFinished?.['agreedTerms']).toEqual(sellerFinished?.['agreedTerms']);
    const stock = h.market.runtime.store.db
      .prepare("SELECT stock_quantity FROM catalog_product WHERE product_id = 'n-notice'")
      .get();
    expect(stock).toEqual({ stock_quantity: 4 });
  });
});

describe('C-008: ACTIVE check before every outgoing message', () => {
  it('checks the counterpart in the Registry immediately before each message', async () => {
    await scenario('n-checks', 1000, 800, 500, 700); // 5 outgoing messages
    personalEgress.length = 0;
    const r = await negotiator().negotiate({ productId: 'n-checks', quantity: 1 });
    if (!r.ok) throw new Error('unreachable');
    const profileUrl = `GET ${h.registryUrl}/v1/agents/${h.market.agentId}`;
    const posts = personalEgress.filter((e) => e === `POST ${h.market.origin}/a2a/jsonrpc`);
    expect(posts).toHaveLength(5);
    // Discovery's validation read, then one read before each message, each immediately preceding it.
    expect(personalEgress.filter((e) => e === profileUrl)).toHaveLength(1 + posts.length);
    personalEgress.forEach((e, i) => {
      if (e.startsWith('POST') && e.endsWith('/a2a/jsonrpc')) {
        const previousRegistry = personalEgress
          .slice(0, i)
          .reverse()
          .find((x) => x.includes('/v1/agents'));
        expect(previousRegistry).toBe(profileUrl);
      }
    });
    const types = buyerEvents(r.negotiationId).map((e) => e.eventType);
    expect(types.filter((t) => t === 'ACTIVE_CHECK_PASSED')).toHaveLength(5);
  });
});

describe('token refresh during a negotiation', () => {
  it('refreshes the agent token when fewer than 30 s remain', async () => {
    await scenario('n-refresh', 1000, 800, 500, 700);
    const clock = { offsetMs: 0 };
    const s = openPersonalStore(h.personal.config, () => new Date(Date.now() + clock.offsetMs));
    try {
      const n = createPersonalNegotiator({
        config: h.personal.config,
        store: s,
        onEgress: (m, url) => {
          if (m === 'POST' && url.endsWith('/a2a/jsonrpc')) clock.offsetMs += 140_000; // 140 s per message
        },
      });
      const r = await n.negotiate({ productId: 'n-refresh', quantity: 1 });
      expect(r).toMatchObject({ outcome: 'NO_AGREEMENT' });
      if (!r.ok) throw new Error('unreachable');
      expect(
        buyerEvents(r.negotiationId, s).filter((e) => e.eventType === 'TOKEN_OBTAINED').length,
      ).toBeGreaterThan(1);
    } finally {
      s.close();
    }
  });
});

describe('negotiate CLI (contracts/cli.md)', () => {
  const io = (out: string[]) => ({
    stdout: (t: string) => out.push(t),
    stderr: (t: string) => out.push(t),
    shellEnv: {},
  });

  it('prints the outcome and negotiation ID; exit 0 for AGREED and NO_AGREEMENT', async () => {
    await scenario('n-cli', 1000, 800, 800, 900);
    const out: string[] = [];
    expect(
      await runNegotiateCommand(
        ['--config', h.personal.configPath, '--product', 'n-cli', '--quantity', '2'],
        io(out),
      ),
    ).toBe(0);
    expect(out.join('\n')).toMatch(/negotiation [0-9a-f-]{36}\s+outcome AGREED/);
    expect(out.join('\n')).toMatch(/agreed 8\.00 USD each, 16\.00 USD total/);
    await scenario('n-cli-none', 1000, 800, 500, 700);
    expect(
      await runNegotiateCommand(
        ['--config', h.personal.configPath, '--product', 'n-cli-none', '--quantity', '1'],
        io([]),
      ),
    ).toBe(0);
    expect(out.join('\n')).not.toMatch(/Bearer|eyJ/);
  });

  it('exits 2 on usage errors and 1 without buyer limits', async () => {
    expect(
      await runNegotiateCommand(['--config', h.personal.configPath, '--product', 'n-cli'], io([])),
    ).toBe(2);
    expect(
      await runNegotiateCommand(
        ['--config', h.personal.configPath, '--product', 'n-cli', '--quantity', '0'],
        io([]),
      ),
    ).toBe(2);
    expect(await runNegotiateCommand(['--product', 'n-cli', '--quantity', '1'], io([]))).toBe(2);
    expect(
      await runNegotiateCommand(
        ['--config', h.personal.configPath, '--product', 'no-limits', '--quantity', '1'],
        io([]),
      ),
    ).toBe(1);
  });
});

describe('C-008: counterpart deactivated mid-negotiation', () => {
  it('ends FAILED / COUNTERPART_NOT_ACTIVE, observed by the buyer only, with no automatic re-negotiation', async () => {
    await scenario('n-deact', 1000, 800, 500, 700);
    // The buyer's Registry traffic goes through a loopback proxy. Before forwarding the second
    // pre-message ACTIVE check (third profile read: discovery, check 1, check 2), the proxy really
    // deactivates the Market Agent in the Registry, so the Registry itself answers 404.
    let profileReads = 0;
    const proxy = http.createServer((req, res) => {
      void (async () => {
        if (req.url === `/v1/agents/${h.market.agentId}` && ++profileReads === 3)
          await h.deactivate(h.market.agentId, h.market.ownerSubject);
        const upstream = await fetch(`${h.registryUrl}${req.url ?? ''}`, {
          headers: { accept: 'application/json' },
        });
        res.writeHead(upstream.status, {
          'content-type': upstream.headers.get('content-type') ?? 'application/json',
        });
        res.end(Buffer.from(await upstream.arrayBuffer()));
      })();
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    try {
      const config = loadConfig('personal', {
        argv: [
          '--config',
          h.writeConfig('personal-proxy.env', {
            AEN_ENVIRONMENT_PROFILE: 'test',
            AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
            AEN_REGISTRY_URL: `http://localhost:${(proxy.address() as AddressInfo).port}`,
            AEN_AGENT_TOKEN_ISSUER_URL: h.issuerUrl,
            AEN_HTTP_PORT: String(h.personal.port),
            AEN_AGENT_ID: h.personal.agentId,
            AEN_AGENT_ORIGIN: h.personal.origin,
            AEN_AGENT_STORE_PATH: path.join(h.dir, 'personal.sqlite'),
            AEN_AGENT_NAME: 'Test personal agent',
            AEN_AGENT_DESCRIPTION: 'Test-only',
            AEN_AGENT_VERSION: '0.1.0',
            AEN_OWNER_CREDENTIAL: await h.ownerCredential(h.personal.ownerSubject),
          }),
        ],
        shellEnv: {},
      });
      personalEgress.length = 0;
      const r = await negotiator(config).negotiate({ productId: 'n-deact', quantity: 1 });
      expect(r).toMatchObject({
        ok: true,
        outcome: 'FAILED',
        reason: 'COUNTERPART_NOT_ACTIVE',
        observedBy: 'BUYER_ONLY',
      });
      if (!r.ok) throw new Error('unreachable');
      expect(
        personalEgress.filter((e) => e.startsWith('POST') && e.endsWith('/a2a/jsonrpc')),
      ).toHaveLength(1); // only the quote
      const row = store.db
        .prepare('SELECT state, outcome_observed_by FROM negotiation WHERE negotiation_id = ?')
        .get(r.negotiationId);
      expect(row).toEqual({ state: 'FAILED', outcome_observed_by: 'BUYER_ONLY' });
      // The seller's task is untouched by the buyer's failure (it will expire on its own).
      const seller = h.market.runtime.store.db
        .prepare('SELECT state FROM negotiation WHERE negotiation_id = ?')
        .get(r.negotiationId);
      expect(seller).toEqual({ state: 'OFFERED' });
    } finally {
      proxy.closeAllConnections();
      await new Promise<void>((r) => proxy.close(() => r()));
    }
  });

  it('exits 1 (US-1.2) when no counterpart is found', async () => {
    const out: string[] = [];
    const code = await runNegotiateCommand(
      ['--config', h.personal.configPath, '--product', 'n-deact', '--quantity', '1'],
      {
        stdout: (t) => out.push(t),
        stderr: (t) => out.push(t),
        shellEnv: {},
      },
    );
    expect(code).toBe(1);
    expect(out.join('\n')).toMatch(/NO_COUNTERPART_FOUND/);
  });
});

describe('FR-023: unreachable or invalid sellers', () => {
  let fixture: http.Server | undefined;
  afterAll(async () => {
    fixture?.closeAllConnections();
    await new Promise<void>((r) => (fixture ? fixture.close(() => r()) : r()));
  });

  it('ends FAILED / INVALID_SELLER_RESPONSE for a seller answering invalidly, without re-negotiating', async () => {
    // The real Market Agent is deactivated (previous test); a fixture seller now answers garbage.
    fixture = http.createServer((req, res) => {
      if (req.url === '/.well-known/agent-card.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(
            buildCard(
              origin,
              {
                skills: [
                  { id: 'grocery-price-negotiation', name: 'n', description: 'd', tags: [] },
                ],
              },
              [{ url: `${origin}/a2a/jsonrpc` }],
            ),
          ),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { task: { id: 't', contextId: 'c', status: { state: 'TASK_STATE_COMPLETED' } } },
        }),
      );
    });
    await new Promise<void>((r) => fixture?.listen(0, '127.0.0.1', r));
    const origin = `http://localhost:${(fixture.address() as AddressInfo).port}`;
    await h.activate(origin, 'fixture-seller-owner');
    setLimit(store, { productId: 'n-invalid', currency: 'USD', targetCents: 100, maxCents: 200 });
    personalEgress.length = 0;
    const r = await negotiator().negotiate({ productId: 'n-invalid', quantity: 1 });
    expect(r).toMatchObject({
      ok: true,
      outcome: 'FAILED',
      reason: 'INVALID_SELLER_RESPONSE',
      observedBy: 'BUYER_ONLY',
    });
    expect(
      personalEgress.filter((e) => e.startsWith('POST') && e.endsWith('/a2a/jsonrpc')),
    ).toHaveLength(1);
  });

  it('ends FAILED / SELLER_UNREACHABLE when the seller cannot be reached (one retry of the same message)', async () => {
    fixture?.closeAllConnections();
    await new Promise<void>((r) => (fixture ? fixture.close(() => r()) : r()));
    fixture = undefined;
    personalEgress.length = 0;
    const r = await negotiator().negotiate({ productId: 'n-invalid', quantity: 1 });
    expect(r).toMatchObject({
      ok: true,
      outcome: 'FAILED',
      reason: 'SELLER_UNREACHABLE',
      observedBy: 'BUYER_ONLY',
    });
    if (!r.ok) throw new Error('unreachable');
    expect(
      personalEgress.filter((e) => e.startsWith('POST') && e.endsWith('/a2a/jsonrpc')),
    ).toHaveLength(2);
    expect(
      store.db
        .prepare('SELECT COUNT(*) AS c FROM outbound_message WHERE negotiation_id = ?')
        .get(r.negotiationId),
    ).toEqual({ c: 1 });
  });
});
