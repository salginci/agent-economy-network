// SPDX-License-Identifier: Apache-2.0
// In-process expiry sweep (Feature 002 T053; FR-018, FR-019, D-040). Expiry is also checked on every
// access and state change (engine.ts). The sweep is a timer inside the Market Agent process, not a
// separate worker: every AEN_EXPIRY_SWEEP_INTERVAL_SECONDS it moves outstanding expired offers to
// EXPIRED in one immediate transaction, appending OFFER_EXPIRED and NEGOTIATION_FINISHED events. It
// starts with the process, so it resumes after a restart; it also runs once at start-up.
import type { Logger } from 'pino';
import type { AgentStore } from '../shared/store/sqlite.js';
import { expireDue } from './negotiation/engine.js';

export interface ExpirySweep {
  stop(): void;
}

export function startExpirySweep(options: {
  store: AgentStore;
  intervalSeconds: number;
  logger: Logger;
}): ExpirySweep {
  let stopped = false;
  const run = (): void => {
    if (stopped || !options.store.db.isOpen) return;
    try {
      const expired = expireDue(options.store);
      if (expired > 0) options.logger.info({ expired }, 'expiry sweep');
    } catch (error) {
      options.logger.error(
        { err: error instanceof Error ? { name: error.name, message: error.message } : 'unknown' },
        'expiry sweep failed',
      );
    }
  };
  run();
  const timer = setInterval(run, options.intervalSeconds * 1000);
  timer.unref();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
