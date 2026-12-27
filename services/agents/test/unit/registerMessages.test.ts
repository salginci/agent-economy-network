// SPDX-License-Identifier: Apache-2.0
// ONB-2 and ONB-5: a registration that cannot work says why. A stand-in Registry answers over loopback.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runRegisterCommand } from '../../src/cli/registerCommand.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-register-'));
let server: Server;
let status = 404;
let challengeRegistry = '';
let url = '';

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(status === 201 ? { registry: challengeRegistry } : { code: 'X' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

async function register(): Promise<{ code: number; errors: string }> {
  const file = path.join(dir, 'register.env');
  writeFileSync(
    file,
    [
      'AEN_ENVIRONMENT_PROFILE=test',
      'AEN_LOCAL_DEVELOPMENT_ENABLED=true',
      `AEN_REGISTRY_URL=${url}`,
      'AEN_AGENT_ORIGIN=http://localhost:8082',
      // A directory that does not exist yet, as on a clean clone (ONB-1).
      'AEN_AGENT_SIGNING_KEY_PATH=data/buyer-signing-key.pem',
      'AEN_OWNER_CREDENTIAL=mock.secret-value',
    ].join('\n'),
    { mode: 0o600 },
  );
  let errors = '';
  const code = await runRegisterCommand(['--config', file], {
    stdout: () => {},
    stderr: (t) => {
      errors += t;
    },
    shellEnv: {},
  });
  expect(errors).not.toContain('secret-value');
  return { code, errors };
}

describe('register error messages', () => {
  it('names AEN_REGISTRY_PUBLIC_URL when the Registry accepts no keys', async () => {
    status = 404;
    const r = await register();
    expect(r.code).toBe(1);
    expect(r.errors).toContain('Set AEN_REGISTRY_PUBLIC_URL');
  });

  it('names the credential on 401', async () => {
    status = 401;
    expect((await register()).errors).toContain('AEN_OWNER_CREDENTIAL');
  });

  it('explains a Registry URL that differs from the one the Registry names', async () => {
    status = 201;
    challengeRegistry = 'http://localhost:1';
    expect((await register()).errors).toContain("'localhost' and '127.0.0.1' differ");
  });
});
