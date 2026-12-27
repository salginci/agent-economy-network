// SPDX-License-Identifier: Apache-2.0
// Verification worker loop (T067; R-11, D-016).
// Claims QUEUED attempts and runs them with at most `concurrency` (default 4) in flight and at most
// one per hostname in this process. Polling the queue is not a retry: each attempt runs once.
import type pg from 'pg';
import { claimNextAttempt, type ClaimedAttempt } from './claim.js';
import {
  executeAttempt,
  type ExecutorDependencies,
  type ExecutionResult,
} from './executeAttempt.js';
import { reapExpiredLeases } from './leaseReaper.js';
import { runRetention } from './retention.js';
import { sweepExpiredChallenges } from './expirySweeper.js';

export interface WorkerOptions {
  readonly concurrency?: number;
  readonly leaseMs?: number;
  readonly pollIntervalMs?: number;
  readonly maintenanceIntervalMs?: number;
}

export class VerificationWorker {
  private readonly running = new Map<string, Promise<ExecutionResult>>();
  private readonly busyHosts = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private maintenance: NodeJS.Timeout | undefined;
  private stopping = false;
  private retaining: Promise<void> | undefined;
  public readonly concurrency: number;
  public readonly leaseMs: number;

  public constructor(
    private readonly deps: ExecutorDependencies & { readonly pool: pg.Pool },
    private readonly options: WorkerOptions = {},
  ) {
    this.concurrency = options.concurrency ?? 4;
    this.leaseMs = options.leaseMs ?? 60_000;
  }

  public get inFlight(): number {
    return this.running.size;
  }

  /** Claims and starts attempts until the slots are full or nothing is claimable. */
  public async runOnce(): Promise<number> {
    let started = 0;
    while (!this.stopping && this.running.size < this.concurrency) {
      const claim = await claimNextAttempt(this.deps.pool, {
        busyHosts: [...this.busyHosts.keys()],
        leaseMs: this.leaseMs,
      });
      if (claim === null) break;
      if (claim.kind === 'failed') {
        this.deps.metrics?.recordAttemptResult(claim.resultCode);
        continue;
      }
      this.start(claim);
      started++;
    }
    return started;
  }

  private start(claimed: ClaimedAttempt): void {
    this.busyHosts.set(claimed.host, (this.busyHosts.get(claimed.host) ?? 0) + 1);
    const run = executeAttempt(this.deps, claimed)
      .catch((error: unknown) => {
        this.deps.logger?.error(
          { err: error, attemptId: claimed.attemptId },
          'verification attempt crashed',
        );
        return { resultCode: 'ERROR' } as ExecutionResult;
      })
      .finally(() => {
        this.running.delete(claimed.attemptId);
        const left = (this.busyHosts.get(claimed.host) ?? 1) - 1;
        if (left <= 0) this.busyHosts.delete(claimed.host);
        else this.busyHosts.set(claimed.host, left);
      });
    this.running.set(claimed.attemptId, run);
  }

  /** Runs until no attempt is claimable and none is in flight (used by tests and tools). */
  public async drain(timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await this.runOnce();
      if (this.running.size === 0) {
        if ((await this.runOnce()) === 0 && this.running.size === 0) return;
      } else {
        await Promise.race(this.running.values());
      }
      if (Date.now() > deadline) throw new Error('VerificationWorker.drain timed out');
    }
  }

  /** Starts polling and periodic lease reaping and expiry sweeping. */
  public run(): void {
    const poll = this.options.pollIntervalMs ?? 500;
    const tick = (): void => {
      void this.runOnce()
        .catch((error: unknown) => this.deps.logger?.error({ err: error }, 'worker poll failed'))
        .finally(() => {
          if (!this.stopping) this.timer = setTimeout(tick, poll);
        });
    };
    tick();
    this.maintenance = setInterval(() => {
      void reapExpiredLeases(this.deps.pool).catch(() => undefined);
      void sweepExpiredChallenges(this.deps.pool).catch(() => undefined);
      this.retain();
    }, this.options.maintenanceIntervalMs ?? 10_000);
    this.retain();
  }

  /** One retention run at a time; a failure is logged and tried again on the next tick. */
  private retain(): void {
    if (this.retaining !== undefined) return;
    this.retaining = runRetention(this.deps.pool)
      .then(() => undefined)
      .catch((error: unknown) => this.deps.logger?.error({ err: error }, 'retention failed'))
      .finally(() => (this.retaining = undefined));
  }

  public async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.maintenance) clearInterval(this.maintenance);
    await Promise.allSettled([...this.running.values(), this.retaining]);
  }
}
