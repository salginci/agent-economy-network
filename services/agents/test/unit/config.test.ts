// SPDX-License-Identifier: Apache-2.0
// T011: per-process configuration (D-043, D-044, FR-013). Each process takes `--config <file>`, parsed
// with node:util parseEnv. Process-specific keys must not come from the shell; shared keys must not
// conflict; files holding an owner credential must be mode 0600; production-like profiles refuse
// local-only switches and http:// URLs.
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ConfigError,
  PROCESS_KEYS,
  SHARED_KEYS,
  loadConfig,
  parseConfigArgument,
  type ProcessKind,
} from '../../src/shared/config.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-config-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let fileCounter = 0;
function writeConfig(entries: Record<string, string>, mode = 0o600): string {
  const file = path.join(dir, `c${++fileCounter}.env`);
  writeFileSync(
    file,
    Object.entries(entries)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
  );
  chmodSync(file, mode);
  return file;
}

const shared = {
  AEN_ENVIRONMENT_PROFILE: 'test',
  AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
  AEN_REGISTRY_URL: 'http://localhost:8080',
};
const agentId = randomUUID();
const marketEntries = {
  ...shared,
  AEN_AGENT_ID: agentId,
  AEN_AGENT_ORIGIN: 'http://localhost:8081',
  AEN_AGENT_STORE_PATH: './market.sqlite',
  AEN_AGENT_NAME: 'Test market',
  AEN_AGENT_DESCRIPTION: 'Test-only market agent',
  AEN_AGENT_VERSION: '0.1.0',
};

/** A copy of `entries` without the given keys. */
function without(entries: Record<string, string>, ...keys: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(entries).filter(([k]) => !keys.includes(k)));
}

