// SPDX-License-Identifier: Apache-2.0
// `events export` command (Feature 002 T058; C-006, FR-024; contracts/cli.md). Writes one JSON object per
// event (camelCase) for one agent's own store, read-only. Works with a Market or Personal config file.
// Feature 003 T060 (contracts/cli.md): every record carries `orderId` (null for Feature 002 events and
// for order events recorded before an order exists); the command is otherwise unchanged.
import { DatabaseSync } from 'node:sqlite';
import { ConfigError, loadConfig, type AgentIdentityConfig } from '../shared/config.js';
import { exportEventsReadOnly, toNdjson } from '../shared/events.js';
import type { AgentRole } from '../shared/eventTypes.js';
import { CommandFailure, UsageError } from '../shared/process.js';
import { parseArgs, runCli, type CliIo } from './io.js';

const USAGE = 'usage: events --config <market or personal file> export [--negotiation <id>]';

function storeRole(storePath: string): AgentRole {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(storePath, { readOnly: true });
    const row = db.prepare('SELECT agent_role FROM store_identity WHERE id = 1').get() as
      { agent_role: AgentRole } | undefined;
    if (row === undefined) throw new Error('no identity');
    return row.agent_role;
  } catch {
    throw new CommandFailure('the configured store cannot be read (has the agent been started?)');
  } finally {
    db?.close();
  }
}

export async function runEventsCommand(argv: readonly string[], io: CliIo): Promise<number> {
  return runCli('events', io, async () => {
    const shell = io.shellEnv !== undefined ? { shellEnv: io.shellEnv } : {};
    let config: AgentIdentityConfig;
    try {
      config = loadConfig('market', { argv, ...shell });
    } catch (error) {
      if (!(error instanceof ConfigError) || error.exitCode === 2) throw error;
      config = loadConfig('personal', { argv, ...shell });
    }
    const rest = argv.filter(
      (a, i) => a !== '--config' && argv[i - 1] !== '--config' && !a.startsWith('--config='),
    );
    const parsed = parseArgs(rest, ['negotiation']);
    if (parsed.positional.length !== 1 || parsed.positional[0] !== 'export')
      throw new UsageError(USAGE);
    const role = storeRole(config.storePath);
    // Re-validate with the schema of the store's actual role (the files share most keys).
    if (role === 'PERSONAL_AGENT' && config.kind === 'market')
      config = loadConfig('personal', { argv, ...shell });
    const negotiation = parsed.flags.get('negotiation');
    const events = exportEventsReadOnly({
      path: config.storePath,
      role,
      agentId: config.agentId,
      ...(typeof negotiation === 'string' ? { negotiationId: negotiation } : {}),
    });
    if (events.length > 0) io.stdout(toNdjson(events));
  });
}
