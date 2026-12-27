// SPDX-License-Identifier: Apache-2.0
// ONB-1 and SEC-1: creating the signing key on a clean clone, and keeping it out of Git.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKeyFile, loadKeyFile } from '../../src/shared/signatures/keyFile.js';

const pem = (file: string) => readFileSync(file, 'utf8');
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aen-key-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('createKeyFile', () => {
  it('creates missing directories, owner-only, around an owner-only key', () => {
    const file = path.join(dir, 'data', 'nested', 'buyer-signing-key.pem');
    createKeyFile(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(() => loadKeyFile(file)).not.toThrow();
  });

  it('never overwrites a key that appeared meanwhile, and returns that one', () => {
    const file = path.join(dir, 'key.pem');
    const first = createKeyFile(file);
    const before = pem(file);
    expect(createKeyFile(file).equals(first)).toBe(true);
    expect(pem(file)).toBe(before);
  });

  it('says what failed and what to do, without key material', () => {
    writeFileSync(path.join(dir, 'blocked'), '');
    const create = () => createKeyFile(path.join(dir, 'blocked', 'key.pem'));
    expect(create).toThrow(/AEN_AGENT_SIGNING_KEY_PATH \((ENOTDIR|EEXIST)\)/);
    expect(create).not.toThrow(/PRIVATE KEY/);
  });
});

const root = fileURLToPath(new URL('../../../..', import.meta.url));
const inGit = existsSync(path.join(root, '.git'));
const ignored = (file: string) =>
  spawnSync('git', ['-C', root, 'check-ignore', '--no-index', '-q', file]).status === 0;

describe.skipIf(!inGit)('private keys and Git', () => {
  const template = parseEnv(
    readFileSync(path.join(root, 'services/agents/config/register.env.example'), 'utf8'),
  ) as Record<string, string>;
  const templateKey = path.relative(
    root,
    path.resolve(root, 'services/agents/config', template['AEN_AGENT_SIGNING_KEY_PATH'] ?? ''),
  );

  it.each([
    templateKey,
    '.aen-local/keys/buyer-signing-key.pem',
    '.aen-local/registry.env',
    'services/agents/data/anything',
    'my-agent.pem',
    'services/agents/my.key',
    'deeply/nested/agent.p8',
  ])('ignores %s', (file) => {
    expect(ignored(file)).toBe(true);
  });

  it.each([
    'agent.pub.pem',
    'services/registry/.env.example',
    'services/registry/src/egress/data/iana-ipv4-special-registry.csv',
    'services/agents/test/fixtures/d055-vectors.json',
  ])('does not ignore %s', (file) => {
    expect(ignored(file)).toBe(false);
  });
});
