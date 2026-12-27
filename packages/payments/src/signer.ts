// SPDX-License-Identifier: Apache-2.0
// The signer port and its local-key implementation (D-075). The key never leaves this module, and no code
// path creates a key file implicitly. SIMULATED runs use an ephemeral key only, so nothing signed there can
// ever move funds on the public testnet.
import { constants, closeSync, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import type { TransferAuthorization } from '@aen/agent-sdk';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { typedData } from './authorization.js';
import { PaymentError } from './network.js';

export interface PaymentSigner {
  readonly address: string;
  sign(authorization: TransferAuthorization): Promise<string>;
}

function signerFor(key: `0x${string}`): PaymentSigner {
  const account = privateKeyToAccount(key);
  return {
    address: account.address,
    sign: (authorization) => account.signTypedData(typedData(authorization)),
  };
}

export const ephemeralSigner = (): PaymentSigner => signerFor(generatePrivateKey());

/** Reads an owner-only regular file holding one key. Errors never include its content. */
export function loadKeySigner(file: string): PaymentSigner {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new PaymentError('KEY_UNREADABLE', `cannot open the wallet key file ${file}`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())
      throw new PaymentError('KEY_UNSAFE', `${file} must be your own file with mode 600`);
    const text = readFileSync(fd, 'utf8').trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(text))
      throw new PaymentError('KEY_UNREADABLE', `${file} does not hold a key`);
    return signerFor(text as `0x${string}`);
  } finally {
    closeSync(fd);
  }
}

/** Creates a wallet: only ever on an owner's explicit command. Never overwrites. Returns the address. */
export function createKeyFile(file: string): string {
  const key = generatePrivateKey();
  writeFileSync(file, `${key}\n`, { flag: 'wx', mode: 0o600 });
  return privateKeyToAccount(key).address;
}
