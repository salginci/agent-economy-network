// SPDX-License-Identifier: Apache-2.0
// T060: independent processes (D-036, D-037, D-040, D-043). The Market Agent and the
// Personal Agent run as separate child processes (the same entry files the npm start scripts run with
// tsx), each with its own --config file. The Registry runs in the test process. The CLIs run as
// separate processes over real loopback HTTP A2A.
import { randomUUIDv7 } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startPostgres, type TestDatabase } from '@aen/registry/test-support/postgres';
import {
  createHarness,
  type Harness as RegistryHarness,
} from '@aen/registry/test-support/verificationHarness';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NEGOTIATION_EXTENSION_URI } from '../../src/shared/negotiation/contract.js';
import { payloads, sendMessage } from '../support/a2a.js';
import {
  cleanEnv,
  freePort,
  runToCompletion,
  startProcess,
  waitForOutput,
  type RunningProcess,
} from '../support/processes.js';
import { registerByProcess } from '../support/processRegistration.js';
import { loadKeyFile } from '../../src/shared/signatures/keyFile.js';
import { signRequest } from '../../src/shared/signatures/httpSignature.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-processes-'));
const clockFile = path.join(dir, 'market-clock-offset');
const clockShift = path.resolve(import.meta.dirname, '../support/clockShift.ts');
const children: RunningProcess[] = [];
let db: TestDatabase;
let registry: RegistryHarness;
let registryUrl: string;
const files: Record<string, string> = {};
const ids: Record<string, string> = {};
let market: RunningProcess;

function writeConfig(name: string, entries: Record<string, string>, mode = 0o600): string {
  const file = path.join(dir, name);
  writeFileSync(
    file,
    Object.entries(entries)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
    { mode },
  );
  return file;
}

function spawnTracked(
  script: string,
  config: string,
  env = cleanEnv(),
  preload: string[] = [],
): RunningProcess {
  const p = startProcess(script, ['--config', config], env, preload);
  children.push(p);
  return p;
}

async function startMarket(): Promise<RunningProcess> {
  const p = spawnTracked(
    'src/market/main.ts',
    files['market'] as string,
    cleanEnv({ TEST_CLOCK_OFFSET_FILE: clockFile }),
    [clockShift],
  );
  await waitForOutput(p, 'market agent listening');
  return p;
}

const run = (script: string, args: string[]) => runToCompletion(script, args);
const marketClock = (ms: number) => writeFileSync(clockFile, String(ms));

async function ownerToken(subject: string): Promise<string> {
  return `Bearer ${await registry.api.issuer.sign({ subject, expiresInSeconds: 3600 })}`;
}

/** One signed request as the Personal Agent, with its real key file. */
async function marketRpc(body: unknown): Promise<number> {
  const raw = JSON.stringify(body);
  const url = `${ids['marketOrigin']}/a2a/jsonrpc`;
  const res = await fetch(url, {
    method: 'POST',
    headers: signRequest({
      method: 'POST',
      url,
      body: raw,
      a2aExtensions: NEGOTIATION_EXTENSION_URI,
      agentId: ids['personal'] as string,
      targetAgentId: ids['market'] as string,
      keyId: ids['keyId'] as string,
      privateKey: loadKeyFile(ids['keyPath'] as string),
      now: Math.floor(Date.now() / 1000),
    }),
    body: raw,
  });
  await res.text();
  return res.status;
}

