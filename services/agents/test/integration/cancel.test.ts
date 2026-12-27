// SPDX-License-Identifier: Apache-2.0
import { startDroppingSeller } from '../support/droppingSeller.js';
// T067: buyer-initiated cancellation with `negotiate cancel <negotiationId>` (spec Edge Cases "Buyer
// cancellation before a final outcome: ends CANCELED on both sides"; spec §4 "buyer cancels →
// CANCELED"; FR-018; D-034; contracts/cli.md). Standard A2A CancelTask only; the Market Agent checks
// the task belongs to the authenticated buyer and is still cancelable. Failures leave the existing
// state unchanged and are reported clearly; a cancellation is never reported falsely.
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runNegotiateCommand } from '../../src/cli/negotiateCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { loadConfig } from '../../src/shared/config.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { buyerCaller, putProduct, rpc } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { freePort } from '../support/processes.js';

let h: Harness;
let store: AgentStore;
const egress: string[] = [];

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
  await putProduct(h, 'x-item', { listPriceCents: 1000, floorPriceCents: 800 });
});
afterAll(async () => {
  store?.close();
  await h?.close();
});

const negotiator = () =>
  createPersonalNegotiator({
    config: h.personal.config,
    store,
    onEgress: (m, url) => egress.push(`${m} ${url}`),
  });
const io = (out: string[]) => ({
  stdout: (t: string) => out.push(t),
  stderr: (t: string) => out.push(t),
  shellEnv: {},
});
const cancelCli = (id: string, out: string[] = [], configPath = h.personal.configPath) =>
  runNegotiateCommand(['--config', configPath, 'cancel', id], io(out));

/** A negotiation left outstanding after the quote (state OFFERED on both sides). */
async function outstanding(): Promise<string> {
  const r = await negotiator().requestQuote({ productId: 'x-item', quantity: 1 });
  if (!r.ok) throw new Error(`quote failed: ${r.reason}`);
  return r.negotiationId;
}

const buyerRow = (id: string) =>
  store.db
    .prepare(
      'SELECT state, outcome, outcome_reason, outcome_observed_by, task_state FROM negotiation WHERE negotiation_id = ?',
    )
    .get(id);
const sellerRow = (id: string) =>
  h.market.runtime.store.db
    .prepare(
      'SELECT state, outcome, outcome_reason, task_state FROM negotiation WHERE negotiation_id = ?',
    )
    .get(id);
const posts = () => egress.filter((e) => e.startsWith('POST') && e.endsWith('/a2a/jsonrpc')).length;

