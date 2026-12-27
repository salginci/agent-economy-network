// SPDX-License-Identifier: Apache-2.0
// Creates a genuinely ACTIVE local agent through the real path: registration, Simulated DNS proof,
// owner-triggered attempt, worker fetch and validation from a loopback fixture, atomic activation.
import type { FixtureServer } from './agentFixtures.js';
import type { Harness, Registration } from './verificationHarness.js';

export async function activateLocalAgent(
  h: Harness,
  fixture: FixtureServer,
): Promise<Registration> {
  const reg = await h.register(`http://localhost:${fixture.port}`);
  h.zone.addTxt(reg.recordName, reg.recordValue);
  const res = await h.requestVerification(reg.agentId, reg.subject);
  if (res.statusCode !== 202) throw new Error(`verification request failed: ${res.statusCode}`);
  await h.createWorker().drain();
  return reg;
}
