// SPDX-License-Identifier: Apache-2.0
// ESLint flat config for the AEN agents package (Feature 002, T005, T007).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['node_modules/', 'dist/', 'build/', 'coverage/', '**/*.min.js'],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { process: 'readonly', console: 'readonly' },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': 'error',
    },
  },
  {
    // T007: production code must never reach test-only seams (standing rule; D-038). The Registry's
    // test-support exports and this package's own test helpers are importable from tests only.
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@aen/registry/test-support', '@aen/registry/test-support/*'],
              message: 'Test-only Registry seams must never be imported by production agent code.',
            },
            {
              group: ['**/test/**', '../test/*', '../../test/*', '../../../test/*'],
              message: 'Production agent code must not import test helpers.',
            },
          ],
        },
      ],
    },
  },
);
