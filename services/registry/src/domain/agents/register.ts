// Agent registration service (T043; FR-001–FR-004, FR-014, FR-018, FR-020–FR-023; C-009, C-010).
//
// Order of operations (plan.md §2.1, §5 information-leak rules):
//   1. Per-owner rate limits are counted first, in their own statements, so every request counts,
//      including exact replays and rejected requests (registration 20/h, challenge issuance 30/h).
//   2. One transaction then: idempotency lookup (replay returns the stored response) → origin
//      normalization and hostname eligibility → agent insert (PENDING_VERIFICATION) → per-agent
//      issuance count → challenge issuance → AGENT_REGISTERED and CHALLENGE_ISSUED events →
//      idempotency record (the challenge value only as an encrypted replay secret).
// Registration never creates a verification attempt and makes no outbound DNS or HTTP request.
import type pg from 'pg';
import type { Principal } from '../../auth/principal.js';
import { computeRequestDigest, type IdempotencyService } from '../../api/idempotency.js';
import { ProblemError } from '../../api/problems.js';
import type { RateLimiter } from '../../api/rateLimit.js';
import { writeLifecycleEvent } from '../../observability/lifecycleEvents.js';
import { withTransaction } from '../../persistence/db.js';
import { issueChallenge, type ChallengeTruthLabel } from '../challenges/issue.js';
import { uuidv7 } from '../ids.js';
import { checkHostnameEligibility } from '../origin/eligibility.js';
import { agentCardUrlFor, normalizeOrigin, type OriginKind } from '../origin/normalize.js';
import type { SpecialUseRegistry } from '../origin/specialUseRegistry.js';

export const REGISTER_OPERATION = 'register';
export const REGISTER_PATH = '/v1/agents';

export interface RegistrationDependencies {
  readonly pool: pg.Pool;
  readonly rateLimiter: RateLimiter;
  readonly idempotency: IdempotencyService;
  readonly specialUseRegistry: SpecialUseRegistry;
  readonly localDevelopmentEnabled: boolean;
  /** Challenges are labelled SIMULATED when the Simulated DNS adapter will verify them (FR-022). */
  readonly simulatedDnsEnabled: boolean;
  readonly now?: () => Date;
}

export interface RegisterAgentInput {
  readonly principal: Principal;
  readonly idempotencyKey: string;
  /** The parsed JSON request body (already schema-validated: exactly `{ origin }`). */
  readonly body: { readonly origin: string };
}

export interface ChallengeStatusView {
  readonly challengeId: string;
  readonly recordName: string;
  readonly state: 'OPEN';
  readonly invalidationReason: null;
  readonly expiresAt: string;
  readonly attemptsRemaining: number;
  readonly truthLabel: ChallengeTruthLabel;
}

export interface AgentWithChallengeView {
  readonly agent: {
    readonly agentId: string;
    readonly origin: string;
    readonly originKind: OriginKind;
    readonly agentCardUrl: string;
    readonly status: 'PENDING_VERIFICATION';
    readonly currentChallenge: ChallengeStatusView;
    readonly lastAttempt: null;
    readonly ownershipTruthLabel: null;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly activatedAt: null;
    readonly lastVerifiedAt: null;
    readonly deactivatedAt: null;
  };
  readonly challenge: {
    readonly challengeId: string;
    readonly recordName: string;
    readonly recordType: 'TXT';
    readonly recordValue: string;
    readonly expiresAt: string;
    readonly attemptsRemaining: number;
    readonly truthLabel: ChallengeTruthLabel;
  };
}

export interface RegisterAgentResult {
  readonly status: 201;
  readonly body: AgentWithChallengeView;
  readonly replayed: boolean;
}

/** Stored replay body: the response without the challenge value (D-017). */
type StoredBody = Omit<AgentWithChallengeView, 'challenge'> & {
  readonly challenge: Omit<AgentWithChallengeView['challenge'], 'recordValue'>;
};

function ownerKey(principal: Principal): string {
  return JSON.stringify([principal.issuer, principal.subject]);
}

