// SPDX-License-Identifier: Apache-2.0
// `timeline` command (Feature 002 T058; FR-024a; contracts/cli.md). Merges event exports by occurredAt,
// then agent role, then seq. Every line shows its truth label; an input line with a missing or
// unknown truth label is reported as an error and nothing is displayed silently.
// Feature 003 T060 (US6; FR-024–FR-027; contracts/cli.md): the table gains an ORDER ID column after
// NEGOTIATION ID ("-" when an event has none, as every Feature 002 event). `--order <id>` keeps only
// the events whose orderId equals it; `--negotiation <id>` still filters by negotiation and so also
// shows its order events; both filters may be combined (both must match). Filters only select: the
// merge order, the truth-label handling and the records themselves are unchanged. A record without
// an orderId field (an export written before Feature 003) is valid.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { AGENT_ROLES, TRUTH_LABELS } from '../shared/eventTypes.js';
import type { ExportedEvent } from '../shared/events.js';
import { formatCents } from '../shared/money.js';
import { CommandFailure, UsageError } from '../shared/process.js';
import { parseArgs, runCli, type CliIo } from './io.js';

const USAGE =
  'usage: timeline <export1.ndjson> <export2.ndjson> [--negotiation <id>] [--order <id>] [--format table|ndjson]';

function readExport(file: string, errors: string[]): ExportedEvent[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    errors.push(`${path.basename(file)}: cannot be read`);
    return [];
  }
  const events: ExportedEvent[] = [];
  text.split('\n').forEach((line, i) => {
    if (line.trim() === '') return;
    const where = `${path.basename(file)}:${i + 1}`;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(line) as Record<string, unknown>;
    } catch {
      errors.push(`${where}: not valid JSON`);
      return;
    }
    if (e['truthLabel'] === undefined || e['truthLabel'] === null) {
      errors.push(`${where}: missing truth label`);
      return;
    }
    if (!(TRUTH_LABELS as readonly unknown[]).includes(e['truthLabel'])) {
      errors.push(`${where}: unknown truth label`);
      return;
    }
    if (
      typeof e['occurredAt'] !== 'string' ||
      !(AGENT_ROLES as readonly unknown[]).includes(e['agentRole']) ||
      typeof e['seq'] !== 'number' ||
      typeof e['eventType'] !== 'string' ||
      (e['orderId'] !== undefined && e['orderId'] !== null && typeof e['orderId'] !== 'string')
    ) {
      errors.push(`${where}: not an event record`);
      return;
    }
    events.push(e as unknown as ExportedEvent);
  });
  return events;
}

function money(v: unknown): string {
  const m = v as { amountCents?: number } | undefined;
  return typeof m?.amountCents === 'number' ? `${formatCents(m.amountCents)} USD` : '?';
}

/** A human-readable summary; agreed terms are spelled out so the outcome is readable alone (SC-007). */
export function renderSummary(summary: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(summary)) {
    if (k === 'agreedTerms' && v !== null && typeof v === 'object') {
      const t = v as Record<string, unknown>;
      parts.push(
        `agreed ${money(t['unitPrice'])} each x ${String(t['quantity'])} ${String(t['unit'])} = ${money(t['totalPrice'])} (${String(t['productId'])})`,
      );
    } else if (k === 'notice') {
      parts.push(`notice="${String(v)}"`);
    } else if (v !== null && typeof v === 'object') {
      parts.push(`${k}=${JSON.stringify(v)}`);
    } else {
      parts.push(`${k}=${String(v)}`);
    }
  }
  return parts.join(' ');
}

const roleRank = (role: string) => AGENT_ROLES.indexOf(role as (typeof AGENT_ROLES)[number]);

export async function runTimelineCommand(argv: readonly string[], io: CliIo): Promise<number> {
  return runCli('timeline', io, async () => {
    const parsed = parseArgs(argv, ['negotiation', 'order', 'format']);
    const format = parsed.flags.get('format') ?? 'table';
    if (parsed.positional.length === 0 || (format !== 'table' && format !== 'ndjson'))
      throw new UsageError(USAGE);
    const errors: string[] = [];
    let events = parsed.positional.flatMap((f) => readExport(f, errors));
    if (errors.length > 0) {
      for (const e of errors) io.stderr(`timeline: ${e}`);
      throw new CommandFailure(`${errors.length} invalid input line(s); nothing displayed`);
    }
    const negotiation = parsed.flags.get('negotiation');
    if (typeof negotiation === 'string')
      events = events.filter((e) => e.negotiationId === negotiation);
    const order = parsed.flags.get('order');
    if (typeof order === 'string') events = events.filter((e) => e.orderId === order);
    events.sort(
      (a, b) =>
        (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : 0) ||
        roleRank(a.agentRole) - roleRank(b.agentRole) ||
        a.seq - b.seq,
    );
    if (format === 'ndjson') {
      if (events.length > 0) io.stdout(events.map((e) => JSON.stringify(e)).join('\n') + '\n');
      return;
    }
    const rows = [
      ['TIME', 'AGENT ROLE', 'NEGOTIATION ID', 'ORDER ID', 'EVENT TYPE', 'SUMMARY', 'TRUTH LABEL'],
      ...events.map((e) => [
        e.occurredAt,
        e.agentRole,
        e.negotiationId ?? '-',
        e.orderId ?? '-', // absent in pre-Feature 003 exports
        e.eventType,
        renderSummary(e.summary),
        e.truthLabel,
      ]),
    ];
    const widths = [0, 1, 2, 3, 4].map((i) =>
      Math.max(...rows.map((r) => (r[i] as string).length)),
    );
    for (const r of rows) {
      io.stdout(
        `${r
          .slice(0, 5)
          .map((c, i) => c.padEnd(widths[i] as number))
          .join('  ')}  ${r[5] as string}  ${r[6] as string}`,
      );
    }
  });
}
