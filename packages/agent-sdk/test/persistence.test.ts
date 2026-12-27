// SPDX-License-Identifier: Apache-2.0
// Everything the SDK writes (D-067, KEY-01 to KEY-08): permissions, no overwrite, containment,
// concurrent creation, damaged files and what errors say.
import { thumbprintOf, verifyP256 } from '@aen/protocol/agentKeys';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileKeyStore, type AgentSigner } from '../src/keyStore.js';
import { createKeyFile } from '../src/keys.js';
import { openNonceStore } from '../src/receiver/nonces.js';
import { readRegistrationFile, writeRegistrationFile } from '../src/registrationFile.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aen-store-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const mode = (file: string) => statSync(file).mode & 0o777;
const failure = async (work: () => unknown): Promise<string> => {
  try {
    await work();
  } catch (error) {
    return `${(error as Error).message} ${inspect(error)}`;
  }
  return '';
};

describe('file key store', () => {
  it('holds nothing until asked to create, and never creates on load', async () => {
    const keys = path.join(dir, 'keys');
    expect(await fileKeyStore(keys).load()).toBeUndefined();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('creates an owner-only key in an owner-only directory, and signs', async () => {
    const keys = path.join(dir, 'keys');
    const signer = await fileKeyStore(keys).createIfAbsent();
    expect(mode(keys)).toBe(0o700);
    expect(mode(path.join(keys, 'signing-key.pem'))).toBe(0o600);
    expect(readdirSync(keys)).toEqual(['signing-key.pem']); // no temporary file left
    const signature = Buffer.from(await signer.sign('message'));
    expect(verifyP256(signer.publicKey, 'message', signature)).toBe(true);
    expect(JSON.stringify(signer)).not.toContain('"d"');
    expect(inspect(signer)).not.toContain('PRIVATE');
  });

  it('never replaces a key', async () => {
    const store = fileKeyStore(path.join(dir, 'keys'));
    const first = await store.createIfAbsent();
    expect((await store.createIfAbsent()).publicKey).toEqual(first.publicKey);
  });

  it('stores the key unencrypted: the documented limitation', async () => {
    await fileKeyStore(path.join(dir, 'keys')).createIfAbsent();
    const pem = readFileSync(path.join(dir, 'keys/signing-key.pem'), 'utf8');
    expect(pem.startsWith('-----BEGIN PRIVATE KEY-----')).toBe(true);
  });

  it('ends with one complete key when processes create it at once', async () => {
    const file = path.join(dir, 'keys/signing-key.pem');
    const module = path.resolve(import.meta.dirname, '../src/keys.ts');
    const script = `import { createKeyFile } from ${JSON.stringify(module)};
      import { publicJwkOf, thumbprintOf } from '@aen/protocol/agentKeys';
      process.stdout.write(thumbprintOf(publicJwkOf(createKeyFile(${JSON.stringify(file)}))));`;
    const tsx = createRequire(import.meta.url).resolve('tsx');
    const run = () =>
      new Promise<string>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ['--import', tsx, '--input-type=module-typescript', '-e', script],
          { cwd: path.resolve(import.meta.dirname, '..') },
        );
        let out = '';
        let err = '';
        child.stdout.on('data', (c) => (out += c));
        child.stderr.on('data', (c) => (err += c));
        child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err))));
      });
    const seen = await Promise.all(Array.from({ length: 6 }, run));
    expect(new Set(seen).size).toBe(1);
    const stored = await fileKeyStore(path.dirname(file)).load();
    expect(stored).toBeDefined();
    expect(thumbprintOf((stored as AgentSigner).publicKey)).toBe(seen[0]);
    expect(readdirSync(path.dirname(file))).toEqual(['signing-key.pem']);
  });

  it.each([
    [
      'a symbolic link for the key',
      (keys: string) => {
        createKeyFile(path.join(dir, 'elsewhere.pem'));
        mkdirSync(keys, { mode: 0o700 });
        symlinkSync(path.join(dir, 'elsewhere.pem'), path.join(keys, 'signing-key.pem'));
      },
      'not a regular file',
    ],
    [
      'a symbolic link for the directory',
      (keys: string) => {
        mkdirSync(path.join(dir, 'other'), { mode: 0o700 });
        symlinkSync(path.join(dir, 'other'), keys);
      },
      'not a directory',
    ],
    [
      'a directory others can write to',
      (keys: string) => {
        mkdirSync(keys);
        chmodSync(keys, 0o777);
      },
      'writable by others',
    ],
    [
      'a group-readable key',
      (keys: string) => {
        createKeyFile(path.join(keys, 'signing-key.pem'));
        chmodSync(path.join(keys, 'signing-key.pem'), 0o640);
      },
      'chmod 600',
    ],
    [
      'a damaged key file',
      (keys: string) => {
        mkdirSync(keys, { mode: 0o700 });
        writeFileSync(path.join(keys, 'signing-key.pem'), 'secret-looking-content', {
          mode: 0o600,
        });
      },
      'not a private key',
    ],
  ])('refuses %s, without echoing content', async (_name, arrange, message) => {
    const keys = path.join(dir, 'keys');
    arrange(keys);
    const said = await failure(() => fileKeyStore(keys).createIfAbsent());
    expect(said).toContain(message);
    expect(said).not.toContain('secret-looking-content');
    expect(said).not.toContain('PRIVATE KEY');
  });
});

const registration = {
  agentId: '01900000-0000-7000-8000-00000000000a',
  keyId: '01900000-0000-7000-8000-00000000000c',
  recordName: '_aen-verification.example.test',
  recordValue: 'aen-verification=abc',
};

describe('registration file', () => {
  it('holds only the four public fields, owner-only, and is never overwritten', () => {
    const file = path.join(dir, 'data/registration.json');
    writeRegistrationFile(file, { ...registration, ownerCredential: 'do-not-store' } as never);
    expect(mode(file)).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(registration);
    expect(() => writeRegistrationFile(file, registration)).toThrow('already exists');
  });

  it('is absent only when there is no file; a damaged one is an error', () => {
    const file = path.join(dir, 'registration.json');
    expect(readRegistrationFile(file)).toBeUndefined();
    for (const bad of ['', '{', '{}', JSON.stringify({ ...registration, agentId: '../x' })]) {
      writeFileSync(file, bad);
      expect(() => readRegistrationFile(file)).toThrow('damaged');
    }
  });
});

describe('replay store file', () => {
  it('is created owner-only, keeps its rows when reopened, and refuses open permissions', () => {
    const file = path.join(dir, 'data/nonces.sqlite');
    const nonce = { caller: 'c', keyId: 'k', nonce: 'n', expires: 2_000_000_000 };
    const first = openNonceStore(file);
    expect(first.consume(nonce, 0)).toBe(true);
    first.close();
    expect(mode(file)).toBe(0o600);
    const second = openNonceStore(file);
    expect(second.consume(nonce, 0)).toBe(false);
    second.close();
    chmodSync(file, 0o644);
    expect(() => openNonceStore(file)).toThrow('owner-only');
  });
});
