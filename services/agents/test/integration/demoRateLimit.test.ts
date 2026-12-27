// SPDX-License-Identifier: Apache-2.0
// T059: the quickstart §2 sequence against the Registry's DEFAULT per-IP read limits (D-041, R-3):
// public reads (discovery and public profiles) are limited to 20 per 10 s and 60 per 60 s per client
// IP, shared by every local process. The Registry's rate-limiter clock is advanced per the quickstart
// pacing. Also measures the actual Registry reads per negotiation, and shows that an unpaced burst is
// throttled and ends with a bounded reason.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';

const clock = { offsetMs: 0 };
let h: Harness;
let store: AgentStore;
const personal: string[] = [];

beforeAll(async () => {
  h = await startHarness({
    registryDefaultLimits: true,
    rateLimiterNow: () => new Date(Date.now() + clock.offsetMs),
  });
  store = openPersonalStore(h.personal.config);
  await putProduct(h, 'r-quick', { listPriceCents: 400, floorPriceCents: 300 }); // AGREED at the quote
  await putProduct(h, 'r-long', { listPriceCents: 1000, floorPriceCents: 800 }); // NO_AGREEMENT after 3 rounds
  setLimit(store, { productId: 'r-quick', currency: 'USD', targetCents: 450, maxCents: 500 });
  setLimit(store, { productId: 'r-long', currency: 'USD', targetCents: 500, maxCents: 700 });
  clock.offsetMs += 61_000; // start with fresh windows after the setup reads
});
afterAll(async () => {
  store?.close();
  await h?.close();
});

/** One `negotiate` invocation (a new process would also start with a new negotiator and token). */
async function negotiate(productId: string) {
  return createPersonalNegotiator({
    config: h.personal.config,
    store,
    onEgress: (m, url) => personal.push(`${m} ${url}`),
  }).negotiate({
    productId,
    quantity: 1,
  });
}

const isPublicRead = (method: string, url: string) =>
  method === 'GET' && url.startsWith(`${h.registryUrl}/v1/agents`);

/** Public Registry reads made by all three processes while `fn` runs. */
async function measure<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; reads: Record<string, number> }> {
  const p0 = personal.length;
  const h0 = h.egress.length;
  const result = await fn();
  const reads = {
    personal: personal
      .slice(p0)
      .filter((e) => isPublicRead(e.split(' ')[0] as string, e.split(' ')[1] as string))
      .filter(
        (e) => !e.endsWith('/signing-key'),
      ) // own-key checks: separate bucket (D-064)
    .length,
    market: h.egress.slice(h0).filter((e) => e.source === 'market' && isPublicRead(e.method, e.url))
      .length,
  };
  return { result, reads };
}

const total = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

describe('quickstart §2 pacing under the default Registry limits', () => {
  it('measures the Registry reads per negotiation', async () => {
    const quick = await measure(() => negotiate('r-quick'));
    expect(quick.result).toMatchObject({ outcome: 'AGREED' });
    // Discovery list + validation profile + 1 pre-message check per message (quote, accept) = 4;
    // the Market Agent reads the caller's key once per inbound message = 2. The buyer's own-key
    // reads use the separate signing-key bucket and are not counted here (D-064).
    expect(quick.reads).toEqual({ personal: 4, market: 2 });
    clock.offsetMs += 20_000;
    const long = await measure(() => negotiate('r-long'));
    expect(long.result).toMatchObject({ outcome: 'NO_AGREEMENT' });
    // 5 messages (quote, 3 counteroffers, decline): personal 2 + 5, market 5.
    expect(long.reads).toEqual({ personal: 7, market: 5 });
    expect(total(quick.reads)).toBe(6);
    expect(total(long.reads)).toBe(12);
    clock.offsetMs += 61_000;
  });

  it('runs one negotiation at a time, 20 s apart (three per minute), with no 429', async () => {
    const results = [];
    for (let i = 0; i < 6; i++) {
      results.push(await negotiate('r-long')); // the longest negotiation, 12 reads each
      clock.offsetMs += 20_000;
    }
    expect(results.map((r) => r.ok && r.outcome)).toEqual(Array(6).fill('NO_AGREEMENT'));
    const throttled = exportEvents(store).filter((e) =>
      JSON.stringify(e.summary).includes('RATE_LIMITED'),
    );
    expect(throttled).toEqual([]);
    clock.offsetMs += 61_000;
  });

  it('throttles an unpaced burst, which ends with a bounded reason', async () => {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await negotiate('r-long')); // no pause at all
    const bounded = ['REGISTRY_RATE_LIMITED', 'SELLER_UNAVAILABLE'];
    const throttled = results.filter((r) => (r.ok ? r.outcome === 'FAILED' : true));
    expect(throttled.length).toBeGreaterThan(0);
    for (const r of throttled) expect(bounded).toContain(r.reason);
    for (const r of throttled.filter((x) => x.ok))
      expect(r).toMatchObject({ outcome: 'FAILED', observedBy: 'BUYER_ONLY' });
  });
});
