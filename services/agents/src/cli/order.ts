// SPDX-License-Identifier: Apache-2.0
// Entry point: `npm run order -- --config <personal file> place|cancel|status <negotiationId> | list`
// (Feature 003 T034, T056, T066).
import { processIo } from './io.js';
import { runOrderCommand } from './orderCommand.js';

process.exitCode = await runOrderCommand(process.argv.slice(2), processIo);
