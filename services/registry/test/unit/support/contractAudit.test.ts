// SPDX-License-Identifier: Apache-2.0
// T096: the contract audit reports undeclared statuses and schema mismatches, and ignores paths that
// are not in the contract.
import { afterEach, describe, expect, it } from 'vitest';
import { auditResponse, contractViolations } from '../../support/contractAudit.js';

const id = '01900000-0000-7000-8000-000000000001';
afterEach(() => {
  contractViolations().splice(0); // keep the per-file check in setup.ts clean
});

describe('contract audit', () => {
  it('accepts a response that matches the contract', () => {
    auditResponse(
      'GET',
      '/v1/agents?limit=5',
      200,
      'application/json; charset=utf-8',
      JSON.stringify({ data: [], nextCursor: null }),
    );
    expect(contractViolations()).toEqual([]);
  });

  it('reports a status the operation does not declare', () => {
    auditResponse('DELETE', `/v1/agents/${id}`, 429, 'application/problem+json', '{}');
    expect(contractViolations()).toEqual([
      expect.stringContaining('deactivateAgent): status not declared'),
    ]);
  });

  it('reports a body that does not match the declared schema', () => {
    auditResponse('GET', '/v1/agents', 200, 'application/json', JSON.stringify({ data: 'nope' }));
    expect(contractViolations()).toEqual([expect.stringContaining('(discoverAgents)')]);
  });

  it('picks the most specific path and ignores paths outside the contract', () => {
    auditResponse(
      'GET',
      '/v1/owners/me/agents',
      200,
      'application/json',
      JSON.stringify({ data: [], nextCursor: null }),
    );
    auditResponse('GET', '/test/crash', 500, 'application/problem+json', '{}');
    auditResponse('GET', '/v1/unknown/route', 404, 'application/problem+json', '{}');
    expect(contractViolations()).toEqual([]);
  });
});
