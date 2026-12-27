// SPDX-License-Identifier: Apache-2.0
// Settings and lifecycle commands (D-067): explicit key store, no silent key creation, one registration
// at a time, and nothing secret in output.
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentCredentials, loadAgentHome, runLifecycleCommand } from '../src/agentHome.js';
import { fileKeyStore, type KeyStore } from '../src/keyStore.js';
import { writeRegistrationFile } from '../src/registrationFile.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aen-home-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function home(keyStore: (directory: string) => KeyStore = fileKeyStore, extra: string[] = []) {
  const file = path.join(dir, '.env');
  writeFileSync(
    file,
    [
      'AEN_ENVIRONMENT_PROFILE=local',
      'AEN_LOCAL_DEVELOPMENT_ENABLED=true',
      'AEN_REGISTRY_URL=http://localhost:1',
      'AEN_AGENT_ORIGIN=http://localhost:2',
      'AEN_HTTP_PORT=2',
      'AEN_AGENT_NAME=n',
      'AEN_AGENT_DESCRIPTION=d',
      'AEN_OWNER_CREDENTIAL=credential-value-that-must-not-leak',
      ...extra,
    ].join('\n'),
  );
  chmodSync(file, 0o600);
  return loadAgentHome(file, { keyStore });
}
const registration = {
  agentId: '01900000-0000-7000-8000-00000000000a',
  keyId: '01900000-0000-7000-8000-00000000000c',
  recordName: '_aen-verification.localhost',
  recordValue: 'aen-verification=abc',
};

describe('agent home', () => {
  it('gives the key store its own directory and never shows the credential', () => {
    let given = '';
    const h = home((directory) => fileKeyStore((given = directory)));
    expect(given).toBe(path.join(dir, 'data', 'keys'));
    expect(inspect(h, { depth: 5 }) + JSON.stringify(h)).not.toContain('credential-value');
  });

  it('refuses a settings file that others can read', () => {
    home();
    chmodSync(path.join(dir, '.env'), 0o644);
    expect(() => loadAgentHome(path.join(dir, '.env'), { keyStore: fileKeyStore })).toThrow(
      'owner-only',
    );
  });

  it('trusts no proxy unless the settings name one, and refuses a bad entry', () => {
    expect(home().trustedProxies).toEqual([]);
    const named = home(fileKeyStore, ['AEN_TRUSTED_PROXIES=127.0.0.1, 10.0.0.0/8']);
    expect(named.trustedProxies).toEqual(['127.0.0.1', '10.0.0.0/8']);
    for (const bad of ['0.0.0.0/0', 'proxy.local'])
      expect(() => home(fileKeyStore, [`AEN_TRUSTED_PROXIES=${bad}`])).toThrow('trusted proxy');
  });

  it('does not create a key in place of a missing one', async () => {
    const h = home();
    writeRegistrationFile(h.registrationPath, registration);
    await expect(agentCredentials(h)).rejects.toThrow('signing key of this agent is missing');
    expect(existsSync(path.join(dir, 'data', 'keys'))).toBe(false);
  });

  it('refuses to register while another registration holds the lock, or once registered', async () => {
    const h = home();
    const register = () => runLifecycleCommand(h, ['register'], () => undefined);
    writeRegistrationFile(h.registrationPath, registration);
    await expect(register()).rejects.toThrow('Already registered');
    expect(existsSync(path.join(dir, 'data', 'register.lock'))).toBe(false);
    writeFileSync(path.join(dir, 'data', 'register.lock'), '');
    await expect(register()).rejects.toThrow('Another registration is running');
    expect(existsSync(path.join(dir, 'data', 'keys'))).toBe(false);
  });
});
