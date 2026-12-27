// SPDX-License-Identifier: Apache-2.0
// An agent's identity and lifecycle: key, registration, verification, status and deactivation
// (D-060, D-064; Feature 006 SDK-02, LC-01, LC-02). Uses only existing Registry routes. The owner
// credential is forwarded to the Registry and never logged or stored.
import { registrationProofPayload, thumbprintOf } from '@aen/protocol/agentKeys';
import { randomUUID, type KeyObject } from 'node:crypto';
import { existsSync } from 'node:fs';
import { checkLiveCard, type CardCheckFailure } from './card.js';
import { jsonBody, type Egress } from './egress.js';
import { selectEndpoint, type NetworkProfile } from './endpoint.js';
import type { Secret } from './errors.js';
import type { AgentSigner } from './keyStore.js';
import { createKeyFile, loadKeyFile } from './keys.js';
import { COMMERCE_NEGOTIATION_SKILL_ID, NEGOTIATION_SKILL_ID } from './negotiation/contract.js';
import { RegistryClient, ownerAuthorization } from './registryClient.js';

/**
 * The key file of an agent that manages its own path (the AEN agents, D-055 §12), created on first use;
 * never overwritten. New applications choose a `KeyStore` instead.
 */
export function loadOrCreateKey(file: string): KeyObject {
  return existsSync(file) ? loadKeyFile(file) : createKeyFile(file);
}

export type RegistrationFailure =
  | 'KEYS_NOT_ACCEPTED'
  | 'OWNER_REJECTED'
  | 'REGISTRY_ORIGIN_MISMATCH'
  | 'CHALLENGE_MISMATCH'
  | 'REFUSED';

export class RegistrationError extends Error {
  public constructor(
    public readonly failure: RegistrationFailure,
    public readonly httpStatus?: number,
    public readonly code?: string,
  ) {
    super(
      `Registration refused: ${failure}${httpStatus === undefined ? '' : ` (HTTP ${httpStatus}${code === undefined ? '' : ` ${code}`})`}`,
    );
    this.name = 'RegistrationError';
  }
}

export interface RegistryAccess {
  readonly registryUrl: string;
  readonly egress: Egress;
  readonly ownerCredential: Secret;
}

export interface Registration {
  readonly agentId: string;
  readonly keyId: string;
  /** The DNS TXT record that proves control of the origin. */
  readonly recordName: string;
  readonly recordValue: string;
}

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

