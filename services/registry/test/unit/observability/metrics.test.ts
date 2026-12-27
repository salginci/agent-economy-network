// SPDX-License-Identifier: Apache-2.0
// T026: counters (R-14).
import { describe, expect, it } from 'vitest';
import { Metrics } from '../../../src/observability/metrics.js';

describe('metrics', () => {
  it('counts attempt results, activations, conflicts and rate-limit hits', () => {
    const m = new Metrics();
    m.recordAttemptResult('DNS_RECORD_NOT_FOUND');
    m.recordAttemptResult('DNS_RECORD_NOT_FOUND');
    m.recordAttemptResult('SUCCEEDED_ACTIVATED');
    m.recordActivation();
    m.recordOriginConflict();
    m.recordRateLimitHit('registration');
    expect(
      m.value('verification_attempt_results_total', { result_code: 'DNS_RECORD_NOT_FOUND' }),
    ).toBe(2);
    expect(
      m.value('verification_attempt_results_total', { result_code: 'SUCCEEDED_ACTIVATED' }),
    ).toBe(1);
    expect(m.value('agent_activations_total')).toBe(1);
    expect(m.value('origin_conflicts_total')).toBe(1);
    expect(m.value('rate_limit_hits_total', { policy: 'registration' })).toBe(1);
    expect(m.snapshot()).toHaveLength(5);
  });

  it('rejects unbounded or unsafe labels and decreasing counters', () => {
    const m = new Metrics();
    expect(() => m.increment('rate_limit_hits_total', { policy: 'has space' })).toThrow();
    expect(() => m.increment('rate_limit_hits_total', { policy: 'x'.repeat(65) })).toThrow();
    expect(() => m.increment('agent_activations_total', {}, 0)).toThrow();
  });
});
