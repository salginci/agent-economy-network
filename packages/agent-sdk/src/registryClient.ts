// SPDX-License-Identifier: Apache-2.0
// AEN Registry client (Feature 002 T026; FR-001, FR-002, FR-005, FR-028). The Registry is used for
// discovery and identity only and is never in the A2A message path. Uses only the existing Feature
// 001 API, unchanged:
//   GET /v1/agents?skillId=…            discovery (public profiles of ACTIVE agents)
//   GET /v1/agents/{agentId}            public profile: 200 = ACTIVE, 404 = not ACTIVE / unknown
//   GET /v1/owners/me/agents/{agentId}  owner view (the caller's credential decides)
// The base URL comes only from configuration. Every call goes through the pinned egress. Results are
// bounded codes; the owner credential is forwarded unchanged and never logged or stored.
import { parsePublicJwk, type PublicJwk } from '@aen/protocol/agentKeys';
import type { Secret } from './errors.js';
import { jsonBody, type Egress } from './egress.js';

export type RegistryFailure =
  | 'NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'REGISTRY_RATE_LIMITED'
  | 'REGISTRY_UNAVAILABLE'
  | 'REGISTRY_INVALID_RESPONSE';

export type RegistryResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: RegistryFailure };

export interface CardInterface {
  readonly url: string;
  readonly protocolBinding: string;
  readonly protocolVersion: string;
}

export interface PublicSkill {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly tags?: readonly string[];
}

export interface AgentPublicProfile {
  readonly agentId: string;
  readonly origin: string;
  readonly agentCardUrl: string;
  readonly lastVerifiedAt: string;
  readonly ownershipTruthLabel: 'LIVE' | 'SIMULATED';
  readonly a2aProtocolVersion?: string;
  readonly card: {
    readonly name: string;
    readonly description: string;
    readonly version: string;
    readonly supportedInterfaces: readonly CardInterface[];
    readonly capabilities: Record<string, unknown>;
    readonly defaultInputModes: readonly string[];
    readonly defaultOutputModes: readonly string[];
    readonly skills: readonly PublicSkill[];
  };
}

export interface AgentSigningKey {
  readonly agentId: string;
  readonly keyId: string;
  readonly algorithm: string;
  readonly publicKey: PublicJwk;
  readonly status: string;
  /** An opaque value shared by all agents of one owner, used to share a receiver's budget (D-068). */
  readonly ownerGroup?: string;
}

export interface AgentOwnerView {
  readonly agentId: string;
  readonly origin: string;
  readonly status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'DEACTIVATED';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isAgentId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function isProfile(v: unknown): v is AgentPublicProfile {
  if (!isObject(v) || !isAgentId(v['agentId']) || typeof v['origin'] !== 'string') return false;
  if (v['ownershipTruthLabel'] !== 'LIVE' && v['ownershipTruthLabel'] !== 'SIMULATED') return false;
  const card = v['card'];
  return (
    isObject(card) && Array.isArray(card['supportedInterfaces']) && Array.isArray(card['skills'])
  );
}

/** Sends the owner credential as given, adding the Bearer scheme only when it is missing. */
export function ownerAuthorization(credential: Secret): string {
  const value = credential.reveal();
  return /^bearer\s/i.test(value) ? value : `Bearer ${value}`;
}

export interface RegistryClientOptions {
  readonly baseUrl: string;
  readonly egress: Egress;
}

export class RegistryClient {
  public readonly baseUrl: string;
  private readonly egress: Egress;

