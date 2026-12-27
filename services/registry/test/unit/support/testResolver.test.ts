// SPDX-License-Identifier: Apache-2.0
// T033: the controllable test resolver (R-15, R-20).
import { describe, expect, it } from 'vitest';
import { TestResolver } from '../../support/testResolver.js';

describe('TestResolver', () => {
  it('replays scripted answer sequences to simulate DNS rebinding', async () => {
    const r = new TestResolver().setAddresses(
      'rebind.test',
      [{ address: '198.51.100.10', family: 4 }],
      [{ address: '10.0.0.5', family: 4 }],
    );
    expect(await r.lookupAll('rebind.test')).toEqual([{ address: '198.51.100.10', family: 4 }]);
    expect(await r.lookupAll('REBIND.test')).toEqual([{ address: '10.0.0.5', family: 4 }]);
    expect(await r.lookupAll('rebind.test')).toEqual([{ address: '10.0.0.5', family: 4 }]); // last repeats
    expect(r.lookupCount('rebind.test')).toBe(3);
  });

  it('offers a dns.lookup-compatible callback form, including { all: true }', async () => {
    const r = new TestResolver().setAddresses('localhost', [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ]);
    const single = await new Promise<[string, number | undefined]>((resolve, reject) =>
      r.lookup('localhost', {}, (err, address, family) =>
        err ? reject(err) : resolve([address as string, family]),
      ),
    );
    expect(single).toEqual(['127.0.0.1', 4]);
    const all = await new Promise((resolve, reject) =>
      r.lookup('localhost', { all: true }, (err, address) =>
        err ? reject(err) : resolve(address),
      ),
    );
    expect(all).toEqual([
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ]);
  });

  it('fails unknown names with ENOTFOUND and serves scripted TXT records', async () => {
    const r = new TestResolver().setTxt('_aen-verification.agent.test', [
      ['aen-verification=', 'abc'],
    ]);
    await expect(r.lookupAll('unknown.test')).rejects.toMatchObject({ code: 'ENOTFOUND' });
    expect(await r.resolveTxt('_aen-verification.agent.test')).toEqual([
      ['aen-verification=', 'abc'],
    ]);
    await expect(r.resolveTxt('_aen-verification.other.test')).rejects.toMatchObject({
      code: 'ENODATA',
    });
    expect(r.calls.map((c) => c.kind)).toEqual(['lookup', 'resolveTxt', 'resolveTxt']);
  });
});
