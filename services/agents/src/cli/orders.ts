// SPDX-License-Identifier: Apache-2.0
// Entry point: `npm run orders -- --config <catalog file> list [--status PLACED|CANCELED]`
// (Feature 003 T057).
import { processIo } from './io.js';
import { runOrdersCommand } from './ordersCommand.js';

process.exitCode = await runOrdersCommand(process.argv.slice(2), processIo);
