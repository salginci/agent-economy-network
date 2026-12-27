// SPDX-License-Identifier: Apache-2.0
// Where an agent's signing key lives (D-067). The application chooses the store; the SDK only asks it to
// sign. A provider whose keys never leave it (a KMS or an HSM) implements the same two interfaces.
import { publicJwkOf, signP256, type PublicJwk } from '@aen/protocol/agentKeys';
import type { KeyObject } from 'node:crypto';
import { lstatSync, type Stats } from 'node:fs';
import path from 'node:path';
import { ConfigError } from './errors.js';
import { createKeyFile, loadKeyFile } from './keys.js';

export interface AgentSigner {
  readonly publicKey: PublicJwk;
  /** ECDSA P-256 with SHA-256 over `data`, as the 64 bytes r||s (not DER). */
  sign(data: string): Promise<Uint8Array>;
}

export interface KeyStore {
  /** The agent's signer, or undefined when the store holds no key. Never creates one. */
  load(): Promise<AgentSigner | undefined>;
  /** Creates the key if there is none. Never replaces one: there is no rotation. */
  createIfAbsent(): Promise<AgentSigner>;
}

/** A signer for a key already in memory. */
export const signerFromKey = (privateKey: KeyObject): AgentSigner => ({
  publicKey: publicJwkOf(privateKey),
  sign: async (data) => signP256(privateKey, data),
});

function entry(file: string): Stats | undefined {
  try {
    return lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ConfigError(`Cannot read ${file}`);
  }
}

function requireOwn(file: string, stats: Stats, forbidden: number, advice: string): void {
  const user = process.getuid?.();
  if (user !== undefined && stats.uid !== user)
    throw new ConfigError(`${file} belongs to another user`);
  if ((stats.mode & forbidden) !== 0) throw new ConfigError(`${file} ${advice}`);
}

/**
 * One key in `<directory>/signing-key.pem`: PKCS#8 PEM, **not encrypted**, mode 0600, in a directory
 * created with mode 0700. The file name is fixed, so nothing outside the directory is read or written;
 * symbolic links, other users' files and a directory others can write to are refused.
 */
export function fileKeyStore(directory: string): KeyStore {
  const file = path.join(directory, 'signing-key.pem');

  const load = async (): Promise<AgentSigner | undefined> => {
    const folder = entry(directory);
    if (folder === undefined) return undefined;
    if (!folder.isDirectory()) throw new ConfigError(`${directory} is not a directory`);
    requireOwn(directory, folder, 0o022, 'must not be writable by others (chmod 700)');
    const found = entry(file);
    if (found === undefined) return undefined;
    if (!found.isFile()) throw new ConfigError(`${file} is not a regular file`);
    requireOwn(file, found, 0o077, 'must not be group or world readable (chmod 600)');
    return signerFromKey(loadKeyFile(file));
  };

  return {
    load,
    async createIfAbsent() {
      const existing = await load();
      if (existing !== undefined) return existing;
      createKeyFile(file);
      return (await load()) as AgentSigner;
    },
  };
}
