// SPDX-License-Identifier: Apache-2.0
// T024: logger redaction (FR-012, R-14, D-018).
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { REDACTED, createLogger } from '../../../src/observability/logger.js';

function capture(): { stream: Writable; lines: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  return { stream, lines: () => chunks.join('') };
}

const SECRETS = {
  bearer: 'Bearer eyJhbGciOiJFUzI1NiJ9.secret-token-payload.signature',
  challenge: 'aen-verification=TopSecretChallengeValue1234567890',
  txt: 'aen-verification=TxtRecordContents987654321',
  body: '{"internal":"upstream response body"}',
  address: '10.20.30.40',
};

describe('logger redaction', () => {
  it('redacts sensitive fields at the top level and one level deep', () => {
    const { stream, lines } = capture();
    const logger = createLogger({ destination: stream });
    logger.info(
      {
        authorization: SECRETS.bearer,
        token: SECRETS.bearer,
        challengeValue: SECRETS.challenge,
        txtRecords: [SECRETS.txt],
        responseBody: SECRETS.body,
        resolvedAddress: SECRETS.address,
        attempt: {
          recordValue: SECRETS.challenge,
          body: SECRETS.body,
          resolvedAddresses: [SECRETS.address],
        },
        headers: { authorization: SECRETS.bearer },
        req: { headers: { authorization: SECRETS.bearer } },
        safe: 'visible',
      },
      'event',
    );
    const out = lines();
    for (const secret of Object.values(SECRETS)) expect(out).not.toContain(secret);
    expect(out).toContain(REDACTED);
    expect(out).toContain('visible');
  });

  it('logs requests by method and path only, never headers or query strings', () => {
    const { stream, lines } = capture();
    const logger = createLogger({ destination: stream });
    logger.info({
      req: {
        method: 'GET',
        url: '/v1/agents?cursor=abc',
        headers: { authorization: SECRETS.bearer },
        id: 'r1',
      },
    });
    const out = lines();
    expect(out).toContain('"path":"/v1/agents"');
    expect(out).not.toContain('cursor=abc');
    expect(out).not.toContain(SECRETS.bearer);
  });
});