  public constructor(options: RegistryClientOptions) {
    const url = new URL(options.baseUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
      throw new Error('The Registry URL must be http(s)');
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.egress = options.egress;
  }

  private async get(
    pathAndQuery: string,
    authorization?: string,
  ): Promise<RegistryResult<unknown>> {
    let response;
    try {
      response = await this.egress.request({
        method: 'GET',
        url: `${this.baseUrl}${pathAndQuery}`,
        ...(authorization !== undefined ? { headers: { authorization } } : {}),
      });
    } catch {
      return { ok: false, code: 'REGISTRY_UNAVAILABLE' };
    }
    if (response.statusCode === 429) return { ok: false, code: 'REGISTRY_RATE_LIMITED' };
    if (response.statusCode === 404) return { ok: false, code: 'NOT_FOUND' };
    if (response.statusCode === 401) return { ok: false, code: 'UNAUTHORIZED' };
    if (response.statusCode !== 200) return { ok: false, code: 'REGISTRY_UNAVAILABLE' };
    const body = jsonBody(response);
    return body === undefined
      ? { ok: false, code: 'REGISTRY_INVALID_RESPONSE' }
      : { ok: true, value: body };
  }

  /** FR-001: ACTIVE agents advertising `skillId` (first page, Registry order). */
  public async discover(
    skillId: string,
    tag?: string,
  ): Promise<RegistryResult<AgentPublicProfile[]>> {
    const filter = tag === undefined ? '' : `&tag=${encodeURIComponent(tag)}`;
    const r = await this.get(`/v1/agents?skillId=${encodeURIComponent(skillId)}${filter}&limit=20`);
    if (!r.ok) return r;
    const page = r.value;
    if (!isObject(page) || !Array.isArray(page['data']) || !page['data'].every(isProfile)) {
      return { ok: false, code: 'REGISTRY_INVALID_RESPONSE' };
    }
    return { ok: true, value: page['data'] };
  }

  /** The public profile of an ACTIVE agent; NOT_FOUND for unknown, pending or deactivated agents. */
  public async getActiveProfile(agentId: string): Promise<RegistryResult<AgentPublicProfile>> {
    if (!isAgentId(agentId)) return { ok: false, code: 'NOT_FOUND' };
    const r = await this.get(`/v1/agents/${agentId}`);
    if (!r.ok) return r;
    if (!isProfile(r.value) || r.value.agentId !== agentId)
      return { ok: false, code: 'REGISTRY_INVALID_RESPONSE' };
    return { ok: true, value: r.value };
  }

  /** ACTIVE check (C-008, FR-012): true for 200, false for 404; other failures are reported. */
  public async isActive(agentId: string): Promise<RegistryResult<boolean>> {
    const r = await this.getActiveProfile(agentId);
    if (r.ok) return { ok: true, value: true };
    if (r.code === 'NOT_FOUND') return { ok: true, value: false };
    return r;
  }

  /** The ACTIVE key of an ACTIVE agent, read fresh every time; NOT_FOUND otherwise. */
  public async getSigningKey(agentId: string): Promise<RegistryResult<AgentSigningKey>> {
    if (!isAgentId(agentId)) return { ok: false, code: 'NOT_FOUND' };
    const r = await this.get(`/v1/agents/${agentId}/signing-key`);
    if (!r.ok) return r;
    const v = r.value;
    const publicKey = isObject(v) ? parsePublicJwk(v['publicKey']) : null;
    if (
      !isObject(v) ||
      publicKey === null ||
      typeof v['agentId'] !== 'string' ||
      typeof v['keyId'] !== 'string' ||
      typeof v['algorithm'] !== 'string' ||
      typeof v['status'] !== 'string'
    )
      return { ok: false, code: 'REGISTRY_INVALID_RESPONSE' };
    const { keyId, algorithm, status } = v as Record<string, string>;
    const group = v['ownerGroup'];
    const ownerGroup = typeof group === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(group);
    return {
      ok: true,
      value: {
        agentId: v['agentId'],
        keyId,
        algorithm,
        status,
        publicKey,
        ...(ownerGroup ? { ownerGroup: group } : {}),
      } as AgentSigningKey,
    };
  }

  /** Owner view, decided by the Registry from the forwarded credential (never an owner ID). */
  public async getOwnedAgent(
    agentId: string,
    credential: Secret,
  ): Promise<RegistryResult<AgentOwnerView>> {
    if (!isAgentId(agentId)) return { ok: false, code: 'NOT_FOUND' };
    const r = await this.get(`/v1/owners/me/agents/${agentId}`, ownerAuthorization(credential));
    if (!r.ok) return r;
    const v = r.value;
    if (!isObject(v) || v['agentId'] !== agentId || typeof v['status'] !== 'string') {
      return { ok: false, code: 'REGISTRY_INVALID_RESPONSE' };
    }
    return { ok: true, value: v as unknown as AgentOwnerView };
  }
}
