// T028: both agent servers start as separate processes from configs derived from the committed
// examples, each from its own --config file (D-043), and serve their cards.
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  cleanEnv,
  deriveConfig,
  freePort,
  startProcess,
  waitForOutput,
  type RunningProcess,
} from '../support/processes.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-startup-'));
const running: RunningProcess[] = [];
afterAll(async () => {
  await Promise.all(running.map((p) => p.stop()));
  rmSync(dir, { recursive: true, force: true });
});

async function start(kind: 'market' | 'personal') {
  const port = await freePort();
  const config = deriveConfig(`${kind}.env.example`, path.join(dir, `${kind}.env`), {
    AEN_ENVIRONMENT_PROFILE: 'test',
    AEN_HTTP_PORT: String(port),
    AEN_AGENT_ID: randomUUID(),
    AEN_AGENT_ORIGIN: `http://localhost:${port}`,
    AEN_AGENT_STORE_PATH: path.join(dir, `${kind}.sqlite`),
    AEN_AGENT_NAME: `Test ${kind} agent`,
    AEN_AGENT_DESCRIPTION: 'Test-only agent',
    ...(kind === 'personal' ? { AEN_OWNER_CREDENTIAL: 'test-only-placeholder' } : {}),
  });
  const p = startProcess(`src/${kind}/main.ts`, ['--config', config]);
  running.push(p);
  await waitForOutput(p, 'listening');
  return { port, config, p };
}

describe('independent process startup (T028)', () => {
  it('starts the Market Agent and the Personal Agent from their own config files', async () => {
    const market = await start('market');
    const personal = await start('personal');
    for (const { port } of [market, personal]) {
      const res = await fetch(`http://127.0.0.1:${port}/.well-known/agent-card.json`);
      expect(res.status).toBe(200);
      expect(
        ((await res.json()) as { supportedInterfaces: { url: string }[] }).supportedInterfaces[0]
          ?.url,
      ).toBe(`http://localhost:${port}/a2a/jsonrpc`);
    }
    const refused = await fetch(`http://127.0.0.1:${personal.port}/a2a/jsonrpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{}}',
    });
    expect(((await refused.json()) as { error: { code: number } }).error.code).toBe(-32004);
  }, 60_000);

  it('refuses to start when a process-specific key is exported in the shell, naming only the key', async () => {
    const port = await freePort();
    const config = deriveConfig('market.env.example', path.join(dir, 'market-shell.env'), {
      AEN_ENVIRONMENT_PROFILE: 'test',
      AEN_HTTP_PORT: String(port),
      AEN_AGENT_ID: randomUUID(),
      AEN_AGENT_ORIGIN: `http://localhost:${port}`,
      AEN_AGENT_STORE_PATH: path.join(dir, 'market-shell.sqlite'),
    });
    const p = startProcess(
      'src/market/main.ts',
      ['--config', config],
      cleanEnv({ AEN_AGENT_ID: 'shell-secretish-value' }),
    );
    running.push(p);
    expect(await p.exited).toBe(1);
    expect(p.output()).toContain('AEN_AGENT_ID');
    expect(p.output()).not.toContain('shell-secretish-value');
  }, 30_000);

  it('T068: fails clearly with exit code 1 when its configured port is already in use', async () => {
    // Occupy a loopback port, then start the issuer and the Market Agent on it. Both must exit 1 with
    // a clear bind error. The blocker and the temporary files are released even if an assertion fails;
    // the child processes exit by themselves and are also stopped in afterAll.
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const port = (blocker.address() as net.AddressInfo).port;
    const portDir = mkdtempSync(path.join(dir, 'port-'));
    try {
      const issuerConfig = deriveConfig('issuer.env.example', path.join(portDir, 'issuer.env'), {
        AEN_ENVIRONMENT_PROFILE: 'test',
        AEN_HTTP_HOST: '127.0.0.1',
        AEN_HTTP_PORT: String(port),
      });
      const marketConfig = deriveConfig('market.env.example', path.join(portDir, 'market.env'), {
        AEN_ENVIRONMENT_PROFILE: 'test',
        AEN_HTTP_HOST: '127.0.0.1',
        AEN_HTTP_PORT: String(port),
        AEN_AGENT_ID: randomUUID(),
        AEN_AGENT_ORIGIN: `http://localhost:${port}`,
        AEN_AGENT_STORE_PATH: path.join(portDir, 'market.sqlite'),
      });
      for (const [script, config] of [
        ['src/issuer/main.ts', issuerConfig],
        ['src/market/main.ts', marketConfig],
      ] as const) {
        const p = startProcess(script, ['--config', config]);
        running.push(p);
        const code = await Promise.race([
          p.exited,
          new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000)),
        ]);
        expect(code, p.output()).toBe(1);
        expect(p.output()).toMatch(/EADDRINUSE|address already in use/);
        expect(p.output()).toContain(String(port));
      }
    } finally {
      blocker.close();
      rmSync(portDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('refuses to start without --config (usage error, exit code 2)', async () => {
    const p = startProcess('src/market/main.ts', []);
    running.push(p);
    expect(await p.exited).toBe(2);
  }, 30_000);
});
