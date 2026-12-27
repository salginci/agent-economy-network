// SPDX-License-Identifier: Apache-2.0
// Vitest setup loaded by every project: no test may reach the external network (Constitution VIII).
import { installNoExternalNetworkGuard } from '@aen/registry/test-support/noExternalNetwork';

installNoExternalNetworkGuard();
