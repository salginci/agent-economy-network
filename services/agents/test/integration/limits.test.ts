// T042 (US2): buyer limits through the Personal Agent's local `limits` command (FR-016;
// data-model.md buyer_limit). The Personal Agent has no inbound interface for limits.
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runLimitsCommand } from '../../src/cli/limitsCommand.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { getLimit } from '../../src/personal/limits.js';
import { exportEvents } from '../../src/shared/events.js';
import { loadConfig } from '../../src/shared/config.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-limits-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const agentId = randomUUID();
const configPath = path.join(dir, 'personal.env');
writeFileSync(
  configPath,
  [
    'AEN_ENVIRONMENT_PROFILE=test',
    'AEN_LOCAL_DEVELOPMENT_ENABLED=true',
    'AEN_REGISTRY_URL=http://localhost:8080',
    'AEN_AGENT_TOKEN_ISSUER_URL=http://localhost:8090',
    `AEN_AGENT_ID=${agentId}`,
    'AEN_AGENT_ORIGIN=http://localhost:8082',
    'AEN_AGENT_STORE_PATH=./personal.sqlite',
    'AEN_AGENT_NAME=Test personal',
    'AEN_AGENT_DESCRIPTION=Test-only',
    'AEN_AGENT_VERSION=0.1.0',
  ].join('\n'),
);
chmodSync(configPath, 0o600);

const out: string[] = [];
const io = { stdout: (s: string) => out.push(s), stderr: (s: string) => out.push(s), shellEnv: {} };
const run = (...args: string[]) => runLimitsCommand(['--config', configPath, ...args], io);

describe('limits command', () => {
  it('sets and lists limits as exact USD cents', async () => {
    expect(await run('set', 'test-item', '--target', '4.00', '--max', '4.5')).toBe(0);
    expect(await run('set', 'other-item', '--target', '1', '--max', '1')).toBe(0);
    out.length = 0;
    expect(await run('list')).toBe(0);
    expect(out.join('\n')).toMatch(/other-item\ttarget 1\.00 USD\tmax 1\.00 USD/);
    expect(out.join('\n')).toMatch(/test-item\ttarget 4\.00 USD\tmax 4\.50 USD/);
    const store = openPersonalStore(
      loadConfig('personal', { argv: ['--config', configPath], shellEnv: {} }),
    );
    expect(getLimit(store, 'test-item')).toEqual({
      productId: 'test-item',
      currency: 'USD',
      targetCents: 400,
      maxCents: 450,
    });
    store.close();
  });

  it('updates an existing limit', async () => {
    expect(await run('set', 'test-item', '--target', '4.10', '--max', '4.60')).toBe(0);
    const store = openPersonalStore(
      loadConfig('personal', { argv: ['--config', configPath], shellEnv: {} }),
    );
    expect(getLimit(store, 'test-item')).toMatchObject({ targetCents: 410, maxCents: 460 });
    store.close();
  });

  it('refuses max below target, zero amounts, more than two decimals and bad product IDs', async () => {
    expect(await run('set', 'x', '--target', '5', '--max', '4.99')).toBe(1);
    expect(await run('set', 'x', '--target', '0', '--max', '1')).toBe(2);
    expect(await run('set', 'x', '--target', '1.001', '--max', '2')).toBe(2);
    expect(await run('set', 'x', '--target', 'EUR 1', '--max', '2')).toBe(2);
    expect(await run('set', 'bad id', '--target', '1', '--max', '2')).toBe(2);
    expect(await run('set', 'x', '--target', '1')).toBe(2);
    expect(await run('frobnicate')).toBe(2);
  });

  it('records BUYER_LIMIT_SET events', () => {
    const store = openPersonalStore(
      loadConfig('personal', { argv: ['--config', configPath], shellEnv: {} }),
    );
    const events = exportEvents(store).filter((e) => e.eventType === 'BUYER_LIMIT_SET');
    expect(events.map((e) => e.summary)).toEqual([
      { productId: 'test-item', currency: 'USD', targetCents: 400, maxCents: 450 },
      { productId: 'other-item', currency: 'USD', targetCents: 100, maxCents: 100 },
      { productId: 'test-item', currency: 'USD', targetCents: 410, maxCents: 460 },
    ]);
    store.close();
  });
});