export async function registerAgent(
  deps: RegistrationDependencies,
  input: RegisterAgentInput,
): Promise<RegisterAgentResult> {
  const now = deps.now ?? (() => new Date());
  const owner = ownerKey(input.principal);

  // 1. Count the request against the per-owner limits (committed even when rejected or replayed).
  await deps.rateLimiter.enforce(deps.pool, 'registration_owner', owner);
  await deps.rateLimiter.enforce(deps.pool, 'challenge_issuance_owner', owner);

  const scope = {
    ownerIssuer: input.principal.issuer,
    ownerSubject: input.principal.subject,
    operation: REGISTER_OPERATION,
    idempotencyKey: input.idempotencyKey,
  };
  const digest = computeRequestDigest('POST', REGISTER_PATH, input.body);

  return withTransaction(deps.pool, async (client) => {
    // 2a. Idempotency: an exact repeat replays the original response.
    const lookup = await deps.idempotency.begin(client, scope, digest);
    if (lookup.kind === 'replay') {
      const stored = lookup.body as StoredBody;
      // The original response is reproducible only while its challenge is still the OPEN challenge
      // and its encrypted value still exists. After renewal, origin change, activation or
      // deactivation, return IDEMPOTENCY_REPLAY_UNAVAILABLE instead of obsolete material (C-016).
      const { rows } = await client.query<{ state: string }>(
        'SELECT state FROM domain_challenge WHERE challenge_id = $1',
        [stored.challenge.challengeId],
      );
      if (lookup.secret === null || rows[0]?.state !== 'OPEN') {
        throw new ProblemError('IDEMPOTENCY_REPLAY_UNAVAILABLE', {
          detail:
            'The original response can no longer be reproduced. Use a new Idempotency-Key for a new registration.',
        });
      }
      return {
        status: 201,
        body: { ...stored, challenge: { ...stored.challenge, recordValue: lookup.secret } },
        replayed: true,
      };
    }

    // 2b. Origin rules (FR-021, FR-022) and hostname eligibility (FR-023), before any challenge.
    const normalized = normalizeOrigin(input.body.origin, {
      localDevelopmentEnabled: deps.localDevelopmentEnabled,
    });
    if (!normalized.ok) throw new ProblemError('ORIGIN_INVALID', { reason: normalized.reason });
    const origin = normalized.origin;
    if (!checkHostnameEligibility(origin, deps.specialUseRegistry).eligible) {
      throw new ProblemError('ORIGIN_INVALID', { reason: 'HOSTNAME_RESERVED' });
    }

    // 2c. Agent (FR-001): new UUIDv7, PENDING_VERIFICATION, owner from the token only (FR-002).
    const agentId = uuidv7();
    const createdAt = now();
    const agentCardUrl = agentCardUrlFor(origin.canonicalOrigin);
    await client.query(
      `INSERT INTO agent (agent_id, owner_issuer, owner_subject, canonical_origin, origin_kind,
                          agent_card_url, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'PENDING_VERIFICATION', $7, $7)`,
      [
        agentId,
        input.principal.issuer,
        input.principal.subject,
        origin.canonicalOrigin,
        origin.originKind,
        agentCardUrl,
        createdAt,
      ],
    );

    // 2d. Per-agent issuance count (3/h, 10/24 h) starts with this first challenge.
    await deps.rateLimiter.enforce(client, 'challenge_issuance_agent', agentId);
    const truthLabel: ChallengeTruthLabel = deps.simulatedDnsEnabled ? 'SIMULATED' : 'LIVE';
    const challenge = await issueChallenge(client, {
      agentId,
      canonicalOrigin: origin.canonicalOrigin,
      host: origin.host,
      truthLabel,
      now: createdAt,
    });

    // 2e. Audit trail (FR-012, FR-025): allowlisted fields only.
    await writeLifecycleEvent(client, {
      agentId,
      eventType: 'AGENT_REGISTERED',
      actorType: 'OWNER',
      truthLabel,
      toStatus: 'PENDING_VERIFICATION',
    });
    await writeLifecycleEvent(client, {
      agentId,
      eventType: 'CHALLENGE_ISSUED',
      actorType: 'OWNER',
      truthLabel,
    });

    const expiresAt = challenge.expiresAt.toISOString();
    const stored: StoredBody = {
      agent: {
        agentId,
        origin: origin.canonicalOrigin,
        originKind: origin.originKind,
        agentCardUrl,
        status: 'PENDING_VERIFICATION',
        currentChallenge: {
          challengeId: challenge.challengeId,
          recordName: challenge.recordName,
          state: 'OPEN',
          invalidationReason: null,
          expiresAt,
          attemptsRemaining: challenge.attemptsRemaining,
          truthLabel,
        },
        lastAttempt: null,
        ownershipTruthLabel: null,
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
        activatedAt: null,
        lastVerifiedAt: null,
        deactivatedAt: null,
      },
      challenge: {
        challengeId: challenge.challengeId,
        recordName: challenge.recordName,
        recordType: 'TXT',
        expiresAt,
        attemptsRemaining: challenge.attemptsRemaining,
        truthLabel,
      },
    };

    // 2f. Idempotency record; the challenge value is stored only as an encrypted replay secret.
    await deps.idempotency.complete(client, scope, digest, {
      status: 201,
      body: stored,
      agentId,
      secret: challenge.recordValue,
    });

    return {
      status: 201,
      body: { ...stored, challenge: { ...stored.challenge, recordValue: challenge.recordValue } },
      replayed: false,
    };
  });
}
