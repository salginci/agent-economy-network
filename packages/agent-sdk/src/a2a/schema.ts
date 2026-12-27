// SPDX-License-Identifier: Apache-2.0
// Validation against the A2A v1.0.1 JSON Schema bundle (Feature 002 T024; FR-006). The bundle is the
// one Feature 001 vendors and checksum-pins (D-024); it is loaded through the Registry's runtime
// exports, so there is a single copy. Every bundle definition sets additionalProperties: false.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';

export type A2ADefinition =
  | 'Message'
  | 'Part'
  | 'Task'
  | 'Send Message Request'
  | 'Send Message Response'
  | 'Get Task Request'
  | 'Cancel Task Request'
  | 'Agent Card';

const require = createRequire(import.meta.url);

/** Maps a bundle definition title ("Agent Interface") to its reference id (as in Feature 001). */
function definitionId(title: string): string {
  const compact = title.replace(/\s+/g, '');
  return ['Struct', 'Value', 'Timestamp'].includes(compact)
    ? `google.protobuf.${compact}.jsonschema.json`
    : `lf.a2a.v1.${compact}.jsonschema.json`;
}

let ajv: InstanceType<typeof Ajv2020> | undefined;

function load(): InstanceType<typeof Ajv2020> {
  if (ajv !== undefined) return ajv;
  const meta = JSON.parse(
    readFileSync(require.resolve('@aen/protocol/a2a/schema/agent-card-v1.0.1.meta.json'), 'utf8'),
  ) as { sha256: string; version: string };
  const bytes = readFileSync(require.resolve('@aen/protocol/a2a/schema/agent-card-v1.0.1.json'));
  if (
    meta.version !== '1.0.1' ||
    createHash('sha256').update(bytes).digest('hex') !== meta.sha256
  ) {
    throw new Error('A2A v1.0.1 schema bundle checksum mismatch');
  }
  const bundle = JSON.parse(bytes.toString('utf8')) as { definitions: Record<string, object> };
  const instance = new Ajv2020({ strict: false, allErrors: false, validateFormats: false });
  for (const [title, definition] of Object.entries(bundle.definitions)) {
    instance.addSchema({ ...definition, $id: definitionId(title) });
  }
  ajv = instance;
  return instance;
}

export function validateA2A(
  definition: A2ADefinition,
  value: unknown,
): { ok: true } | { ok: false; errors: string[] } {
  const validate: ValidateFunction | undefined = load().getSchema(definitionId(definition));
  if (validate === undefined) throw new Error(`A2A definition missing: ${definition}`);
  if (validate(value)) return { ok: true };
  return {
    ok: false,
    errors: (validate.errors ?? [])
      .slice(0, 5)
      .map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`),
  };
}