describe('negotiate cancel', () => {
  it('cancels an outstanding negotiation on both sides with standard CancelTask', async () => {
    const id = await outstanding();
    const out: string[] = [];
    expect(await cancelCli(id, out)).toBe(0);
    expect(out.join('\n')).toMatch(
      new RegExp(
        `negotiation ${id}\\s+outcome CANCELED\\s+reason BUYER_CANCELED\\s+observed by BOTH`,
      ),
    );
    expect(buyerRow(id)).toEqual({
      state: 'CANCELED',
      outcome: 'CANCELED',
      outcome_reason: 'BUYER_CANCELED',
      outcome_observed_by: 'BOTH',
      task_state: 'TASK_STATE_CANCELED',
    });
    expect(sellerRow(id)).toEqual({
      state: 'CANCELED',
      outcome: 'CANCELED',
      outcome_reason: 'BUYER_CANCELED',
      task_state: 'TASK_STATE_CANCELED',
    });
    const buyerTypes = exportEvents(store, { negotiationId: id }).map((e) => e.eventType);
    expect(buyerTypes.slice(-7)).toEqual([
      'ACTIVE_CHECK_PASSED',
      'COUNTERPART_VALIDATED',
      'DECISION',
      'MESSAGE_SENT',
      'MESSAGE_RECEIVED',
      'NEGOTIATION_STATE_CHANGED',
      'NEGOTIATION_FINISHED',
    ]);
    const sellerTypes = exportEvents(h.market.runtime.store, { negotiationId: id }).map(
      (e) => e.eventType,
    );
    expect(sellerTypes.slice(-4)).toEqual([
      'DECISION',
      'NEGOTIATION_STATE_CHANGED',
      'MESSAGE_SENT',
      'NEGOTIATION_FINISHED',
    ]);
    const sent = exportEvents(store, { negotiationId: id }).find(
      (e) => e.eventType === 'MESSAGE_SENT' && e.summary['payloadType'] === 'CANCEL_TASK',
    );
    expect(sent?.summary).toMatchObject({ payloadType: 'CANCEL_TASK' });
  });

  it('is idempotent: a repeat reports CANCELED again without contacting the seller', async () => {
    const id = await outstanding();
    expect(await cancelCli(id)).toBe(0);
    const before = posts();
    const r = await negotiator().cancel(id);
    expect(r).toMatchObject({ ok: true, alreadyCanceled: true, result: { outcome: 'CANCELED' } });
    expect(posts()).toBe(before);
    const out: string[] = [];
    expect(await cancelCli(id, out)).toBe(0);
    expect(out.join('\n')).toMatch(/already canceled/);
  });

  it('records the cancellation when the seller had already canceled the task (seller-side idempotency)', async () => {
    const id = await outstanding();
    const taskId = (
      store.db.prepare('SELECT task_id FROM negotiation WHERE negotiation_id = ?').get(id) as {
        task_id: string;
      }
    ).task_id;
    await rpc(h, await buyerCaller(h), {
      jsonrpc: '2.0',
      id: 1,
      method: 'CancelTask',
      params: { id: taskId },
    }); // e.g. an earlier attempt whose response was lost
    expect(buyerRow(id)).toMatchObject({ state: 'OFFERED' });
    expect(await negotiator().cancel(id)).toMatchObject({ ok: true, alreadyCanceled: false });
    expect(buyerRow(id)).toMatchObject({ state: 'CANCELED', outcome_observed_by: 'BOTH' });
  });

  it('never changes a terminal negotiation to CANCELED', async () => {
    setLimit(store, { productId: 'x-item', currency: 'USD', targetCents: 800, maxCents: 900 });
    const agreed = await negotiator().negotiate({ productId: 'x-item', quantity: 1 });
    if (!agreed.ok || agreed.outcome !== 'AGREED') throw new Error('expected an agreement');
    const before = posts();
    const out: string[] = [];
    expect(await cancelCli(agreed.negotiationId, out)).toBe(1);
    expect(out.join('\n')).toMatch(/cancellation not completed: NEGOTIATION_FINAL .*state AGREED/);
    expect(buyerRow(agreed.negotiationId)).toMatchObject({ state: 'AGREED' });
    expect(sellerRow(agreed.negotiationId)).toMatchObject({ state: 'AGREED' });
    expect(posts()).toBe(before);
  });

  it('reports a seller that refuses because its task is already final, without changing local state', async () => {
    const id = await outstanding();
    h.marketClock.advance(5 * 60 * 1000); // the seller's offer has expired: its task is terminal
    try {
      const r = await negotiator().cancel(id);
      expect(r).toEqual({
        ok: false,
        negotiationId: id,
        reason: 'TASK_NOT_CANCELABLE',
        state: 'OFFERED',
      });
      expect(buyerRow(id)).toMatchObject({ state: 'OFFERED', outcome: null });
      expect(sellerRow(id)).toMatchObject({ state: 'EXPIRED' });
    } finally {
      h.marketClock.advance(-5 * 60 * 1000);
    }
  });

  it('keeps the state and reports a clear error when the seller is unreachable', async () => {
    const id = await outstanding();
    // Point this outstanding negotiation at a seller that serves its card but drops every message
    // (test-only manipulation of the local copy).
    const seller = await startDroppingSeller(h, 'dropping-seller-owner');
    store.db
      .prepare('UPDATE negotiation SET seller_agent_id = ? WHERE negotiation_id = ?')
      .run(seller.agentId, id);
    const out: string[] = [];
    expect(await cancelCli(id, out)).toBe(1);
    expect(out.join('\n')).toMatch(
      /cancellation not completed: SELLER_UNREACHABLE \(negotiation .* unchanged, state OFFERED\)/,
    );
    expect(out.join('\n')).not.toMatch(/outcome CANCELED/);
    expect(buyerRow(id)).toMatchObject({ state: 'OFFERED', outcome: null });
    expect(sellerRow(id)).toMatchObject({ state: 'OFFERED' });
    await seller.close();
  });

  it('keeps the state and reports a clear error when the Registry is unavailable', async () => {
    const id = await outstanding();
    const configPath = h.writeConfig('personal-dead-registry.env', {
      AEN_ENVIRONMENT_PROFILE: 'test',
      AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
      AEN_REGISTRY_URL: `http://localhost:${await freePort()}`,
      AEN_HTTP_PORT: String(h.personal.port),
      AEN_AGENT_ID: h.personal.agentId,
      AEN_AGENT_ORIGIN: h.personal.origin,
      AEN_AGENT_STORE_PATH: path.join(h.dir, 'personal.sqlite'),
      AEN_AGENT_NAME: 'Test personal agent',
      AEN_AGENT_DESCRIPTION: 'Test-only',
      AEN_AGENT_VERSION: '0.1.0',
      AEN_OWNER_CREDENTIAL: await h.ownerCredential(h.personal.ownerSubject),
      AEN_AGENT_SIGNING_KEY_PATH: h.personal.keyPath,
      AEN_AGENT_SIGNING_KEY_ID: h.personal.keyId,
    });
    expect(loadConfig('personal', { argv: ['--config', configPath], shellEnv: {} }).agentId).toBe(
      h.personal.agentId,
    );
    const out: string[] = [];
    expect(await cancelCli(id, out, configPath)).toBe(1);
    expect(out.join('\n')).toMatch(/cancellation not completed: REGISTRY_UNAVAILABLE/);
    expect(buyerRow(id)).toMatchObject({ state: 'OFFERED', outcome: null });
    expect(sellerRow(id)).toMatchObject({ state: 'OFFERED' });
  });

  it('refuses a counterpart that is no longer ACTIVE without sending anything or changing state', async () => {
    const id = await outstanding();
    await h.deactivate(h.market.agentId, h.market.ownerSubject);
    const before = posts();
    expect(await negotiator().cancel(id)).toEqual({
      ok: false,
      negotiationId: id,
      reason: 'COUNTERPART_NOT_ACTIVE',
      state: 'OFFERED',
    });
    expect(posts()).toBe(before);
    expect(buyerRow(id)).toMatchObject({ state: 'OFFERED' });
  });

  it('exits 1 for an unknown negotiation and 2 for usage errors', async () => {
    const out: string[] = [];
    expect(await cancelCli('0193f4e0-0000-7000-8000-00000000abcd', out)).toBe(1);
    expect(out.join('\n')).toMatch(/UNKNOWN_NEGOTIATION/);
    expect(await runNegotiateCommand(['--config', h.personal.configPath, 'cancel'], io([]))).toBe(
      2,
    );
    expect(
      await runNegotiateCommand(
        ['--config', h.personal.configPath, 'cancel', 'not-a-uuid'],
        io([]),
      ),
    ).toBe(2);
    expect(
      await runNegotiateCommand(
        [
          '--config',
          h.personal.configPath,
          'cancel',
          '0193f4e0-0000-7000-8000-00000000abcd',
          '--product',
          'x',
        ],
        io([]),
      ),
    ).toBe(2);
  });
});
