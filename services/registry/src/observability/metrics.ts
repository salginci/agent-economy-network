// SPDX-License-Identifier: Apache-2.0
// In-process counters (T026; R-14). An OpenTelemetry exporter can read `snapshot()` later without
// changing domain code. Labels are restricted to bounded values: never IDs, hosts or principals.

export const METRIC_NAMES = [
  'verification_attempt_results_total',
  'agent_activations_total',
  'origin_conflicts_total',
  'rate_limit_hits_total',
  'owner_operations_total',
  'agent_deactivations_total',
] as const;
export type MetricName = (typeof METRIC_NAMES)[number];

export type OwnerOperationName = 'change_origin' | 'renew_challenge' | 'deactivate';

const LABEL_VALUE = /^[A-Za-z0-9_.:-]{1,64}$/;

export type Labels = Readonly<Record<string, string>>;

export interface CounterSample {
  readonly name: MetricName;
  readonly labels: Labels;
  readonly value: number;
}

export class Metrics {
  private readonly counters = new Map<string, CounterSample>();

  public increment(name: MetricName, labels: Labels = {}, by = 1): void {
    if (!(METRIC_NAMES as readonly string[]).includes(name)) throw new Error('Unknown metric');
    if (!Number.isInteger(by) || by < 1) throw new Error('Counters only increase');
    for (const [k, v] of Object.entries(labels)) {
      if (!LABEL_VALUE.test(k) || !LABEL_VALUE.test(v)) throw new Error('Invalid metric label');
    }
    const sortedLabels = Object.fromEntries(
      Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)),
    );
    const key = `${name}${JSON.stringify(sortedLabels)}`;
    const current = this.counters.get(key);
    this.counters.set(key, { name, labels: sortedLabels, value: (current?.value ?? 0) + by });
  }

  public recordAttemptResult(resultCode: string): void {
    this.increment('verification_attempt_results_total', { result_code: resultCode });
  }

  public recordActivation(): void {
    this.increment('agent_activations_total');
  }

  public recordOriginConflict(): void {
    this.increment('origin_conflicts_total');
  }

  public recordRateLimitHit(policy: string): void {
    this.increment('rate_limit_hits_total', { policy });
  }

  /**
   * One per owner-management request (T099). `operation` is a fixed name and `outcome` is `success`,
   * `replayed`, `already_deactivated` or a stable problem code: never an ID, origin or principal.
   */
  public recordOwnerOperation(operation: OwnerOperationName, outcome: string): void {
    this.increment('owner_operations_total', { operation, outcome });
  }

  /** One per agent that actually became DEACTIVATED (not for idempotent repeats). */
  public recordDeactivation(fromStatus: string): void {
    this.increment('agent_deactivations_total', { from_status: fromStatus });
  }

  public value(name: MetricName, labels: Labels = {}): number {
    const sortedLabels = Object.fromEntries(
      Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)),
    );
    return this.counters.get(`${name}${JSON.stringify(sortedLabels)}`)?.value ?? 0;
  }

  public snapshot(): CounterSample[] {
    return [...this.counters.values()];
  }
}
