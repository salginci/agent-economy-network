// SPDX-License-Identifier: Apache-2.0
// T068 (Feature 003): the buyer's prerequisites before every order message (Q22, FR-003, FR-003a;
// D-052; contracts/cli.md). Before `order place`, `order cancel` or `order status` sends anything,
// the Personal Agent checks the seller with the Registry:
// - a seller that is no longer ACTIVE → no order message (not even its Agent Card is fetched),
//   ACTIVE_CHECK_FAILED and COUNTERPART_NOT_ACTIVE are recorded, and the copy is unchanged;
// - the Registry unavailable → REGISTRY_UNAVAILABLE, and nothing is sent.
// The seller is a loopback test double activated through the real Feature 001 path, so its inbound
// requests can be counted exactly.
import { randomUUIDv7 } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOrderCommand } from '../../src/cli/orderCommand.js';
import { createOrderClient } from '../../src/personal/order/client.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { loadConfig } from '../../src/shared/config.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { startHarness, type Harness } from '../support/harness.js';
import { freePort } from '../support/processes.js';
import { placedResponder, startSellerDouble, type SellerDouble } from '../support/sellerDouble.js';

let h: Harness;
let store: AgentStore;

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
});
afterAll(async () => {
  store?.close();
  await h?.close();
});

const order = async (configPath: string, ...args: string[]) => {
  const out: string[] = [];
  const code = await runOrderCommand(['--config', configPath, ...args], {
    stdout: (t: string) => out.push(t),
    stderr: (t: string) => out.push(t),
    shellEnv: {},
  });
  return { code, text: out.join('\n') };
};
const events = (nid: string, type: string) =>
  exportEvents(store, { negotiationId: nid }).filter((e) => e.eventType === type);
const outboundCount = (nid: string) =>
  (
    store.db
      .prepare('SELECT COUNT(*) AS c FROM outbound_message WHERE negotiation_id = ?')
      .get(nid) as { c: number }
  ).c;

/** A double seller with one PLACED order (nid1) and one AGREED agreement without an order (nid2). */
async function sellerWithOrder(owner: string) {
  const double = await startSellerDouble(h, owner);
  const orderId = randomUUIDv7();
  double.respond = placedResponder({ orderId });
  const nid1 = double.agreement(store);
  const nid2 = double.agreement(store);
  expect((await createOrderClient({ config: h.personal.config, store }).place(nid1)).status).toBe(
    'PLACED',
  );
  return { double, nid1, nid2 };
}

describe('Q22: the seller is not ACTIVE → no order message is sent', () => {
  let double: SellerDouble;
  let nid1: string;
  let nid2: string;

  beforeAll(async () => {
    ({ double, nid1, nid2 } = await sellerWithOrder('prereq-inactive-owner'));
    await h.deactivate(double.agentId, 'prereq-inactive-owner');
  });
  afterAll(async () => double?.close());

  it.each([
    ['place', () => nid2],
    ['cancel', () => nid1],
    ['status', () => nid1],
  ] as const)('order %s → COUNTERPART_NOT_ACTIVE, exit 1, nothing sent', async (sub, nid) => {
    const id = nid();
    const inbound = double.inbound.length;
    const outbound = outboundCount(id);
    const copy = getBuyerOrder(store.db, id);
    const failedBefore = events(id, 'ACTIVE_CHECK_FAILED').length;

    const r = await order(h.personal.configPath, sub, id);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/COUNTERPART_NOT_ACTIVE/);
    expect(double.inbound.length).toBe(inbound); // no card fetch and no POST
    expect(outboundCount(id)).toBe(outbound); // nothing recorded as sent
    expect(getBuyerOrder(store.db, id)).toEqual(copy);
    const failed = events(id, 'ACTIVE_CHECK_FAILED');
    expect(failed).toHaveLength(failedBefore + 1);
    expect(failed.at(-1)).toMatchObject({
      truthLabel: 'LIVE',
      summary: { counterpartAgentId: double.agentId, reason: 'NOT_ACTIVE' },
    });
  });
});

describe('Q22: the Registry is unavailable → REGISTRY_UNAVAILABLE, nothing is sent', () => {
  let double: SellerDouble;
  let nid1: string;
  let nid2: string;
  let downConfig: string;

  beforeAll(async () => {
    ({ double, nid1, nid2 } = await sellerWithOrder('prereq-down-owner'));
    // The buyer's own config, with only the Registry URL pointing at a closed port.
    const entries = Object.fromEntries(
      readFileSync(h.personal.configPath, 'utf8')
        .split('\n')
        .filter((l) => /^[A-Z0-9_]+=/.test(l))
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
    );
    downConfig = h.writeConfig('personal-registry-down.env', {
      ...entries,
      AEN_REGISTRY_URL: `http://localhost:${await freePort()}`,
    });
    expect(loadConfig('personal', { argv: ['--config', downConfig], shellEnv: {} }).agentId).toBe(
      h.personal.agentId,
    );
  });
  afterAll(async () => double?.close());

  it.each([
    ['place', () => nid2],
    ['cancel', () => nid1],
    ['status', () => nid1],
  ] as const)('order %s → REGISTRY_UNAVAILABLE, exit 1, nothing sent', async (sub, nid) => {
    const id = nid();
    const inbound = double.inbound.length;
    const outbound = outboundCount(id);
    const copy = getBuyerOrder(store.db, id);
    const r = await order(downConfig, sub, id);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/REGISTRY_UNAVAILABLE/);
    expect(double.inbound.length).toBe(inbound);
    expect(outboundCount(id)).toBe(outbound);
    expect(getBuyerOrder(store.db, id)).toEqual(copy);
  });
});
