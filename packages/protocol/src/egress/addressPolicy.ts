// SPDX-License-Identifier: Apache-2.0
// Destination address classification (T054; FR-006, R-05, D-014).
// An address is permitted only if ALL of these hold (fail closed):
//   - it parses as an IPv4 or IPv6 address and ipaddr.js classifies it as plain `unicast`;
//   - it is not inside ANY block of the pinned IANA special-purpose registries whose
//     "Globally Reachable" value is anything other than exactly "True" (False, N/A, footnoted or
//     blank); a more specific "True" block inside a non-global block does not re-allow it;
//   - it is not inside the explicit AEN base deny list (research R-05, including multicast, which the
//     special-purpose registries do not list);
//   - it is not inside the AEN ADDITIONAL deny list (D-025): blocks IANA marks globally reachable that
//     AEN refuses as a conservative policy (anycast services, NAT64, overlay identifiers). Their verdict
//     reason is `aen-additional-deny`, never `iana-non-global`;
//   - ipaddr.js classifies it as plain `unicast` (a backstop for anything not listed above).
// IPv4-mapped IPv6 addresses (::ffff:0:0/96) are always denied.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ipaddr from 'ipaddr.js';

type Address = ipaddr.IPv4 | ipaddr.IPv6;
type Cidr = [Address, number];

const DATA_DIR = path.resolve(import.meta.dirname, 'data');

/** AEN deny list (research R-05), applied in addition to the IANA registries. */
export const AEN_DENY_LIST: readonly string[] = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '255.255.255.255/32',
  '::/128',
  '::1/128',
  '::ffff:0:0/96',
  '64:ff9b:1::/48',
  '100::/64',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
  '5f00::/16',
  'fc00::/7',
  'fe80::/10',
  'ff00::/8',
];

export interface AdditionalDenyEntry {
  readonly cidr: string;
  readonly source: string;
  readonly rationale: string;
}

/**
 * D-025: blocks IANA marks "Globally Reachable: True" that AEN denies for this feature. Source names
 * and RFCs are taken from the IANA special-purpose registries pinned in src/egress/data.
 */
export const AEN_ADDITIONAL_DENY_LIST: readonly AdditionalDenyEntry[] = [
  {
    cidr: '192.0.0.9/32',
    source: 'IANA IPv4: Port Control Protocol Anycast (RFC 7723)',
    rationale: 'protocol anycast',
  },
  {
    cidr: '192.0.0.10/32',
    source: 'IANA IPv4: TURN Anycast (RFC 8155)',
    rationale: 'protocol anycast',
  },
  {
    cidr: '192.31.196.0/24',
    source: 'IANA IPv4: AS112-v4 (RFC 7535)',
    rationale: 'DNS sink anycast',
  },
  {
    cidr: '192.52.193.0/24',
    source: 'IANA IPv4: AMT (RFC 7450)',
    rationale: 'multicast relay anycast',
  },
  {
    cidr: '192.175.48.0/24',
    source: 'IANA IPv4: Direct Delegation AS112 Service (RFC 7534)',
    rationale: 'DNS sink anycast',
  },
  {
    cidr: '64:ff9b::/96',
    source: 'IANA IPv6: IPv4-IPv6 Translation (RFC 6052)',
    rationale: 'embeds arbitrary IPv4 destinations',
  },
  {
    cidr: '2001:1::1/128',
    source: 'IANA IPv6: Port Control Protocol Anycast (RFC 7723)',
    rationale: 'protocol anycast',
  },
  {
    cidr: '2001:1::2/128',
    source: 'IANA IPv6: TURN Anycast (RFC 8155)',
    rationale: 'protocol anycast',
  },
  {
    cidr: '2001:1::3/128',
    source: 'IANA IPv6: DNS-SD SRP Anycast (RFC 9665)',
    rationale: 'protocol anycast',
  },
  {
    cidr: '2001:3::/32',
    source: 'IANA IPv6: AMT (RFC 7450)',
    rationale: 'multicast relay anycast',
  },
  {
    cidr: '2001:4:112::/48',
    source: 'IANA IPv6: AS112-v6 (RFC 7535)',
    rationale: 'DNS sink anycast',
  },
  {
    cidr: '2001:20::/28',
    source: 'IANA IPv6: ORCHIDv2 (RFC 7343)',
    rationale: 'overlay identifiers, not hosts',
  },
  {
    cidr: '2001:30::/28',
    source: 'IANA IPv6: Drone Remote ID Protocol Entity Tags (RFC 9374)',
    rationale: 'identifiers, not hosts',
  },
  {
    cidr: '2620:4f:8000::/48',
    source: 'IANA IPv6: Direct Delegation AS112 Service (RFC 7534)',
    rationale: 'DNS sink anycast',
  },
];

export class AddressRegistryError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AddressRegistryError';
  }
}

export interface SpecialPurposeBlock {
  readonly cidr: string;
  /** Exactly "True" when IANA marks the block globally reachable. */
  readonly globallyReachable: boolean;
}