beforeAll(async () => {
  marketClock(0);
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
  registryUrl = `http://localhost:${registryPort}`;
  const shared = {
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_REGISTRY_URL: registryUrl,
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
    else {
      ids['keyId'] = reg.keyId;
      ids['keyPath'] = reg.keyPath;
    }
    files[kind] = writeConfig(`${kind}.env`, {
      ...shared,
      AEN_HTTP_PORT: String(port),
      AEN_AGENT_ID: reg.agentId,
      AEN_AGENT_ORIGIN: origin,
      AEN_AGENT_STORE_PATH: `./${kind}.sqlite`,
      AEN_AGENT_NAME: `Process ${kind} agent`,
      AEN_AGENT_DESCRIPTION: 'Test-only agent run as a separate process',
      AEN_AGENT_VERSION: '0.1.0',
      ...(kind === 'market'
        ? { AEN_EXPIRY_SWEEP_INTERVAL_SECONDS: '1' }
        : {
            AEN_OWNER_CREDENTIAL: await ownerToken('personal-owner'),
            AEN_AGENT_SIGNING_KEY_PATH: reg.keyPath,
            AEN_AGENT_SIGNING_KEY_ID: reg.keyId,
          }),
    });
    regs.push([reg, `${kind}-owner`] as const);
  }
  market = await startMarket();
  const personal = spawnTracked('src/personal/main.ts', files['personal'] as string);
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

describe('separate processes (D-043)', () => {
  it('refuses to start a child when a process-specific variable is exported in the parent shell', async () => {
    const r = await runToCompletion(
      'src/market/main.ts',
      ['--config', files['market'] as string],
      cleanEnv({ AEN_HTTP_PORT: '1' }),
    );
    expect(r.code).toBe(1);
    expect(r.output).toContain('AEN_HTTP_PORT');
  });

  it('negotiates with the negotiate command over real loopback A2A, then exports events and prints a timeline', async () => {
    expect(
      (
        await run('src/cli/catalog.ts', [
          '--config',
          files['catalog'] as string,
          'put',
          'proc-item',
          '--name',
          'Process item',
          '--unit',
          'kg',
          '--list-price',
          '10',
          '--floor-price',
          '8',
          '--stock',
          '3',
        ])
      ).code,
    ).toBe(0);
    expect(
      (
        await run('src/cli/limits.ts', [
          '--config',
          files['personal'] as string,
          'set',
          'proc-item',
          '--target',
          '8',
          '--max',
          '9',
        ])
      ).code,
    ).toBe(0);
    const n = await run('src/cli/negotiate.ts', [
      '--config',
      files['personal'] as string,
      '--product',
      'proc-item',
      '--quantity',
      '2',
    ]);
    expect(n.code).toBe(0);
    expect(n.output).toMatch(/outcome AGREED/);
    const nid = /negotiation ([0-9a-f-]{36})/.exec(n.output)?.[1] as string;
    const m = await run('src/cli/events.ts', [
      '--config',
      files['market'] as string,
      'export',
      '--negotiation',
      nid,
    ]);
    const p = await run('src/cli/events.ts', [
      '--config',
      files['personal'] as string,
      'export',
      '--negotiation',
      nid,
    ]);
    expect([m.code, p.code]).toEqual([0, 0]);
    writeFileSync(path.join(dir, 'm.ndjson'), m.output);
    writeFileSync(path.join(dir, 'p.ndjson'), p.output);
    const t = await run('src/cli/timeline.ts', [
      path.join(dir, 'm.ndjson'),
      path.join(dir, 'p.ndjson'),
    ]);
    expect(t.code).toBe(0);
    const rows = t.output.split('\n').filter((l) => l.includes(nid));
    expect(rows.some((r) => r.includes('MARKET_AGENT'))).toBe(true);
    expect(rows.some((r) => r.includes('PERSONAL_AGENT'))).toBe(true);
    expect(rows.every((r) => r.trimEnd().endsWith('LIVE'))).toBe(true);
  }, 120_000);
});

describe('Market Agent restart (D-037, D-040)', () => {
  it('keeps persisted state and resumes the expiry sweep', async () => {
    const nid = randomUUIDv7();
    expect(await marketRpc(sendMessage(payloads.quote(nid, 'proc-item', 1)))).toBe(200);
    await market.stop();
    marketClock(5 * 60 * 1000 + 1000); // the restarted process sees the offer as expired
    market = await startMarket();
    const storePath = path.join(dir, 'market.sqlite');
    let state = '';
    for (let i = 0; i < 60 && state !== 'EXPIRED'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const ro = new DatabaseSync(storePath, { readOnly: true });
      state = (
        ro.prepare('SELECT state FROM negotiation WHERE negotiation_id = ?').get(nid) as {
          state: string;
        }
      ).state;
      ro.close();
    }
    expect(state).toBe('EXPIRED');
    marketClock(0);
    // Persisted catalog: the product entered before the restart is still there.
    const list = await run('src/cli/catalog.ts', ['--config', files['catalog'] as string, 'list']);
    expect(list.output).toContain('proc-item');
    expect(readFileSync(path.join(dir, 'market.env'), 'utf8')).not.toContain('PRIVATE');
  }, 120_000);
});

describe('a deactivated buyer (D-055 §11)', () => {
  it('can no longer send: the negotiate command stops before signing anything', async () => {
    const response = await registry.api.app.inject({
      method: 'DELETE',
      url: `/v1/agents/${ids['personal']}`,
      headers: { authorization: await ownerToken('personal-owner') },
    });
    expect(response.statusCode, response.body).toBeLessThan(300);
    const n = await run('src/cli/negotiate.ts', [
      '--config',
      files['personal'] as string,
      '--product',
      'proc-item',
      '--quantity',
      '1',
    ]);
    expect(n.output).toMatch(/SIGNING_KEY_NOT_ACTIVE/);
    // The Market Agent refuses a request signed with the revoked key.
    expect(await marketRpc({ jsonrpc: '2.0', id: 1, method: 'GetTask', params: { id: 'x' } })).toBe(
      401,
    );
  }, 60_000);
});
