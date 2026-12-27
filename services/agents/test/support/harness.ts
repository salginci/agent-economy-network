// SPDX-License-Identifier: Apache-2.0
// Integration harness (Feature 002 T029; FR-028, D-041, D-043). Brings up, in one test process:
// - the Feature 001 Registry (real server, Testcontainers PostgreSQL), listening on a loopback port,
//   with an optional rate-limit policy or clock through the existing test seam (D-041);
// - the Market Agent and the Personal Agent `serve` process, each on its own loopback port with its
//   own temporary config file (parsed by the real loader) and store.
// Both agents are registered with a signing key by the real `register` command and activated through
// the real Feature 001 path: registration, a
// Simulated DNS TXT record (development-only, SIMULATED ownership label), the verification worker
// fetching each agent's own served card over loopback, and atomic activation.
// Owner credentials come from the Registry's guarded test principal (test-only ES256 JWTs).
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startPostgres, type TestDatabase } from '@aen/registry/test-support/postgres';
import {
  createHarness,
  type Harness as RegistryHarness,
} from '@aen/registry/test-support/verificationHarness';
import type { KeyObject } from 'node:crypto';
import {
  newIdempotencyKey,
  type RegistryTestAppOptions,
} from '@aen/registry/test-support/registryApp';
import { createMarketRuntime, type MarketRuntime } from '../../src/market/runtime.js';
import {
  createPersonalServeRuntime,
  type PersonalServeRuntime,
} from '../../src/personal/runtime.js';
import { loadConfig, type MarketConfig, type PersonalConfig } from '../../src/shared/config.js';
import { freePort } from './processes.js';
import { captureLogger, type CapturedLogger } from './logCapture.js';
import { registerWithKey } from '../../src/cli/registerCommand.js';
import { loadKeyFile } from '../../src/shared/signatures/keyFile.js';
import { createAuditor, type Auditor } from './contractAudit.js';

export interface EgressRecord {
  readonly source: 'market' | 'personal' | 'cli';
  readonly method: string;
  readonly url: string;
  /**
   * Feature 003 T023 (observation only): whether the Market Agent's store had a transaction open at
   * the moment of a Market egress call. D-050 requires it to be false for every call.
   */
  readonly marketInTransaction?: boolean | undefined;
}

export interface HarnessOptions {
  readonly ratePolicies?: RegistryTestAppOptions['ratePolicies'];
  readonly rateLimiterNow?: () => Date;
  readonly marketSweepSeconds?: number;
  /**
   * D-041: functional tests relax only the Registry's public read limit through its existing test
   * seam, because every authenticated request makes Registry reads. The rate-limit demonstration
   * (T059) sets this to true to run against the unchanged default policies.
   */
  readonly registryDefaultLimits?: boolean;
  /**
   * D-065: functional tests send far more than one caller may in real use, so the receiver budgets are
   * relaxed, as the Registry limits are (D-041). Abuse tests set this to keep the approved budgets.
   */
  readonly receiverDefaultLimits?: boolean;
}

const UNLIMITED_RATE = { capacity: 1_000_000, perSecond: 1_000_000 };
export const RELAXED_ADMISSION = {
  unverifiedPerSource: UNLIMITED_RATE,
  unverifiedTotal: UNLIMITED_RATE,
  establishedPerCaller: UNLIMITED_RATE,
  establishedTotal: UNLIMITED_RATE,
  maxUnverifiedInFlight: 1000,
  maxInFlight: 1000,
};

export interface AgentHandle<C> {
  readonly agentId: string;
  readonly origin: string;
  readonly port: number;
  readonly ownerSubject: string;
  readonly keyId: string;
  readonly keyPath: string;
  readonly config: C;
  readonly configPath: string;
}

export interface Harness {
  readonly dir: string;
  readonly db: TestDatabase;
  readonly registry: RegistryHarness;
  readonly registryUrl: string;
  /** The signing keys of every agent this harness registered, by Agent ID. */
  readonly keys: ReadonlyMap<string, { readonly keyId: string; readonly privateKey: KeyObject }>;
  readonly market: AgentHandle<MarketConfig> & { runtime: MarketRuntime; logs: CapturedLogger };
  readonly personal: AgentHandle<PersonalConfig> & {
    runtime: PersonalServeRuntime;
    logs: CapturedLogger;
  };
  readonly egress: EgressRecord[];
  /** Contract audits of every response served by the Market Agent (T062). */
  readonly audits: { market: Auditor };
  /** The Market Agent's store clock (offers, expiry); advancing it does not affect token time. */
  readonly marketClock: { offsetMs: number; advance(ms: number): void };
  /** A long-lived owner credential (`Bearer <test JWT>`) for a subject. */
  ownerCredential(subject: string, ttlSeconds?: number): Promise<string>;
  /** Registers and activates another agent through the real Feature 001 path. */
  activate(origin: string, ownerSubject: string): Promise<string>;
  /** Owner deactivation through the Registry API. */
  deactivate(agentId: string, ownerSubject: string): Promise<void>;
  /** Owner origin change through the Registry API (the agent becomes PENDING_VERIFICATION). */
  changeOrigin(agentId: string, ownerSubject: string, origin: string): Promise<void>;
  writeConfig(name: string, entries: Record<string, string>): string;
  close(): Promise<void>;
}

