// Child-process helper for store tests (T013). Simulates a second process (for example a CLI) that
// opens the same agent store. Usage: storeChild.ts <op> <storePath> <role> <agentId> [count]
//   write-event: appends one agent_event and a processed_message, then exits.
//   increment:   prints "ready", waits for a line on stdin, then increments a shared counter `count`
//                times, each in its own BEGIN IMMEDIATE transaction.
//   open:        opens the store (identity check) and exits 0.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { MARKET_MIGRATIONS } from '../../src/market/store/schema.js';
import { PERSONAL_MIGRATIONS } from '../../src/personal/store/schema.js';
import { openStore } from '../../src/shared/store/sqlite.js';
import type { AgentRole } from '../../src/shared/eventTypes.js';

const [op, storePath, role, agentId, countArg] = process.argv.slice(2) as [
  string,
  string,
  AgentRole,
  string,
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
}
store.close();
process.exit(0);
