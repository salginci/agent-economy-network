// SPDX-License-Identifier: Apache-2.0
// Contract audit for every response served by a test app (T096; Constitution XIII, FR-013).
// buildRegistryTestApp registers an onSend hook that matches each request to its OpenAPI operation and
// validates the status (must be declared) and the body (must match the declared schema). Violations
// are collected per test file and fail the file in test/support/setup.ts. Requests to paths that are
// not in the contract (for example unknown routes) are not audited.
import { loadContractValidator } from './openapiValidator.js';

const VIOLATIONS = Symbol.for('aen.registry.contractViolations');
type Store = { [VIOLATIONS]?: string[] };

export function contractViolations(): string[] {
  const store = globalThis as Store;
  store[VIOLATIONS] ??= [];
  return store[VIOLATIONS];
}

interface Route {
  readonly method: string;
  readonly pattern: RegExp;
  readonly operationId: string;
  readonly declared: ReadonlySet<string>;
  readonly specificity: number;
}

let routes: Route[] | undefined;

function loadRoutes(): Route[] {
  if (routes) return routes;
  const document = loadContractValidator().document;
  const paths = document['paths'] as Record<string, Record<string, Record<string, unknown>>>;
  const out: Route[] = [];
  for (const [template, item] of Object.entries(paths)) {
    const pattern = new RegExp(`^${template.replace(/\{[^}]+\}/g, '[^/]+')}$`);
    const specificity = template.split('/').filter((s) => !s.startsWith('{')).length;
    for (const [method, op] of Object.entries(item)) {
      if (typeof op !== 'object' || op === null || typeof op['operationId'] !== 'string') continue;
      out.push({
        method: method.toUpperCase(),
        pattern,
        operationId: op['operationId'],
        declared: new Set(
          Object.keys((op['responses'] as Record<string, unknown> | undefined) ?? {}),
        ),
        specificity,
      });
    }
  }
  routes = out.sort((a, b) => b.specificity - a.specificity);
  return routes;
}

export function auditResponse(
  method: string,
  url: string,
  status: number,
  contentType: string | undefined,
  payload: unknown,
): void {
  const pathname = url.split('?')[0] ?? url;
  const route = loadRoutes().find((r) => r.method === method && r.pattern.test(pathname));
  if (!route) return;
  const where = `${method} ${pathname} → ${status} (${route.operationId})`;
  if (!route.declared.has(String(status)) && !route.declared.has('default')) {
    contractViolations().push(`${where}: status not declared in the contract`);
    return;
  }
  if (typeof payload !== 'string' || payload === '') return;
  let body: unknown;
  try {
    body = JSON.parse(payload);
  } catch {
    contractViolations().push(`${where}: body is not JSON`);
    return;
  }
  try {
    const result = loadContractValidator().validateResponse({
      operationId: route.operationId,
      status,
      body,
      ...(contentType === undefined ? {} : { contentType }),
    });
    if (!result.valid) contractViolations().push(`${where}: ${JSON.stringify(result.errors)}`);
  } catch (error) {
    contractViolations().push(`${where}: ${(error as Error).message}`);
  }
}