interface RegistryMetaEntry {
  readonly file: string;
  readonly entries: number;
  readonly sha256: string;
}

/** Minimal CSV parser for the IANA registries (quoted fields, doubled quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

export function parseSpecialPurposeRegistry(csv: string): SpecialPurposeBlock[] {
  const [header, ...rows] = parseCsv(csv);
  const blockIndex = header?.indexOf('Address Block') ?? -1;
  const reachIndex = header?.indexOf('Globally Reachable') ?? -1;
  if (blockIndex < 0 || reachIndex < 0)
    throw new AddressRegistryError('Unexpected registry header');
  const blocks: SpecialPurposeBlock[] = [];
  for (const row of rows) {
    const reach = (row[reachIndex] ?? '').trim();
    // Footnote markers ("False [1]", "2002::/16 [3]") are stripped; only exactly "True" is global.
    const globallyReachable = reach.replace(/\s*\[\d+\]\s*/g, '').trim() === 'True';
    for (const cidr of (row[blockIndex] ?? '').split(',')) {
      const clean = cidr.replace(/\s*\[\d+\]\s*/g, '').trim();
      if (clean === '') continue;
      ipaddr.parseCIDR(clean); // throws on malformed input
      blocks.push({ cidr: clean, globallyReachable });
    }
  }
  return blocks;
}

function loadRegistryFile(meta: RegistryMetaEntry, dir: string): SpecialPurposeBlock[] {
  const bytes = readFileSync(path.join(dir, meta.file));
  if (createHash('sha256').update(bytes).digest('hex') !== meta.sha256) {
    throw new AddressRegistryError(`Checksum mismatch for ${meta.file}`);
  }
  const rows = parseCsv(bytes.toString('utf8')).length - 1;
  if (rows !== meta.entries)
    throw new AddressRegistryError(`Entry count mismatch for ${meta.file}`);
  return parseSpecialPurposeRegistry(bytes.toString('utf8'));
}

/** Loads and checksum-verifies both IANA special-purpose registries. */
export function loadSpecialPurposeRegistries(dir: string = DATA_DIR): SpecialPurposeBlock[] {
  const meta = JSON.parse(
    readFileSync(path.join(dir, 'iana-special-registries.meta.json'), 'utf8'),
  ) as {
    ipv4: RegistryMetaEntry;
    ipv6: RegistryMetaEntry;
  };
  return [...loadRegistryFile(meta.ipv4, dir), ...loadRegistryFile(meta.ipv6, dir)];
}

export type AddressVerdict =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason:
        'invalid' | 'non-unicast' | 'iana-non-global' | 'aen-deny' | 'aen-additional-deny';
    };

export interface AddressPolicy {
  classify(address: string): AddressVerdict;
}

function parseAddress(address: string): Address | null {
  const clean = address
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
  return ipaddr.isValid(clean) ? ipaddr.parse(clean) : null;
}

function inAny(addr: Address, cidrs: readonly Cidr[]): boolean {
  return cidrs.some(([range, bits]) => addr.kind() === range.kind() && addr.match(range, bits));
}

/** The production policy: AEN additional deny + AEN base deny + IANA non-global + unicast-only. */
export function createProductionAddressPolicy(
  blocks: readonly SpecialPurposeBlock[] = loadSpecialPurposeRegistries(),
): AddressPolicy {
  const nonGlobal = blocks
    .filter((b) => !b.globallyReachable)
    .map((b) => ipaddr.parseCIDR(b.cidr) as Cidr);
  const deny = AEN_DENY_LIST.map((c) => ipaddr.parseCIDR(c) as Cidr);
  const additional = AEN_ADDITIONAL_DENY_LIST.map((e) => ipaddr.parseCIDR(e.cidr) as Cidr);
  return {
    classify(address) {
      const addr = parseAddress(address);
      if (addr === null) return { allowed: false, reason: 'invalid' };
      if (inAny(addr, additional)) return { allowed: false, reason: 'aen-additional-deny' };
      if (inAny(addr, deny)) return { allowed: false, reason: 'aen-deny' };
      if (inAny(addr, nonGlobal)) return { allowed: false, reason: 'iana-non-global' };
      if (addr.range() !== 'unicast') return { allowed: false, reason: 'non-unicast' };
      return { allowed: true };
    },
  };
}

/** The local-development policy (FR-022): every address must be in 127.0.0.0/8 or be ::1. */
export function createLoopbackOnlyPolicy(): AddressPolicy {
  const loopback = [ipaddr.parseCIDR('127.0.0.0/8') as Cidr, ipaddr.parseCIDR('::1/128') as Cidr];
  return {
    classify(address) {
      const addr = parseAddress(address);
      if (addr === null) return { allowed: false, reason: 'invalid' };
      return inAny(addr, loopback) ? { allowed: true } : { allowed: false, reason: 'non-unicast' };
    },
  };
}

/** Canonical text form used to compare a connected peer with the pinned address. */
export function canonicalAddress(address: string): string | null {
  const addr = parseAddress(address);
  return addr === null ? null : addr.toNormalizedString();
}
