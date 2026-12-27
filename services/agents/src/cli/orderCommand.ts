// SPDX-License-Identifier: Apache-2.0
// `order` command: the buyer owner's order requests as the Personal Agent (Feature 003 T034, US1;
// contracts/cli.md; FR-001, FR-016, FR-019, FR-031). Subcommands are added by their user stories:
// `place` (US1); `status` and `list` (US5, T056); `cancel` (US7, T066).
// Exit codes: 0 a confirmed result (PLACED, ALREADY_ORDERED from the seller, or a confirmed seller
// refusal); 1 a local refusal, DISPUTED, unconfirmed, or a seller, Registry or token failure;
// 2 usage error. Orders are never paid: payment and fulfillment are outside Feature 003.
// `status` (T056): exit 0 for the seller's FOUND or NO_ORDER answer; exit 1 when the copy is DISPUTED,
// when an order request is still unconfirmed, or on any failure. `list` reads only the local store.
// `cancel` (T066): exit 0 for CANCELED, ALREADY_CANCELED, or a repeat after a confirmed cancellation
// (reported from the copy without contacting the seller); exit 1 for REFUSED ORDER_NOT_FOUND,
// DISPUTED, unconfirmed, a local refusal or any failure. Canceling an order restores the seller's
// stock; it implies no payment, refund or shipment.
import {
  createOrderClient,
  type CancelResult,
  type PlaceResult,
  type Reconciled,
  type StatusResult,
} from '../personal/order/client.js';
import { listBuyerOrders, type BuyerOrderRow } from '../personal/order/repository.js';
import { openPersonalStore } from '../personal/runtime.js';
import { loadConfig } from '../shared/config.js';
import { formatCents } from '../shared/money.js';
import type { OrderView } from '../shared/order/contract.js';
import { CommandFailure, UsageError } from '../shared/process.js';
import { parseArgs, runCli, type CliIo } from './io.js';

const USAGE =
  'usage: order --config <personal file> place <negotiationId> | cancel <negotiationId> | status <negotiationId> | list';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_PAID =
  'not paid; payment, settlement and fulfillment are outside Feature 003 (fulfillment would be SIMULATED)';

const terms = (o: OrderView): string =>
  `${o.quantity} ${o.unit} of ${o.productId} at ${formatCents(o.unitPrice.amountCents)} USD each, ${formatCents(o.totalPrice.amountCents)} USD total`;

function placeOutcome(p: PlaceResult): string {
  switch (p.status) {
    case 'PLACED':
    case 'ALREADY_ORDERED':
    case 'DISPUTED':
      return `${p.status} order ${p.order.orderId}`;
    default:
      return `${p.status} ${p.reason}`;
  }
}

function cancelOutcome(c: CancelResult): string {
  switch (c.status) {
    case 'CANCELED':
    case 'ALREADY_CANCELED':
    case 'DISPUTED':
      return `${c.status} order ${c.order.orderId}`;
    case 'CANCELED_EARLIER':
      return `ALREADY_CANCELED order ${c.orderId}`;
    default:
      return `${c.status} ${c.reason}`;
  }
}

/** One line for the reconciliation resend made by `status`. */
function reconciledLine(r: Reconciled): string {
  const what = r.requestType === 'PLACE_ORDER' ? placeOutcome(r.result) : cancelOutcome(r.result);
  return `reconciled message ${r.messageId}: ${what}`;
}

