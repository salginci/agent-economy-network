// SPDX-License-Identifier: Apache-2.0
// A file holding a secret, or deciding who this agent is, must be the current user's. Root is allowed
// because mounted secrets are often root-owned.
import { ConfigError } from './errors.js';

export function requireOwnerOrRoot(file: string, uid: number): void {
  const user = process.getuid?.();
  if (user !== undefined && uid !== user && uid !== 0)
    throw new ConfigError(`${file} belongs to another user`);
}
