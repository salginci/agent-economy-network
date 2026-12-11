// Issuer slot of the harness: starts the real issuer runtime in-process with captured logs.
import { createIssuerRuntime, type IssuerRuntime } from '../../src/issuer/runtime.js';
import type { IssuerConfig } from '../../src/shared/config.js';
import type { HttpObserver } from '../../src/shared/http.js';
import { captureLogger, type CapturedLogger } from './logCapture.js';

export interface HarnessIssuer {
  readonly url: string;
  readonly runtime: IssuerRuntime;
  readonly logs: CapturedLogger;
  close(): Promise<void>;
}

export async function startIssuerForHarness(
  config: IssuerConfig,
  onEgress: (method: string, url: string) => void,
  onHttpResponse?: HttpObserver,
): Promise<HarnessIssuer> {
  const logs = captureLogger();
  const runtime = await createIssuerRuntime(config, {
    logger: logs.logger,
    onEgress,
    ...(onHttpResponse !== undefined ? { onHttpResponse } : {}),
  });
  await runtime.listen();
  return { url: config.issuerUrl, runtime, logs, close: () => runtime.close() };
}
