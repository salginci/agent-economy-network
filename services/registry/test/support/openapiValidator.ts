// SPDX-License-Identifier: Apache-2.0
// OpenAPI response validator for integration and contract tests (T032; Constitution XIII).
// Bundles contracts/openapi.yaml to dereferenced JSON with the approved Redocly CLI (telemetry off),
// then validates response bodies against the JSON Schema 2020-12 response schemas with Ajv.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';

export const CONTRACT_PATH = path.resolve(
  import.meta.dirname,
  '../../../../specs/001-agent-registration-discovery/contracts/openapi.yaml',
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Json = Record<string, unknown>;

export interface ResponseCheck {
  readonly operationId: string;
  readonly status: number;
  readonly body: unknown;
  readonly contentType?: string;
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly errors: readonly ErrorObject[];
}

export interface ContractValidator {
  readonly document: Json;
  validateResponse(check: ResponseCheck): ValidationResult;
  assertResponse(check: ResponseCheck): void;
}

let cached: ContractValidator | undefined;

function bundleContract(): Json {
  const dir = mkdtempSync(path.join(tmpdir(), 'aen-contract-'));
  const out = path.join(dir, 'openapi.json');
  try {
    // Resolve the pinned Redocly CLI through Node module resolution, so the path works both in a
    // package-local install and when npm workspaces hoist dependencies to the repository root (D-038).
    const cliPackage = createRequire(import.meta.url).resolve('@redocly/cli/package.json');
    const cli = path.join(path.dirname(cliPackage), 'bin', 'cli.js');
    execFileSync(
      process.execPath,
      [cli, 'bundle', CONTRACT_PATH, '--dereferenced', '--ext', 'json', '--output', out],
      {
        env: { ...process.env, REDOCLY_TELEMETRY: 'off', REDOCLY_SUPPRESS_UPDATE_NOTICE: 'true' },
        stdio: 'pipe',
      },
    );
    return JSON.parse(readFileSync(out, 'utf8')) as Json;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function loadContractValidator(): ContractValidator {
  if (cached) return cached;
  const document = bundleContract();
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.addFormat('uuid', UUID);
  ajv.addFormat('date-time', (v: string) => !Number.isNaN(Date.parse(v)) && /T/.test(v));
  const compiled = new Map<string, ValidateFunction>();

  function findOperation(operationId: string): Json {
    const paths = document['paths'] as Record<string, Record<string, Json>>;
    for (const item of Object.values(paths)) {
      for (const op of Object.values(item)) {
        if (op && typeof op === 'object' && op['operationId'] === operationId) return op;
      }
    }
    throw new Error(`Unknown operationId: ${operationId}`);
  }

  function validatorFor(check: ResponseCheck): ValidateFunction {
    const op = findOperation(check.operationId);
    const responses = op['responses'] as Record<string, Json>;
    const response = responses[String(check.status)] ?? responses['default'];
    if (!response) throw new Error(`${check.operationId} does not declare status ${check.status}`);
    const content = response['content'] as Record<string, { schema: Json }> | undefined;
    if (!content) throw new Error(`${check.operationId} ${check.status} declares no body`);
    const mediaType = check.contentType?.split(';')[0]?.trim() ?? Object.keys(content)[0] ?? '';
    const media = content[mediaType];
    if (!media)
      throw new Error(`${check.operationId} ${check.status} does not declare ${mediaType}`);
    const key = `${check.operationId} ${check.status} ${mediaType}`;
    let fn = compiled.get(key);
    if (!fn) {
      fn = ajv.compile(media.schema);
      compiled.set(key, fn);
    }
    return fn;
  }

  cached = {
    document,
    validateResponse(check) {
      const fn = validatorFor(check);
      const valid = fn(check.body);
      return { valid, errors: valid ? [] : [...(fn.errors ?? [])] };
    },
    assertResponse(check) {
      const result = this.validateResponse(check);
      if (!result.valid) {
        throw new Error(
          `Response does not match contract (${check.operationId} ${check.status}): ${JSON.stringify(result.errors)}`,
        );
      }
    },
  };
  return cached;
}
