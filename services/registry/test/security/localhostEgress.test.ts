// SPDX-License-Identifier: Apache-2.0
// T047: local-development localhost egress (FR-022, R-06, D-014).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/config.js';
import { EgressError } from '../../src/egress/errors.js';
import { createLocalhostFetcher } from '../../src/egress/localhostFetcher.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { TestResolver } from '../support/testResolver.js';

const localConfig = loadConfig({
  AEN_ENVIRONMENT_PROFILE: 'test',
  AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
});
let agent: FixtureServer;
let other: FixtureServer;

beforeAll(async () => {
  agent = await startHttpFixture(() => jsonResponse(buildCard('http://localhost')));
  other = await startHttpFixture(() => jsonResponse(buildCard('http://localhost')));
});

afterAll(async () => {
  await agent?.close();
  await other?.close();
});

async function codeOf(p: Promise<unknown>): Promise<string> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  if (!(e instanceof EgressError)) throw new Error(`expected EgressError, got ${String(e)}`);
  return e.code;
}

const target = () => ({ canonicalOrigin: `http://localhost:${agent.port}`, host: 'localhost' });

describe('localhost egress', () => {
  it('fetches from http://localhost:<port> when localhost resolves to loopback', async () => {
    const r = new TestResolver().setAddresses('localhost', [{ address: '127.0.0.1', family: 4 }]);
    const card = await createLocalhostFetcher(localConfig, {
      resolve: (h) => r.lookupAll(h),
    }).fetch(target());
    expect(JSON.parse(card.body.toString())).toMatchObject({ name: 'Fixture Market Agent' });
  });

  it('reaches an IPv4-only loopback server with the default resolver', async () => {
    const card = await createLocalhostFetcher(localConfig).fetch(target());
    expect(JSON.parse(card.body.toString())).toMatchObject({ name: 'Fixture Market Agent' });
  });

  it('refuses when localhost resolves to any non-loopback address', async () => {
    for (const answer of [
      [{ address: '10.0.0.5', family: 4 as const }],
      [
        { address: '127.0.0.1', family: 4 as const },
        { address: '192.168.1.10', family: 4 as const },
      ],
      [{ address: '::ffff:127.0.0.1', family: 6 as const }],
    ]) {
      const r = new TestResolver().setAddresses('localhost', answer);
      expect(
        await codeOf(
          createLocalhostFetcher(localConfig, { resolve: (h) => r.lookupAll(h) }).fetch(target()),
        ),
      ).toBe('LOCALHOST_NOT_LOOPBACK');
    }
  });

  it('never follows a redirect, so a fetch cannot leave loopback', async () => {
    agent.setHandler(() => ({
      status: 302,
      headers: { location: `http://localhost:${other.port}/` },
    }));
    try {
      const hits = other.hits.length;
      const r = new TestResolver().setAddresses('localhost', [{ address: '127.0.0.1', family: 4 }]);
      expect(
        await codeOf(
          createLocalhostFetcher(localConfig, { resolve: (h) => r.lookupAll(h) }).fetch(target()),
        ),
      ).toBe('REDIRECT_NOT_ALLOWED');
      expect(other.hits.length).toBe(hits);
    } finally {
      agent.setHandler(() => jsonResponse(buildCard('http://localhost')));
    }
  });

  it('refuses any host other than localhost', async () => {
    const r = new TestResolver().setAddresses('dev.shop-demo.net', [
      { address: '127.0.0.1', family: 4 },
    ]);
    const fetcher = createLocalhostFetcher(localConfig, { resolve: (h) => r.lookupAll(h) });
    expect(
      await codeOf(
        fetcher.fetch({
          canonicalOrigin: 'http://dev.shop-demo.net:8080',
          host: 'dev.shop-demo.net',
        }),
      ),
    ).toBe('LOCALHOST_NOT_LOOPBACK');
  });

  it('cannot be constructed in production, staging, or without local mode', () => {
    for (const profile of ['production', 'staging']) {
      expect(() =>
        createLocalhostFetcher(
          loadConfig({ AEN_ENVIRONMENT_PROFILE: profile, AEN_LOCAL_DEVELOPMENT_ENABLED: 'true' }),
        ),
      ).toThrow();
    }
    expect(() =>
      createLocalhostFetcher(loadConfig({ AEN_ENVIRONMENT_PROFILE: 'local' })),
    ).toThrow();
  });
});
