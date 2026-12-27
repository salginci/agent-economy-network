// SPDX-License-Identifier: Apache-2.0
// Feature route registration. Each user story adds its routes here.
import type { FastifyInstance } from 'fastify';
import type { RegistrationDependencies } from '../../domain/agents/register.js';
import type { ClientKey } from '../clientAddress.js';
import type { Metrics } from '../../observability/metrics.js';
import { registerDiscoverRoute } from './discover.js';
import { registerOwnerRoutes } from './ownerAgents.js';
import { registerPublicProfileRoute } from './publicProfile.js';
import { registerRegisterAgentRoute } from './registerAgent.js';
import { registerRegistrationChallengeRoute, registerSigningKeyRoute } from './signingKeys.js';
import { registerVerificationRoutes } from './verification.js';

export type RouteDependencies = RegistrationDependencies & {
  readonly cursorSigningKey: Buffer;
  readonly metrics?: Metrics;
  readonly clientKey?: ClientKey;
};

export function registerFeatureRoutes(app: FastifyInstance, deps: RouteDependencies): void {
  registerRegisterAgentRoute(app, deps);
  registerSigningKeyRoute(app, deps);
  if (deps.registryOrigin !== undefined) {
    registerRegistrationChallengeRoute(app, { ...deps, registryOrigin: deps.registryOrigin });
  }
  registerVerificationRoutes(app, deps);
  registerPublicProfileRoute(app, deps);
  registerDiscoverRoute(app, deps);
  registerOwnerRoutes(app, deps);
}