let instance = 0;

/** Collected contract violations of the harnesses started by this file (checked on close). */
const allAuditors: Auditor[] = [];
const auditViolations = (): string[] => allAuditors.flatMap((a) => a.violations);

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const dir = mkdtempSync(path.join(tmpdir(), `aen-harness-${++instance}-`));
  const db = await startPostgres();
  const closers: (() => Promise<void>)[] = [async () => db.stop()];
  const close = async (): Promise<void> => {
    const found = auditViolations();
    for (const c of closers.reverse()) await c().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
    if (found.length > 0) throw new Error(`contract audit violations:\n${found.join('\n')}`);
  };
  try {
    const registryPort = await freePort();
    const registryUrl = `http://localhost:${registryPort}`;
    const unlimited = [{ limit: 1_000_000, windowSeconds: 10 }];
    const registry = await createHarness(db, {
      appOptions: {
        signingKeys: 'required',
        registryOrigin: registryUrl,
        ...(options.ratePolicies !== undefined
          ? { ratePolicies: { key_challenge_owner: unlimited, ...options.ratePolicies } }
          : options.registryDefaultLimits === true
            ? { ratePolicies: { key_challenge_owner: unlimited } }
            : {
                ratePolicies: {
                  public_read_ip: unlimited,
                  key_resolution_ip: unlimited,
                  key_challenge_owner: unlimited,
                },
              }),
        ...(options.rateLimiterNow !== undefined ? { rateLimiterNow: options.rateLimiterNow } : {}),
      },
    });
    closers.push(() => registry.close());
    await registry.api.app.listen({ host: '127.0.0.1', port: registryPort });
    const egress: EgressRecord[] = [];
    const audits = { market: createAuditor('market') };
    allAuditors.push(audits.market);

    const writeConfig = (name: string, entries: Record<string, string>): string => {
      const file = path.join(dir, name);
      writeFileSync(
        file,
        Object.entries(entries)
          .map(([k, v]) => `${k}=${v}`)
          .join('\n') + '\n',
      );
      chmodSync(file, 0o600);
      return file;
    };
    const ownerCredential = async (subject: string, ttlSeconds = 3600): Promise<string> =>
      `Bearer ${await registry.api.issuer.sign({ subject, expiresInSeconds: ttlSeconds })}`;
    const keys = new Map<string, { keyId: string; privateKey: KeyObject }>();
    let registrations = 0;
    const registerAgent = async (origin: string, ownerSubject: string) => {
      const n = ++registrations;
      const keyPath = path.join(dir, `key-${n}.pem`);
      const file = writeConfig(`register-${n}.env`, {
        AEN_ENVIRONMENT_PROFILE: 'test',
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
        AEN_REGISTRY_URL: registryUrl,
        AEN_AGENT_ORIGIN: origin,
        AEN_AGENT_SIGNING_KEY_PATH: keyPath,
        AEN_OWNER_CREDENTIAL: await ownerCredential(ownerSubject),
      });
      const registered = await registerWithKey(['--config', file], {
        stdout: () => undefined,
        stderr: () => undefined,
        shellEnv: {},
      });
      keys.set(registered.agentId, {
        keyId: registered.keyId,
        privateKey: loadKeyFile(keyPath),
      });
      return { ...registered, keyPath };
    };
    const activate = async (origin: string, ownerSubject: string): Promise<string> => {
      const reg = await registerAgent(origin, ownerSubject);
      registry.zone.addTxt(reg.recordName, reg.recordValue);
      const res = await registry.requestVerification(reg.agentId, ownerSubject);
      if (res.statusCode !== 202) throw new Error(`verification request failed: ${res.statusCode}`);
      await registry.createWorker().drain();
      const profile = await registry.api.app.inject({
        method: 'GET',
        url: `/v1/agents/${reg.agentId}`,
      });
      if (profile.statusCode !== 200)
        throw new Error(`agent did not become ACTIVE: ${profile.body}`);
      return reg.agentId;
    };

    const shared = {
      AEN_ENVIRONMENT_PROFILE: 'test',
      AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
      AEN_REGISTRY_URL: registryUrl,
      AEN_LOG_LEVEL: 'info',
    };

    // Agents: register the origin first (the Registry assigns the canonical ID), then start the agent
    // with that ID, then verify so the worker fetches the agent's own served card.
    const startAgent = async <K extends 'market' | 'personal'>(kind: K, ownerSubject: string) => {
      const port = await freePort();
      const origin = `http://localhost:${port}`;
      const reg = await registerAgent(origin, ownerSubject);
      const credential = await ownerCredential(ownerSubject);
      const configPath = writeConfig(`${kind}.env`, {
        ...shared,
        AEN_HTTP_PORT: String(port),
        AEN_AGENT_ID: reg.agentId,
        AEN_AGENT_ORIGIN: origin,
        AEN_AGENT_STORE_PATH: path.join(dir, `${kind}.sqlite`),
        AEN_AGENT_NAME: `Test ${kind} agent`,
        AEN_AGENT_DESCRIPTION: 'Test-only agent (Feature 002 harness)',
        AEN_AGENT_VERSION: '0.1.0',
        ...(kind === 'market'
          ? { AEN_EXPIRY_SWEEP_INTERVAL_SECONDS: String(options.marketSweepSeconds ?? 30) }
          : {
              AEN_OWNER_CREDENTIAL: credential,
              AEN_AGENT_SIGNING_KEY_PATH: reg.keyPath,
              AEN_AGENT_SIGNING_KEY_ID: reg.keyId,
            }),
      });
      return { reg, port, origin, configPath };
    };

    const m = await startAgent('market', 'market-owner');
    const marketConfig = loadConfig('market', { argv: ['--config', m.configPath], shellEnv: {} });
    const marketLogs = captureLogger();
    const marketClock = {
      offsetMs: 0,
      advance(ms: number) {
        this.offsetMs += ms;
      },
    };
    const marketStoreRef: { store?: { db: { isTransaction: boolean } } } = {};
    const marketRuntime = await createMarketRuntime(marketConfig, {
      ...(options.receiverDefaultLimits === true ? {} : { admissionLimits: RELAXED_ADMISSION }),
      now: () => new Date(Date.now() + marketClock.offsetMs),
      logger: marketLogs.logger,
      onEgress: (method, url) =>
        egress.push({
          source: 'market',
          method,
          url,
          // undefined if the store is not known yet, so a vacuous check cannot pass (T023).
          marketInTransaction: marketStoreRef.store?.db.isTransaction,
        }),
      onHttpResponse: audits.market.observe,
    });
    marketStoreRef.store = marketRuntime.store;
    closers.push(() => marketRuntime.close());
    await marketRuntime.listen();

    const p = await startAgent('personal', 'personal-owner');
    const personalConfig = loadConfig('personal', {
      argv: ['--config', p.configPath],
      shellEnv: {},
    });
    const personalLogs = captureLogger();
    const personalRuntime = await createPersonalServeRuntime(personalConfig, {
      logger: personalLogs.logger,
    });
    closers.push(() => personalRuntime.close());
    await personalRuntime.listen();

    for (const [reg, subject] of [
      [m.reg, 'market-owner'],
      [p.reg, 'personal-owner'],
    ] as const) {
      registry.zone.addTxt(reg.recordName, reg.recordValue);
      const res = await registry.requestVerification(reg.agentId, subject);
      if (res.statusCode !== 202) throw new Error(`verification request failed: ${res.statusCode}`);
    }
    await registry.createWorker().drain();

    return {
      dir,
      db,
      registry,
      registryUrl,
      keys,
      market: {
        agentId: m.reg.agentId,
        origin: m.origin,
        port: m.port,
        ownerSubject: 'market-owner',
        keyId: m.reg.keyId,
        keyPath: m.reg.keyPath,
        config: marketConfig,
        configPath: m.configPath,
        runtime: marketRuntime,
        logs: marketLogs,
      },
      personal: {
        agentId: p.reg.agentId,
        origin: p.origin,
        port: p.port,
        ownerSubject: 'personal-owner',
        keyId: p.reg.keyId,
        keyPath: p.reg.keyPath,
        config: personalConfig,
        configPath: p.configPath,
        runtime: personalRuntime,
        logs: personalLogs,
      },
      egress,
      audits,
      marketClock,
      ownerCredential,
      activate,
      async deactivate(agentId, ownerSubject) {
        const res = await registry.api.app.inject({
          method: 'DELETE',
          url: `/v1/agents/${agentId}`,
          headers: { authorization: await registry.api.bearer(ownerSubject) },
        });
        if (res.statusCode >= 300)
          throw new Error(`deactivation failed: ${res.statusCode} ${res.body}`);
      },
      async changeOrigin(agentId, ownerSubject, origin) {
        const res = await registry.api.app.inject({
          method: 'PATCH',
          url: `/v1/agents/${agentId}`,
          headers: {
            authorization: await registry.api.bearer(ownerSubject),
            'idempotency-key': newIdempotencyKey(),
          },
          payload: { origin },
        });
        if (res.statusCode >= 300)
          throw new Error(`origin change failed: ${res.statusCode} ${res.body}`);
      },
      writeConfig,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
