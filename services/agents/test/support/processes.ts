// SPDX-License-Identifier: Apache-2.0
// Child-process helpers for tests that run the agents as separate processes (T028, T060).
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';

export const AGENTS_ROOT = path.resolve(import.meta.dirname, '../..');
const tsxLoader = createRequire(import.meta.url).resolve('tsx');

/** A free loopback TCP port (bound then released). */
export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Writes a config file derived from a committed example with the given values replaced or added. */
export function deriveConfig(
  example: string,
  target: string,
  values: Record<string, string>,
): string {
  const lines = readFileSync(path.join(AGENTS_ROOT, 'config', example), 'utf8').split('\n');
  const seen = new Set<string>();
  const out = lines.map((line) => {
    const m = /^([A-Z0-9_]+)=/.exec(line);
    if (m === null || !((m[1] as string) in values)) return line;
    seen.add(m[1] as string);
    return `${m[1]}=${values[m[1] as string]}`;
  });
  for (const [k, v] of Object.entries(values)) if (!seen.has(k)) out.push(`${k}=${v}`);
  writeFileSync(target, out.join('\n'));
  chmodSync(target, 0o600);
  return target;
}

/** The parent environment without any AEN_* variable, so children read only their --config file. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('AEN_')) env[k] = v;
  return { ...env, ...extra };
}

export interface RunningProcess {
  readonly proc: ChildProcess;
  output(): string;
  stop(): Promise<number | null>;
  exited: Promise<number | null>;
}

/** Spawns `node --import tsx <script> ...args`. */
export function startProcess(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv = cleanEnv(),
  preload: string[] = [],
): RunningProcess {
  const imports = preload.flatMap((p) => ['--import', p]);
  const proc = spawn(
    process.execPath,
    ['--import', tsxLoader, ...imports, path.join(AGENTS_ROOT, script), ...args],
    {
      cwd: AGENTS_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let out = '';
  proc.stdout?.on('data', (c: Buffer) => (out += c.toString()));
  proc.stderr?.on('data', (c: Buffer) => (out += c.toString()));
  const exited = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
  return {
    proc,
    output: () => out,
    exited,
    async stop() {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGTERM');
      return exited;
    },
  };
}

/** Waits until the process output contains `text`, or fails after `timeoutMs`. */
export async function waitForOutput(
  p: RunningProcess,
  text: string,
  timeoutMs = 20_000,
): Promise<void> {
  const started = Date.now();
  while (!p.output().includes(text)) {
    if (p.proc.exitCode !== null)
      throw new Error(`process exited (${p.proc.exitCode}): ${p.output()}`);
    if (Date.now() - started > timeoutMs)
      throw new Error(`timed out waiting for "${text}": ${p.output()}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Runs a command to completion and returns its exit code and output. */
export async function runToCompletion(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv = cleanEnv(),
): Promise<{ code: number | null; output: string }> {
  const p = startProcess(script, args, env);
  const code = await p.exited;
  return { code, output: p.output() };
}
