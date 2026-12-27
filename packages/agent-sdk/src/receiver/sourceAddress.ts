// SPDX-License-Identifier: Apache-2.0
// The source address of a request. The rules are shared with the Registry (`@aen/protocol`); here an
// invalid trusted-proxy setting is a configuration error.
import { createSourceResolver as create, type SourceResolver } from '@aen/protocol/sourceAddress';
import { ConfigError } from '../errors.js';

export { sourceKey, type SourceResolver } from '@aen/protocol/sourceAddress';

export function createSourceResolver(trustedProxies: readonly string[] = []): SourceResolver {
  try {
    return create(trustedProxies);
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
}
