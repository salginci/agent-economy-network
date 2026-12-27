// SPDX-License-Identifier: Apache-2.0
// The receiver protections with a controlled clock and a fake Registry (Feature 006 SEC-01 to SEC-10).
import { generateKeyPairSync, randomUUIDv7, type KeyObject } from 'node:crypto';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { publicJwkOf } from '@aen/protocol/agentKeys';
import { createAdmissionController } from '../src/receiver/admission.js';
import { createAuthenticator, type SignedRequest } from '../src/receiver/authenticator.js';
import { createKeyCache } from '../src/receiver/keyCache.js';
import { openNonceStore } from '../src/receiver/nonces.js';
import { createRefusalRecorder, type RefusalSummary } from '../src/receiver/rejections.js';
import { createSourceResolver } from '../src/receiver/sourceAddress.js';
import { signRequest } from '../src/signature.js';
import type { AgentSigningKey, RegistryResult } from '../src/registryClient.js';

const ORIGIN = 'http://localhost:4100';
const SELLER = randomUUIDv7();
const dir = mkdtempSync(path.join(tmpdir(), 'aen-sdk-'));
let stores = 0;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Agent {
  agentId: string;
  keyId: string;
  privateKey: KeyObject;
  group?: string;
}
const agent = (): Agent => ({
  agentId: randomUUIDv7(),
  keyId: randomUUIDv7(),
  privateKey: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey,
});

/** A seller with a controlled clock and a Registry that knows exactly the agents added to it. */
function setup(options: Partial<Parameters<typeof createAuthenticator>[0]> = {}) {
  const clock = { ms: Date.parse('2027-01-01T00:00:00Z') };
  const active = new Map<string, Agent>();
  const lookups: string[] = [];
  const events: string[] = [];
  const summaries: RefusalSummary[] = [];
  let gate: Promise<void> = Promise.resolve();
  const registry = {
    async getSigningKey(agentId: string): Promise<RegistryResult<AgentSigningKey>> {
      lookups.push(agentId);
      await gate;
      const known = active.get(agentId);
      if (known === undefined) return { ok: false, code: 'NOT_FOUND' };
      return {
        ok: true,
        value: {
          agentId,
          keyId: known.keyId,
          algorithm: 'ecdsa-p256-sha256',
          status: 'ACTIVE',
          publicKey: publicJwkOf(known.privateKey),
          ...(known.group === undefined ? {} : { ownerGroup: known.group }),
        },
      };
    },
  };
  const nonces = openNonceStore(path.join(dir, `${++stores}.sqlite`));
  const build = () =>
    createAuthenticator({
      registry,
      nonces,
      agentId: SELLER,
      agentOrigin: ORIGIN,
      now: () => clock.ms,
      monotonicNow: () => clock.ms,
      events: {
        rejected: (r) => events.push(r),
        suppressed: (s) => summaries.push(s),
      },
      ...options,
    });
  let receiver = build();
  return {
    clock,
    active,
    lookups,
    events,
    summaries,
    advance: (ms: number) => void (clock.ms += ms),
    /** Holds every Registry answer until the returned function is called. */
    hold() {
      let open = () => {};
      gate = new Promise((resolve) => (open = resolve));
      return open;
    },
    restart: () => void (receiver = build()),
    close: () => receiver.close?.(),
    register(a = agent()) {
      active.set(a.agentId, a);
      return a;
    },
    sign(a: Agent, from = '192.0.2.1', extra: string[] = []): SignedRequest {
      const body = '{"jsonrpc":"2.0"}';
      const headers = signRequest({
        method: 'POST',
        url: `${ORIGIN}/a2a/jsonrpc`,
        body,
        a2aExtensions: '',
        agentId: a.agentId,
        targetAgentId: SELLER,
        keyId: a.keyId,
        privateKey: a.privateKey,
        now: Math.floor(clock.ms / 1000),
      });
      return {
        method: 'POST',
        target: '/a2a/jsonrpc',
        rawHeaders: [...Object.entries({ host: 'localhost:4100', ...headers }).flat(), ...extra],
        body: Buffer.from(body),
        remoteAddress: from,
      };
    },
    async status(request: SignedRequest) {
      const outcome = await receiver.authenticate(request);
      if (outcome.ok) return 200;
      return outcome.kind === 'REFUSED' ? outcome.status : -32008;
    },
  };
}