/** Prints the outcome of `order cancel`; throws CommandFailure for exit 1. */
function reportCancel(negotiationId: string, r: CancelResult, out: (t: string) => void): void {
  switch (r.status) {
    case 'CANCELED':
    case 'ALREADY_CANCELED':
      out(
        [
          `negotiation ${negotiationId}`,
          `order ${r.order.orderId}`,
          r.status,
          `status ${r.order.status}`,
          ...(r.order.canceledAt !== undefined ? [`canceled ${r.order.canceledAt}`] : []),
          r.status === 'CANCELED'
            ? `stock restored by the seller: ${r.order.quantity} ${r.order.unit} of ${r.order.productId}`
            : 'already canceled earlier; stock was restored then, not again',
          NOT_PAID,
        ].join('\t'),
      );
      return;
    case 'CANCELED_EARLIER':
      out(
        [
          `negotiation ${negotiationId}`,
          `order ${r.orderId}`,
          'already canceled (confirmed earlier; the seller was not contacted)',
          ...(r.canceledAt !== null ? [`canceled ${r.canceledAt}`] : []),
          NOT_PAID,
        ].join('\t'),
      );
      return;
    case 'DISPUTED':
      out(
        [
          `negotiation ${negotiationId}`,
          `order ${r.order.orderId}`,
          'DISPUTED: the seller’s cancellation answer contradicts what this agent holds; nothing was recorded as canceled or refused. Manual review required',
          ...r.mismatches.map((m) => `${m.field} agreed ${m.agreed} reported ${m.reported}`),
        ].join('\t'),
      );
      throw new CommandFailure('cancellation disputed');
    case 'REFUSED':
      out(`negotiation ${negotiationId}\tREFUSED ${r.reason}\tnothing was canceled`);
      throw new CommandFailure(`cancellation refused: ${r.reason}`);
    case 'FAILED':
      throw new CommandFailure(`cancellation failed: ${r.reason}; nothing was canceled`);
    case 'UNCONFIRMED':
      throw new CommandFailure(
        `cancellation unconfirmed: ${r.reason} (message ${r.messageId}); nothing is reported as canceled until the seller confirms. Run \`order status\``,
      );
    case 'NOT_SENT':
      throw new CommandFailure(
        `cancellation not sent: ${r.reason}${
          r.reason === 'NO_CONFIRMED_ORDER'
            ? '; this agent holds no confirmed order for the agreement: run `order status` first'
            : r.reason === 'CANCEL_UNCONFIRMED_PENDING'
              ? '; a previous cancellation is unconfirmed: run `order status` first'
              : ''
        }`,
      );
  }
}

/** One line per buyer order copy (`order list`). */
function copyLine(c: BuyerOrderRow): string {
  const reported =
    c.reported_quantity !== null &&
    c.reported_unit_price_cents !== null &&
    c.reported_total_cents !== null
      ? `${c.reported_quantity} ${c.reported_unit ?? ''} of ${c.reported_product_id ?? ''} at ${formatCents(c.reported_unit_price_cents)} USD each, ${formatCents(c.reported_total_cents)} USD total`
      : 'no reported terms';
  return [
    `negotiation ${c.negotiation_id}`,
    `order ${c.order_id ?? '-'}`,
    `request ${c.request_state}`,
    ...(c.last_refusal_reason !== null ? [`last refusal ${c.last_refusal_reason}`] : []),
    `status ${c.observed_status ?? '-'}`,
    reported,
    ...(c.placed_at !== null ? [`placed ${c.placed_at}`] : []),
    ...(c.canceled_at !== null ? [`canceled ${c.canceled_at}`] : []),
    `cancel ${c.cancel_state}`,
    ...(c.request_state === 'DISPUTED'
      ? [`DISPUTED ${c.mismatch_json ?? ''}: manual review required`]
      : []),
  ].join('\t');
}

/** Prints the outcome of `order status`; throws CommandFailure for exit 1. */
function reportStatus(negotiationId: string, r: StatusResult, out: (t: string) => void): void {
  if (r.reconciled !== undefined) out(reconciledLine(r.reconciled));
  const stillPending = r.pending
    ? 'an order request is still unconfirmed; nothing is reported as placed or refused for it. Run `order status` again'
    : undefined;
  switch (r.status) {
    case 'FOUND':
    case 'NO_ORDER': {
      out(
        r.status === 'FOUND'
          ? [
              `negotiation ${negotiationId}`,
              `order ${r.order.orderId}`,
              `status ${r.order.status}`,
              terms(r.order),
              `placed ${r.order.placedAt}`,
              ...(r.order.canceledAt !== undefined ? [`canceled ${r.order.canceledAt}`] : []),
              NOT_PAID,
            ].join('\t')
          : `negotiation ${negotiationId}\tNO_ORDER\tthe seller holds no order for this agreement`,
      );
      if (r.mismatches.length > 0 || r.disputed) {
        out(
          [
            r.mismatches.length > 0
              ? 'DISPUTED: the seller’s answer contradicts what this agent holds; neither record was overwritten'
              : 'DISPUTED: an earlier seller answer contradicted what this agent holds (see `order list`); nothing was resent',
            ...r.mismatches.map((m) => `${m.field} agreed ${m.agreed} reported ${m.reported}`),
            'Manual review required',
          ].join('\t'),
        );
        throw new CommandFailure('order disputed');
      }
      if (stillPending !== undefined) throw new CommandFailure(stillPending);
      return;
    }
    case 'UNCONFIRMED':
      throw new CommandFailure(
        `order status unconfirmed: ${r.reason}${stillPending !== undefined ? `; ${stillPending}` : ''}`,
      );
    case 'FAILED':
      throw new CommandFailure(`order status failed: ${r.reason}`);
    case 'NOT_SENT':
      throw new CommandFailure(`order status not sent: ${r.reason}`);
  }
}

