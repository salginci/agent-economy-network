// SPDX-License-Identifier: Apache-2.0
// Entry point: `npm run limits -- --config <personal file> set|list ...` (contracts/cli.md).
import { processIo } from './io.js';
import { runLimitsCommand } from './limitsCommand.js';

process.exitCode = await runLimitsCommand(process.argv.slice(2), processIo);
