// SPDX-License-Identifier: Apache-2.0
// The agent's private signing key: a PKCS#8 PEM file readable only by its user (D-055 specification §12).
// The key is loaded into memory and never written anywhere else, logged or sent.
import { createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createFileExclusively } from './atomicFile.js';
import { ConfigError } from './errors.js';
import { requireOwnerOrRoot } from './fileOwner.js';

const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'UNKNOWN';

/**
 * Creates a new P-256 key file with mode 0600, complete or not at all; never overwrites an existing one.
 * Missing parent directories are created with mode 0700; existing ones are left as they are.
 */
export function createKeyFile(file: string): KeyObject {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  let created: boolean;
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    created = createFileExclusively(file, pem, '.tmp.pem');
  } catch (error) {
    throw new ConfigError(
      `Cannot create the signing key file named by AEN_AGENT_SIGNING_KEY_PATH (${errorCode(error)}). ` +
        'Check that its directory can be created and written, and that no path part is a file.',
    );
  }
  // Another process created the key first: use that one.
  return created ? privateKey : loadKeyFile(file);
}

export function loadKeyFile(file: string): KeyObject {
  let pem: string;
  let mode: number;
  let owner: number;
  try {
    ({ mode, uid: owner } = statSync(file));
    pem = readFileSync(file, 'utf8');
  } catch {
    throw new ConfigError('The AEN_AGENT_SIGNING_KEY_PATH file cannot be read');
  }
  requireOwnerOrRoot(file, owner);
  if ((mode & 0o077) !== 0)
    throw new ConfigError('The signing key file must not be group or world readable (chmod 600)');
  let key: KeyObject;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new ConfigError('The signing key file is not a private key in PEM format');
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw new ConfigError('The signing key must be a P-256 key');
  return key;
}
