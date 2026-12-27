// SPDX-License-Identifier: Apache-2.0
// Test-only TLS material, generated locally with OpenSSL (no network). One self-signed certificate
// per test process, valid for the given hostnames, used both as the server certificate and as the
// extra trusted CA passed to the fetcher's test seam.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface TestCertificate {
  readonly key: string;
  readonly cert: string;
}

export function generateCertificate(hostnames: readonly string[]): TestCertificate {
  const dir = mkdtempSync(path.join(tmpdir(), 'aen-tls-'));
  try {
    const key = path.join(dir, 'key.pem');
    const cert = path.join(dir, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '1',
        '-subj',
        `/CN=${hostnames[0] ?? 'localhost'}`,
        '-addext',
        `subjectAltName=${hostnames.map((h) => `DNS:${h}`).join(',')}`,
        '-addext',
        'basicConstraints=critical,CA:TRUE',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'pipe' },
    );
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
