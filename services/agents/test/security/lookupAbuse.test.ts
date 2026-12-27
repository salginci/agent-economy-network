// SPDX-License-Identifier: Apache-2.0
// SEC-2: unauthenticated traffic must not use up the Registry lookups that a seller needs for
// legitimate callers (D-065; D-055 specification §10). Real Registry with its default limits, real
// Market Agent with the approved receiver budgets.
import { generateKeyPairSync, randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportEvents } from '../../src/shared/events.js';
import { signRequest } from '../../src/shared/signatures/httpSignature.js';
import { buyerCaller, payloads, putProduct, sendMessage, type Caller } from '../support/a2a.js';
import { startControlledMarket, type ControlledMarket } from '../support/controlledMarket.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
const markets: ControlledMarket[] = [];

beforeAll(async () => {
  // A frozen limiter clock: no Registry window resets during a test, so nothing passes by waiting.
  const frozen = new Date();
  h = await startHarness({ registryDefaultLimits: true, rateLimiterNow: () => frozen });
  await putProduct(h, 'abuse-item', { listPriceCents: 800, floorPriceCents: 700 });
});
afterAll(async () => {
  for (const m of markets) await m.rt.close();
  await h?.close();
});

/** A seller with its own empty key cache and budgets, counting its Registry key lookups. */
async function seller(name: string, env: Record<string, string> = {}) {
  let lookups = 0;
  const market = await startControlledMarket(h, name, h.registryUrl, {
    env,
    defaultAdmission: true,
    onEgress: (_method, url) => {
      if (url.endsWith('/signing-key')) lookups++;
    },
  });
  markets.push(market);
  return Object.assign(market, { lookups: () => lookups });
}

/** Well formed, correctly targeted, signed with a key that no agent owns. No registration needed. */
function forged(): Caller {
  return {
    agentId: randomUUIDv7(),
    keyId: randomUUIDv7(),
    privateKey: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey,
    targetAgentId: h.market.agentId,
  };
}

async function send(url: string, caller: Caller, extra: Record<string, string> = {}) {
  const body = JSON.stringify(sendMessage(payloads.quote(randomUUIDv7(), 'abuse-item', 1)));
  const headers = signRequest({
    method: 'POST',
    url: `${url}/a2a/jsonrpc`,
    body,
    a2aExtensions: 'urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72',
    agentId: caller.agentId,
    targetAgentId: caller.targetAgentId,
    keyId: caller.keyId,
    privateKey: caller.privateKey,
    now: Math.floor(Date.now() / 1000),
  });
  const response = await fetch(`${url}/a2a/jsonrpc`, {
    method: 'POST',
    headers: { ...headers, ...extra },
    body,
  });
  await response.arrayBuffer();
  return { status: response.status, retryAfter: response.headers.get('retry-after') };
}

async function flood(url: string, count: number, forwardedFor?: (i: number) => string) {
  const tally: Record<number, number> = {};
  for (let i = 0; i < count; i++) {
    const extra = forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor(i) };
    const { status } = await send(url, forged(), extra);
    tally[status] = (tally[status] ?? 0) + 1;
  }
  return tally;
}

const registryRefusals = (store: Parameters<typeof exportEvents>[0]) =>
  exportEvents(store).filter((e) => e.summary['reason'] === 'REGISTRY_RATE_LIMITED').length;

describe('unauthenticated flood at a seller', () => {
  it('a buyer the seller already knows keeps communicating', async () => {
    const market = await seller('known');
    const buyer = buyerCaller(h);
    expect((await send(market.url, buyer)).status).toBe(200);

    const tally = await flood(market.url, 400); // same source address as the buyer
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push((await send(market.url, buyer)).status);
    // eslint-disable-next-line no-console -- the measured numbers are the evidence for SEC-2
    console.log(
      `flood: ${JSON.stringify(tally)}; lookups: ${market.lookups()}; known buyer: ${answers.join(',')}`,
    );
    expect(answers).toEqual([200, 200, 200, 200, 200]);
    expect(tally[503]).toBeUndefined();
    expect(registryRefusals(market.rt.store)).toBe(0);
    // Far below the Registry's 300 per 10 s: the burst of 10 plus what refills while the flood runs.
    expect(market.lookups()).toBeLessThan(40);
  });

  // The original reproduction: a never-seen buyer behind the same address as the attacker. Before D-065
  // the buyer got 503 because the Registry allowance was gone. The allowance now survives; the buyer is
  // still refused by the address's own budget. This is the accepted first-contact limitation.
  it('the Registry allowance survives, and a never-seen buyer on the attacker address gets 429', async () => {
    const market = await seller('original');
    const tally = await flood(market.url, 400);
    const buyer = await send(market.url, buyerCaller(h));
    expect(tally[503]).toBeUndefined();
    expect(tally[429]).toBeGreaterThan(350);
    expect(registryRefusals(market.rt.store)).toBe(0);
    expect(market.lookups()).toBeLessThan(40);
    expect(buyer.status).toBe(429);
    expect(Number(buyer.retryAfter)).toBeGreaterThanOrEqual(1);
  });

  it('behind a trusted proxy, a never-seen buyer on another address gets through', async () => {
    const market = await seller('proxied', { AEN_TRUSTED_PROXIES: '127.0.0.1/32, ::1' });
    const tally = await flood(market.url, 400, () => '203.0.113.7');
    const buyer = await send(market.url, buyerCaller(h), { 'x-forwarded-for': '198.51.100.20' });
    expect(tally[429]).toBeGreaterThan(350);
    expect(buyer.status).toBe(200);
  });

  it('ignores forwarding headers from an untrusted peer', async () => {
    const market = await seller('untrusted');
    // A new claimed address on every request buys nothing.
    const tally = await flood(market.url, 200, (i) => `203.0.113.${i % 250}`);
    expect(tally[429]).toBeGreaterThan(150);
    expect(market.lookups()).toBeLessThan(40);
  });

  it('keeps stored refusals bounded', async () => {
    const market = await seller('bounded');
    await flood(market.url, 500);
    await market.restart(); // closing writes the pending summary
    const refusals = exportEvents(market.rt.store).filter((e) => e.eventType === 'AUTH_REJECTED');
    const individual = refusals.filter((e) => e.summary['reason'] !== 'SUPPRESSED');
    const summaries = refusals.filter((e) => e.summary['reason'] === 'SUPPRESSED');
    // 60 per minute; a flood that crosses a minute boundary may use two.
    expect(individual.length).toBeLessThanOrEqual(120);
    expect(summaries.length).toBeGreaterThanOrEqual(1);
    expect(summaries.length).toBeLessThanOrEqual(2);
    const counted = summaries.reduce((n, e) => n + (e.summary['count'] as number), 0);
    expect(individual.length + counted).toBe(500);
  });
});

describe('a restarted seller', () => {
  it('forgets held keys, so its buyer is a first contact again', async () => {
    const market = await seller('restart');
    const buyer = buyerCaller(h);
    expect((await send(market.url, buyer)).status).toBe(200);
    await market.restart();
    await flood(market.url, 100);
    expect((await send(market.url, buyer)).status).toBe(429);
  });
});
