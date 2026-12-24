// RFC 9457 problem responses and the stable code/reason catalogue (T021; FR-013, D-017).
// The catalogue mirrors contracts/openapi.yaml `Problem.code` and `Problem.reason`. Titles are fixed
// strings, so a response never carries internal detail; any `detail` text must be safe for clients.

export const PROBLEM_CODES = [
  'VALIDATION_FAILED',
  'UNKNOWN_FIELD',
  'INVALID_CURSOR',
  'ORIGIN_INVALID',
  'UNAUTHENTICATED',
  'NOT_FOUND',
  'AGENT_DEACTIVATED',
  'AGENT_NOT_PENDING',
  'CHALLENGE_EXPIRED',
  'CHALLENGE_ATTEMPTS_EXHAUSTED',
  'CHALLENGE_STILL_VALID',
  'KEY_PROOF_INVALID',
  'PUBLIC_KEY_REJECTED',
  'PUBLIC_KEY_ALREADY_USED',
  'KEY_AUTHORIZATION_REQUIRED',
  'IDEMPOTENCY_KEY_REUSED',
  'IDEMPOTENCY_REPLAY_UNAVAILABLE',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
] as const;
export type ProblemCode = (typeof PROBLEM_CODES)[number];

export const ORIGIN_INVALID_REASONS = [
  'SCHEME_NOT_ALLOWED',
  'IP_LITERAL',
  'PORT_NOT_ALLOWED',
  'PATH_NOT_ALLOWED',
  'QUERY_OR_FRAGMENT',
  'USERINFO',
  'IDNA_INVALID',
  'HOSTNAME_RESERVED',
  'MALFORMED',
  'LOCALHOST_NOT_ENABLED',
] as const;
export type OriginInvalidReason = (typeof ORIGIN_INVALID_REASONS)[number];

interface CatalogueEntry {
  readonly status: number;
  readonly title: string;
}

const CATALOGUE: Readonly<Record<ProblemCode, CatalogueEntry>> = {
  VALIDATION_FAILED: { status: 400, title: 'Request validation failed' },
  UNKNOWN_FIELD: { status: 400, title: 'Request contains an unknown field' },
  INVALID_CURSOR: { status: 400, title: 'Invalid pagination cursor' },
  ORIGIN_INVALID: { status: 422, title: 'Agent origin is not acceptable' },
  UNAUTHENTICATED: { status: 401, title: 'Authentication required' },
  NOT_FOUND: { status: 404, title: 'Not found' },
  AGENT_DEACTIVATED: { status: 409, title: 'Agent is deactivated' },
  AGENT_NOT_PENDING: { status: 409, title: 'Agent is not pending verification' },
  CHALLENGE_EXPIRED: { status: 409, title: 'Ownership challenge has expired' },
  CHALLENGE_ATTEMPTS_EXHAUSTED: { status: 409, title: 'Ownership challenge attempts exhausted' },
  CHALLENGE_STILL_VALID: { status: 409, title: 'Ownership challenge is still valid' },
  KEY_PROOF_INVALID: { status: 409, title: 'Signing-key proof is not valid' },
  PUBLIC_KEY_REJECTED: { status: 409, title: 'Public key is not acceptable' },
  PUBLIC_KEY_ALREADY_USED: { status: 409, title: 'Public key has already been registered' },
  KEY_AUTHORIZATION_REQUIRED: {
    status: 409,
    title: 'This change needs an authorization by the signing key',
  },
  IDEMPOTENCY_KEY_REUSED: {
    status: 409,
    title: 'Idempotency key was reused with a different request',
  },
  IDEMPOTENCY_REPLAY_UNAVAILABLE: {
    status: 409,
    title: 'Original response can no longer be reproduced',
  },
  RATE_LIMITED: { status: 429, title: 'Too many requests' },
  INTERNAL_ERROR: { status: 500, title: 'Internal server error' },
};

export const PROBLEM_TYPE_BASE = 'https://aen.invalid/problems/';
export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export interface ProblemFieldError {
  readonly field: string;
  readonly message: string;
}

export interface ProblemBody {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: ProblemCode;
  readonly detail?: string;
  readonly reason?: OriginInvalidReason;
  readonly errors?: readonly ProblemFieldError[];
}

export interface ProblemOptions {
  readonly detail?: string;
  readonly reason?: OriginInvalidReason;
  readonly errors?: readonly ProblemFieldError[];
  /** Seconds until retry; emitted as a `Retry-After` header for RATE_LIMITED. */
  readonly retryAfterSeconds?: number;
}

export function problemStatus(code: ProblemCode): number {
  return CATALOGUE[code].status;
}

export function buildProblem(code: ProblemCode, options: ProblemOptions = {}): ProblemBody {
  const entry = CATALOGUE[code];
  return {
    type: `${PROBLEM_TYPE_BASE}${code.toLowerCase().replaceAll('_', '-')}`,
    title: entry.title,
    status: entry.status,
    code,
    ...(options.detail !== undefined ? { detail: options.detail } : {}),
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
    ...(options.errors !== undefined ? { errors: options.errors } : {}),
  };
}

/** A mapped, expected error: the server error handler renders it with its contract code. */
export class ProblemError extends Error {
  public readonly code: ProblemCode;
  public readonly options: ProblemOptions;

  public constructor(code: ProblemCode, options: ProblemOptions = {}) {
    super(code);
    this.name = 'ProblemError';
    this.code = code;
    this.options = options;
  }

  public get status(): number {
    return problemStatus(this.code);
  }

  public toBody(): ProblemBody {
    return buildProblem(this.code, this.options);
  }
}

/** Uniform bodies for responses that must never vary with the underlying cause (G3b, G3c, G3a). */
export const UNAUTHENTICATED_BODY: ProblemBody = Object.freeze(buildProblem('UNAUTHENTICATED'));
export const NOT_FOUND_BODY: ProblemBody = Object.freeze(buildProblem('NOT_FOUND'));
export const INTERNAL_ERROR_BODY: ProblemBody = Object.freeze(buildProblem('INTERNAL_ERROR'));
