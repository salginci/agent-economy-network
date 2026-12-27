// SPDX-License-Identifier: Apache-2.0
// Independent interoperability check of the final signed-request profile (D-055 AC-23).
//   npx tsx test/interop/sdkCheck.ts    (needs Docker, and the Python environment that
//                               experiments/a2a-signed-requests/run.sh creates)
import { spawn } from 'node:child_process';
import { randomUUIDv7 } from 'node:crypto';
import path from 'node:path';
import { publicJwkOf } from '@aen/registry/crypto/agentKeys';
import { NEGOTIATION_EXTENSION_URI } from '../../src/shared/negotiation/contract.js';
import { buyerCaller, payloads, putProduct, sendMessage, signedHeaders } from '../support/a2a.js';
import { startHarness } from '../support/harness.js';

const experiment = path.resolve(import.meta.dirname, '../../../../experiments/a2a-signed-requests');

const h = await startHarness();
try {
  await putProduct(h, 'sdk-item', { listPriceCents: 1000, floorPriceCents: 800 });
  const caller = buyerCaller(h);
  const quote = () => sendMessage(payloads.quote(randomUUIDv7(), 'sdk-item', 1));
  const sampleBody = JSON.stringify(quote());
  const input = {
    origin: h.market.origin,
    agentId: caller.agentId,
    keyId: caller.keyId,
    targetAgentId: caller.targetAgentId,
    // Test-only key of this run, passed on stdin and never written by the Python side.
    privateKeyPem: caller.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    sendMessage: (quote() as { params: unknown }).params,
    sample: {
      url: `${h.market.origin}/a2a/jsonrpc`,
      body: sampleBody,
      headers: signedHeaders(h, caller, sampleBody, { a2aExtensions: NEGOTIATION_EXTENSION_URI }),
      publicKey: publicJwkOf(caller.privateKey),
    },
  };
  const child = spawn(path.join(experiment, '.venv/bin/python'), ['final_profile.py'], {
    cwd: experiment,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  child.stdin.end(JSON.stringify(input));
  process.exitCode = await new Promise<number>((resolve) =>
    child.on('exit', (c) => resolve(c ?? 1)),
  );
} finally {
  await h.close();
}
