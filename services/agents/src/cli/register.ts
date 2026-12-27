// SPDX-License-Identifier: Apache-2.0
// Entry point: `npm run register -- --config <register file>`.
import { processIo } from './io.js';
import { runRegisterCommand } from './registerCommand.js';

process.exitCode = await runRegisterCommand(process.argv.slice(2), processIo);
