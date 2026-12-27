// SPDX-License-Identifier: Apache-2.0
// What the per-address limits count (D-068): the socket peer, or the address a configured trusted proxy
// reports; an IPv6 client is its /64. Without trusted proxies no forwarding header is read.
import { createSourceResolver, sourceKey } from '@aen/protocol/sourceAddress';
import type { FastifyRequest } from 'fastify';

export type ClientKey = (request: FastifyRequest) => string;

export function createClientKey(trustedProxies: readonly string[] = []): ClientKey {
  const resolve = createSourceResolver(trustedProxies);
  return (request) => {
    const forwarded = request.headers['x-forwarded-for'];
    const chain = Array.isArray(forwarded) ? forwarded.join(',') : forwarded;
    return sourceKey(resolve(request.socket.remoteAddress ?? request.ip, chain));
  };
}

export const directClientKey: ClientKey = createClientKey();
