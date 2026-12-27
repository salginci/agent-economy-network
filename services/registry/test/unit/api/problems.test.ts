// SPDX-License-Identifier: Apache-2.0
// T021: the problem catalogue mirrors contracts/openapi.yaml (FR-013, D-017).
import { describe, expect, it } from 'vitest';
import {
  ORIGIN_INVALID_REASONS,
  PROBLEM_CODES,
  ProblemError,
  buildProblem,
  problemStatus,
} from '../../../src/api/problems.js';
import { loadContractValidator } from '../../support/openapiValidator.js';

type Schema = { properties: { code: { enum: string[] }; reason: { enum: string[] } } };

describe('problem catalogue', () => {
  const contract = loadContractValidator();
  const problem = (contract.document['components'] as { schemas: { Problem: Schema } }).schemas
    .Problem;

  it('has exactly the contract codes and reasons', () => {
    expect([...PROBLEM_CODES].sort()).toEqual([...problem.properties.code.enum].sort());
    expect([...ORIGIN_INVALID_REASONS].sort()).toEqual([...problem.properties.reason.enum].sort());
  });

  it('maps codes to the statuses the contract uses', () => {
    expect(problemStatus('VALIDATION_FAILED')).toBe(400);
    expect(problemStatus('UNKNOWN_FIELD')).toBe(400);
    expect(problemStatus('INVALID_CURSOR')).toBe(400);
    expect(problemStatus('UNAUTHENTICATED')).toBe(401);
    expect(problemStatus('NOT_FOUND')).toBe(404);
    for (const c of [
      'AGENT_DEACTIVATED',
      'AGENT_NOT_PENDING',
      'CHALLENGE_EXPIRED',
      'CHALLENGE_ATTEMPTS_EXHAUSTED',
      'CHALLENGE_STILL_VALID',
      'IDEMPOTENCY_KEY_REUSED',
    ] as const) {
      expect(problemStatus(c)).toBe(409);
    }
    expect(problemStatus('ORIGIN_INVALID')).toBe(422);
    expect(problemStatus('RATE_LIMITED')).toBe(429);
    expect(problemStatus('INTERNAL_ERROR')).toBe(500);
  });

  it('builds bodies that validate against the contract Problem schema', () => {
    const body = buildProblem('ORIGIN_INVALID', { reason: 'HOSTNAME_RESERVED' });
    contract.assertResponse({
      operationId: 'registerAgent',
      status: 422,
      body,
      contentType: 'application/problem+json',
    });
    const err = new ProblemError('CHALLENGE_STILL_VALID');
    expect(err.status).toBe(409);
    contract.assertResponse({
      operationId: 'renewChallenge',
      status: 409,
      body: err.toBody(),
      contentType: 'application/problem+json',
    });
  });
});
