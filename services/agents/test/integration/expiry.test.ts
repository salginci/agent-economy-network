// SPDX-License-Identifier: Apache-2.0
// T052 (US3): offer expiry (FR-018, FR-019, D-040). Expiry is checked against offer.expires_at on every
// access and state change, and an in-process sweep (AEN_EXPIRY_SWEEP_INTERVAL_SECONDS) persists EXPIRED
// for untouched offers and appends OFFER_EXPIRED. It resumes after a restart. An acceptance racing the
// sweep has one deterministic winner.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expireDue } from '../../src/market/negotiation/engine.js';
import { createMarketRuntime } from '../../src/market/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import {
  buyerCaller,
  payloads,
  putProduct,
  rpc,
  sendMessage,
  taskOf,
  type TaskView,
  type Caller,
} from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { captureLogger } from '../support/logCapture.js';

let h: Harness;
let token: Caller;
const FIVE_MIN = 5 * 60 * 1000;

beforeAll(async () => {
  h = await startHarness({ marketSweepSeconds: 1 });
  token = await buyerCaller(h);
  await putProduct(h, 'p-exp', { listPriceCents: 1000, floorPriceCents: 800 });
});
afterAll(async () => h?.close());

async function quote(): Promise<{ nid: string; task: TaskView }> {
  const nid = randomUUIDv7();
  return { nid, task: taskOf(await rpc(h, token, sendMessage(payloads.quote(nid, 'p-exp', 1)))) };
}
const stateOf = (nid: string) =>
  (
    h.market.runtime.store.db
      .prepare('SELECT state FROM negotiation WHERE negotiation_id = ?')
      .get(nid) as { state: string }
  ).state;
const eventsOf = (nid: string, type: string) =>
  exportEvents(h.market.runtime.store, { negotiationId: nid }).filter((e) => e.eventType === type);
async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('expiry on access', () => {
  it('is valid until just before expiresAt and expired at expiresAt (GetTask)', async () => {
    const f = await quote();
    h.marketClock.advance(FIVE_MIN - 2000);
    try {
      const before = taskOf(
        await rpc(h, token, {
          jsonrpc: '2.0',
          id: 1,
          method: 'GetTask',
          params: { id: f.task.id },
        }),
      );
      expect(before.state).toBe('TASK_STATE_INPUT_REQUIRED');
      h.marketClock.advance(2000);
      const after = taskOf(
        await rpc(h, token, {
          jsonrpc: '2.0',
          id: 2,
          method: 'GetTask',
          params: { id: f.task.id },
        }),
      );
      expect(after).toMatchObject({
        state: 'TASK_STATE_COMPLETED',
        payload: { outcome: 'EXPIRED', reason: 'OFFER_EXPIRED' },
      });
      expect(eventsOf(f.nid, 'OFFER_EXPIRED')).toHaveLength(1);
    } finally {
      h.marketClock.advance(-FIVE_MIN);
    }
  });
});

describe('acceptance racing the sweep', () => {
  it('has one deterministic winner and records one outcome', async () => {
    // One harness per file keeps at most two test containers running (D-031). The automatic sweep
    // also runs here, which only adds a third contender to the race.
    {
      const t2 = token;
      await putProduct(h, 'p-race', { listPriceCents: 1000, floorPriceCents: 800 });
      const run = async (advanceMs: number) => {
        const nid = randomUUIDv7();
        const task = taskOf(await rpc(h, t2, sendMessage(payloads.quote(nid, 'p-race', 1))));
        h.marketClock.advance(advanceMs);
        const [accepted, swept] = await Promise.all([
          rpc(
            h,
            t2,
            sendMessage(payloads.accept(nid, task.payload['offerId'] as string), {
              taskId: task.id,
            }),
          ),
          Promise.resolve().then(() => expireDue(h.market.runtime.store)),
        ]);
        h.marketClock.advance(-advanceMs);
        const finished = exportEvents(h.market.runtime.store, { negotiationId: nid }).filter(
          (e) => e.eventType === 'NEGOTIATION_FINISHED',
        );
        const error = accepted.json['error'] as { code: number } | undefined;
        // If the sweep ran first, the acceptance reaches a terminal task (-32004); otherwise the
        // acceptance itself detects the expiry. Either way exactly one outcome is recorded.
        const outcome =
          error !== undefined ? `error ${error.code}` : taskOf(accepted).payload['outcome'];
        return { outcome, swept, finished: finished.map((e) => e.summary['outcome']) };
      };
      // At or after expiresAt: always EXPIRED, whichever runs first.
      const late = await run(FIVE_MIN);
      expect(['EXPIRED', 'error -32004']).toContain(late.outcome);
      expect(late.finished).toEqual(['EXPIRED']);
      // Before expiresAt: always AGREED; the sweep finds nothing.
      const early = await run(FIVE_MIN - 1000);
      expect(early).toEqual({ outcome: 'AGREED', swept: 0, finished: ['AGREED'] });
    }
  });
});

describe('the in-process sweep', () => {
  it('persists EXPIRED and appends OFFER_EXPIRED for untouched offers', async () => {
    const f = await quote();
    h.marketClock.advance(FIVE_MIN);
    try {
      await until(() => stateOf(f.nid) === 'EXPIRED');
      expect(eventsOf(f.nid, 'OFFER_EXPIRED')).toHaveLength(1);
      expect(eventsOf(f.nid, 'NEGOTIATION_FINISHED').map((e) => e.summary['outcome'])).toEqual([
        'EXPIRED',
      ]);
    } finally {
      h.marketClock.advance(-FIVE_MIN);
    }
  });

  it('resumes after a Market Agent restart', async () => {
    const f = await quote();
    await h.market.runtime.close(); // stop the original process's sweep
    const offset = { ms: FIVE_MIN };
    const restarted = await createMarketRuntime(h.market.config, {
      logger: captureLogger().logger,
      now: () => new Date(Date.now() + h.marketClock.offsetMs + offset.ms),
    });
    try {
      await until(
        () =>
          (
            restarted.store.db
              .prepare('SELECT state FROM negotiation WHERE negotiation_id = ?')
              .get(f.nid) as { state: string }
          ).state === 'EXPIRED',
      );
      expect(
        exportEvents(restarted.store, { negotiationId: f.nid }).filter(
          (e) => e.eventType === 'OFFER_EXPIRED',
        ),
      ).toHaveLength(1);
    } finally {
      await restarted.close();
    }
  });
});
