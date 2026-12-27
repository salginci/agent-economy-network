// SPDX-License-Identifier: Apache-2.0
// T045: destination address classification (FR-006, R-05, D-014).
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AEN_ADDITIONAL_DENY_LIST,
  AddressRegistryError,
  canonicalAddress,
  createLoopbackOnlyPolicy,
  createProductionAddressPolicy,
  loadSpecialPurposeRegistries,
} from '../../../src/egress/addressPolicy.js';
import { verifyPeer } from '../../../src/egress/fetchAgentCard.js';

const policy = createProductionAddressPolicy();
const allowed = (a: string): boolean => policy.classify(a).allowed;

describe('pinned IANA special-purpose registries', () => {
  it('load with verified checksums (25 IPv4 and 25 IPv6 rows, multi-block rows expanded)', () => {
    const blocks = loadSpecialPurposeRegistries();
    expect(blocks.length).toBeGreaterThanOrEqual(50);
    expect(blocks.find((b) => b.cidr === '192.0.0.171/32')?.globallyReachable).toBe(false);
    expect(blocks.find((b) => b.cidr === '192.0.0.9/32')?.globallyReachable).toBe(true);
    expect(blocks.find((b) => b.cidr === '2002::/16')?.globallyReachable).toBe(false); // "N/A [3]"
    expect(blocks.find((b) => b.cidr === '192.88.99.0/24')?.globallyReachable).toBe(false); // blank
  });

  it('refuse a modified registry file', () => {
    const src = path.resolve(
      import.meta.dirname,
      '../../../../../packages/protocol/src/egress/data',
    );
    const dir = mkdtempSync(path.join(tmpdir(), 'aen-ipreg-'));
    for (const f of ['iana-special-registries.meta.json', 'iana-ipv6-special-registry.csv'])
      copyFileSync(path.join(src, f), path.join(dir, f));
    writeFileSync(
      path.join(dir, 'iana-ipv4-special-registry.csv'),
      'Address Block,Globally Reachable\n10.0.0.0/8,True\n',
    );
    expect(() => loadSpecialPurposeRegistries(dir)).toThrow(AddressRegistryError);
  });
});

describe('production address policy', () => {
  it('allows ordinary public unicast addresses', () => {
    for (const a of [
      '93.184.215.14',
      '8.8.8.8',
      '1.1.1.1',
      '2606:4700:4700::1111',
      '2a00:1450:4001:80b::200e',
    ]) {
      expect(allowed(a), a).toBe(true);
    }
  });

  it.each([
    ['0.0.0.0', 'this network'],
    ['10.1.2.3', 'private'],
    ['100.64.0.1', 'CGNAT'],
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback'],
    ['169.254.169.254', 'cloud metadata (link-local)'],
    ['172.16.5.4', 'private'],
    ['172.31.255.255', 'private'],
    ['192.0.0.9', 'globally reachable /32 inside a non-global /24 (fail closed)'],
    ['192.0.2.10', 'documentation'],
    ['192.88.99.1', '6to4 relay (deprecated, blank reachability)'],
    ['192.168.1.1', 'private'],
    ['198.18.0.1', 'benchmarking'],
    ['198.51.100.7', 'documentation'],
    ['203.0.113.10', 'documentation'],
    ['224.0.0.1', 'multicast'],
    ['239.255.255.250', 'multicast'],
    ['240.0.0.1', 'reserved'],
    ['255.255.255.255', 'broadcast'],
    ['::', 'unspecified'],
    ['::1', 'loopback'],
    ['::ffff:8.8.8.8', 'IPv4-mapped (always denied)'],
    ['::ffff:127.0.0.1', 'IPv4-mapped loopback'],
    ['64:ff9b::808:808', 'NAT64 (IANA global, AEN denies)'],
    ['64:ff9b:1::1', 'local-use NAT64'],
    ['100::1', 'discard-only'],
    ['2001::1', 'Teredo'],
    ['2001:1::1', 'globally reachable /128 inside non-global 2001::/23 (fail closed)'],
    ['2001:db8::1', 'documentation'],
    ['2002:c000:204::1', '6to4'],
    ['3fff::1', 'documentation (2024)'],
    ['5f00::1', 'SRv6 SIDs'],
    ['fc00::1', 'unique local'],
    ['fd00:ec2::254', 'AWS IMDS IPv6 (unique local)'],
    ['fe80::1', 'link-local'],
    ['ff02::1', 'multicast'],
    ['not-an-ip', 'invalid'],
  ])('denies %s (%s)', (address) => {
    expect(allowed(address)).toBe(false);
  });
});

describe('AEN additional deny list (D-025)', () => {
  it('lists exactly the 14 documented blocks, each with a source and rationale', () => {
    expect(AEN_ADDITIONAL_DENY_LIST).toHaveLength(14);
    for (const e of AEN_ADDITIONAL_DENY_LIST) {
      expect(e.source).toMatch(/^IANA IPv[46]: .+\(RFC \d+\)$/);
      expect(e.rationale.length).toBeGreaterThan(0);
    }
  });

  it('only contains blocks IANA marks globally reachable (never relabelled as non-global)', () => {
    const blocks = loadSpecialPurposeRegistries();
    for (const e of AEN_ADDITIONAL_DENY_LIST) {
      expect(blocks.find((b) => b.cidr === e.cidr)?.globallyReachable, e.cidr).toBe(true);
    }
  });

  it.each([
    ['192.0.0.9'],
    ['192.0.0.10'],
    ['192.31.196.1'],
    ['192.52.193.1'],
    ['192.175.48.1'],
    ['64:ff9b::808:808'],
    ['2001:1::1'],
    ['2001:1::2'],
    ['2001:1::3'],
    ['2001:3::1'],
    ['2001:4:112::1'],
    ['2001:20::1'],
    ['2001:30::1'],
    ['2620:4f:8000::1'],
  ])('denies %s with reason aen-additional-deny', (address) => {
    expect(policy.classify(address)).toEqual({ allowed: false, reason: 'aen-additional-deny' });
  });
});

describe('loopback-only policy (FR-022)', () => {
  it('allows only 127.0.0.0/8 and ::1', () => {
    const lo = createLoopbackOnlyPolicy();
    expect(lo.classify('127.0.0.1').allowed).toBe(true);
    expect(lo.classify('127.1.2.3').allowed).toBe(true);
    expect(lo.classify('::1').allowed).toBe(true);
    for (const a of ['10.0.0.1', '192.168.1.10', '::ffff:127.0.0.1', 'fe80::1', '8.8.8.8'])
      expect(lo.classify(a).allowed, a).toBe(false);
  });
});

describe('connected-peer verification', () => {
  const pinned = { address: '127.0.0.1', family: 4 as const };
  const lo = createLoopbackOnlyPolicy();
  it('accepts the pinned peer and rejects any other or missing peer', () => {
    expect(verifyPeer({ remoteAddress: '127.0.0.1' }, pinned, lo)).toBe(true);
    expect(verifyPeer({ remoteAddress: '127.0.0.2' }, pinned, lo)).toBe(false);
    expect(verifyPeer({ remoteAddress: '10.0.0.5' }, pinned, lo)).toBe(false);
    expect(verifyPeer({ remoteAddress: undefined }, pinned, lo)).toBe(false);
  });
  it('compares IPv6 addresses canonically', () => {
    expect(canonicalAddress('::1')).toBe(canonicalAddress('0:0:0:0:0:0:0:1'));
    expect(
      verifyPeer({ remoteAddress: '0:0:0:0:0:0:0:1' }, { address: '::1', family: 6 }, lo),
    ).toBe(true);
  });
});
