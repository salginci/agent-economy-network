// SPDX-License-Identifier: Apache-2.0
// Child-process helper for store tests (T013). Simulates a second process (for example a CLI) that
// opens the same agent store. Usage: storeChild.ts <op> <storePath> <role> <agentId> [count]
//   write-event: appends one agent_event and a processed_message, then exits.
//   increment:   prints "ready", waits for a line on stdin, then increments a shared counter `count`
//                times, each in its own BEGIN IMMEDIATE transaction.
//   open:        opens the store (identity check) and exits 0.
//   owner-put:   (Feature 003 T043) prints "ready", waits for a line on stdin, then performs one
//                deliberately stale OD-9 put and then `count` compare-and-set stock edits (+1 each)
//                through the real catalog repository, each read-then-put racing the parent's order
//                burst. Prints {"applied": n, "stale": m}. Usage: ... owner-put <path> MARKET_AGENT
//                <agentId> <count> <productId>
//   a2a-burst:   (Feature 003 T062) a second process on the Market store: prints "ready", waits for
//                a line on stdin, then handles every JSON-RPC body of the JSON array in file <count>
//                as caller <productId> through the real A2A handler (duplicate check, order engine and
//                stored response in one BEGIN IMMEDIATE transaction each), racing the parent. Prints
//                the JSON array of responses. Usage: ... a2a-burst <path> MARKET_AGENT <agentId>
//                <bodiesFile> <callerAgentId>
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pino } from 'pino';
import { createA2AHandler } from '../../src/market/a2a/handler.js';
import { ORDER_A2A_EXTENSIONS_HEADER } from '../../src/shared/a2a/envelope.js';
import { once } from 'node:events';
import { MARKET_MIGRATIONS } from '../../src/market/store/schema.js';
import { PERSONAL_MIGRATIONS } from '../../src/personal/store/schema.js';
import { openStore } from '../../src/shared/store/sqlite.js';
import { CatalogError, getProduct, upsertProduct } from '../../src/market/catalog/repository.js';
import type { AgentRole } from '../../src/shared/eventTypes.js';

const [op, storePath, role, agentId, countArg, productArg] = process.argv.slice(2) as [
  string,
  string,
  AgentRole,
  string,
  string?,
  string?,
];
const store = openStore({
  path: storePath,
  role,
  agentId,
  migrations: role === 'MARKET_AGENT' ? MARKET_MIGRATIONS : PERSONAL_MIGRATIONS,
});

if (op === 'write-event') {
  store.transaction((db) => {
    db.prepare(
      `INSERT INTO agent_event (event_id, occurred_at, agent_role, agent_id, event_type, truth_label, summary_json)
       VALUES (?, ?, ?, ?, 'MESSAGE_RECEIVED', 'LIVE', '{"from":"child"}')`,
    ).run(randomUUID(), store.nowIso(), role, agentId);
    if (role === 'MARKET_AGENT') {
      db.prepare(
        `INSERT INTO processed_message (caller_agent_id, message_id, request_digest, response_json, created_at)
         VALUES ('caller-1', 'msg-from-child', 'digest-1', '{"result":"stored"}', ?)`,
      ).run(store.nowIso());
    }
  });
} else if (op === 'increment') {
  process.stdout.write('ready\n');
  process.stdin.resume();
  await once(process.stdin, 'data');
  for (let i = 0; i < Number(countArg); i++) {
    store.transaction((db) => {
      const row = db
        .prepare("SELECT stock_quantity FROM catalog_product WHERE product_id = 'counter'")
        .get() as {
        stock_quantity: number;
      };
      db.prepare("UPDATE catalog_product SET stock_quantity = ? WHERE product_id = 'counter'").run(
        row.stock_quantity + 1,
      );
    });
  }
} else if (op === 'owner-put') {
  const productId = productArg as string;
  process.stdout.write('ready\n');
  process.stdin.resume();
  await once(process.stdin, 'data');
  let applied = 0;
  let stale = 0;
  const attempt = (expected: number, next: number): void => {
    const p = getProduct(store, productId);
    if (p === undefined) throw new Error('missing product');
    try {
      upsertProduct(store, productId, {
        name: p.name,
        unit: p.unit,
        currency: 'USD',
        listPriceCents: p.listPriceCents,
        floorPriceCents: p.floorPriceCents,
        stockQuantity: next,
        expectedStockQuantity: expected,
      });
      applied++;
    } catch (error) {
      if (error instanceof CatalogError && error.code === 'STOCK_CHANGED') stale++;
      else throw error;
    }
  };
  const first = getProduct(store, productId)?.stockQuantity ?? 0;
  attempt(first + 1000, first + 1); // deliberately stale
  for (let i = 0; i < Number(countArg); i++) {
    const current = getProduct(store, productId)?.stockQuantity ?? 0; // read outside the write lock
    await new Promise((r) => setImmediate(r)); // let the parent's orders interleave
    attempt(current, current + 1);
  }
  process.stdout.write(`${JSON.stringify({ applied, stale })}\n`);
} else if (op === 'a2a-burst') {
  const bodies = JSON.parse(readFileSync(countArg as string, 'utf8')) as unknown[];
  const handler = createA2AHandler({ store, logger: pino({ level: 'silent' }) });
  process.stdout.write('ready\n');
  process.stdin.resume();
  await once(process.stdin, 'data');
  const responses = bodies.map((b) =>
    handler.handle(productArg as string, JSON.stringify(b), {
      'a2a-version': '1.0',
      'a2a-extensions': ORDER_A2A_EXTENSIONS_HEADER,
    }),
  );
  process.stdout.write(`${JSON.stringify(responses)}\n`);
}
store.close();
process.exit(0);