/** The same forged request under another claimed Agent ID: no new signature is needed to flood. */
function relabel(request: SignedRequest, claimed: string, from: string): SignedRequest {
  const rawHeaders = [...request.rawHeaders];
  rawHeaders[rawHeaders.indexOf('aen-agent-id') + 1] = claimed;
  return { ...request, rawHeaders, remoteAddress: from };
}

describe('unverified callers', () => {
  it('one source gets a burst of 10, then 2 per second', async () => {
    const s = setup();
    const template = s.sign(agent());
    const send = () => s.status(relabel(template, randomUUIDv7(), '203.0.113.1'));
    const first = [];
    for (let i = 0; i < 15; i++) first.push(await send());
    expect(first.filter((x) => x === 401)).toHaveLength(10);
    expect(first.filter((x) => x === 429)).toHaveLength(5);
    s.advance(1000);
    expect([await send(), await send(), await send()]).toEqual([401, 401, 429]);
  });

  it('new Agent IDs, keys and addresses do not raise the total of 20 plus 4 per second', async () => {
    const s = setup();
    for (let i = 0; i < 200; i++) await s.status(s.sign(agent(), `203.0.113.${i}`));
    expect(s.lookups).toHaveLength(20);
    s.advance(1000);
    for (let i = 0; i < 50; i++) await s.status(s.sign(agent(), `198.51.100.${i}`));
    expect(s.lookups).toHaveLength(24);
  });

  it.each([
    ['two addresses', ['203.0.113.1', '203.0.113.2']],
    ['twenty addresses', Array.from({ length: 20 }, (_, i) => `203.0.113.${i}`)],
  ])('a first contact gets through a flood from %s', async (_name, addresses) => {
    const s = setup();
    const template = s.sign(agent());
    for (let second = 0; second < 120; second++) {
      for (let i = 0; i < 100; i++)
        await s.status(
          relabel(template, randomUUIDv7(), addresses[i % addresses.length] as string),
        );
      s.advance(1000);
    }
    expect(await s.status(s.sign(s.register(), '192.0.2.1'))).toBe(200);
  });

  it('one IPv6 /64 counts as one source', async () => {
    const s = setup();
    const template = s.sign(agent());
    const results = [];
    for (let i = 0; i < 15; i++)
      results.push(await s.status(relabel(template, randomUUIDv7(), `2001:db8:1:2::${i + 1}`)));
    expect(results.filter((x) => x === 401)).toHaveLength(10);
    expect(await s.status(relabel(template, randomUUIDv7(), '2001:db8:1:3::1'))).toBe(401);
  });

  it('residual risk: a flood from many addresses still keeps a first contact out', async () => {
    const s = setup();
    const template = s.sign(agent());
    let next = 0;
    const flood = async () => {
      for (let i = 0; i < 100; i++) {
        next++;
        await s.status(relabel(template, randomUUIDv7(), `10.${next >> 8}.${next & 255}.1`));
      }
    };
    for (let second = 0; second < 30; second++) {
      await flood();
      s.advance(1000);
    }
    await flood();
    expect(await s.status(s.sign(s.register(), '192.0.2.1'))).toBe(429);
  });

  it('one flooding address leaves room for a never-seen caller', async () => {
    const s = setup();
    const template = s.sign(agent());
    for (let second = 0; second < 30; second++) {
      for (let i = 0; i < 50; i++) await s.status(relabel(template, randomUUIDv7(), '203.0.113.1'));
      s.advance(1000);
    }
    expect(await s.status(s.sign(s.register()))).toBe(200);
  });
});