/** Challenge-first registration with proof of possession (D-060-A). */
export async function register(
  access: RegistryAccess,
  input: { readonly origin: string; readonly signer: AgentSigner },
): Promise<Registration> {
  const { publicKey } = input.signer;
  const post = async (path: string, body: unknown, extra: Record<string, string> = {}) => {
    const response = await access.egress.request({
      method: 'POST',
      url: `${access.registryUrl}${path}`,
      headers: { authorization: ownerAuthorization(access.ownerCredential), ...extra },
      body: JSON.stringify(body),
    });
    const parsed = jsonBody(response);
    if (response.statusCode !== 201) {
      const code = (parsed as { code?: unknown } | undefined)?.code;
      const failure: RegistrationFailure =
        // The challenge route exists only when the Registry knows its own public URL (D-064).
        response.statusCode === 404 && path === '/v1/agents/registration-challenges'
          ? 'KEYS_NOT_ACCEPTED'
          : response.statusCode === 401
            ? 'OWNER_REJECTED'
            : 'REFUSED';
      throw new RegistrationError(
        failure,
        response.statusCode,
        typeof code === 'string' ? code : undefined,
      );
    }
    return parsed as Record<string, unknown>;
  };

  const challenge = (await post('/v1/agents/registration-challenges', {
    origin: input.origin,
    publicKey,
  })) as unknown as Challenge;
  // Sign only a proof for this origin, this Registry and this key.
  const thumbprint = thumbprintOf(publicKey);
  if (challenge.registry !== new URL(access.registryUrl).origin)
    throw new RegistrationError('REGISTRY_ORIGIN_MISMATCH');
  if (challenge.origin !== input.origin || challenge.thumbprint !== thumbprint)
    throw new RegistrationError('CHALLENGE_MISMATCH');

  const payload = registrationProofPayload({
    registryOrigin: challenge.registry,
    ownerIssuer: challenge.ownerIssuer,
    ownerSubject: challenge.ownerSubject,
    canonicalOrigin: challenge.origin,
    challengeId: challenge.challengeId,
    challenge: challenge.challenge,
    thumbprint,
    expires: Math.floor(Date.parse(challenge.expiresAt) / 1000),
  });
  const proof = Buffer.from(await input.signer.sign(payload)).toString('base64url');
  const created = (await post(
    '/v1/agents',
    {
      origin: input.origin,
      publicKey,
      registrationChallengeId: challenge.challengeId,
      challenge: challenge.challenge,
      proof,
    },
    { 'idempotency-key': randomUUID() },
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

export type VerificationResult = 'ACTIVE' | 'FAILED' | 'PENDING';

/** Asks the Registry to verify the origin and card, and waits for the answer. */
export async function requestVerification(
  access: RegistryAccess,
  agentId: string,
  options: { attempts?: number; intervalMs?: number } = {},
): Promise<{ result: VerificationResult; code?: string }> {
  const headers = { authorization: ownerAuthorization(access.ownerCredential) };
  const url = `${access.registryUrl}/v1/agents/${agentId}/verification-attempts`;
  const requested = await access.egress.request({ method: 'POST', url, headers });
  const body = (jsonBody(requested) ?? {}) as { attemptId?: string; code?: string };
  if (body.code === 'AGENT_NOT_PENDING') return { result: 'ACTIVE' };
  if (body.attemptId === undefined)
    return { result: 'FAILED', code: body.code ?? `HTTP_${requested.statusCode}` };
  for (let i = 0; i < (options.attempts ?? 30); i++) {
    await new Promise((r) => setTimeout(r, options.intervalMs ?? 1000));
    const response = await access.egress.request({
      method: 'GET',
      url: `${url}/${body.attemptId}`,
      headers,
    });
    const attempt = (jsonBody(response) ?? {}) as { status?: string; resultCode?: string | null };
    if (attempt.status === 'SUCCEEDED') return { result: 'ACTIVE' };
    if (attempt.status === 'FAILED')
      return { result: 'FAILED', code: attempt.resultCode ?? 'UNKNOWN' };
  }
  return { result: 'PENDING' };
}

export interface AgentStatus {
  readonly agentId: string;
  /** From the owner view; UNKNOWN without a credential or when the caller does not own the agent. */
  readonly registration: 'PENDING_VERIFICATION' | 'ACTIVE' | 'DEACTIVATED' | 'UNKNOWN';
  /** Listed publicly, which only ACTIVE agents are. */
  readonly discoverable: boolean;
  /** ACTIVE: the Registry serves a signing key, so requests signed with it verify. */
  readonly signingKey: 'ACTIVE' | 'NONE';
  readonly keyId?: string;
  /** SELLER_READY and REACHABLE are fetched now; a buyer-only agent needs no card checks. */
  readonly card: 'SELLER_READY' | 'REACHABLE' | 'NOT_CHECKED' | CardCheckFailure;
  /** ACTIVE with an ACTIVE key, so it can send signed requests. */
  readonly canSend: boolean;
  /** Also a seller with a passing live card, so others can call it. */
  readonly canReceive: boolean;
}

export async function agentStatus(
  deps: NetworkProfile & {
    readonly registryUrl: string;
    readonly egress: Egress;
    readonly ownerCredential?: Secret;
  },
  agentId: string,
): Promise<AgentStatus> {
  const registry = new RegistryClient({ baseUrl: deps.registryUrl, egress: deps.egress });
  const owned =
    deps.ownerCredential === undefined
      ? undefined
      : await registry.getOwnedAgent(agentId, deps.ownerCredential);
  if (owned !== undefined && !owned.ok && owned.code !== 'NOT_FOUND')
    throw new Error(`Status unavailable: ${owned.code}`);
  const profile = await registry.getActiveProfile(agentId);
  if (!profile.ok && profile.code !== 'NOT_FOUND')
    throw new Error(`Status unavailable: ${profile.code}`);
  const key = await registry.getSigningKey(agentId);
  if (!key.ok && key.code !== 'NOT_FOUND') throw new Error(`Status unavailable: ${key.code}`);

  let card: AgentStatus['card'] = 'NOT_CHECKED';
  let receives = false;
  if (profile.ok) {
    const endpoint = selectEndpoint(profile.value, deps);
    const seller = profile.value.card.skills.some(
      (s) => s.id === NEGOTIATION_SKILL_ID || s.id === COMMERCE_NEGOTIATION_SKILL_ID,
    );
    if (endpoint === null) card = 'COUNTERPART_CARD_ENDPOINT_MISMATCH';
    else {
      const failure = await checkLiveCard(deps.egress, new URL(endpoint).origin, endpoint, false);
      // A buyer-only card fails the seller extension checks by design: it was still fetched and valid.
      if (failure === null) card = seller ? 'SELLER_READY' : 'REACHABLE';
      else if (!seller && failure.endsWith('_NOT_ADVERTISED')) card = 'REACHABLE';
      else card = failure;
      receives = card === 'SELLER_READY';
    }
  }
  const active = profile.ok && key.ok;
  return {
    agentId,
    registration: owned?.ok ? owned.value.status : profile.ok ? 'ACTIVE' : 'UNKNOWN',
    discoverable: profile.ok,
    signingKey: key.ok ? 'ACTIVE' : 'NONE',
    ...(key.ok ? { keyId: key.value.keyId } : {}),
    card,
    canSend: active,
    canReceive: active && receives,
  };
}

/** Permanent (D-010). The Registry revokes the ACTIVE signing key in the same transaction (D-064). */
export async function deactivate(access: RegistryAccess, agentId: string): Promise<void> {
  const response = await access.egress.request({
    method: 'DELETE',
    url: `${access.registryUrl}/v1/agents/${encodeURIComponent(agentId)}`,
    headers: { authorization: ownerAuthorization(access.ownerCredential) },
  });
  if (response.statusCode !== 200)
    throw new Error(`Deactivation refused: HTTP ${response.statusCode}`);
}
