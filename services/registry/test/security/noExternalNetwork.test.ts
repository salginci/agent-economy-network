// SPDX-License-Identifier: Apache-2.0
// Proves the external-network guard (T006, R-20) blocks real outbound access
// while keeping loopback and Unix-domain sockets usable.
import dns from 'node:dns';
import { lookup as namedLookup } from 'node:dns/promises';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { ExternalNetworkBlockedError, isLoopbackHost } from '../support/noExternalNetwork.js';

describe('external-network guard', () => {
  it('classifies loopback hosts', () => {
    for (const h of ['localhost', '127.0.0.1', '127.8.9.10', '::1', '[::1]', '::ffff:127.0.0.1']) {
      expect(isLoopbackHost(h)).toBe(true);
    }
    for (const h of ['203.0.113.10', '10.0.0.1', '::ffff:10.0.0.1', 'market.shop-demo.net', '']) {
      expect(isLoopbackHost(h)).toBe(false);
    }
  });

  it('blocks TCP connections to non-loopback addresses before any packet is sent', () => {
    expect(() => net.connect({ host: '203.0.113.10', port: 80 })).toThrow(
      ExternalNetworkBlockedError,
    );
    expect(() => net.connect(443, '198.51.100.7')).toThrow(ExternalNetworkBlockedError);
    expect(() => new net.Socket().connect({ host: '192.0.2.1', port: 80 })).toThrow(
      ExternalNetworkBlockedError,
    );
  });

  it('blocks DNS lookups and resolver queries for external names', async () => {
    await expect(dns.promises.lookup('guard-check.invalid')).rejects.toBeInstanceOf(
      ExternalNetworkBlockedError,
    );
    await expect(namedLookup('guard-check.invalid')).rejects.toBeInstanceOf(
      ExternalNetworkBlockedError,
    );
    await expect(
      new dns.promises.Resolver().resolveTxt('_aen-verification.guard-check.invalid'),
    ).rejects.toBeInstanceOf(ExternalNetworkBlockedError);
    await expect(
      new Promise((resolve, reject) =>
        dns.lookup('guard-check.invalid', (err) => (err ? reject(err) : resolve(undefined))),
      ),
    ).rejects.toBeInstanceOf(ExternalNetworkBlockedError);
  });

  it('blocks global fetch to external hosts', async () => {
    const error = await fetch('https://203.0.113.10/').then(
      () => undefined,
      (e: unknown) => e,
    );
    const chain: unknown[] = [];
    for (let e: unknown = error; e instanceof Error; e = e.cause) chain.push(e);
    expect(chain.some((e) => e instanceof ExternalNetworkBlockedError)).toBe(true);
  });

  it('allows a hostname connection only through a custom lookup that returns loopback addresses', async () => {
    const server = net.createServer((socket) => socket.end('pinned'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    const viaLookup = (address: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = net.connect({
          host: 'pinned.shop-demo.net',
          port,
          lookup: (
            _h: string,
            o: { all?: boolean },
            cb: (e: Error | null, a: unknown, f?: number) => void,
          ) => (o.all ? cb(null, [{ address, family: 4 }]) : cb(null, address, 4)),
        } as net.NetConnectOpts);
        let buf = '';
        socket.on('data', (c) => (buf += c.toString()));
        socket.on('end', () => resolve(buf));
        socket.on('error', reject);
      });
    expect(await viaLookup('127.0.0.1')).toBe('pinned');
    await expect(viaLookup('203.0.113.10')).rejects.toBeInstanceOf(ExternalNetworkBlockedError);
    expect(() => net.connect({ host: 'pinned.shop-demo.net', port })).toThrow(
      ExternalNetworkBlockedError,
    );
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('allows loopback connections to local fixture servers', async () => {
    const server = net.createServer((socket) => socket.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    const data = await new Promise<string>((resolve, reject) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      let buf = '';
      socket.on('data', (chunk) => (buf += chunk.toString()));
      socket.on('end', () => resolve(buf));
      socket.on('error', reject);
    });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(data).toBe('ok');
  });
});
