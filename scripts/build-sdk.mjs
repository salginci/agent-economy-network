// SPDX-License-Identifier: Apache-2.0
// Builds @aen/protocol and @aen/agent-sdk to JavaScript with type declarations and packs them into
// dist-packages/*.tgz (D-066). Nothing is published. The workspaces keep running from source; only the
// tarballs contain compiled files. Usage: npm run build:sdk
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist-packages');
const work = mkdtempSync(path.join(tmpdir(), 'aen-build-'));
const PACKAGES = ['protocol', 'agent-sdk'];
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const files = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name));

try {
  const config = path.join(work, 'tsconfig.json');
  const base = readJson(path.join(root, 'packages/agent-sdk/tsconfig.json')).compilerOptions;
  writeFileSync(
    config,
    JSON.stringify({
      compilerOptions: {
        ...base,
        noEmit: false,
        declaration: true,
        rootDir: path.join(root, 'packages'),
        outDir: path.join(work, 'js'),
        typeRoots: [path.join(root, 'node_modules/@types')],
      },
      include: PACKAGES.map((p) => path.join(root, 'packages', p, 'src/**/*.ts')),
    }),
  );
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-p', config], { stdio: 'inherit' });

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  for (const name of PACKAGES) {
    const source = path.join(root, 'packages', name);
    const stage = path.join(work, 'stage', name);
    cpSync(path.join(work, 'js', name, 'src'), stage, { recursive: true });
    // Schemas, pinned data and hand-written declarations are not emitted by the compiler.
    cpSync(path.join(source, 'src'), stage, {
      recursive: true,
      filter: (file) => !file.endsWith('.ts') || file.endsWith('.d.ts'),
    });
    // A declaration that uses an untyped library needs to carry our types for it.
    for (const file of files(stage).filter((f) => f.endsWith('.d.ts'))) {
      const text = readFileSync(file, 'utf8');
      if (!/from 'tr46'/.test(text) || text.includes('declare module')) continue;
      const types = path.relative(path.dirname(file), path.join(stage, 'types/tr46.d.ts'));
      writeFileSync(file, `/// <reference path="${types}" />\n${text}`);
    }
    const manifest = readJson(path.join(source, 'package.json'));
    const entry = (p) => ({ types: `${p}.d.ts`, default: `${p}.js` });
    writeFileSync(
      path.join(stage, 'package.json'),
      JSON.stringify(
        {
          name: manifest.name,
          version: manifest.version,
          private: true,
          description: manifest.description,
          license: manifest.license,
          type: 'module',
          engines: manifest.engines,
          exports: {
            ...(name === 'agent-sdk' ? { '.': entry('./index') } : {}),
            './*.json': './*.json',
            './*': entry('./*'),
          },
          dependencies: manifest.dependencies,
        },
        null,
        2,
      ),
    );
    for (const file of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md'])
      cpSync(path.join(root, file), path.join(stage, file));
    execFileSync('npm', ['pack', '--silent', '--pack-destination', out], { cwd: stage });
  }
  console.log(`Built ${readdirSync(out).join(' and ')} in dist-packages/`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
