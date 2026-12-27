// SPDX-License-Identifier: Apache-2.0
// OpenAPI contract validation for the agents' HTTP interfaces (T033, T041, T062; Feature 003 T054). The
// YAML contract is bundled and dereferenced with the pinned Redocly CLI, then responses are validated
// with Ajv. Feature 002 contracts are the default; Feature 003 contracts are loaded with
// FEATURE_003_CONTRACTS_DIR (market-agent-owner-orders.openapi.yaml).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';

export const CONTRACTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../specs/002-a2a-agent-interaction-negotiation/contracts',
);
export const FEATURE_003_CONTRACTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../specs/003-order-management/contracts',
);

type Json = Record<string, unknown>;

function bundle(file: string, dir: string): Json {
  const tmp = mkdtempSync(path.join(tmpdir(), 'aen-agents-contract-'));
  const out = path.join(tmp, 'bundle.json');
  try {
    const pkg = createRequire(import.meta.url).resolve('@redocly/cli/package.json');
    execFileSync(
      process.execPath,
      [
        path.join(path.dirname(pkg), 'bin', 'cli.js'),
        'bundle',
        path.join(dir, file),
        '--dereferenced',
        '--ext',
        'json',
        '--output',
        out,
      ],
      {
        env: { ...process.env, REDOCLY_TELEMETRY: 'off', REDOCLY_SUPPRESS_UPDATE_NOTICE: 'true' },
        stdio: 'pipe',
      },
    );
    return JSON.parse(readFileSync(out, 'utf8')) as Json;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export interface ContractValidator {
  /** Validates a response body for `operationId` and status; throws with the errors when invalid. */
  check(operationId: string, status: number, body: unknown): void;
  operations(): string[];
}

export function loadContract(file: string, dir: string = CONTRACTS_DIR): ContractValidator {
  const doc = bundle(file, dir);
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  const validators = new Map<string, ValidateFunction>();
  const paths = doc['paths'] as Record<string, Record<string, Json>>;
  for (const item of Object.values(paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (!['get', 'post', 'put', 'delete', 'patch'].includes(method)) continue;
      const operationId = op['operationId'] as string;
      for (const [status, response] of Object.entries(op['responses'] as Record<string, Json>)) {
        const content = (response['content'] ?? {}) as Record<string, { schema?: Json }>;
        const schema = Object.values(content)[0]?.schema;
        if (schema !== undefined) validators.set(`${operationId} ${status}`, ajv.compile(schema));
      }
    }
  }
  return {
    check(operationId, status, body) {
      const v = validators.get(`${operationId} ${status}`);
      if (v === undefined)
        throw new Error(`${file}: no response ${status} declared for ${operationId}`);
      if (!v(body))
        throw new Error(
          `${file}: ${operationId} ${status} violates the contract: ${JSON.stringify(v.errors)}`,
        );
    },
    operations: () => [...validators.keys()],
  };
}
