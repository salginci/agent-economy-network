// SPDX-License-Identifier: Apache-2.0
// T062 (Feature 003, US7): concurrent and repeated cancellation restores stock exactly once
// (SC-005a; US7-AC2/3; FR-020a; OD-2; D-050, D-051).
// Per run: one PLACED order (stock S − q), then 10 sequential and 10 parallel CANCEL_ORDER requests
// over the real A2A HTTP path, with mixed messageIds (repeats of a few IDs and fresh ones). The
// parallel burst goes first on odd runs (it races the PLACED → CANCELED transition) and second on
// even runs. Exactly one STOCK_RESTORED, final stock S, and every answer reports the order CANCELED.
// 20 runs. A further 5 runs add a second OS process on the same Market store that handles its own
// cancellations through the real A2A handler at the same time (SQLite write-lock contention).
import { spawn } from 'node:child_process';
import { randomUUIDv7 } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportEvents } from '../../src/shared/events.js';
import { buyerCaller, putProduct, taskOf, type Caller } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  agreedNegotiation,
  orderMessage,
  sendOrder,
  stockOf,
  type AgreedIds,
} from '../support/order.js';

const RUNS = 20;
const PROCESS_RUNS = 5;
const S = 9;
const Q = 4;

let h: Harness;
let token: Caller;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
});
afterAll(async () => h?.close());

async function placedOrder(productId: string): Promise<AgreedIds & { orderId: string }> {
  await putProduct(h, productId, { listPriceCents: 500, floorPriceCents: 400, stockQuantity: S });
  const ids = await agreedNegotiation(h, { productId, quantity: Q, token });
  const task = taskOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', ids)));
  expect(task.payload['result']).toBe('PLACED');
  expect(await stockOf(h, productId)).toBe(S - Q);
  return { ...ids, orderId: (task.payload['order'] as { orderId: string }).orderId };
}

/** 10 message IDs: 3 shared IDs, each used twice in the set, plus 4 fresh ones. */
function mixedIds(shared: readonly string[]): string[] {
  return [...shared, ...shared, randomUUIDv7(), randomUUIDv7(), randomUUIDv7(), randomUUIDv7()];
}

type Answer = { messageId: string; result?: string; status?: string; error?: number };
function answerOf(messageId: string, json: Record<string, unknown>): Answer {
  if (json['error'] !== undefined)
    return { messageId, error: (json['error'] as { code: number }).code };
  const task = (
    json['result'] as {
      task: { status: { message: { parts: { data: Record<string, unknown> }[] } } };
    }
  ).task;
  const data = task.status.message.parts[0]?.data ?? {};
  return {
    messageId,
    result: data['result'] as string,
    status: (data['order'] as { status?: string } | undefined)?.status as string,
  };
}

function checkRun(o: AgreedIds & { orderId: string }, productId: string, answers: Answer[]) {
  const restored = exportEvents(h.market.runtime.store, { negotiationId: o.negotiationId }).filter(
    (e) => e.eventType === 'STOCK_RESTORED',
  );
  expect(restored).toHaveLength(1);
  expect(restored[0]?.summary).toMatchObject({ quantity: Q, before: S - Q, after: S });
  for (const a of answers) {
    expect(a.error).toBeUndefined();
    expect(['CANCELED', 'ALREADY_CANCELED']).toContain(a.result);
    expect(a.status).toBe('CANCELED');
  }
  // Exactly one transition: one messageId won it (CANCELED, repeated by its replays); every other
  // messageId was answered ALREADY_CANCELED.
  const winners = new Set(answers.filter((a) => a.result === 'CANCELED').map((a) => a.messageId));
  expect(winners.size).toBe(1);
  for (const a of answers)
    expect(a.result).toBe(winners.has(a.messageId) ? 'CANCELED' : 'ALREADY_CANCELED');
  const row = h.market.runtime.store.db
    .prepare('SELECT status, cancel_task_id FROM market_order WHERE order_id = ?')
    .get(o.orderId) as { status: string; cancel_task_id: string };
  expect(row.status).toBe('CANCELED');
  return stockOf(h, productId);
}

describe('SC-005a: sequential and parallel cancellation of one PLACED order', () => {
  it.each(Array.from({ length: RUNS }, (_, i) => i + 1))('run %i of 20', async (run) => {
    const productId = `cxc-run-${run}`;
    const o = await placedOrder(productId);
    const shared = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()];
    const cancel = (messageId: string) =>
      sendOrder(h, token, orderMessage('CANCEL_ORDER', o, { orderId: o.orderId, messageId })).then(
        (r) => answerOf(messageId, r.json),
      );
    const sequential = async () => {
      const out: Answer[] = [];
      for (const id of mixedIds(shared)) out.push(await cancel(id));
      return out;
    };
    const parallel = () => Promise.all(mixedIds(shared).map(cancel));
    const answers =
      run % 2 === 1
        ? [...(await parallel()), ...(await sequential())]
        : [...(await sequential()), ...(await parallel())];
    expect(answers).toHaveLength(20);
    expect(await checkRun(o, productId, answers)).toBe(S);
  });
});

describe('SC-005a with a second process on the same Market store', () => {
  it.each(Array.from({ length: PROCESS_RUNS }, (_, i) => i + 1))(
    'process run %i of 5',
    async (run) => {
      const productId = `cxp-run-${run}`;
      const o = await placedOrder(productId);
      const shared = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()];
      const bodiesFile = path.join(h.dir, `cxp-${run}.json`);
      writeFileSync(
        bodiesFile,
        JSON.stringify(
          mixedIds(shared).map((messageId) =>
            orderMessage('CANCEL_ORDER', o, { orderId: o.orderId, messageId }),
          ),
        ),
      );
      const tsx = createRequire(import.meta.url).resolve('tsx');
      const proc = spawn(
        process.execPath,
        [
          '--import',
          tsx,
          path.resolve(import.meta.dirname, '../support/storeChild.ts'),
          'a2a-burst',
          h.market.config.storePath,
          'MARKET_AGENT',
          h.market.agentId,
          bodiesFile,
          h.personal.agentId,
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
      let stdout = '';
      let stderr = '';
      proc.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
      proc.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
      while (!stdout.includes('ready\n')) {
        if (proc.exitCode !== null) throw new Error(`child exited: ${stderr}`);
        await new Promise((r) => setTimeout(r, 20));
      }
      proc.stdin.write('go\n');
      const parent = Promise.all(
        mixedIds(shared).map((messageId) =>
          sendOrder(
            h,
            token,
            orderMessage('CANCEL_ORDER', o, { orderId: o.orderId, messageId }),
          ).then((r) => answerOf(messageId, r.json)),
        ),
      );
      const [code] = (await once(proc, 'exit')) as [number];
      expect(code, stderr).toBe(0);
      const childIds = (
        JSON.parse(readFileSync(bodiesFile, 'utf8')) as {
          params: { message: { messageId: string } };
        }[]
      ).map((b) => b.params.message.messageId);
      const childAnswers = (
        JSON.parse(stdout.split('\n').find((l) => l.startsWith('[')) as string) as Record<
          string,
          unknown
        >[]
      ).map((json, i) => answerOf(childIds[i] as string, json));
      const answers = [...(await parent), ...childAnswers];
      expect(answers).toHaveLength(20);
      expect(await checkRun(o, productId, answers)).toBe(S);
    },
    60_000,
  );
});
