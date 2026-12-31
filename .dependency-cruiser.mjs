// @ts-check
import restricted from './scripts/restricted-imports.json' with { type: 'json' };

/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies make ownership and change impact unclear.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'modules-cannot-import-adapters',
      severity: 'error',
      comment: 'Business modules define ports; adapters implement them.',
      from: { path: '^src/cloud-functions/modules/' },
      to: { path: '^src/cloud-functions/adapters/' },
    },
    {
      name: 'shared-cannot-import-modules-or-adapters',
      severity: 'error',
      comment: 'Shared code must stay independent of business modules and adapters.',
      from: { path: '^src/shared/' },
      to: { path: '^src/(?!shared/)' },
    },
    {
      name: 'no-tooling-imports',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: '^(scripts/|type-tests/|vite\\.config\\.ts$)' },
    },
    {
      name: 'client-isolated',
      severity: 'error',
      from: { path: '^src/miniprogram/' },
      to: { path: '^src/(?!shared/|miniprogram/)' },
    },
    {
      name: 'server-isolated',
      severity: 'error',
      from: { path: '^src/cloud-functions/' },
      to: { path: '^src/(?!shared/|cloud-functions/)' },
    },
    {
      name: 'no-node-in-portable-code',
      severity: 'error',
      from: { path: '^src/(shared|miniprogram)/', pathNot: '\\.test\\.ts$' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'api-is-not-a-library',
      severity: 'error',
      from: { path: '^src/', pathNot: '\\.test\\.ts$' },
      to: { path: '^src/cloud-functions/api/' },
    },
    {
      name: 'module-public-entry-only',
      severity: 'error',
      comment: 'Code outside modules may only import a business module through its index.ts entry.',
      from: { path: '^src/(?!cloud-functions/modules/)' },
      to: {
        path: '^src/cloud-functions/modules/[^/]+/.+',
        pathNot: '^src/cloud-functions/modules/[^/]+/index\\.ts$',
      },
    },
    {
      name: 'cross-module-public-entry-only',
      severity: 'error',
      comment: 'One business module may only use another through the target module index.ts entry.',
      from: { path: '^src/cloud-functions/modules/([^/]+)/.+' },
      to: {
        path: '^src/cloud-functions/modules/[^/]+/.+',
        pathNot: [
          '^src/cloud-functions/modules/$1/.+',
          '^src/cloud-functions/modules/[^/]+/index\\.ts$',
        ],
      },
    },
    {
      name: 'production-cannot-import-tests',
      severity: 'error',
      comment: 'Production code must never depend on test files.',
      from: { path: '^src/', pathNot: '\\.test\\.ts$' },
      to: { path: '\\.test\\.ts$' },
    },
    {
      name: 'no-undeclared-dependencies',
      severity: 'error',
      comment: 'Every third-party import must be declared in package.json.',
      from: { path: '^src/' },
      to: {
        dependencyTypes: ['npm-no-pkg', 'npm-unknown', 'unknown', 'undetermined'],
      },
    },
    {
      name: 'no-unresolvable-dependencies',
      severity: 'error',
      comment: 'Every import must resolve to a real file or installed package.',
      from: { path: '^src/' },
      to: { couldNotResolve: true },
    },
    {
      name: 'production-cannot-import-dev-dependencies',
      severity: 'error',
      comment:
        'Runtime code must not rely on packages that are absent from production dependencies.',
      from: { path: '^src/', pathNot: '\\.test\\.ts$' },
      to: {
        dependencyTypes: ['npm-dev'],
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'business-cannot-import-side-effect-core',
      severity: 'error',
      comment:
        'Business modules and shared code must receive filesystem, network, process, randomness and dynamic-loading capabilities through ports.',
      from: { path: '^src/(cloud-functions/modules|shared)/' },
      to: {
        dependencyTypes: ['core'],
        path: restricted.core,
      },
    },
    {
      name: 'business-cannot-import-network-client',
      severity: 'error',
      comment:
        'Business modules and shared code must use an injected port, not a network client library.',
      from: { path: '^src/(cloud-functions/modules|shared)/' },
      to: {
        path: `^node_modules/${restricted.client}`,
      },
    },
  ],
  options: {
    doNotFollow: { path: ['node_modules'] },
    exclude: {
      path: '(^|/)(dist|coverage|\\.git|\\.vite-task)/',
    },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
  },
};
