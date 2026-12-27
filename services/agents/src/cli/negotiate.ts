// SPDX-License-Identifier: Apache-2.0
// Entry point: `npm run negotiate -- --config <personal file> --product <id> --quantity <n>`.
import { processIo } from './io.js';
import { runNegotiateCommand } from './negotiateCommand.js';

process.exitCode = await runNegotiateCommand(process.argv.slice(2), processIo);
