// SPDX-License-Identifier: Apache-2.0
// An activated seller that serves a valid signed card and drops every A2A message.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildCard } from '@aen/registry/test-support/agentFixtures';
import { asSignedSeller } from './card.js';
import type { Harness } from './harness.js';

export async function startDroppingSeller(
  h: Harness,
  ownerSubject: string,
): Promise<{ agentId: string; origin: string; close: () => Promise<void> }> {
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  const card = JSON.stringify(
    asSignedSeller(buildCard(origin, { skills: [] }, [{ url: `${origin}/a2a/jsonrpc` }])),
  );
  server.on('request', (req, res) => {
    if (req.method !== 'GET') return void req.socket.destroy();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(card);
  });
  const agentId = await h.activate(origin, ownerSubject);
  return {
    agentId,
    origin,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
