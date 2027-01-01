import { defineConfig } from 'vite-plus';
import restricted from './scripts/restricted-imports.json' with { type: 'json' };

export default defineConfig({
  define: {
    LITTLE_DAYS_BUILD_API_BASE: JSON.stringify(process.env.LITTLE_DAYS_API_BASE ?? ''),
  },
  run: {
    tasks: {
      build: { command: 'node scripts/build.ts', cache: false },
      smoke: { command: 'node scripts/smoke.ts', dependsOn: ['build'], cache: false },
      'test:db': {
        command: 'node scripts/verify-db.ts',
        dependsOn: ['build'],
        cache: false,
      },
      check: { command: 'vp check', cache: false },
      'test:coverage': { command: 'vp test --coverage', cache: false },
      'typecheck-shared': { command: 'tsc -p src/shared', cache: false },
      'typecheck-miniprogram': { command: 'tsc -p src/miniprogram', cache: false },
      'typecheck-tests': { command: 'tsc -p tsconfig.tests.json', cache: false },
      typecheck: {
        command: 'tsc --noEmit',
        dependsOn: ['typecheck-shared', 'typecheck-miniprogram', 'typecheck-tests'],
        cache: false,
      },
      'arch:check': {
        command: 'depcruise src --config .dependency-cruiser.mjs',
        cache: false,
      },
      'check:directives': {
        command: 'node scripts/check-ignore-directives.ts',
        cache: false,
      },
      verify: {
        command: 'node -e "process.exit(0)"',
        dependsOn: [
          'smoke',
          'test:db',
          'check',
          'test:coverage',
          'typecheck-shared',
          'typecheck-miniprogram',
          'typecheck-tests',
          'arch:check',
          'check:directives',
        ],
        cache: false,
      },
    },
  },
  fmt: {
    ignorePatterns: ['dist/**', 'coverage/**', 'node_modules/**', 'pnpm-lock.yaml', '.agents/**'],
    printWidth: 100,
    singleQuote: true,
    semi: true,
    trailingComma: 'all',
  },
  lint: {
    ignorePatterns: ['dist/**', 'coverage/**', 'node_modules/**', '.agents/**'],
    categories: {
      correctness: 'error',
      suspicious: 'error',
    },
    options: {
      typeAware: true,
      typeCheck: true,
      denyWarnings: true,
      reportUnusedDisableDirectives: 'error',
      respectEslintDisableDirectives: false,
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
      'no-unused-vars': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      'no-async-promise-executor': 'error',
      'no-constant-binary-expression': 'error',
      'no-constant-condition': 'error',
      'no-unreachable': 'error',
      'no-unused-expressions': 'error',
      'no-unused-labels': 'error',
      'no-useless-catch': 'error',
      'typescript/no-explicit-any': 'error',
      'typescript/no-unsafe-assignment': 'error',
      'typescript/no-unsafe-call': 'error',
      'typescript/no-unsafe-member-access': 'error',
      'typescript/no-unsafe-return': 'error',
      'typescript/no-unsafe-argument': 'error',
      'typescript/no-unsafe-type-assertion': 'error',
      'typescript/no-unsafe-function-type': 'error',
      'typescript/no-unsafe-unary-minus': 'error',
      'typescript/no-unsafe-declaration-merging': 'error',
      'typescript/no-non-null-assertion': 'error',
      'typescript/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': true,
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-check': false,
        },
      ],
      'typescript/no-floating-promises': [
        'error',
        {
          ignoreVoid: false,
          ignoreIIFE: false,
          checkThenables: true,
        },
      ],
      'typescript/no-misused-promises': 'error',
      'typescript/await-thenable': 'error',
      'typescript/require-await': 'error',
      'typescript/consistent-return': 'off',
      'typescript/switch-exhaustiveness-check': [
        'error',
        {
          considerDefaultExhaustiveForUnions: false,
          requireDefaultForNonUnion: false,
        },
      ],
    },
    overrides: [
      {
        files: ['src/**/*.test.ts'],
        plugins: ['vitest'],
        rules: {
          'vitest/expect-expect': 'error',
          'vitest/no-commented-out-tests': 'error',
          'vitest/no-conditional-expect': 'error',
          'vitest/no-disabled-tests': 'error',
          'vitest/no-focused-tests': 'error',
          'vitest/no-identical-title': 'error',
          'vitest/no-standalone-expect': 'error',
          'vitest/valid-expect': 'error',
        },
      },
      {
        files: ['type-tests/**/*.ts'],
        rules: {
          'typescript/ban-ts-comment': [
            'error',
            {
              'ts-expect-error': 'allow-with-description',
              'ts-ignore': true,
              'ts-nocheck': true,
              'ts-check': false,
              minimumDescriptionLength: 10,
            },
          ],
        },
      },
      {
        files: ['src/cloud-functions/modules/**/*.ts', 'src/shared/**/*.ts'],
        rules: {
          'no-eval': 'error',
          'no-implied-eval': 'error',
          'no-new-func': 'error',
          'no-restricted-globals': [
            'error',
            {
              globals: [
                { name: 'fetch', message: 'Business code must use an injected port.' },
                { name: 'WebSocket', message: 'Business code must use an injected port.' },
                { name: 'XMLHttpRequest', message: 'Business code must use an injected port.' },
                { name: 'process', message: 'Business code must receive env/process data.' },
                { name: 'Date', message: 'Business code must receive time from the caller.' },
                {
                  name: 'performance',
                  message: 'Business code must receive time from the caller.',
                },
                {
                  name: 'crypto',
                  message: 'Business code must receive randomness from the caller.',
                },
                { name: 'require', message: 'Dynamic loading must not be used in business code.' },
              ],
              checkGlobalObject: true,
            },
          ],
          'no-restricted-properties': [
            'error',
            {
              object: 'Math',
              property: 'random',
              message: 'Business code must receive randomness from the caller.',
            },
          ],
          'no-restricted-imports': [
            'error',
            {
              patterns: [
                {
                  regex: restricted.core,
                  message: 'Business code must not import side-effectful Node APIs.',
                },
                {
                  regex: `^${restricted.client}`,
                  message: 'Business code must use an injected port instead of a network client.',
                },
              ],
            },
          ],
        },
      },
    ],
  },
  test: {
    include: ['src/**/*.test.ts'],
    passWithNoTests: false,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text', 'json'],
      reportsDirectory: 'coverage',
      thresholds: {
        lines: 100,
        functions: 100,
        statements: 100,
        branches: 100,
        perFile: {
          lines: 100,
          functions: 100,
          statements: 100,
          branches: 100,
        },
      },
    },
  },
});
