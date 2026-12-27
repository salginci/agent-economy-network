// SPDX-License-Identifier: Apache-2.0
// T061: secrets sweep (FR-026). After full negotiations, no owner credential, agent token, JWS
// fragment or private key appears in either store (database and WAL files), any export, the timeline
// output, or the captured logs of the issuer, the Market Agent and the Personal Agent.
import { readFileSync, existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runEventsCommand } from '../../src/cli/eventsCommand.js';
import { runNegotiateCommand } from '../../src/cli/negotiateCommand.js';
import { runTimelineCommand } from '../../src/cli/timelineCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

let h: Harness;
const outputs: string[] = [];
const known: string[] = [];

beforeAll(async () => {
  h = await startHarness();
  await putProduct(h, 's-agree', { listPriceCents: 1000, floorPriceCents: 800 });
  await putProduct(h, 's-none', { listPriceCents: 1000, floorPriceCents: 800 });
  const store = openPersonalStore(h.personal.config);
  setLimit(store, { productId: 's-agree', currency: 'USD', targetCents: 800, maxCents: 900 });
  setLimit(store, { productId: 's-none', currency: 'USD', targetCents: 500, maxCents: 700 });
  store.close();
  const io = {
    stdout: (t: string) => outputs.push(t),
    stderr: (t: string) => outputs.push(t),
    shellEnv: {},
  };
  for (const product of ['s-agree', 's-none']) {
    expect(
      await runNegotiateCommand(
        ['--config', h.personal.configPath, '--product', product, '--quantity', '1'],
        io,
      ),
    ).toBe(0);
  }
  const m: string[] = [];
  const p: string[] = [];
  await runEventsCommand(['--config', h.market.configPath, 'export'], {
    ...io,
    stdout: (t) => m.push(t),
  });
  await runEventsCommand(['--config', h.personal.configPath, 'export'], {
    ...io,
    stdout: (t) => p.push(t),
  });
  writeFileSync(path.join(h.dir, 'm.ndjson'), m.join(''));
  writeFileSync(path.join(h.dir, 'p.ndjson'), p.join(''));
  outputs.push(m.join(''), p.join(''));
  await runTimelineCommand([path.join(h.dir, 'm.ndjson'), path.join(h.dir, 'p.ndjson')], io);
  // Known secret values to look for verbatim.
  known.push(
    (await h.ownerCredential(h.personal.ownerSubject)).slice(7),
    (await h.ownerCredential(h.market.ownerSubject)).slice(7),
    ...privateKeyText(h.personal.agentId),
  );
  const personalCredential = h.personal.config.ownerCredential?.reveal();
  if (personalCredential !== undefined) known.push(personalCredential.replace(/^Bearer\s+/i, ''));
});
afterAll(async () => h?.close());

/** The private key in the forms it could leak in: the JWK `d` and the PEM body. */
function privateKeyText(agentId: string): string[] {
  const key = h.keys.get(agentId)?.privateKey;
  if (key === undefined) throw new Error('no key');
  const pem = key.export({ type: 'pkcs8', format: 'pem' }) as string;
  return [String(key.export({ format: 'jwk' }).d), pem.split('\n')[1] as string];
}

const JWS = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const SECRET_SHAPES = [
  JWS,
  /aen=:[A-Za-z0-9+/]{86}==:/,
  /nonce="[A-Za-z0-9_-]{22}/,
  /Bearer\s+[A-Za-z0-9._~+/-]{8,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /"d"\s*:\s*"/,
];

function assertClean(label: string, text: string): void {
  for (const shape of SECRET_SHAPES)
    expect(shape.test(text), `${label} matches ${String(shape)}`).toBe(false);
  for (const secret of known) {
    expect(text.includes(secret), `${label} contains a known secret`).toBe(false);
    // also the signature part alone (a JWS fragment)
    const sig = secret.split('.')[2];
    if (sig !== undefined && sig.length > 16)
      expect(text.includes(sig), `${label} contains a JWS fragment`).toBe(false);
  }
}

describe('FR-026: no secrets anywhere', () => {
  it('in both stores, including their WAL files', () => {
    for (const file of [h.market.config.storePath, h.personal.config.storePath]) {
      for (const f of [file, `${file}-wal`]) {
        if (existsSync(f)) assertClean(f, readFileSync(f).toString('latin1'));
      }
    }
  });

  it('in the exports, the negotiate output and the timeline output', () => {
    expect(outputs.join('\n')).toMatch(/NEGOTIATION_FINISHED/);
    assertClean('CLI output', outputs.join('\n'));
  });

  it('in the captured logs of every agent process', () => {
    const logs = {
      market: h.market.logs.text(),
      personal: h.personal.logs.text(),
    };
    expect(logs.market).toMatch(/incoming request/); // the logs are real and non-empty
    for (const [name, text] of Object.entries(logs)) assertClean(`${name} log`, text);
  });
});
