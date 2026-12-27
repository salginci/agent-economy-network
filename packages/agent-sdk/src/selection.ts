// SPDX-License-Identifier: Apache-2.0
// Seller selection (Feature 006 SEL-01 to SEL-06; D-065). Finds which sellers qualify and picks one.
// It never negotiates and never replaces an explicit choice.
import { checkLiveCard, type CardCheckFailure } from './card.js';
import type { Egress } from './egress.js';
import { selectEndpoint, type NetworkProfile } from './endpoint.js';
import { NEGOTIATION_SKILL_ID, type NegotiationSkillId } from './negotiation/contract.js';
import { isAgentId, type RegistryClient, type RegistryFailure } from './registryClient.js';

export const MAX_CANDIDATES = 10;

export interface Seller {
  readonly agentId: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly origin: string;
  readonly endpointUrl: string;
  readonly ownershipTruthLabel: 'LIVE' | 'SIMULATED';
}

export type SellerRejection =
  | 'SELF_NEGOTIATION_REFUSED'
  | 'NOT_ACTIVE'
  | 'NOT_A_SELLER'
  | 'NO_QUALIFYING_INTERFACE'
  | CardCheckFailure;

export interface RejectedSeller {
  readonly agentId: string;
  readonly reason: SellerRejection;
}

export interface SelectionDeps extends NetworkProfile {
  readonly registry: RegistryClient;
  readonly egress: Egress;
  /** The caller's own Agent ID, never a candidate. */
  readonly selfAgentId: string;
}

export interface SelectionOptions {
  /** Explicit choice: only this agent is checked, and nothing else can be returned. */
  readonly agentId?: string;
  /** Custom choice among qualifying sellers (ordered by Agent ID). Return one of them, or nothing. */
  readonly choose?: (sellers: readonly Seller[]) => Seller | undefined;
  readonly tag?: string;
  /** The negotiation identifier a seller must advertise (D-071); the original one if not given. */
  readonly skillId?: NegotiationSkillId;
  /**
   * 'always' (default): every candidate's live card must pass. 'when-comparing': fetch live cards only to
   * choose between two or more candidates, for callers that run the D-058 bootstrap before the first
   * message anyway.
   */
  readonly liveCardCheck?: 'always' | 'when-comparing';
}

export type SelectionResult =
  | {
      readonly ok: true;
      readonly seller: Seller;
      /** Other sellers that qualified and were not chosen. */
      readonly others: readonly Seller[];
      readonly rejected: readonly RejectedSeller[];
    }
  | {
      readonly ok: false;
      readonly reason:
        'NO_QUALIFYING_SELLER' | 'CHOSEN_SELLER_UNAVAILABLE' | 'INVALID_CHOICE' | RegistryFailure;
      readonly rejected: readonly RejectedSeller[];
    };

type Check =
  | { readonly seller: Seller }
  | { readonly rejection: SellerRejection }
  | { readonly failure: RegistryFailure };

async function check(
  deps: SelectionDeps,
  agentId: string,
  skillId: NegotiationSkillId,
): Promise<Check> {
  if (agentId === deps.selfAgentId) return { rejection: 'SELF_NEGOTIATION_REFUSED' };
  const current = await deps.registry.getActiveProfile(agentId); // fresh ACTIVE check (FR-002)
  if (!current.ok)
    return current.code === 'NOT_FOUND' ? { rejection: 'NOT_ACTIVE' } : { failure: current.code };
  const { card, origin, ownershipTruthLabel } = current.value;
  const skill = card.skills.find((s) => s.id === skillId);
  if (skill === undefined) return { rejection: 'NOT_A_SELLER' };
  const endpointUrl = selectEndpoint(current.value, deps);
  if (endpointUrl === null) return { rejection: 'NO_QUALIFYING_INTERFACE' };
  return {
    seller: {
      agentId,
      name: card.name,
      description: card.description,
      tags: skill.tags ?? [],
      origin,
      endpointUrl,
      ownershipTruthLabel,
    },
  };
}

async function liveFailure(deps: SelectionDeps, seller: Seller): Promise<SellerRejection | null> {
  return checkLiveCard(deps.egress, new URL(seller.endpointUrl).origin, seller.endpointUrl, false);
}

export async function selectSeller(
  deps: SelectionDeps,
  options: SelectionOptions = {},
): Promise<SelectionResult> {
  const rejected: RejectedSeller[] = [];
  const skillId = options.skillId ?? NEGOTIATION_SKILL_ID;

  if (options.agentId !== undefined) {
    const found = isAgentId(options.agentId)
      ? await check(deps, options.agentId, skillId)
      : ({ rejection: 'NOT_ACTIVE' } as const);
    if ('failure' in found) return { ok: false, reason: found.failure, rejected };
    let rejection: SellerRejection | null = 'rejection' in found ? found.rejection : null;
    if ('seller' in found && options.liveCardCheck !== 'when-comparing')
      rejection = await liveFailure(deps, found.seller);
    if ('seller' in found && rejection === null)
      return { ok: true, seller: found.seller, others: [], rejected };
    rejected.push({ agentId: options.agentId, reason: rejection as SellerRejection });
    return { ok: false, reason: 'CHOSEN_SELLER_UNAVAILABLE', rejected };
  }

  const listed = await deps.registry.discover(skillId, options.tag);
  if (!listed.ok) return { ok: false, reason: listed.code, rejected };
  const found = listed.value.map((p) => p.agentId).sort();
  // The caller is never a candidate, so it takes none of the places.
  if (found.includes(deps.selfAgentId))
    rejected.push({ agentId: deps.selfAgentId, reason: 'SELF_NEGOTIATION_REFUSED' });
  const candidates = found.filter((id) => id !== deps.selfAgentId).slice(0, MAX_CANDIDATES);
  const listedSellers: Seller[] = [];
  for (const agentId of candidates) {
    const found = await check(deps, agentId, skillId);
    if ('failure' in found) return { ok: false, reason: found.failure, rejected };
    if ('seller' in found) listedSellers.push(found.seller);
    else rejected.push({ agentId, reason: found.rejection });
  }
  const compare = options.liveCardCheck !== 'when-comparing' || listedSellers.length > 1;
  const sellers: Seller[] = [];
  for (const seller of listedSellers) {
    const failure = compare ? await liveFailure(deps, seller) : null;
    if (failure === null) sellers.push(seller);
    else rejected.push({ agentId: seller.agentId, reason: failure });
  }
  if (sellers.length === 0) return { ok: false, reason: 'NO_QUALIFYING_SELLER', rejected };

  const seller = options.choose === undefined ? sellers[0] : options.choose([...sellers]);
  if (seller === undefined || !sellers.includes(seller))
    return { ok: false, reason: 'INVALID_CHOICE', rejected };
  return { ok: true, seller, others: sellers.filter((s) => s !== seller), rejected };
}
