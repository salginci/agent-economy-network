// SPDX-License-Identifier: Apache-2.0
// Recovery when a registration was interrupted after the Registry had accepted it (Feature 006 KEY-06;
// the steps in specs/006-bring-your-own-agent/contracts/persistence.md), against a real Registry.
import { loadAgentHome, readRegistration, runLifecycleCommand } from '@aen/agent-sdk/agentHome';
import { fileKeyStore } from '@aen/agent-sdk/keyStore';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
let dir: string;
beforeAll(async () => {
  h = await startHarness();
  dir = mkdtempSync(path.join(tmpdir(), 'aen-recovery-'));
});
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await h?.close();
});

describe('a registration interrupted after the Registry accepted it', () => {
  it('is recovered by deactivating the orphan and registering with a new key', async () => {
    const credential = await h.ownerCredential('recovery-owner');
    const settings = path.join(dir, '.env');
    writeFileSync(
      settings,
      [
        'AEN_ENVIRONMENT_PROFILE=test',
        'AEN_LOCAL_DEVELOPMENT_ENABLED=true',
        `AEN_REGISTRY_URL=${h.registryUrl}`,
        'AEN_AGENT_ORIGIN=http://localhost:59999',
        'AEN_HTTP_PORT=59999',
        'AEN_AGENT_NAME=n',
        'AEN_AGENT_DESCRIPTION=d',
        `AEN_OWNER_CREDENTIAL=${credential}`,
      ].join('\n'),
    );
    chmodSync(settings, 0o600);
    const home = loadAgentHome(settings, { keyStore: fileKeyStore });
    const register = () => runLifecycleCommand(home, ['register'], () => undefined);
    const lock = path.join(home.dataDir, 'register.lock');

    // What an interruption after acceptance leaves: an agent at the Registry, a key, a lock, no record.
    await register();
    const orphan = readRegistration(home)?.agentId as string;
    rmSync(home.registrationPath);
    writeFileSync(lock, '');

    await expect(register()).rejects.toThrow('delete');
    rmSync(lock);
    await expect(register()).rejects.toThrow('PUBLIC_KEY_ALREADY_USED');

    const listed = await fetch(`${h.registryUrl}/v1/owners/me/agents`, {
      headers: { authorization: credential },
    });
    const { data } = (await listed.json()) as { data: { agentId: string }[] };
    expect(data.map((a) => a.agentId)).toEqual([orphan]);
    await h.deactivate(orphan, 'recovery-owner');

    // The key stays used after deactivation, so it has to go too.
    await expect(register()).rejects.toThrow('PUBLIC_KEY_ALREADY_USED');
    rmSync(path.join(home.dataDir, 'keys', 'signing-key.pem'));
    await register();
    expect(readRegistration(home)?.agentId).not.toBe(orphan);
    expect(existsSync(lock)).toBe(false);
  });
});