describe('established callers', () => {
  it('AC-28: 1000 unauthenticated requests a second from 50 addresses for 60 s', async () => {
    const s = setup();
    const buyer = s.register();
    expect(await s.status(s.sign(buyer))).toBe(200);
    const real = [buyer.agentId, ...Array.from({ length: 10 }, () => randomUUIDv7())];
    const template = s.sign(agent());
    const unverifiedPerWindow: number[] = [];
    let accepted = 0;
    for (let second = 0; second < 60; second++) {
      const before = s.lookups.length;
      for (let i = 0; i < 1000; i++) {
        const claimed = i % 2 === 0 ? (real[i % real.length] as string) : randomUUIDv7();
        await s.status(relabel(template, claimed, `203.0.113.${i % 50}`));
      }
      unverifiedPerWindow[Math.floor(second / 10)] =
        (unverifiedPerWindow[Math.floor(second / 10)] ?? 0) + s.lookups.length - before;
      if ((await s.status(s.sign(buyer))) === 200) accepted++;
      s.advance(1000);
    }
    expect(accepted).toBe(60);
    expect(Math.max(...unverifiedPerWindow)).toBeLessThanOrEqual(60);
  }, 60_000);

  it('has its own limit of 10 plus 2 per second, and still needs a lookup every time', async () => {
    const s = setup();
    const buyer = s.register();
    await s.status(s.sign(buyer));
    const results = [];
    for (let i = 0; i < 12; i++) results.push(await s.status(s.sign(buyer)));
    expect(results.filter((x) => x === 200)).toHaveLength(10);
    expect(results.filter((x) => x === 429)).toHaveLength(2);
    expect(s.lookups).toHaveLength(11); // one per accepted request: the cache answers nothing
  });

  it('a bad signature from a held key is refused without a lookup or any budget', async () => {
    const s = setup();
    const buyer = s.register();
    await s.status(s.sign(buyer));
    const impostor = { ...agent(), agentId: buyer.agentId, keyId: buyer.keyId };
    for (let i = 0; i < 100; i++) expect(await s.status(s.sign(impostor))).toBe(401);
    expect(s.lookups).toHaveLength(1);
    expect(await s.status(s.sign(buyer))).toBe(200);
  });

  it('a random key ID cannot evict a caller, or spend its budget', async () => {
    const s = setup();
    const buyer = s.register();
    await s.status(s.sign(buyer));
    for (let i = 0; i < 100; i++)
      await s.status(s.sign({ ...agent(), agentId: buyer.agentId }, '203.0.113.1'));
    for (let i = 0; i < 10; i++) expect(await s.status(s.sign(buyer))).toBe(200);
  });

  it('a replay is refused without a lookup', async () => {
    const s = setup();
    const buyer = s.register();
    await s.status(s.sign(buyer));
    const request = s.sign(buyer);
    expect(await s.status(request)).toBe(200);
    for (let i = 0; i < 50; i++) expect(await s.status(request)).toBe(401);
    expect(s.lookups).toHaveLength(2);
    expect(s.events.at(-1)).toBe('REPLAYED');
  });

  it('simultaneous copies of one signed request make one lookup and one acceptance', async () => {
    const s = setup();
    const buyer = s.register();
    await s.status(s.sign(buyer));
    const release = s.hold();
    const request = s.sign(buyer);
    const all = Array.from({ length: 20 }, () => s.status(request));
    release();
    const results = await Promise.all(all);
    expect(results.filter((x) => x === 200)).toHaveLength(1);
    expect(results.filter((x) => x === 401)).toHaveLength(19);
    expect(s.lookups).toHaveLength(2);
  });

  it('simultaneous copies from a never-seen caller are accepted once', async () => {
    const s = setup();
    const request = s.sign(s.register());
    const results = await Promise.all(Array.from({ length: 5 }, () => s.status(request)));
    expect(results.filter((x) => x === 200)).toHaveLength(1);
  });

  it('slow lookups: at most 8 unverified are in flight, leaving 8 for established callers', async () => {
    const s = setup();
    const buyers = Array.from({ length: 4 }, () => s.register());
    for (const b of buyers) await s.status(s.sign(b));
    const release = s.hold();
    const flood = Array.from({ length: 30 }, (_, i) => s.status(s.sign(agent(), `203.0.113.${i}`)));
    const known = buyers.flatMap((b) => [s.status(s.sign(b)), s.status(s.sign(b))]);
    release();
    expect((await Promise.all(flood)).filter((x) => x === 401)).toHaveLength(8);
    expect(await Promise.all(known)).toEqual(Array(8).fill(200));
  });
});

