// SPDX-License-Identifier: Apache-2.0
import dns from 'node:dns';
import type { AddressResolver } from './fetchAgentCard.js';

/** System resolution of every A/AAAA address for a host (used once per fetch). */
export const systemResolver: AddressResolver = async (hostname) => {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};