export async function runOrderCommand(argv: readonly string[], io: CliIo): Promise<number> {
  return runCli('order', io, async () => {
    const config = loadConfig('personal', {
      argv,
      ...(io.shellEnv !== undefined ? { shellEnv: io.shellEnv } : {}),
    });
    const rest = argv.filter(
      (a, i) => a !== '--config' && argv[i - 1] !== '--config' && !a.startsWith('--config='),
    );
    const parsed = parseArgs(rest, []);
    const [sub, negotiationId] = parsed.positional;
    if (sub === 'list') {
      if (parsed.positional.length !== 1) throw new UsageError(USAGE);
      const store = openPersonalStore(config);
      try {
        const copies = listBuyerOrders(store.db);
        for (const c of copies) io.stdout(copyLine(c));
        if (copies.length === 0) io.stdout('(no orders)');
        io.stdout(NOT_PAID);
      } finally {
        store.close();
      }
      return;
    }
    if (
      (sub !== 'place' && sub !== 'status' && sub !== 'cancel') ||
      parsed.positional.length !== 2 ||
      negotiationId === undefined ||
      !UUID.test(negotiationId)
    ) {
      throw new UsageError(USAGE);
    }
    const store = openPersonalStore(config);
    try {
      if (sub === 'status') {
        const s = await createOrderClient({ config, store }).status(negotiationId);
        reportStatus(negotiationId, s, io.stdout);
        return;
      }
      if (sub === 'cancel') {
        const c = await createOrderClient({ config, store }).cancel(negotiationId);
        reportCancel(negotiationId, c, io.stdout);
        return;
      }
      const r = await createOrderClient({ config, store }).place(negotiationId);
      switch (r.status) {
        case 'PLACED':
        case 'ALREADY_ORDERED':
          io.stdout(
            [
              `negotiation ${negotiationId}`,
              `order ${r.order.orderId}`,
              `status ${r.order.status}`,
              ...(r.status === 'ALREADY_ORDERED' ? ['already ordered'] : []),
              terms(r.order),
              `placed ${r.order.placedAt}`,
              ...(r.orderWindowEndsAt !== undefined
                ? [`order window ends ${r.orderWindowEndsAt}`]
                : []),
              NOT_PAID,
            ].join('\t'),
          );
          return;
        case 'DISPUTED':
          io.stdout(
            [
              `negotiation ${negotiationId}`,
              `order ${r.order.orderId}`,
              'DISPUTED ORDER_TERMS_MISMATCH: the seller reported terms that differ from the agreement',
              ...r.mismatches.map((m) => `${m.field} agreed ${m.agreed} reported ${m.reported}`),
              NOT_PAID,
            ].join('\t'),
          );
          throw new CommandFailure('order disputed: ORDER_TERMS_MISMATCH');
        case 'REFUSED':
          io.stdout(
            `negotiation ${negotiationId}\tREFUSED ${r.reason}\tthe agreement is unchanged; no order was created`,
          );
          return;
        case 'FAILED':
          throw new CommandFailure(
            `order failed: ${r.reason}; no order was created and the agreement is unchanged`,
          );
        case 'UNCONFIRMED':
          throw new CommandFailure(
            `order request unconfirmed: ${r.reason} (message ${r.messageId}); nothing is reported as placed or refused until the seller confirms`,
          );
        case 'NOT_SENT':
          throw new CommandFailure(
            `order not sent: ${r.reason}${r.orderId !== undefined ? ` (order ${r.orderId})` : ''}${
              r.reason === 'UNCONFIRMED_REQUEST_PENDING'
                ? '; a previous request is unconfirmed: run `order status` first'
                : ''
            }`,
          );
      }
    } finally {
      store.close();
    }
  });
}
