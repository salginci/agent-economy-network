// Owner command: register an agent with its signing key (D-060-A, D-064).
//   npm run register -- --config <register file>
// Creates the private key file if it does not exist, asks the Registry for a challenge, checks that
// the challenge names this origin, Registry and key, signs the proof and registers. Prints the Agent ID,
// key ID and the DNS TXT record to publish. Never prints the key, the credential or the proof.
import { publicJwkOf, signRegistrationProof, thumbprintOf } from '@aen/registry/crypto/agentKeys';
import { existsSync } from 'node:fs';
import { newId } from '../shared/ids.js';
import { loadConfig } from '../shared/config.js';
import { createEgress, jsonBody } from '../shared/egress.js';
import { ownerAuthorization } from '../shared/registryClient.js';
import { createKeyFile, loadKeyFile } from '../shared/signatures/keyFile.js';
import { CommandFailure } from '../shared/process.js';
import { runCli, type CliIo } from './io.js';

interface Challenge {
  readonly challengeId: string;
  readonly challenge: string;
  readonly expiresAt: string;
  readonly registry: string;
  readonly ownerIssuer: string;
  readonly ownerSubject: string;
  readonly origin: string;
  readonly thumbprint: string;
}

export interface Registration {
  readonly agentId: string;
  readonly keyId: string;
  readonly recordName: string;
  readonly recordValue: string;
}

export async function registerWithKey(argv: readonly string[], io: CliIo): Promise<Registration> {
  const config = loadConfig('register', {
    argv,
    ...(io.shellEnv !== undefined ? { shellEnv: io.shellEnv } : {}),
  });
  const egress = createEgress({
    profile: config.profile,
    localDevelopmentEnabled: config.localDevelopmentEnabled,
  });
  const privateKey = existsSync(config.signingKeyPath)
    ? loadKeyFile(config.signingKeyPath)
    : createKeyFile(config.signingKeyPath);
  const publicKey = publicJwkOf(privateKey);

  const post = async (path: string, body: unknown, extra: Record<string, string> = {}) => {
    const response = await egress.request({
      method: 'POST',
      url: `${config.registryUrl}${path}`,
      headers: { authorization: ownerAuthorization(config.ownerCredential), ...extra },
      body: JSON.stringify(body),
    });
    const parsed = jsonBody(response);
    if (response.statusCode !== 201) {
      const code = (parsed as { code?: unknown } | undefined)?.code;
      // The challenge route exists only when the Registry knows its own public URL (D-064).
      if (response.statusCode === 404 && path === '/v1/agents/registration-challenges')
        throw new CommandFailure(
          'Registration refused: the Registry does not accept signing keys. Set AEN_REGISTRY_PUBLIC_URL ' +
            'on the Registry API to the same origin as AEN_REGISTRY_URL and restart it',
        );
      if (response.statusCode === 401)
        throw new CommandFailure(
          'Registration refused: HTTP 401. The Registry did not accept AEN_OWNER_CREDENTIAL',
        );
      throw new CommandFailure(
        `Registration refused: HTTP ${response.statusCode}${typeof code === 'string' ? ` ${code}` : ''}`,
      );
    }
    return parsed as Record<string, unknown>;
  };

  const challenge = (await post('/v1/agents/registration-challenges', {
    origin: config.agentOrigin,
    publicKey,
  })) as unknown as Challenge;
  // Sign only a proof for this origin, this Registry and this key.
  const thumbprint = thumbprintOf(publicKey);
  if (challenge.registry !== new URL(config.registryUrl).origin)
    throw new CommandFailure(
      'Registration refused: AEN_REGISTRY_URL is not the origin the Registry names itself ' +
        "(its AEN_REGISTRY_PUBLIC_URL). Use the same scheme, host and port; 'localhost' and '127.0.0.1' differ",
    );
  if (challenge.origin !== config.agentOrigin || challenge.thumbprint !== thumbprint)
    throw new CommandFailure('Registration refused: the challenge does not match this request');

  const proof = signRegistrationProof(privateKey, {
    registryOrigin: challenge.registry,
    ownerIssuer: challenge.ownerIssuer,
    ownerSubject: challenge.ownerSubject,
    canonicalOrigin: challenge.origin,
    challengeId: challenge.challengeId,
    challenge: challenge.challenge,
    thumbprint,
    expires: Math.floor(Date.parse(challenge.expiresAt) / 1000),
  });
  const created = (await post(
    '/v1/agents',
    {
      origin: config.agentOrigin,
      publicKey,
      registrationChallengeId: challenge.challengeId,
      challenge: challenge.challenge,
      proof,
    },
    { 'idempotency-key': newId() },
  )) as {
    agent: { agentId: string };
    signingKey: { keyId: string };
    challenge: { recordName: string; recordValue: string };
  };
  return {
    agentId: created.agent.agentId,
    keyId: created.signingKey.keyId,
    recordName: created.challenge.recordName,
    recordValue: created.challenge.recordValue,
  };
}

export const runRegisterCommand = (argv: readonly string[], io: CliIo): Promise<number> =>
  runCli('register', io, async () => {
    const r = await registerWithKey(argv, io);
    io.stdout(`AEN_AGENT_ID=${r.agentId}`);
    io.stdout(`AEN_AGENT_SIGNING_KEY_ID=${r.keyId}`);
    io.stdout(`Publish this DNS TXT record, then request verification:`);
    io.stdout(`${r.recordName} TXT "${r.recordValue}"`);
  });
