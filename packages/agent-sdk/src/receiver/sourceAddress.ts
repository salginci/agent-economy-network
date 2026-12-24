// The source address of a request (D-055 specification §10.5; D-065). X-Forwarded-For is read only when
// the socket peer is a configured trusted proxy; a client cannot choose its own address otherwise.
import { BlockList, isIP } from 'node:net';
import { ConfigError } from '../errors.js';

const unmap = (address: string): string =>
  address.toLowerCase().startsWith('::ffff:') && isIP(address.slice(7)) === 4
    ? address.slice(7)
    : address;

const family = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4');

export type SourceResolver = (peer: string | undefined, forwardedFor: string | undefined) => string;

/** `trustedProxies`: CIDR ranges or single addresses. Empty (the default) trusts no header. */
export function createSourceResolver(trustedProxies: readonly string[] = []): SourceResolver {
  const trusted = new BlockList();
  for (const entry of trustedProxies) {
    const [address = '', prefix, extra] = entry.trim().split('/');
    const version = isIP(address);
    const bits = prefix === undefined ? (version === 6 ? 128 : 32) : Number(prefix);
    if (
      version === 0 ||
      extra !== undefined ||
      !/^\d{1,3}$/.test(String(bits)) ||
      bits > (version === 6 ? 128 : 32) ||
      bits === 0
    )
      throw new ConfigError('A trusted proxy must be an IP address or a CIDR range other than /0');
    trusted.addSubnet(address, bits, family(address));
  }
  const isTrusted = (address: string) => trusted.check(address, family(address));

  return (peer, forwardedFor) => {
    const socket = unmap(peer ?? '');
    if (isIP(socket) === 0) return 'unknown';
    if (forwardedFor === undefined || !isTrusted(socket)) return socket;
    // Rightmost first: each trusted proxy appends the address it saw.
    const hops = forwardedFor.split(',').map((h) => unmap(h.trim()));
    for (let i = hops.length - 1; i >= 0; i--) {
      const hop = hops[i] as string;
      if (isIP(hop) === 0) return socket;
      if (!isTrusted(hop)) return hop;
    }
    return socket;
  };
}
