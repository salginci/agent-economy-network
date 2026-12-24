// The agent's private signing key: a PKCS#8 PEM file readable only by its user (D-055 specification §12).
// The key is loaded into memory and never written anywhere else, logged or sent.
import { createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { ConfigError } from '../config.js';

/** Creates a new P-256 key file with mode 0600; refuses to overwrite an existing file. */
export function createKeyFile(file: string): KeyObject {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    flag: 'wx',
    mode: 0o600,
  });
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