describe('registered callers cannot take the whole budget (SEC-10)', () => {
  /** Makes each caller known to the receiver, in an owner group, without exhausting any budget. */
  async function meet(s: ReturnType<typeof setup>, callers: Agent[]) {
    for (const [i, caller] of callers.entries()) {
      expect(await s.status(s.sign(caller, `198.51.100.${i}`))).toBe(200);
      s.advance(1000);
    }
    s.advance(60_000);
  }

  /**
   * Every attacker sends five a second, ahead of the legitimate callers. Each legitimate caller sends
   * once in six seconds, inside the guaranteed rate. Counting starts after `warmUp` seconds.
   */
  async function attack(
    s: ReturnType<typeof setup>,
    attackers: Agent[],
    legitimate: Agent[],
    warmUp: number,
  ) {
    await meet(s, [...legitimate, ...attackers]);
    let sent = 0;
    let accepted = 0;
    for (let second = 0; second < warmUp + 60; second++) {
      for (const a of attackers) for (let i = 0; i < 5; i++) await s.status(s.sign(a));
      const caller = legitimate[(second / 3) % legitimate.length];
      if (caller !== undefined && second >= warmUp) {
        sent++;
        if ((await s.status(s.sign(caller, '192.0.2.200'))) === 200) accepted++;
      }
      s.advance(1000);
    }
    return { sent, accepted };
  }

  it('forty agents of one owner share one owner budget, from the first second', async () => {
    const s = setup();
    const attackers = Array.from({ length: 40 }, () =>
      s.register({ ...agent(), group: 'attacker-owner-group' }),
    );
    const { sent, accepted } = await attack(s, attackers, [s.register(), s.register()], 0);
    expect(sent).toBeGreaterThan(15);
    expect(accepted).toBe(sent);
  });

  it('fifteen busy owners cannot use the reserve of a quiet caller', async () => {
    const s = setup();
    const attackers = Array.from({ length: 15 }, () => s.register());
    const { sent, accepted } = await attack(s, attackers, [s.register(), s.register()], 20);
    expect(accepted).toBe(sent);
  });

  it('residual risk: a hundred busy owners still crowd a quiet caller out', async () => {
    const s = setup();
    const attackers = Array.from({ length: 100 }, () => s.register());
    const { sent, accepted } = await attack(s, attackers, [s.register(), s.register()], 20);
    expect(accepted).toBeLessThan(sent);
  });

  it('a Registry answer without an owner group gives each agent its own budget', async () => {
    const s = setup();
    const busy = s.register();
    await s.status(s.sign(busy));
    for (let i = 0; i < 40; i++) await s.status(s.sign(busy));
    expect(await s.status(s.sign(busy))).toBe(429);
    expect(await s.status(s.sign(s.register(), '192.0.2.2'))).toBe(200);
  });
});

describe('the cache never decides', () => {
  it('a revoked caller is refused on its next request and forgotten', async () => {
    const s = setup();
    const buyer = s.register();
    await s.status(s.sign(buyer));
    s.active.delete(buyer.agentId);
    expect(await s.status(s.sign(buyer))).toBe(401);
    expect(s.events.at(-1)).toBe('KEY_NOT_ACTIVE');
    expect(s.lookups).toHaveLength(2);
  });

  it('a key that is no longer ACTIVE is refused and its entry dropped', async () => {
    const s = setup();
    const buyer = s.register();
    await s.status(s.sign(buyer));
    const next = s.register({ ...agent(), agentId: buyer.agentId });
    expect(await s.status(s.sign(buyer))).toBe(401);
    expect(await s.status(s.sign(next))).toBe(200);
  });

  it('a restart clears held keys and budgets; replay protection stays', async () => {
    const s = setup();
    const buyer = s.register();
    const request = s.sign(buyer);
    await s.status(request);
    s.restart();
    expect(await s.status(request)).toBe(401); // the nonce is durable
    const impostor = { ...agent(), agentId: buyer.agentId, keyId: buyer.keyId };
    await s.status(s.sign(impostor));
    expect(s.lookups).toHaveLength(3); // with no held key, the Registry is asked again
  });

  it('entries expire after 15 idle minutes and the least recently used go first', () => {
    let ms = 0;
    const cache = createKeyCache({ maxEntries: 3 }, () => ms);
    const jwk = publicJwkOf(agent().privateKey);
    for (const id of ['a', 'b', 'c', 'd']) cache.put(id, 'k', jwk);
    expect(cache.size()).toBe(3);
    expect(cache.get('a', 'k')).toBeUndefined();
    expect(cache.get('d', 'other')).toBeUndefined();
    ms = 15 * 60 * 1000 - 1;
    expect(cache.get('b', 'k')).toEqual(jwk);
    ms += 1;
    expect(cache.get('b', 'k')).toBeUndefined();
  });

  it('source and caller buckets stay within their limits', () => {
    const controller = createAdmissionController({
      ...{ unverifiedPerSource: { capacity: 1, perSecond: 1 } },
      unverifiedTotal: { capacity: 1e6, perSecond: 1e6 },
      establishedPerCaller: { capacity: 1, perSecond: 1 },
      establishedTotal: { capacity: 1e6, perSecond: 1e6 },
      maxUnverifiedInFlight: 8,
      maxInFlight: 16,
      maxSources: 100,
      maxCallers: 10,
      unverifiedPriority: { capacity: 1, perSecond: 1 },
      establishedPriority: { capacity: 1, perSecond: 1 },
      reserve: 0.5,
    });
    for (let i = 0; i < 5000; i++) {
      const established = i % 2 === 0;
      const admitted = controller.admit({ established, caller: `c${i}`, source: `s${i}` });
      if (admitted.ok) admitted.release();
    }
    expect(controller.sizes()).toEqual({ sources: 100, callers: 10 });
  });
});

