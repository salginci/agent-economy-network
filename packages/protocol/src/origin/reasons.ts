// SPDX-License-Identifier: Apache-2.0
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
