import js from '@eslint/js';
import next from '@next/eslint-plugin-next';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

const noSystemClient = {
  group: ['@sentinelapi/database/system'],
  message: 'Bypasses tenant isolation. Allowed only in the files listed in eslint.config.js.',
  allowTypeImports: true,
};
const modulePublicApi = {
  // From inside a module, siblings look like "../<module>/..."; from outside, "modules/<module>/...".
  regex: '(^\\.\\./(?!\\.\\.)[^/]+/|modules/[^/]+/)(?!index\\.js$).+',
  message: 'Import another module only through its index.ts.',
};

export default defineConfig(
  {
    ignores: ['**/dist/', '**/.next/', '**/generated/', '**/next-env.d.ts', '**/node_modules/'],
  },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      'no-restricted-properties': [
        'error',
        ...['$queryRawUnsafe', '$executeRawUnsafe'].map((property) => ({
          property,
          message: 'Open to SQL injection. Use the tagged template instead.',
        })),
      ],
    },
  },
  {
    files: ['apps/api/src/**/*.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', { patterns: [noSystemClient] }],
    },
  },
  {
    files: ['apps/api/src/modules/**/*.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { patterns: [noSystemClient, modulePublicApi] },
      ],
    },
  },
  {
    // The reviewed list of files that may work across tenants.
    files: [
      'apps/api/src/create-api.ts',
      'apps/api/src/create-ingest.ts',
      'apps/api/src/worker.ts',
    ],
    rules: { '@typescript-eslint/no-restricted-imports': 'off' },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    plugins: { '@next/next': next },
    rules: { ...next.configs.recommended.rules, ...next.configs['core-web-vitals'].rules },
    settings: { next: { rootDir: 'apps/web' } },
  },
  {
    files: ['**/*.test.{ts,tsx}', '**/test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-implied-eval': 'off',
      // expect.any() and friends are typed as any.
      '@typescript-eslint/no-unsafe-assignment': 'off',
    },
  },
  {
    files: ['scripts/load/*.js'],
    languageOptions: { globals: { __ENV: 'readonly' } },
  },
  {
    files: ['scripts/**/*.mjs', 'packages/sdk-node/bench.mjs', '*.js'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        crypto: 'readonly',
        URLSearchParams: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },
);
