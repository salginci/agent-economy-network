// The agent's private signing key: a PKCS#8 PEM file readable only by its user (D-055 specification §12).
// The key is loaded into memory and never written anywhere else, logged or sent.
import { createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ConfigError } from '../config.js';

const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'UNKNOWN';

/**
 * Creates a new P-256 key file with mode 0600; never overwrites an existing file. Missing parent
 * directories are created with mode 0700; existing ones are left as they are.
 */
export function createKeyFile(file: string): KeyObject {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    // Another process created the key between the caller's check and this write: use that key.
    if (errorCode(error) === 'EEXIST' && statSync(file, { throwIfNoEntry: false })?.isFile())
      return loadKeyFile(file);
    throw new ConfigError(
      `Cannot create the signing key file named by AEN_AGENT_SIGNING_KEY_PATH (${errorCode(error)}). ` +
        'Check that its directory can be created and written, and that no path part is a file.',
    );
  }
  return privateKey;
}

export function loadKeyFile(file: string): KeyObject {
  let pem: string;
  let mode: number;
  try {
    mode = statSync(file).mode;
    pem = readFileSync(file, 'utf8');
  } catch {
    throw new ConfigError('The AEN_AGENT_SIGNING_KEY_PATH file cannot be read');
  }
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
