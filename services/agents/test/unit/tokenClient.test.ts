// T037 (US5): Personal Agent token client (C-012, D-036). Obtains a token with the owner credential,
// reuses it until fewer than 30 s remain, refreshes, and maps a refusal to TOKEN_REFUSED.
import { describe, expect, it } from 'vitest';
import { TokenClient } from '../../src/personal/tokenClient.js';
import { Secret } from '../../src/shared/config.js';
import { EgressError, type Egress, type EgressRequest } from '../../src/shared/egress.js';

const SELF = '0193f4e0-0000-7000-8000-0000000000e1';
const AUD = '0193f4e0-0000-7000-8000-0000000000e2';

function issuer(
  responses: { status: number; body?: unknown }[],
): Egress & { calls: EgressRequest[] } {
  const calls: EgressRequest[] = [];
  let i = 0;
  return {
    calls,
    request(input) {
      calls.push(input);
      const r = responses[Math.min(i++, responses.length - 1)] as {
        status: number;
        body?: unknown;
      };
      return Promise.resolve({
        statusCode: r.status,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(r.body ?? {})),
      });
    },
  };
}

const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
const tokenAt = (n: number, expiresAtMs: number) => ({
  status: 200,
  body: {
    token: `header.payload${n}.signature`,
    tokenType: 'Bearer',
    expiresAt: new Date(expiresAtMs).toISOString(),
  },
});

function client(egress: Egress, clock: { now: number }) {
  return new TokenClient({
    issuerUrl: 'http://localhost:8090',
    egress,
    agentId: SELF,
    ownerCredential: new Secret('Bearer owner-credential'),
    now: () => new Date(clock.now),
  });
}

describe('TokenClient', () => {
  it('requests a token with the owner credential for this agent and the audience', async () => {
    const e = issuer([tokenAt(1, t0 + 300_000)]);
    const r = await client(e, { now: t0 }).getToken(AUD);
    expect(r.ok && r.token.reveal()).toBe('header.payload1.signature');
    expect(e.calls).toHaveLength(1);
    expect(e.calls[0]).toMatchObject({
      method: 'POST',
      url: 'http://localhost:8090/v1/agent-tokens',
      headers: { authorization: 'Bearer owner-credential' },
    });
    expect(JSON.parse(e.calls[0]?.body ?? '')).toEqual({ agentId: SELF, audienceAgentId: AUD });
  });

  it('reuses the token until fewer than 30 s remain, then refreshes', async () => {
    const clock = { now: t0 };
    const e = issuer([tokenAt(1, t0 + 300_000), tokenAt(2, t0 + 600_000)]);
    const c = client(e, clock);
    expect((await c.getToken(AUD)).ok).toBe(true);
    clock.now = t0 + 269_000; // 31 s remain
    const reused = await c.getToken(AUD);
    expect(reused.ok && reused.token.reveal()).toBe('header.payload1.signature');
    expect(e.calls).toHaveLength(1);
    clock.now = t0 + 270_001; // fewer than 30 s remain
    const refreshed = await c.getToken(AUD);
    expect(refreshed.ok && refreshed.token.reveal()).toBe('header.payload2.signature');
    expect(e.calls).toHaveLength(2);
  });

  it('keeps tokens per audience', async () => {
    const e = issuer([tokenAt(1, t0 + 300_000), tokenAt(2, t0 + 300_000)]);
    const c = client(e, { now: t0 });
    await c.getToken(AUD);
    await c.getToken('0193f4e0-0000-7000-8000-0000000000e3');
    expect(e.calls).toHaveLength(2);
  });

  it('maps refusals to TOKEN_REFUSED and an unavailable issuer to ISSUER_UNAVAILABLE', async () => {
    for (const status of [400, 401, 403]) {
      expect(
        await client(issuer([{ status, body: { code: 'X' } }]), { now: t0 }).getToken(AUD),
      ).toEqual({
        ok: false,
        reason: 'TOKEN_REFUSED',
      });
    }
    expect(await client(issuer([{ status: 503 }]), { now: t0 }).getToken(AUD)).toEqual({
      ok: false,
      reason: 'ISSUER_UNAVAILABLE',
    });
    const failing: Egress = { request: () => Promise.reject(new EgressError('CONNECT_FAILED')) };
    expect(await client(failing, { now: t0 }).getToken(AUD)).toEqual({
      ok: false,
      reason: 'ISSUER_UNAVAILABLE',
    });
    expect(
      await client(issuer([{ status: 200, body: { token: 1 } }]), { now: t0 }).getToken(AUD),
    ).toEqual({
      ok: false,
      reason: 'ISSUER_UNAVAILABLE',
    });
  });

  it('never exposes the token through conversion', async () => {
    const r = await client(issuer([tokenAt(1, t0 + 300_000)]), { now: t0 }).getToken(AUD);
    expect(r.ok && JSON.stringify(r)).not.toContain('payload1');
  });
});
