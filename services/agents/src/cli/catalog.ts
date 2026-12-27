// SPDX-License-Identifier: Apache-2.0
// Entry point: `npm run catalog -- --config <catalog file> list|put|remove ...` (contracts/cli.md).
import { processIo } from './io.js';
import { runCatalogCommand } from './catalogCommand.js';

process.exitCode = await runCatalogCommand(process.argv.slice(2), processIo);
