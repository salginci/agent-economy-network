// SPDX-License-Identifier: Apache-2.0
// Entry point: `npm run timeline -- <export1.ndjson> <export2.ndjson> [--negotiation <id>] [--format table|ndjson]`.
import { processIo } from './io.js';
import { runTimelineCommand } from './timelineCommand.js';

process.exitCode = await runTimelineCommand(process.argv.slice(2), processIo);
