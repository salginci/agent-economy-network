// SPDX-License-Identifier: Apache-2.0
// SEC-11 (D-065): anonymous traffic cannot fill log storage.
import { describe, expect, it, vi } from 'vitest';
import { createHttpServer, REQUEST_LOG_RECORDS_PER_MINUTE } from '../../src/shared/http.js';
import { captureLogger } from '../support/logCapture.js';

describe('request logging', () => {
  it('is capped per minute, for matched, unknown and oversized requests', async () => {
    const logs = captureLogger();
    const app = createHttpServer(logs.logger);
    app.post('/a2a/jsonrpc', () => ({}));
    await app.ready();
    for (let i = 0; i < 300; i++) {
      await app.inject({ method: 'POST', url: '/a2a/jsonrpc', payload: {} });
      await app.inject({ method: 'GET', url: `/nothing-here-${i}` });
      await app.inject({
        method: 'POST',
        url: '/a2a/jsonrpc',
        headers: { 'content-type': 'application/json' },
        payload: 'x'.repeat(70_000),
      });
    }
    await app.close();
    const lines = logs.text().split('\n').filter(Boolean);
    // One window, or two if the test crossed a minute boundary, plus the suppression notice.
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(2 * REQUEST_LOG_RECORDS_PER_MINUTE + 1);
  });

  it('uses the configured budget, reports what it dropped and starts again the next minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
      const logs = captureLogger();
      const app = createHttpServer(logs.logger, undefined, 4);
      await app.ready();
      const get = () => app.inject({ method: 'GET', url: '/nothing' });
      const lines = () => logs.text().split('\n').filter(Boolean);
      for (let i = 0; i < 50; i++) await get();
      const first = lines().length;
      expect(first).toBeLessThanOrEqual(4);
      vi.setSystemTime(new Date('2026-12-24T10:01:00Z'));
      await get();
      await app.close();
      expect(logs.text()).toMatch(/"suppressed":\d+[^\n]*request log records suppressed/);
      expect(lines().length).toBeGreaterThan(first + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});
