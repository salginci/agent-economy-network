// SPDX-License-Identifier: Apache-2.0
// Attempt executor (T065; FR-016, FR-018, FR-020, FR-024).
// Runs one claimed attempt: DNS TXT proof → Agent Card fetch (production or localhost egress by
// origin kind) → schema/semantic validation → supportedInterfaces policy → atomic activation.
// Every failure records one bounded result code and a VERIFICATION_FAILED event. Nothing is retried.
import type pg from 'pg';
import type { Logger } from 'pino';
import { checkSupportedInterfaces } from '../a2a/interfacePolicy.js';
import { validateAgentCard } from '../a2a/validateCard.js';
import { verifyTxtChallenge, type TxtResolve } from '../dns/txtVerifier.js';
import {
  activateAttempt,
  failAttempt,
  type ActivationOutcome,
} from '../domain/verification/activate.js';
import type { NormalizedOrigin } from '../domain/origin/normalize.js';
import { EgressError } from '../egress/errors.js';
import type { AgentCardFetcher } from '../egress/productionFetcher.js';
import type { Metrics } from '../observability/metrics.js';
import type { ClaimedAttempt } from './claim.js';

export interface ExecutorDependencies {
  readonly pool: pg.Pool;
  /** Real DNS resolution (fresh resolver per attempt) for LIVE challenges. */
  readonly resolveTxtLive: TxtResolve;
  /** Simulated DNS for SIMULATED challenges; undefined when not enabled. */
  readonly resolveTxtSimulated?: TxtResolve;
  readonly productionFetcher: AgentCardFetcher;
  /** Localhost egress for LOCAL_DEV origins; undefined when local development is not enabled. */
  readonly localhostFetcher?: AgentCardFetcher;
  readonly metrics?: Metrics;
  readonly logger?: Logger;
  /** Test hook, called after all checks pass and immediately before the activation transaction. */
  readonly beforeActivate?: (claimed: ClaimedAttempt) => Promise<void>;
}

export type ExecutionResult = {
  readonly resultCode: string;
  readonly activation?: ActivationOutcome;
};

function originOf(claimed: ClaimedAttempt): NormalizedOrigin {
  return {
    canonicalOrigin: claimed.canonicalOrigin,
    originKind: claimed.originKind,
    scheme: claimed.originKind === 'LOCAL_DEV' ? 'http' : 'https',
    host: claimed.host,
    port: claimed.port,
  };
}

export async function executeAttempt(
  deps: ExecutorDependencies,
  claimed: ClaimedAttempt,
): Promise<ExecutionResult> {
  const fail = async (code: string): Promise<ExecutionResult> => {
    const recorded = await failAttempt(deps.pool, claimed, code);
    if (recorded) deps.metrics?.recordAttemptResult(code);
    deps.logger?.info(
      { attemptId: claimed.attemptId, resultCode: code },
      'verification attempt failed',
    );
    return { resultCode: recorded ? code : 'STALE' };
  };

  // 1. DNS TXT ownership proof (re-checked on every attempt; FR-016).
  const resolveTxt =
    claimed.truthLabel === 'SIMULATED' ? deps.resolveTxtSimulated : deps.resolveTxtLive;
  if (resolveTxt === undefined) return fail('DNS_LOOKUP_FAILED');
  const proof = await verifyTxtChallenge(resolveTxt, claimed.recordName, claimed.valueHash);
  if (!proof.ok) return fail(proof.code);

  // 2. Agent Card fetch through the egress policy for the origin kind.
  const fetcher =
    claimed.originKind === 'LOCAL_DEV' ? deps.localhostFetcher : deps.productionFetcher;
  if (fetcher === undefined) return fail('LOCALHOST_NOT_LOOPBACK');
  let body: Buffer;
  try {
    body = (await fetcher.fetch({ canonicalOrigin: claimed.canonicalOrigin, host: claimed.host }))
      .body;
  } catch (error) {
    return fail(error instanceof EgressError ? error.code : 'CONNECT_FAILED');
  }

  // 3. Validation and the AEN interface trust policy.
  const card = validateAgentCard(body);
  if (!card.ok) return fail(card.code);
  const interfaces = checkSupportedInterfaces(card.snapshot.supportedInterfaces, originOf(claimed));
  if (!interfaces.ok) return fail(interfaces.code);

  // 4. Atomic activation.
  if (deps.beforeActivate) await deps.beforeActivate(claimed);
  const activation = await activateAttempt(deps.pool, claimed, card);
  if (activation.outcome === 'activated') {
    deps.metrics?.recordAttemptResult('SUCCEEDED_ACTIVATED');
    deps.metrics?.recordActivation();
    return { resultCode: 'SUCCEEDED_ACTIVATED', activation };
  }
  if (activation.outcome === 'failed') {
    deps.metrics?.recordAttemptResult(activation.resultCode);
    if (activation.resultCode === 'ORIGIN_CONFLICT') deps.metrics?.recordOriginConflict();
    return { resultCode: activation.resultCode, activation };
  }
  return { resultCode: 'STALE', activation };
}
