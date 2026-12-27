// SPDX-License-Identifier: Apache-2.0
// T069 (Feature 003): the quickstart §2 walkthrough end to end, with real processes (D-036, D-043;
// contracts/cli.md; SC-001, SC-006). The Market Agent and the Personal Agent run as
// separate child processes (the same entry files the npm start scripts run with tsx), each with its
// own --config file; the Registry runs in the test process. Both agents register with a signing key through the `register` command. Every step is a CLI run as its own
// process over real loopback HTTP: catalog put, limits, negotiate, order place / status / cancel /
// list, orders list, events export and timeline. All data is test-only.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startPostgres, type TestDatabase } from '@aen/registry/test-support/postgres';
import {
  createHarness,
  type Harness as RegistryHarness,
} from '@aen/registry/test-support/verificationHarness';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanEnv,
  freePort,
  runToCompletion,
  startProcess,
  waitForOutput,
  type RunningProcess,
} from '../support/processes.js';
import { registerByProcess } from '../support/processRegistration.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-order-processes-'));
const children: RunningProcess[] = [];
let db: TestDatabase;
let registry: RegistryHarness;
const files: Record<string, string> = {};
const ids: Record<string, string> = {};

function writeConfig(name: string, entries: Record<string, string>): string {
  const file = path.join(dir, name);
  writeFileSync(
    file,
    Object.entries(entries)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  return file;
}
const ownerToken = async (subject: string) =>
  `Bearer ${await registry.api.issuer.sign({ subject, expiresInSeconds: 3600 })}`;
const run = (script: string, args: string[]) => runToCompletion(script, args);
const order = (...args: string[]) =>
  run('src/cli/order.ts', ['--config', files['personal'] as string, ...args]);
const catalogStock = async (productId: string): Promise<number> => {
  const r = await run('src/cli/catalog.ts', [
    '--config',
    files['catalog'] as string,
    'list',
    '--include-removed',
  ]);
  expect(r.code).toBe(0);
  const line = r.output.split('\n').find((l) => l.startsWith(`${productId}\t`));
  return Number(/\tstock (\d+)\t/.exec(line ?? '')?.[1]);
};

beforeAll(async () => {
  db = await startPostgres();
  const registryPort = await freePort();
  registry = await createHarness(db, {
    appOptions: {
      signingKeys: 'required',
      registryOrigin: `http://localhost:${registryPort}`,
      ratePolicies: { public_read_ip: [{ limit: 1_000_000, windowSeconds: 10 }] },
    },
  });
  await registry.api.app.listen({ host: '127.0.0.1', port: registryPort });
  const shared = {
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_REGISTRY_URL: `http://localhost:${registryPort}`,
  };
  const regs = [];
  for (const kind of ['market', 'personal'] as const) {
    const port = await freePort();
    const origin = `http://localhost:${port}`;
    const reg = await registerByProcess(dir, writeConfig, {
      registryUrl: `http://localhost:${registryPort}`,
      origin,
      name: kind,
      ownerCredential: await ownerToken(`${kind}-owner`),
    });
    ids[kind] = reg.agentId;
    if (kind === 'market') ids['marketOrigin'] = origin;
    files[kind] = writeConfig(`${kind}.env`, {
      ...shared,
      AEN_HTTP_PORT: String(port),
      AEN_AGENT_ID: reg.agentId,
      AEN_AGENT_ORIGIN: origin,
      AEN_AGENT_STORE_PATH: path.join(dir, `${kind}.sqlite`),
      AEN_AGENT_NAME: `Order process ${kind} agent`,
      AEN_AGENT_DESCRIPTION: 'Test-only agent run as a separate process',
      AEN_AGENT_VERSION: '0.1.0',
      ...(kind === 'personal'
        ? {
            AEN_OWNER_CREDENTIAL: await ownerToken('personal-owner'),
            AEN_AGENT_SIGNING_KEY_PATH: reg.keyPath,
            AEN_AGENT_SIGNING_KEY_ID: reg.keyId,
          }
        : {}),
    });
    regs.push([reg, `${kind}-owner`] as const);
  }
  const market = startProcess(
    'src/market/main.ts',
    ['--config', files['market'] as string],
    cleanEnv(),
  );
  children.push(market);
  await waitForOutput(market, 'market agent listening');
  const personal = startProcess(
    'src/personal/main.ts',
    ['--config', files['personal'] as string],
    cleanEnv(),
  );
  children.push(personal);
  await waitForOutput(personal, 'personal agent listening');
  for (const [reg, subject] of regs) {
    registry.zone.addTxt(reg.recordName, reg.recordValue);
    expect((await registry.requestVerification(reg.agentId, subject)).statusCode).toBe(202);
  }
  await registry.createWorker().drain();
  files['catalog'] = writeConfig('catalog.env', {
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_MARKET_AGENT_URL: ids['marketOrigin'] as string,
    AEN_OWNER_CREDENTIAL: await ownerToken('market-owner'),
  });
}, 180_000);

afterAll(async () => {
  await Promise.all(children.map((c) => c.stop()));
  const alive = children.filter((c) => c.proc.exitCode === null && c.proc.signalCode === null);
  await registry?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
  expect(alive).toEqual([]); // no leaked child processes
});

describe('quickstart §2 with real processes', () => {
  it('product → agreement → order → status → cancel → seller view → timeline', async () => {
    // 1. The seller's owner adds a product.
    const put = await run('src/cli/catalog.ts', [
      '--config',
      files['catalog'] as string,
      'put',
      'qs-item',
      '--name',
      'Quickstart item',
      '--unit',
      'each',
      '--list-price',
      '6',
      '--floor-price',
      '5',
      '--stock',
      '5',
    ]);
    expect(put.code, put.output).toBe(0);

    // 2. The buyer's owner sets limits and negotiates to AGREED.
    const limits = await run('src/cli/limits.ts', [
      '--config',
      files['personal'] as string,
      'set',
      'qs-item',
      '--target',
      '6',
      '--max',
      '6',
    ]);
    expect(limits.code, limits.output).toBe(0);
    const n = await run('src/cli/negotiate.ts', [
      '--config',
      files['personal'] as string,
      '--product',
      'qs-item',
      '--quantity',
      '2',
    ]);
    expect(n.code, n.output).toBe(0);
    expect(n.output).toMatch(/outcome AGREED/);
    const nid = /negotiation ([0-9a-f-]{36})/.exec(n.output)?.[1] as string;

    // 3. Place the order: PLACED, the agreed terms, the window end and the not-paid notice.
    const placed = await order('place', nid);
    expect(placed.code, placed.output).toBe(0);
    expect(placed.output).toMatch(/status PLACED/);
    expect(placed.output).toMatch(/2 each of qs-item at 6\.00 USD each, 12\.00 USD total/);
    expect(placed.output).toMatch(/order window ends /);
    expect(placed.output).toMatch(/not paid/);
    const orderId = /order ([0-9a-f-]{36})/.exec(placed.output)?.[1] as string;
    expect(await catalogStock('qs-item')).toBe(3);

    // 4. A repeated place is refused locally (ALREADY_ORDERED); stock unchanged.
    const again = await order('place', nid);
    expect(again.code).toBe(1);
    expect(again.output).toMatch(/ALREADY_ORDERED/);
    expect(await catalogStock('qs-item')).toBe(3);

    // 5. Status from the Market Agent.
    const status = await order('status', nid);
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain(`order ${orderId}`);
    expect(status.output).toMatch(/status PLACED/);

    // 6. Cancel: CANCELED and stock + 2; a repeat reports it again, stock unchanged.
    const cancel = await order('cancel', nid);
    expect(cancel.code, cancel.output).toBe(0);
    expect(cancel.output).toMatch(/CANCELED/);
    expect(cancel.output).toMatch(/stock restored/);
    expect(await catalogStock('qs-item')).toBe(5);
    const cancelAgain = await order('cancel', nid);
    expect(cancelAgain.code).toBe(0);
    expect(cancelAgain.output).toMatch(/already canceled/i);
    expect(await catalogStock('qs-item')).toBe(5);

    // 7. Place after cancelling: ALREADY_ORDERED (a canceled order is never replaced).
    expect((await order('place', nid)).output).toMatch(/ALREADY_ORDERED/);

    // The buyer's own list (no network).
    const list = await order('list');
    expect(list.code).toBe(0);
    expect(list.output).toMatch(
      new RegExp(`negotiation ${nid}.*status CANCELED.*cancel CONFIRMED`),
    );

    // 8. The seller's view: the order is CANCELED, with the not-paid notice.
    const orders = await run('src/cli/orders.ts', ['--config', files['catalog'] as string, 'list']);
    expect(orders.code, orders.output).toBe(0);
    expect(orders.output).toMatch(
      new RegExp(`negotiation ${nid}\\torder ${orderId}\\tbuyer ${ids['personal']}`),
    );
    expect(orders.output).toMatch(/status CANCELED/);
    expect(orders.output).toMatch(/Not paid/);
    const placedOnly = await run('src/cli/orders.ts', [
      '--config',
      files['catalog'] as string,
      'list',
      '--status',
      'PLACED',
    ]);
    expect(placedOnly.output).not.toContain(orderId);

    // 9. The timeline: negotiation events, then the order lifecycle, all LIVE.
    const m = await run('src/cli/events.ts', ['--config', files['market'] as string, 'export']);
    const p = await run('src/cli/events.ts', ['--config', files['personal'] as string, 'export']);
    expect([m.code, p.code]).toEqual([0, 0]);
    writeFileSync(path.join(dir, 'm.ndjson'), m.output);
    writeFileSync(path.join(dir, 'p.ndjson'), p.output);
    const t = await run('src/cli/timeline.ts', [
      path.join(dir, 'm.ndjson'),
      path.join(dir, 'p.ndjson'),
      '--negotiation',
      nid,
      '--format',
      'ndjson',
    ]);
    expect(t.code, t.output).toBe(0);
    const events = t.output
      .trim()
      .split('\n')
      .map(
        (l) =>
          JSON.parse(l) as {
            eventType: string;
            agentRole: string;
            truthLabel: string;
            orderId: string | null;
          },
      );
    const at = (type: string, role: string) =>
      events.findIndex((e) => e.eventType === type && e.agentRole === role);
    const sequence = [
      at('NEGOTIATION_FINISHED', 'PERSONAL_AGENT'),
      at('ORDER_REQUESTED', 'PERSONAL_AGENT'),
      at('STOCK_CHECKED', 'MARKET_AGENT'),
      at('ORDER_PLACED', 'MARKET_AGENT'),
      at('ORDER_CONFIRMED', 'PERSONAL_AGENT'),
      at('ORDER_CANCELED', 'MARKET_AGENT'),
      at('ORDER_CANCELED', 'PERSONAL_AGENT'),
    ];
    expect(
      sequence.every((i) => i >= 0),
      JSON.stringify(sequence),
    ).toBe(true);
    expect([...sequence].sort((a, b) => a - b)).toEqual(sequence);
    expect(at('STOCK_DECREMENTED', 'MARKET_AGENT')).toBeLessThan(
      at('ORDER_CONFIRMED', 'PERSONAL_AGENT'),
    );
    expect(at('STOCK_RESTORED', 'MARKET_AGENT')).toBeGreaterThan(
      at('ORDER_PLACED', 'MARKET_AGENT'),
    );
    expect(events.every((e) => e.truthLabel === 'LIVE')).toBe(true);

    // The --order filter keeps exactly that order's events, from both agents.
    const byOrder = await run('src/cli/timeline.ts', [
      path.join(dir, 'm.ndjson'),
      path.join(dir, 'p.ndjson'),
      '--order',
      orderId,
    ]);
    expect(byOrder.code).toBe(0);
    const rows = byOrder.output.trim().split('\n').slice(1);
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.every((r) => r.includes(orderId) && r.trimEnd().endsWith('LIVE'))).toBe(true);
    expect(rows.some((r) => r.includes('MARKET_AGENT'))).toBe(true);
    expect(rows.some((r) => r.includes('PERSONAL_AGENT'))).toBe(true);
  }, 180_000);
});