function refusal(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('--config argument', () => {
  it('is required (usage error, exit code 2)', () => {
    const e = refusal(() => loadConfig('market', { argv: [], shellEnv: {} }));
    expect(e.exitCode).toBe(2);
    expect(e.message).toMatch(/--config/);
  });

  it('separates --config from the remaining arguments', () => {
    expect(parseConfigArgument(['list', '--config', 'a.env', '--include-removed'])).toEqual({
      configPath: 'a.env',
      rest: ['list', '--include-removed'],
    });
    expect(parseConfigArgument(['--config=b.env', 'x'])).toEqual({
      configPath: 'b.env',
      rest: ['x'],
    });
    expect(refusal(() => parseConfigArgument(['--config'])).exitCode).toBe(2);
  });

  it('refuses a missing file', () => {
    const e = refusal(() =>
      loadConfig('market', { argv: ['--config', path.join(dir, 'nope.env')], shellEnv: {} }),
    );
    expect(e.exitCode).toBe(1);
  });
});

describe('loading and defaults', () => {
  it('applies the plan.md §5 defaults', () => {
    const market = loadConfig('market', {
      argv: ['--config', writeConfig(marketEntries)],
      shellEnv: {},
    });
    expect(market).toMatchObject({
      httpHost: '127.0.0.1',
      logLevel: 'info',
      httpPort: 8081,
      expirySweepIntervalSeconds: 30,
      agentId,
    });
    expect(path.isAbsolute(market.storePath)).toBe(true);
    const personal = loadConfig('personal', {
      argv: [
        '--config',
        writeConfig({ ...marketEntries, AEN_AGENT_ORIGIN: 'http://localhost:8082' }),
      ],
      shellEnv: {},
    });
    expect(personal.httpPort).toBe(8082);
    expect(personal.ownerCredential).toBeUndefined();
  });

  it('defaults the profile to production when missing or unknown', () => {
    const rest = without(marketEntries, 'AEN_ENVIRONMENT_PROFILE', 'AEN_LOCAL_DEVELOPMENT_ENABLED');
    const https = {
      ...rest,
      AEN_REGISTRY_URL: 'https://registry.example.test',
      AEN_AGENT_ORIGIN: 'https://market.example.test',
    };
    expect(
      loadConfig('market', { argv: ['--config', writeConfig(https)], shellEnv: {} }).profile,
    ).toBe('production');
    const odd = writeConfig({ ...https, AEN_ENVIRONMENT_PROFILE: 'weird' });
    expect(loadConfig('market', { argv: ['--config', odd], shellEnv: {} }).profile).toBe(
      'production',
    );
  });

  it('refuses missing required variables, naming the key', () => {
    const withoutId = without(marketEntries, 'AEN_AGENT_ID');
    expect(
      refusal(() =>
        loadConfig('market', { argv: ['--config', writeConfig(withoutId)], shellEnv: {} }),
      ).message,
    ).toMatch(/AEN_AGENT_ID/);
    const withoutRegistry = without(marketEntries, 'AEN_REGISTRY_URL');
    expect(
      refusal(() =>
        loadConfig('market', { argv: ['--config', writeConfig(withoutRegistry)], shellEnv: {} }),
      ).message,
    ).toMatch(/AEN_REGISTRY_URL/);
  });

  it('refuses invalid values without echoing them', () => {
    const bad = writeConfig({
      ...marketEntries,
      AEN_AGENT_ID: 'not-an-id-secretish',
      AEN_HTTP_PORT: '8081',
    });
    const e = refusal(() => loadConfig('market', { argv: ['--config', bad], shellEnv: {} }));
    expect(e.message).toMatch(/AEN_AGENT_ID/);
    expect(e.message).not.toContain('not-an-id-secretish');
    for (const port of ['0', '70000', '80a']) {
      const f = writeConfig({ ...marketEntries, AEN_HTTP_PORT: port });
      expect(
        refusal(() => loadConfig('market', { argv: ['--config', f], shellEnv: {} })).message,
      ).toMatch(/AEN_HTTP_PORT/);
    }
  });

  it('refuses keys that do not belong to the process (including retired names)', () => {
    const f = writeConfig({ ...marketEntries, AEN_MARKET_AGENT_URL: 'http://localhost:8081' });
    expect(
      refusal(() => loadConfig('market', { argv: ['--config', f], shellEnv: {} })).message,
    ).toMatch(/AEN_MARKET_AGENT_URL/);
  });
});

describe('retired token-issuer keys (D-064)', () => {
  it('are refused: A2A requests no longer use issuer tokens', () => {
    for (const retired of ['AEN_AGENT_TOKEN_ISSUER_URL', 'AEN_ISSUER_URL']) {
      const f = writeConfig({ ...marketEntries, [retired]: 'http://localhost:8090' });
      expect(
        refusal(() => loadConfig('market', { argv: ['--config', f], shellEnv: {} })).message,
      ).toContain(retired);
    }
  });
});

describe('shell isolation (D-043)', () => {
  const cases: [ProcessKind, Record<string, string>][] = [
    [
      'register',
      {
        ...shared,
        AEN_AGENT_ORIGIN: 'http://localhost:8082',
        AEN_AGENT_SIGNING_KEY_PATH: './key.pem',
        AEN_OWNER_CREDENTIAL: 'Bearer test-owner',
      },
    ],
    ['market', marketEntries],
    ['personal', { ...marketEntries, AEN_OWNER_CREDENTIAL: 'Bearer test-owner' }],
    [
      'catalog',
      {
        AEN_ENVIRONMENT_PROFILE: 'test',
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
        AEN_MARKET_AGENT_URL: 'http://localhost:8081',
        AEN_OWNER_CREDENTIAL: 'Bearer test-owner',
      },
    ],
  ];

  for (const [kind, entries] of cases) {
    it(`${kind}: refuses every process-specific key exported in the shell, naming the key only`, () => {
      const file = writeConfig(entries);
      expect(() => loadConfig(kind, { argv: ['--config', file], shellEnv: {} })).not.toThrow();
      for (const key of PROCESS_KEYS[kind]) {
        const secretValue = `shell-value-${key}-x9`;
        const e = refusal(() =>
          loadConfig(kind, { argv: ['--config', file], shellEnv: { [key]: secretValue } }),
        );
        expect(e.message).toContain(key);
        expect(e.message).not.toContain(secretValue);
      }
    });
  }

  it('accepts a shared key from the shell or with the same value, refuses a conflict', () => {
    const url = shared.AEN_REGISTRY_URL;
    const f = writeConfig(without(marketEntries, 'AEN_REGISTRY_URL'));
    expect(
      loadConfig('market', { argv: ['--config', f], shellEnv: { AEN_REGISTRY_URL: url } })
        .registryUrl,
    ).toBe(url);
    const both = writeConfig(marketEntries);
    expect(() =>
      loadConfig('market', { argv: ['--config', both], shellEnv: { AEN_REGISTRY_URL: url } }),
    ).not.toThrow();
    const e = refusal(() =>
      loadConfig('market', {
        argv: ['--config', both],
        shellEnv: { AEN_REGISTRY_URL: 'http://localhost:9999' },
      }),
    );
    expect(e.message).toMatch(/AEN_REGISTRY_URL/);
    expect(e.message).not.toContain('9999');
  });
});

describe('owner credential files', () => {
  it('requires mode 0600 for a file holding AEN_OWNER_CREDENTIAL', () => {
    const entries = { ...marketEntries, AEN_OWNER_CREDENTIAL: 'Bearer test-owner' };
    for (const mode of [0o644, 0o640, 0o604, 0o700]) {
      const f = writeConfig(entries, mode);
      expect(
        refusal(() => loadConfig('personal', { argv: ['--config', f], shellEnv: {} })).message,
      ).toMatch(/0600/);
    }
    const ok = loadConfig('personal', {
      argv: ['--config', writeConfig(entries, 0o600)],
      shellEnv: {},
    });
    expect(ok.ownerCredential?.reveal()).toBe('Bearer test-owner');
  });

  it('never exposes the credential through string conversion, JSON or inspection', async () => {
    const f = writeConfig({ ...marketEntries, AEN_OWNER_CREDENTIAL: 'Bearer super-secret-owner' });
    const c = loadConfig('personal', { argv: ['--config', f], shellEnv: {} });
    const { inspect } = await import('node:util');
    expect(JSON.stringify(c)).not.toContain('super-secret-owner');
    expect(String(c.ownerCredential)).not.toContain('super-secret-owner');
    expect(inspect(c, { depth: 5 })).not.toContain('super-secret-owner');
  });

  it('does not require 0600 for files without a credential', () => {
    expect(() =>
      loadConfig('market', { argv: ['--config', writeConfig(marketEntries, 0o644)], shellEnv: {} }),
    ).not.toThrow();
  });
});

describe('profile guard (Feature 001 startup-guard rules)', () => {
  const https = {
    ...without(marketEntries, 'AEN_LOCAL_DEVELOPMENT_ENABLED'),
    AEN_REGISTRY_URL: 'https://registry.example.test',
    AEN_AGENT_ORIGIN: 'https://market.example.test',
  };

  for (const profile of ['production', 'staging']) {
    it(`${profile}: refuses local development and http:// URLs and origins`, () => {
      const local = writeConfig({
        ...https,
        AEN_ENVIRONMENT_PROFILE: profile,
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
      });
      expect(
        refusal(() => loadConfig('market', { argv: ['--config', local], shellEnv: {} })).message,
      ).toMatch(/AEN_LOCAL_DEVELOPMENT_ENABLED/);
      const http = writeConfig({
        ...https,
        AEN_ENVIRONMENT_PROFILE: profile,
        AEN_REGISTRY_URL: 'http://localhost:8080',
      });
      expect(
        refusal(() => loadConfig('market', { argv: ['--config', http], shellEnv: {} })).message,
      ).toMatch(/AEN_REGISTRY_URL/);
      const origin = writeConfig({
        ...https,
        AEN_AGENT_ORIGIN: marketEntries.AEN_AGENT_ORIGIN,
        AEN_ENVIRONMENT_PROFILE: profile,
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'false',
      });
      expect(
        refusal(() => loadConfig('market', { argv: ['--config', origin], shellEnv: {} })).message,
      ).toMatch(/AEN_AGENT_ORIGIN/);
    });
  }

  it('refuses http:// to non-loopback hosts even in local development', () => {
    const f = writeConfig({ ...marketEntries, AEN_REGISTRY_URL: 'http://registry.example.test' });
    expect(
      refusal(() => loadConfig('market', { argv: ['--config', f], shellEnv: {} })).message,
    ).toMatch(/AEN_REGISTRY_URL/);
  });

  it('refuses http:// when local development is not enabled', () => {
    const f = writeConfig({ ...marketEntries, AEN_LOCAL_DEVELOPMENT_ENABLED: 'false' });
    expect(
      refusal(() => loadConfig('market', { argv: ['--config', f], shellEnv: {} })).message,
    ).toMatch(/AEN_/);
  });

  it('refuses URLs with credentials or fragments', () => {
    for (const url of [
      'https://user:pw@registry.example.test',
      '"https://registry.example.test/#x"' /* quoted: an unquoted # starts an env-file comment */,
    ]) {
      const f = writeConfig({ ...https, AEN_REGISTRY_URL: url });
      expect(
        refusal(() => loadConfig('market', { argv: ['--config', f], shellEnv: {} })).message,
      ).toMatch(/AEN_REGISTRY_URL/);
    }
  });
});

describe('config examples (T006)', () => {
  const exampleDir = path.resolve(import.meta.dirname, '../../config');
  const kinds: Record<string, ProcessKind> = {
    'register.env.example': 'register',
    'market.env.example': 'market',
    'personal.env.example': 'personal',
    'catalog.env.example': 'catalog',
  };

  it('exist for every process and parse', () => {
    expect(readdirSync(exampleDir).sort()).toEqual(Object.keys(kinds).sort());
    for (const [file, kind] of Object.entries(kinds)) {
      const parsed = parseEnv(readFileSync(path.join(exampleDir, file), 'utf8'));
      const allowed = new Set<string>([...SHARED_KEYS[kind], ...PROCESS_KEYS[kind]]);
      for (const key of Object.keys(parsed)) expect(allowed.has(key), `${file}: ${key}`).toBe(true);
    }
  });

  it('contain only placeholders for identities and credentials', () => {
    for (const file of Object.keys(kinds)) {
      const parsed = parseEnv(readFileSync(path.join(exampleDir, file), 'utf8'));
      for (const key of ['AEN_AGENT_ID', 'AEN_OWNER_CREDENTIAL']) {
        if (parsed[key] !== undefined) expect(parsed[key]).toMatch(/^<.+>$/);
      }
    }
  });
});

describe('example placeholders (ONB-6)', () => {
  it.each(['AEN_AGENT_NAME', 'AEN_AGENT_DESCRIPTION', 'AEN_AGENT_ID'])(
    'refuses an unedited %s, naming the key and not the value',
    (key) => {
      const f = writeConfig({ ...marketEntries, [key]: '<replace-me>' });
      const e = refusal(() => loadConfig('market', { argv: ['--config', f], shellEnv: {} }));
      expect(e.message).toContain(`${key} still holds the <placeholder>`);
      expect(e.message).not.toContain('replace-me');
    },
  );
});
