// SPDX-License-Identifier: Apache-2.0
// A2A v1.0.1 Agent Card validation (T059; FR-003, FR-005, D-011, R-13; data-model.md
// AgentSkill.skill_id, AgentSkill.tags, Agent.card_snapshot, Agent.card_digest,
// Agent.a2a_protocol_version).
// 1. JSON parse of the fetched body (CARD_INVALID_JSON).
// 2. JSON Schema 2020-12 validation against the vendored, checksum-verified v1.0.1 bundle
//    (CARD_SCHEMA_INVALID).
// 3. AEN semantic checks: the C-002 required fields, at least one interface declaring A2A protocol
//    version exactly "1.0" (D-024), unique skill ids (CARD_SCHEMA_INVALID); size bounds
//    (CARD_LIMITS_EXCEEDED).
// 4. A technical-only snapshot (no provider, security or commercial data) and its digest.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';

export const A2A_PROTOCOL_VERSION = '1.0.1';
/** The AgentInterface.protocolVersion value required for this feature (D-024). */
export const INTERFACE_PROTOCOL_VERSION = '1.0';
const SCHEMA_DIR = path.resolve(import.meta.dirname, 'schema');

/** AEN size bounds (research R-13 proposal values). */
export const CARD_LIMITS = {
  nameMax: 200,
  descriptionMax: 4000,
  versionMax: 64,
  interfacesMax: 20,
  interfaceUrlMax: 2048,
  skillsMax: 100,
  skillIdMax: 128,
  skillNameMax: 200,
  skillDescriptionMax: 4000,
  tagsPerSkillMax: 20,
  tagMax: 64,
  modesMax: 50,
} as const;

export type CardResultCode = 'CARD_INVALID_JSON' | 'CARD_SCHEMA_INVALID' | 'CARD_LIMITS_EXCEEDED';

export interface CardInterface {
  readonly url: string;
  readonly protocolBinding: string;
  readonly protocolVersion: string;
}

export interface CardSkill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
}

export interface CardSnapshot {
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly supportedInterfaces: readonly CardInterface[];
  readonly capabilities: {
    readonly streaming?: boolean;
    readonly pushNotifications?: boolean;
    readonly extendedAgentCard?: boolean;
  };
  readonly defaultInputModes: readonly string[];
  readonly defaultOutputModes: readonly string[];
  readonly skills: readonly CardSkill[];
}

export interface SkillIndexEntry {
  readonly skillId: string;
  /** Lowercased, de-duplicated (C-004). */
  readonly tags: readonly string[];
}

export type CardValidation =
  | {
      readonly ok: true;
      readonly snapshot: CardSnapshot;
      readonly digest: string;
      readonly skills: readonly SkillIndexEntry[];
      readonly protocolVersion: typeof A2A_PROTOCOL_VERSION;
    }
  | { readonly ok: false; readonly code: CardResultCode };

export class CardSchemaError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'CardSchemaError';
  }
}

/** Maps a bundle definition title ("Agent Interface") to its reference id. */
function definitionId(title: string): string {
  const compact = title.replace(/\s+/g, '');
  return ['Struct', 'Value', 'Timestamp'].includes(compact)
    ? `google.protobuf.${compact}.jsonschema.json`
    : `lf.a2a.v1.${compact}.jsonschema.json`;
}

let compiled: ValidateFunction | undefined;

/** Loads the vendored bundle (checksum-verified) and compiles the Agent Card schema. */
export function loadAgentCardSchema(dir: string = SCHEMA_DIR): ValidateFunction {
  if (compiled && dir === SCHEMA_DIR) return compiled;
  const meta = JSON.parse(readFileSync(path.join(dir, 'agent-card-v1.0.1.meta.json'), 'utf8')) as {
    sha256: string;
    file: string;
  };
  const bytes = readFileSync(path.join(dir, meta.file));
  if (createHash('sha256').update(bytes).digest('hex') !== meta.sha256) {
    throw new CardSchemaError('A2A schema bundle checksum mismatch');
  }
  const bundle = JSON.parse(bytes.toString('utf8')) as { definitions: Record<string, object> };
  const ajv = new Ajv2020({ strict: false, allErrors: false, validateFormats: false });
  for (const [title, definition] of Object.entries(bundle.definitions)) {
    ajv.addSchema({ ...definition, $id: definitionId(title) });
  }
  const validate = ajv.getSchema(definitionId('Agent Card'));
  if (!validate) throw new CardSchemaError('Agent Card definition missing from bundle');
  // Compiling resolves every reference; an unresolved one throws here, at startup.
  if (dir === SCHEMA_DIR) compiled = validate;
  return validate;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === 'string');
const tooLong = (v: string | undefined, max: number): boolean => (v ?? '').length > max;

type RawCard = Record<string, unknown>;

