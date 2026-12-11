# Workspace Migration Baseline — Feature 002 (T001, T003)

Registry regression evidence for D-038 (npm workspaces). The Registry suite must give identical
results before and after the migration.

## T001 — before the migration (2026-12-10, `services/registry`, own lockfile)

| Check | Command | Result |
|---|---|---|
| Type check | `npm run typecheck` | exit 0 |
| ESLint | `npm run lint` | exit 0 |
| Prettier | `npm run format:check` | exit 0 |
| OpenAPI lint | `npm run lint:openapi` | exit 0 (3 known warnings) |
| Tests | `npm test` | exit 0; 54 files passed; 535 tests passed; 0 skipped; 0 unhandled errors |

## T002 — migration

- Root `package.json` (`workspaces: ["services/*"]`), `.npmrc` (`engine-strict`, `save-exact`),
  `.node-version` (`26.13.1`) and `.gitignore` (`node_modules/`) were added.
- The root `package-lock.json` was seeded from the Registry's lockfile, so npm kept every locked version.
  `services/registry/package-lock.json` was removed.
- `services/registry/package.json`: unchanged (0 diff lines).
- Resolved dependency tree of `@aen/registry`: 356 name@version entries before and after, with
  **no version differences**.
- Install scripts were not approved (npm 11 default policy unchanged).

## T003 — after the migration (from the repository root, `-w services/registry`)

| Check | Result |
|---|---|
| Type check, ESLint, Prettier, OpenAPI lint | exit 0 (3 known OpenAPI warnings) |
| Tests, first run | **1 regression found:** `test/support/openapiValidator.ts` located the Redocly CLI through a hard-coded `services/registry/node_modules/.bin/redocly` path, which no longer exists once npm workspaces hoist dependencies to the root |
| Fix | Smallest test-support change: resolve `@redocly/cli` through Node module resolution and run its `bin/cli.js` with the current Node. No product code changed. The regression is covered by the existing contract suites, which exercise the validator |
| Tests, after the fix | exit 0; 54 files passed; 535 tests passed; 0 skipped; 0 unhandled errors. **Identical to the T001 baseline** |

## T008–T010 — after the exports map and the additive pinned request

- `services/registry/package.json` gained only an `exports` map (runtime: `config/config`, the egress
  modules, `egress/pinnedRequest`, `a2a/validateCard`, `a2a/interfacePolicy`, `origin/normalize`;
  test only: `./test-support/*`). No file moved, and no script or dependency changed.
- `src/egress/fetchAgentCard.ts`: `mapError` became exported (one keyword; behaviour unchanged).
- New: `src/egress/pinnedRequest.ts` and `test/security/egressPost.test.ts` (9 tests).
- Static checks: typecheck, ESLint and Prettier exit 0.
- Tests: exit 0; 55 files passed; **544 tests passed** (535 baseline + 9 new); 0 skipped; 0 unhandled
  errors. Every baseline test still passes.
