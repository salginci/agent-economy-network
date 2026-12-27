// SPDX-License-Identifier: Apache-2.0
// T074: US-003 scenario 5 — keyset traversal under concurrent change, and cursor integrity
// (FR-008, R-09, D-017).
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertActiveAgent, tombstone } from '../../support/fixtures.js';
import { startPostgres, type TestDatabase } from '../../support/postgres.js';
import { buildRegistryTestApp, type RegistryTestApp } from '../../support/registryApp.js';

let db: TestDatabase;
let t: RegistryTestApp;
let ip = 0;
const key = randomBytes(32);

beforeAll(async () => {
  db = await startPostgres();
  // A generous public-read policy so traversals are not rate limited.
  t = await buildRegistryTestApp(db, {
    cursorSigningKey: key,
    ratePolicies: { public_read_ip: [{ limit: 10_000, windowSeconds: 60 }] },
  });
});

afterAll(async () => {
  await t?.close();
  await db?.stop();
});

type Page = { data: { agentId: string }[]; nextCursor: string | null };

async function page(query: string): Promise<{ status: number; body: Page & { code?: string } }> {
  const res = await t.app.inject({
    method: 'GET',
    url: `/v1/agents${query}`,
    remoteAddress: `198.51.100.${(++ip % 200) + 1}`,
  });
  return { status: res.statusCode, body: res.json() as Page & { code?: string } };
}

describe('keyset traversal consistency (R-09)', () => {
  it('pages in ascending agent_id order without duplicates for a static set', async () => {
    const created: string[] = [];
    for (let i = 0; i < 11; i++)
      created.push(
        (await insertActiveAgent(db.pool, { skills: [{ id: 'static-set', tags: ['static'] }] }))
          .agentId,
      );
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const { status, body } = await page(
        `?skillId=static-set&limit=4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(status).toBe(200);
      expect(body.data.length).toBeLessThanOrEqual(4);
      seen.push(...body.data.map((a) => a.agentId));
      cursor = body.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual([...created].sort());
  });

  it('never returns duplicates and keeps order while agents activate and deactivate between pages', async () => {
    const initial: string[] = [];
    for (let i = 0; i < 12; i++)
      initial.push(
        (await insertActiveAgent(db.pool, { skills: [{ id: 'churn', tags: ['churn'] }] })).agentId,
      );
    const sorted = [...initial].sort();
    const seen: string[] = [];
    let cursor: string | null = null;
    let round = 0;
    const deactivatedAhead: string[] = [];
    const activatedLater: string[] = [];
    do {
      const { status, body } = await page(
        `?skillId=churn&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(status).toBe(200);
      seen.push(...body.data.map((a) => a.agentId));
      cursor = body.nextCursor;
      // Between pages: deactivate an agent that has not been returned yet, and activate a new one.
      const notSeen = sorted.filter((id) => !seen.includes(id) && !deactivatedAhead.includes(id));
      if (notSeen.length > 1 && round < 2) {
        const victim = notSeen[notSeen.length - 1] as string;
        await tombstone(db.pool, victim);
        deactivatedAhead.push(victim);
      }
      if (round < 2)
        activatedLater.push(
          (await insertActiveAgent(db.pool, { skills: [{ id: 'churn', tags: ['churn'] }] }))
            .agentId,
        );
      round++;
    } while (cursor !== null);
    expect(new Set(seen).size).toBe(seen.length); // no duplicates
    expect(seen).toEqual([...seen].sort()); // stable ascending order
    for (const gone of deactivatedAhead) expect(seen).not.toContain(gone); // stopped being ACTIVE → absent
    // UUIDv7 ids created later sort after the cursor, so agents activated mid-traversal appear.
    for (const fresh of activatedLater) expect(seen).toContain(fresh);
  });

  it('reflects concurrent writers without errors or duplicates (parallel traversal and churn)', async () => {
    for (let i = 0; i < 15; i++)
      await insertActiveAgent(db.pool, { skills: [{ id: 'parallel', tags: ['p'] }] });
    const traverse = async (): Promise<string[]> => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const { status, body } = await page(
          `?tag=p&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        expect(status).toBe(200);
        seen.push(...body.data.map((a) => a.agentId));
        cursor = body.nextCursor;
      } while (cursor !== null);
      return seen;
    };
    const churn = (async () => {
      for (let i = 0; i < 5; i++) {
        const a = await insertActiveAgent(db.pool, { skills: [{ id: 'parallel', tags: ['p'] }] });
        if (i % 2 === 0) await tombstone(db.pool, a.agentId);
      }
    })();
    const [a, b] = await Promise.all([traverse(), traverse(), churn]);
    for (const seen of [a, b]) {
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual([...seen].sort());
    }
  });
});

describe('cursor integrity (D-017)', () => {
  it('rejects a cursor reused with different filters', async () => {
    for (let i = 0; i < 3; i++)
      await insertActiveAgent(db.pool, { skills: [{ id: 'bound', tags: ['bound'] }] });
    const first = await page('?skillId=bound&limit=1');
    const cursor = encodeURIComponent(first.body.nextCursor as string);
    for (const q of [
      `?skillId=other&limit=1&cursor=${cursor}`,
      `?limit=1&cursor=${cursor}`,
      `?skillId=bound&tag=bound&limit=1&cursor=${cursor}`,
    ]) {
      const res = await page(q);
      expect(res.status, q).toBe(400);
      expect(res.body.code).toBe('INVALID_CURSOR');
    }
    // The same filters with a different page size are fine (the size is not part of the binding).
    expect((await page(`?skillId=bound&limit=2&cursor=${cursor}`)).status).toBe(200);
  });

  it('rejects tampered, forged, truncated and foreign-key cursors with an identical 400', async () => {
    await insertActiveAgent(db.pool, { skills: [{ id: 'tamper', tags: ['tamper'] }] });
    await insertActiveAgent(db.pool, { skills: [{ id: 'tamper', tags: ['tamper'] }] });
    const real = (await page('?skillId=tamper&limit=1')).body.nextCursor as string;
    const [body, sig] = real.split('.') as [string, string];
    const other = await buildRegistryTestApp(db, {
      ratePolicies: { public_read_ip: [{ limit: 10_000, windowSeconds: 60 }] },
    });
    const foreign = (
      (
        await other.app.inject({
          method: 'GET',
          url: '/v1/agents?skillId=tamper&limit=1',
          remoteAddress: '198.51.100.250',
        })
      ).json() as Page
    ).nextCursor as string;
    await other.close();
    const forgedPayload = Buffer.from(
      JSON.stringify({ v: 1, a: '00000000-0000-7000-8000-000000000000', f: 'x' }),
    ).toString('base64url');
    const bodies = new Set<string>();
    for (const bad of [
      `${forgedPayload}.${sig}`,
      `${body}.${sig.slice(0, -2)}`,
      body,
      foreign,
      'garbage',
      `${body}.${sig}.extra`,
    ]) {
      const res = await t.app.inject({
        method: 'GET',
        url: `/v1/agents?skillId=tamper&limit=1&cursor=${encodeURIComponent(bad)}`,
        remoteAddress: '198.51.100.251',
      });
      expect(res.statusCode, bad).toBe(400);
      bodies.add(res.body);
    }
    expect(bodies.size).toBe(1);
    expect(JSON.parse([...bodies][0] as string)).toEqual({
      type: expect.any(String),
      title: 'Invalid pagination cursor',
      status: 400,
      code: 'INVALID_CURSOR',
    });
  });
});
