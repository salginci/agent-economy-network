// SPDX-License-Identifier: Apache-2.0
// Public-profile allowlist projection (T070; FR-007, FR-009, D-011; data-model.md
// Agent.card_snapshot, Agent.canonical_origin, Agent.agent_card_url, Agent.last_verified_at,
// Agent.ownership_truth_label). Built field by field from an explicit allowlist: owner identity,
// challenge data, audit records, internal timestamps and commercial data can never appear.
import { A2A_PROTOCOL_VERSION } from '../../a2a/validateCard.js';

export interface PublicProfileRow {
  readonly agent_id: string;
  readonly canonical_origin: string;
  readonly agent_card_url: string;
  readonly last_verified_at: Date;
  readonly ownership_truth_label: 'LIVE' | 'SIMULATED';
  readonly card_snapshot: unknown;
}

export interface PublicSkill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: string[];
}

export interface PublicInterface {
  readonly url: string;
  readonly protocolBinding: string;
  readonly protocolVersion: string;
}

export interface AgentPublicProfile {
  readonly agentId: string;
  readonly origin: string;
  readonly agentCardUrl: string;
  readonly lastVerifiedAt: string;
  readonly ownershipTruthLabel: 'LIVE' | 'SIMULATED';
  readonly a2aProtocolVersion: typeof A2A_PROTOCOL_VERSION;
  readonly card: {
    readonly name: string;
    readonly description: string;
    readonly version: string;
    readonly supportedInterfaces: PublicInterface[];
    readonly capabilities: {
      streaming?: boolean;
      pushNotifications?: boolean;
      extendedAgentCard?: boolean;
    };
    readonly defaultInputModes: string[];
    readonly defaultOutputModes: string[];
    readonly skills: PublicSkill[];
  };
}

type Obj = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};

/** Columns the public read selects. Owner, challenge and audit columns are never selected. */
export const PUBLIC_PROFILE_COLUMNS =
  'agent_id, canonical_origin, agent_card_url, last_verified_at, ownership_truth_label, card_snapshot';

export function toPublicProfile(row: PublicProfileRow): AgentPublicProfile {
  const card = obj(row.card_snapshot);
  const caps = obj(card['capabilities']);
  const capabilities: AgentPublicProfile['card']['capabilities'] = {};
  for (const key of ['streaming', 'pushNotifications', 'extendedAgentCard'] as const) {
    if (typeof caps[key] === 'boolean') capabilities[key] = caps[key];
  }
  return {
    agentId: row.agent_id,
    origin: row.canonical_origin,
    agentCardUrl: row.agent_card_url,
    lastVerifiedAt: row.last_verified_at.toISOString(),
    ownershipTruthLabel: row.ownership_truth_label,
    a2aProtocolVersion: A2A_PROTOCOL_VERSION,
    card: {
      name: str(card['name']),
      description: str(card['description']),
      version: str(card['version']),
      supportedInterfaces: (Array.isArray(card['supportedInterfaces'])
        ? card['supportedInterfaces']
        : []
      ).map((i) => {
        const o = obj(i);
        return {
          url: str(o['url']),
          protocolBinding: str(o['protocolBinding']),
          protocolVersion: str(o['protocolVersion']),
        };
      }),
      capabilities,
      defaultInputModes: strings(card['defaultInputModes']),
      defaultOutputModes: strings(card['defaultOutputModes']),
      skills: (Array.isArray(card['skills']) ? card['skills'] : []).map((s) => {
        const o = obj(s);
        return {
          id: str(o['id']),
          name: str(o['name']),
          description: str(o['description']),
          tags: strings(o['tags']),
        };
      }),
    },
  };
}