describe('source address', () => {
  const xff = '198.51.100.9, 203.0.113.5';
  it('ignores the header without a trusted proxy, or from an untrusted peer', () => {
    expect(createSourceResolver()('192.0.2.10', xff)).toBe('192.0.2.10');
    expect(createSourceResolver(['10.0.0.0/8'])('192.0.2.10', xff)).toBe('192.0.2.10');
  });
  it('takes the rightmost untrusted address from a trusted proxy', () => {
    const resolve = createSourceResolver(['10.0.0.0/8', '203.0.113.5']);
    expect(resolve('10.1.2.3', xff)).toBe('198.51.100.9');
    expect(resolve('::ffff:10.1.2.3', '2001:db8::1')).toBe('2001:db8::1');
  });
  it('falls back to the peer for a malformed or wholly trusted chain', () => {
    const resolve = createSourceResolver(['10.0.0.0/8']);
    expect(resolve('10.0.0.1', 'not-an-address')).toBe('10.0.0.1');
    expect(resolve('10.0.0.1', '10.0.0.2, 10.0.0.3')).toBe('10.0.0.1');
    expect(resolve(undefined, xff)).toBe('unknown');
  });
  it('refuses a configuration that would trust everyone or cannot be read', () => {
    for (const bad of ['0.0.0.0/0', '::/0', 'proxy.local', '10.0.0.0/33', '10.0.0.0/8/1'])
      expect(() => createSourceResolver([bad])).toThrow('trusted proxy');
  });
});

describe('refusal records', () => {
  it('stores 60 a minute, counts the rest by reason, and summarizes once', () => {
    let ms = 0;
    let written = 0;
    const summaries: RefusalSummary[] = [];
    const recorder = createRefusalRecorder({
      writeSummary: (s) => summaries.push(s),
      now: () => ms,
    });
    for (let i = 0; i < 10_000; i++)
      recorder.record(i % 2 === 0 ? 'SIGNATURE_INVALID' : 'ADMISSION_LIMITED', () => written++);
    expect(written).toBe(60);
    expect(summaries).toEqual([]);
    ms = 60_000;
    recorder.record('SIGNATURE_INVALID', () => written++);
    expect(written).toBe(61);
    expect(summaries).toEqual([
      { count: 9940, byReason: { SIGNATURE_INVALID: 4970, ADMISSION_LIMITED: 4970 } },
    ]);
    recorder.close();
    expect(summaries).toHaveLength(1);
  });

  it('the receiver keeps its own records within that bound', async () => {
    const s = setup();
    const template = s.sign(agent());
    for (let i = 0; i < 1000; i++) await s.status(relabel(template, randomUUIDv7(), '203.0.113.1'));
    s.close();
    expect(s.events).toHaveLength(60);
    expect(s.summaries.reduce((n, x) => n + x.count, 0)).toBe(940);
    // The first 10 lookups are refusals stored individually, so only the 429s are left to count.
    expect(Object.keys(s.summaries[0]?.byReason ?? {})).toEqual(['ADMISSION_LIMITED']);
  });
});
