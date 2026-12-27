// SPDX-License-Identifier: Apache-2.0
// Entry point: `npm run events -- --config <file> export [--negotiation <id>] > <file>.ndjson`.
import { processIo } from './io.js';
import { runEventsCommand } from './eventsCommand.js';

process.exitCode = await runEventsCommand(process.argv.slice(2), {
  ...processIo,
  stdout: (t) => process.stdout.write(t), // NDJSON as is
});