/** Parses and validates a fetched Agent Card body. Never throws for card content problems. */
export function validateAgentCard(body: Buffer | string): CardValidation {
  let card: unknown;
  try {
    card = JSON.parse(typeof body === 'string' ? body : body.toString('utf8'));
  } catch {
    return { ok: false, code: 'CARD_INVALID_JSON' };
  }
  if (card === null || typeof card !== 'object' || Array.isArray(card))
    return { ok: false, code: 'CARD_SCHEMA_INVALID' };
  if (!loadAgentCardSchema()(card)) return { ok: false, code: 'CARD_SCHEMA_INVALID' };
  const c = card as RawCard;

  // C-002 required fields (the published bundle marks none as required).
  const interfaces = c['supportedInterfaces'];
  const skills = c['skills'];
  if (
    !isNonEmptyString(c['name']) ||
    typeof c['description'] !== 'string' ||
    !isNonEmptyString(c['version']) ||
    c['capabilities'] === null ||
    typeof c['capabilities'] !== 'object' ||
    !isStringArray(c['defaultInputModes']) ||
    !isStringArray(c['defaultOutputModes']) ||
    !Array.isArray(interfaces) ||
    interfaces.length === 0 ||
    !Array.isArray(skills)
  ) {
    return { ok: false, code: 'CARD_SCHEMA_INVALID' };
  }

  const parsedInterfaces: CardInterface[] = [];
  for (const i of interfaces as RawCard[]) {
    if (
      !isNonEmptyString(i['url']) ||
      !isNonEmptyString(i['protocolBinding']) ||
      !isNonEmptyString(i['protocolVersion'])
    ) {
      return { ok: false, code: 'CARD_SCHEMA_INVALID' };
    }
    parsedInterfaces.push({
      url: i['url'],
      protocolBinding: i['protocolBinding'],
      protocolVersion: i['protocolVersion'],
    });
  }
  // D-024: at least one supported interface must declare protocolVersion exactly "1.0".
  if (!parsedInterfaces.some((i) => i.protocolVersion === INTERFACE_PROTOCOL_VERSION)) {
    return { ok: false, code: 'CARD_SCHEMA_INVALID' };
  }

  const parsedSkills: CardSkill[] = [];
  const seen = new Set<string>();
  for (const s of skills as RawCard[]) {
    if (!isNonEmptyString(s['id']) || !isNonEmptyString(s['name']))
      return { ok: false, code: 'CARD_SCHEMA_INVALID' };
    if (seen.has(s['id'])) return { ok: false, code: 'CARD_SCHEMA_INVALID' };
    seen.add(s['id']);
    const tags = isStringArray(s['tags']) ? s['tags'] : [];
    parsedSkills.push({
      id: s['id'],
      name: s['name'],
      description: typeof s['description'] === 'string' ? s['description'] : '',
      tags,
    });
  }

  // Size bounds.
  const inputModes = c['defaultInputModes'] as string[];
  const outputModes = c['defaultOutputModes'] as string[];
  if (
    tooLong(c['name'] as string, CARD_LIMITS.nameMax) ||
    tooLong(c['description'] as string, CARD_LIMITS.descriptionMax) ||
    tooLong(c['version'] as string, CARD_LIMITS.versionMax) ||
    parsedInterfaces.length > CARD_LIMITS.interfacesMax ||
    parsedInterfaces.some((i) => i.url.length > CARD_LIMITS.interfaceUrlMax) ||
    parsedSkills.length > CARD_LIMITS.skillsMax ||
    inputModes.length > CARD_LIMITS.modesMax ||
    outputModes.length > CARD_LIMITS.modesMax ||
    parsedSkills.some(
      (s) =>
        s.id.length > CARD_LIMITS.skillIdMax ||
        s.name.length > CARD_LIMITS.skillNameMax ||
        s.description.length > CARD_LIMITS.skillDescriptionMax ||
        s.tags.length > CARD_LIMITS.tagsPerSkillMax ||
        s.tags.some((t) => t.length > CARD_LIMITS.tagMax),
    )
  ) {
    return { ok: false, code: 'CARD_LIMITS_EXCEEDED' };
  }

  const caps = c['capabilities'] as RawCard;
  const capabilities: CardSnapshot['capabilities'] = {
    ...(typeof caps['streaming'] === 'boolean' ? { streaming: caps['streaming'] } : {}),
    ...(typeof caps['pushNotifications'] === 'boolean'
      ? { pushNotifications: caps['pushNotifications'] }
      : {}),
    ...(typeof caps['extendedAgentCard'] === 'boolean'
      ? { extendedAgentCard: caps['extendedAgentCard'] }
      : {}),
  };
  const snapshot: CardSnapshot = {
    name: c['name'] as string,
    description: c['description'] as string,
    version: c['version'] as string,
    supportedInterfaces: parsedInterfaces,
    capabilities,
    defaultInputModes: inputModes,
    defaultOutputModes: outputModes,
    skills: parsedSkills,
  };
  const skillIndex = parsedSkills.map((s) => ({
    skillId: s.id,
    tags: [...new Set(s.tags.map((t) => t.toLowerCase()))],
  }));
  return {
    ok: true,
    snapshot,
    digest: createHash('sha256').update(canonicalJson(card)).digest('hex'),
    skills: skillIndex,
    protocolVersion: A2A_PROTOCOL_VERSION,
  };
}
