// SPDX-License-Identifier: Apache-2.0
// Registers an agent for process tests with the real `register` command in its own process.
import path from 'node:path';
import { expect } from 'vitest';
import { runToCompletion } from './processes.js';

export interface ProcessRegistration {
  readonly agentId: string;
  readonly keyId: string;
  readonly keyPath: string;
  readonly recordName: string;
  readonly recordValue: string;
  readonly output: string;
}

export async function registerByProcess(
  dir: string,
  writeConfig: (name: string, entries: Record<string, string>) => string,
  entries: { registryUrl: string; origin: string; name: string; ownerCredential: string },
): Promise<ProcessRegistration> {
  const keyPath = path.join(dir, `${entries.name}-signing-key.pem`);
  const config = writeConfig(`register-${entries.name}.env`, {
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_REGISTRY_URL: entries.registryUrl,
    AEN_AGENT_ORIGIN: entries.origin,
    AEN_AGENT_SIGNING_KEY_PATH: keyPath,
    AEN_OWNER_CREDENTIAL: entries.ownerCredential,
  });
  const r = await runToCompletion('src/cli/register.ts', ['--config', config]);
  expect(r.code, r.output).toBe(0);
  const read = (pattern: RegExp): string => {
    const value = pattern.exec(r.output)?.[1];
    if (value === undefined) throw new Error(`register output lacks ${String(pattern)}`);
    return value;
  };
  return {
    agentId: read(/AEN_AGENT_ID=([0-9a-f-]{36})/),
    keyId: read(/AEN_AGENT_SIGNING_KEY_ID=([0-9a-f-]{36})/),
    keyPath,
    recordName: read(/^(\S+) TXT "/m),
    recordValue: read(/ TXT "([^"]+)"/),
    output: r.output,
  };
}
