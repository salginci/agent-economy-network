// SPDX-License-Identifier: Apache-2.0
// The registration record of one agent: identifiers and the DNS record to publish. All of it is public
// (the record value is published in DNS), and it is kept apart from the private key (D-067).
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createFileExclusively } from './atomicFile.js';
import { ConfigError } from './errors.js';
import { requireOwnerOrRoot } from './fileOwner.js';
import type { Registration } from './identity.js';
import { isAgentId } from './registryClient.js';

const text = (v: unknown): v is string => typeof v === 'string' && /^[\x20-\x7e]{1,300}$/.test(v); // printable ASCII: it is shown to the user

/** Only the four known fields, each checked: nothing else is ever stored or returned. */
function registrationOf(value: unknown): Registration | undefined {
  const r = (value ?? {}) as Record<string, unknown>;
  const { agentId, keyId, recordName, recordValue } = r;
  return isAgentId(agentId) && isAgentId(keyId) && text(recordName) && text(recordValue)
    ? { agentId, keyId, recordName, recordValue }
    : undefined;
}

/** Undefined only when there is no file. A damaged one is an error, never "not registered". */
export function readRegistrationFile(file: string): Registration | undefined {
  let content: string;
  try {
    const stats = lstatSync(file);
    if (!stats.isFile()) throw new ConfigError(`${file} is not a regular file`);
    requireOwnerOrRoot(file, stats.uid);
    content = readFileSync(file, 'utf8');
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ConfigError(`Cannot read ${file}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    parsed = undefined;
  }
  const registration = registrationOf(parsed);
  if (registration === undefined)
    throw new ConfigError(`${file} is damaged; restore it, or delete it and register a new agent`);
  return registration;
}

/** Never overwrites. */
export function writeRegistrationFile(file: string, value: Registration): void {
  const registration = registrationOf(value);
  if (registration === undefined) throw new ConfigError('The Registry’s answer is not usable');
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (!createFileExclusively(file, JSON.stringify(registration), '.tmp'))
    throw new ConfigError(`${file} already exists`);
}
