// SPDX-License-Identifier: Apache-2.0
// Owner command: register an agent with its signing key (D-060-A, D-064).
//   npm run register -- --config <register file>
// Creates the private key file if it does not exist, asks the Registry for a challenge, checks that
// the challenge names this origin, Registry and key, signs the proof and registers. Prints the Agent ID,
// key ID and the DNS TXT record to publish. Never prints the key, the credential or the proof.
import {
  RegistrationError,
  loadOrCreateKey,
  register,
  type Registration,
  type RegistrationFailure,
} from '@aen/agent-sdk/identity';
import { signerFromKey } from '@aen/agent-sdk/keyStore';
import { loadConfig } from '../shared/config.js';
import { createEgress } from '../shared/egress.js';
import { CommandFailure } from '../shared/process.js';
import { runCli, type CliIo } from './io.js';

export type { Registration };

const REFUSALS: Readonly<Record<RegistrationFailure, (e: RegistrationError) => string>> = {
  KEYS_NOT_ACCEPTED: () =>
    'Registration refused: the Registry does not accept signing keys. Set AEN_REGISTRY_PUBLIC_URL ' +
    'on the Registry API to the same origin as AEN_REGISTRY_URL and restart it',
  OWNER_REJECTED: () =>
    'Registration refused: HTTP 401. The Registry did not accept AEN_OWNER_CREDENTIAL',
  REGISTRY_ORIGIN_MISMATCH: () =>
    'Registration refused: AEN_REGISTRY_URL is not the origin the Registry names itself ' +
    "(its AEN_REGISTRY_PUBLIC_URL). Use the same scheme, host and port; 'localhost' and '127.0.0.1' differ",
  CHALLENGE_MISMATCH: () => 'Registration refused: the challenge does not match this request',
  REFUSED: (e) =>
    `Registration refused: HTTP ${e.httpStatus}${e.code === undefined ? '' : ` ${e.code}`}`,
};

export async function registerWithKey(argv: readonly string[], io: CliIo): Promise<Registration> {
  const config = loadConfig('register', {
    argv,
    ...(io.shellEnv !== undefined ? { shellEnv: io.shellEnv } : {}),
  });
  const egress = createEgress({
    profile: config.profile,
    localDevelopmentEnabled: config.localDevelopmentEnabled,
  });
  const privateKey = loadOrCreateKey(config.signingKeyPath);
  try {
    return await register(
      {
        registryUrl: config.registryUrl,
        egress,
        ownerCredential: config.ownerCredential,
      },
      { origin: config.agentOrigin, signer: signerFromKey(privateKey) },
    );
  } catch (error) {
    if (error instanceof RegistrationError)
      throw new CommandFailure(REFUSALS[error.failure](error));
    throw error;
  }
}

export const runRegisterCommand = (argv: readonly string[], io: CliIo): Promise<number> =>
  runCli('register', io, async () => {
    const r = await registerWithKey(argv, io);
    io.stdout(`AEN_AGENT_ID=${r.agentId}`);
    io.stdout(`AEN_AGENT_SIGNING_KEY_ID=${r.keyId}`);
    io.stdout(`Publish this DNS TXT record, then request verification:`);
    io.stdout(`${r.recordName} TXT "${r.recordValue}"`);
  });
