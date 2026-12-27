// SPDX-License-Identifier: Apache-2.0
// External-network guard for all automated tests (T006, R-20, Constitution VIII).
// Any attempt to open a TCP/TLS connection to a non-loopback host, or to resolve a
// non-localhost name through node:dns, fails immediately with ExternalNetworkBlockedError.
// Unix-domain sockets (for example the Docker socket used by Testcontainers) and loopback
// addresses stay allowed so that local fixtures and containers keep working.
import dns from 'node:dns';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';

export class ExternalNetworkBlockedError extends Error {
  public readonly target: string;

  public constructor(target: string) {
    super(`External network access is blocked in tests (attempted: ${target})`);
    this.name = 'ExternalNetworkBlockedError';
    this.target = target;
  }
}

const INSTALLED = Symbol.for('aen.registry.noExternalNetwork.installed');

export function isLoopbackHost(host: string): boolean {
  const h = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (h === 'localhost') return true;
  if (h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  const mapped = h.startsWith('::ffff:') ? h.slice('::ffff:'.length) : h;
  if (net.isIPv4(mapped)) return mapped.split('.')[0] === '127';
  return false;
}

type ConnectArgs = unknown[];

function describeTarget(args: ConnectArgs): { allowed: boolean; target: string } {
  const [first, second] = args;
  // net.connect()/tls.connect() pass their normalized arguments to Socket#connect as an array.
  if (Array.isArray(first)) return describeTarget(first as ConnectArgs);
  if (typeof first === 'string' && Number.isNaN(Number(first))) {
    // connect(path[, cb]) → Unix-domain socket or named pipe.
    return { allowed: true, target: first };
  }
  if (first !== null && typeof first === 'object') {
    const opts = first as { path?: unknown; host?: unknown; port?: unknown };
    if (typeof opts.path === 'string') return { allowed: true, target: opts.path };
    const host = typeof opts.host === 'string' ? opts.host : 'localhost';
    return { allowed: isLoopbackHost(host), target: `${host}:${String(opts.port)}` };
  }
  const host = typeof second === 'string' ? second : 'localhost';
  return { allowed: isLoopbackHost(host), target: `${host}:${String(first)}` };
}

type LookupFn = (
  hostname: string,
  options: unknown,
  callback: (...cbArgs: unknown[]) => void,
) => void;

function connectOptions(args: ConnectArgs): { lookup?: unknown } | null {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  return first !== null && typeof first === 'object' ? (first as { lookup?: unknown }) : null;
}

function loopbackOnlyLookup(lookup: LookupFn, target: string): LookupFn {
  return (hostname, options, callback) => {
    lookup(hostname, options, (err: unknown, address: unknown, family: unknown) => {
      if (err) {
        callback(err, address, family);
        return;
      }
      const addresses = Array.isArray(address)
        ? (address as { address: string }[]).map((a) => a.address)
        : [String(address)];
      if (addresses.length === 0 || !addresses.every((a) => isLoopbackHost(a))) {
        callback(
          new ExternalNetworkBlockedError(`${target} -> ${addresses.join(',')}`),
          address,
          family,
        );
        return;
      }
      callback(null, address, family);
    });
  };
}

function hostnameOf(args: unknown[]): string {
  return typeof args[0] === 'string' ? args[0] : '';
}

export function installNoExternalNetworkGuard(): void {
  const registry = globalThis as Record<symbol, unknown>;
  if (registry[INSTALLED] === true) return;
  registry[INSTALLED] = true;

  const originalConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: ConnectArgs) {
    const { allowed, target } = describeTarget(args);
    if (!allowed) {
      // A connection to a hostname is allowed only when the caller supplies its own `lookup` (as the
      // Registry's pinned egress connector does). The lookup is wrapped so that every address it
      // returns must be loopback; anything else fails before a socket is opened.
      const options = connectOptions(args);
      if (options && typeof options.lookup === 'function') {
        options.lookup = loopbackOnlyLookup(options.lookup as LookupFn, target);
        return (originalConnect as (...a: ConnectArgs) => net.Socket).apply(this, args);
      }
      throw new ExternalNetworkBlockedError(target);
    }
    return (originalConnect as (...a: ConnectArgs) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;

  const blockName = (hostname: string): boolean => !isLoopbackHost(hostname);

  const originalLookup = dns.lookup;
  (dns as { lookup: unknown }).lookup = function guardedLookup(...args: unknown[]) {
    const hostname = hostnameOf(args);
    if (blockName(hostname)) {
      const callback = args.find((a) => typeof a === 'function') as
        ((err: Error) => void) | undefined;
      const error = new ExternalNetworkBlockedError(`dns.lookup ${hostname}`);
      if (callback) {
        process.nextTick(() => callback(error));
        return undefined;
      }
      throw error;
    }
    return (originalLookup as (...a: unknown[]) => unknown).apply(dns, args);
  };

  const originalPromiseLookup = dns.promises.lookup;
  (dns.promises as { lookup: unknown }).lookup = async function guardedPromiseLookup(
    ...args: unknown[]
  ) {
    const hostname = hostnameOf(args);
    if (blockName(hostname))
      throw new ExternalNetworkBlockedError(`dns.promises.lookup ${hostname}`);
    return (originalPromiseLookup as (...a: unknown[]) => Promise<unknown>).apply(
      dns.promises,
      args,
    );
  };

  // Every resolver query (TXT, A, AAAA, …) goes to a real DNS server, so all are blocked.
  const resolverMethods = Object.getOwnPropertyNames(dns.Resolver.prototype).filter(
    (name) => name.startsWith('resolve') || name === 'reverse',
  );
  const blockResolver = (target: object, label: string): void => {
    for (const name of resolverMethods) {
      if (typeof (target as Record<string, unknown>)[name] !== 'function') continue;
      (target as Record<string, unknown>)[name] = function blockedResolve(...args: unknown[]) {
        const error = new ExternalNetworkBlockedError(`${label}.${name} ${hostnameOf(args)}`);
        const callback = args.find((a) => typeof a === 'function') as
          ((err: Error) => void) | undefined;
        if (callback) {
          process.nextTick(() => callback(error));
          return undefined;
        }
        return Promise.reject(error);
      };
    }
  };
  blockResolver(dns, 'dns');
  blockResolver(dns.promises, 'dns.promises');
  blockResolver(dns.Resolver.prototype, 'dns.Resolver');
  blockResolver(dns.promises.Resolver.prototype, 'dns.promises.Resolver');

  syncBuiltinESMExports();
}
