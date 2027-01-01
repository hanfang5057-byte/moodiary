import { spawn } from 'node:child_process';
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VP = path.join(ROOT, 'node_modules/.bin/vp');
const TSC = path.join(ROOT, 'node_modules/.bin/tsc');
const DEPCRUISE = path.join(ROOT, 'node_modules/.bin/depcruise');
const COPY_DIRECTORIES = ['src', 'scripts', 'type-tests'];
const COPY_FILES = [
  'package.json',
  'tsconfig.json',
  'tsconfig.tests.json',
  'project.config.json',
  'edgeone.json',
  'cloud-functions/.little-days-generated',
  'vite.config.ts',
  '.dependency-cruiser.mjs',
  'stryker.config.json',
  '.gitignore',
  '.node-version',
  'pnpm-workspace.yaml',
];
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

type Tool =
  | 'tsc'
  | 'lint'
  | 'arch'
  | 'directives'
  | 'test'
  | 'verify'
  | 'build'
  | 'check'
  | 'coverage'
  | 'fmt';

interface Step {
  readonly tool: Tool;
  readonly args: readonly string[];
  readonly expect: 'pass' | 'fail';
  readonly includes: readonly string[];
  readonly excludes: readonly string[];
}

interface Probe {
  readonly id: string;
  readonly category: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly steps: readonly Step[];
  readonly validate?: (workspace: string) => Promise<void>;
}

function ok(
  tool: Tool,
  args: readonly string[] = [],
  includes: readonly string[] = [],
  excludes: readonly string[] = [],
): Step {
  return { tool, args, expect: 'pass', includes, excludes };
}

function bad(
  tool: Tool,
  args: readonly string[],
  includes: readonly string[],
  excludes: readonly string[] = [],
): Step {
  return { tool, args, expect: 'fail', includes, excludes };
}

interface ExpectedTask {
  readonly command: string;
  readonly dependsOn: readonly string[];
}

const EXPECTED_VERIFY_TASKS: Readonly<Record<string, ExpectedTask>> = {
  build: { command: 'node scripts/build.ts', dependsOn: [] },
  smoke: { command: 'node scripts/smoke.ts', dependsOn: ['build'] },
  'test:db': { command: 'node scripts/verify-db.ts', dependsOn: ['build'] },
  check: { command: 'vp check', dependsOn: [] },
  'test:coverage': { command: 'vp test --coverage', dependsOn: [] },
  'typecheck-shared': { command: 'tsc -p src/shared', dependsOn: [] },
  'typecheck-miniprogram': { command: 'tsc -p src/miniprogram', dependsOn: [] },
  'typecheck-tests': { command: 'tsc -p tsconfig.tests.json', dependsOn: [] },
  'arch:check': { command: 'depcruise src --config .dependency-cruiser.mjs', dependsOn: [] },
  'check:directives': {
    command: 'node scripts/check-ignore-directives.ts',
    dependsOn: [],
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
  },
};

const TaskGraphSchema = z.object({
  tasks: z.record(
    z.string(),
    z.object({
      source: z.string(),
      command: z.string(),
      dependsOn: z.array(z.string()).optional(),
    }),
  ),
});

const RunPlanSchema = z.object({
  plan: z.record(
    z.string(),
    z.object({
      dependsOn: z.array(z.string()).optional(),
      steps: z.array(
        z.object({
          program: z.string(),
          args: z.array(z.string()),
        }),
      ),
    }),
  ),
});

type TaskGraph = z.infer<typeof TaskGraphSchema>;

const crossModuleFiles = {
  'src/cloud-functions/modules/guardrail-other/internal.ts':
    'export const guardrailInternal = 1;\n',
  'src/cloud-functions/modules/guardrail-other/index.ts':
    "export { guardrailInternal } from './internal.js';\n",
  'src/cloud-functions/modules/guardrail/guardrail-cross-probe.ts':
    "import { guardrailInternal } from '../guardrail-other/internal.js';\n\nexport const guardrailCross = guardrailInternal + 1;\n",
};

const probes: readonly Probe[] = [
  {
    id: 'type-illegal-assignment',
    category: 'type',
    files: {
      'src/guardrail-type-probe.ts':
        "export const guardrailInvalidType: number = 'not a number';\n",
    },
    steps: [bad('tsc', [], ['TS2322', 'not assignable'])],
  },
  {
    id: 'type-explicit-any',
    category: 'type',
    files: { 'src/guardrail-any-probe.ts': 'export const guardrailAny: any = 1;\n' },
    steps: [bad('lint', ['src/guardrail-any-probe.ts'], ['typescript(no-explicit-any)'])],
  },
  {
    id: 'type-non-null-assertion',
    category: 'type',
    files: {
      'src/guardrail-non-null-probe.ts':
        'export function guardrailLength(value?: string): number {\n  return value!.length;\n}\n',
    },
    steps: [
      bad('lint', ['src/guardrail-non-null-probe.ts'], ['typescript(no-non-null-assertion)']),
    ],
  },
  {
    id: 'type-unsafe-assertion',
    category: 'type',
    files: {
      'src/guardrail-assertion-probe.ts':
        'export function guardrailAssertion(value: unknown): string {\n  return value as string;\n}\n',
    },
    steps: [
      bad('lint', ['src/guardrail-assertion-probe.ts'], ['typescript(no-unsafe-type-assertion)']),
    ],
  },
  {
    id: 'domain-unvalidated-brand',
    category: 'domain',
    files: {
      'src/cloud-functions/modules/guardrail/guardrail-brand-probe.ts':
        "import { z } from 'zod';\nconst id = z.string().brand<'ProbeId'>();\ntype ProbeId = z.output<typeof id>;\n\nexport const guardrailUnvalidatedId: ProbeId = 'unvalidated-id';\n",
    },
    steps: [bad('tsc', [], ['TS2322', 'ProbeId'])],
  },
  {
    id: 'domain-readonly-mutation',
    category: 'domain',
    files: {
      'src/cloud-functions/modules/guardrail/guardrail-readonly-probe.ts':
        "export function guardrailMutate(item: { readonly title: string }): void {\n  item.title = 'mutated';\n}\n",
    },
    steps: [bad('tsc', [], ['TS2540', 'read-only property'])],
  },
  {
    id: 'domain-negative-type-controls',
    category: 'domain',
    steps: [ok('tsc'), ok('directives', [], ['Ignore-directive check passed'])],
  },
  {
    id: 'state-missing-branch',
    category: 'state',
    files: {
      'src/cloud-functions/modules/guardrail/guardrail-state-probe.ts':
        "export function label(state: 'open' | 'closed'): string { switch (state) { case 'open': return 'open'; } }",
    },
    steps: [
      bad(
        'lint',
        ['src/cloud-functions/modules/guardrail/guardrail-state-probe.ts'],
        ['switch-exhaustiveness-check'],
      ),
    ],
  },
  {
    id: 'test-discovery',
    category: 'gate',
    files: {
      'src/cloud-functions/modules/guardrail/discovery.test.ts':
        "import { it, expect } from 'vite-plus/test'; it('runs a discovered test', () => { expect(1 + 1).toBe(2); });",
    },
    steps: [ok('test', ['src/cloud-functions/modules/guardrail/discovery.test.ts'], ['1 passed'])],
  },
  {
    id: 'gate-plan',
    category: 'gate',
    steps: [],
    validate: checkVerifyPlan,
  },
  {
    id: 'gate-scheduler',
    category: 'gate',
    steps: [],
    validate: checkVerifyScheduler,
  },
  {
    id: 'async-floating-promise',
    category: 'async',
    files: {
      'src/guardrail-floating-probe.ts': [
        'export async function guardrailWork(): Promise<void> {}',
        '',
        'export function guardrailCaller(): void {',
        '  guardrailWork();',
        '}',
        '',
      ].join('\n'),
    },
    steps: [bad('lint', ['src/guardrail-floating-probe.ts'], ['typescript(no-floating-promises)'])],
  },
  {
    id: 'async-void-promise',
    category: 'async',
    files: {
      'src/guardrail-void-probe.ts': [
        'export async function guardrailWork(): Promise<void> {}',
        '',
        'export function guardrailCaller(): void {',
        '  void guardrailWork();',
        '}',
        '',
      ].join('\n'),
    },
    steps: [bad('lint', ['src/guardrail-void-probe.ts'], ['typescript(no-floating-promises)'])],
  },
  {
    id: 'coding-ignore-directives',
    category: 'coding',
    files: {
      'src/shared/guardrail-ignore-probe.ts': [
        '// @ts-ignore',
        '// @ts-nocheck',
        '// @ts-expect-error',
        '// oxlint-disable',
        '// eslint-disable',
        'export const guardrailIgnored = 1;',
        '',
      ].join('\n'),
    },
    steps: [
      bad(
        'directives',
        [],
        [
          'failed with 5 violation(s)',
          'forbidden ignore directive "@ts-ignore"',
          'forbidden ignore directive "@ts-nocheck"',
          'forbidden ignore directive "@ts-expect-error"',
          'forbidden ignore directive "oxlint-disable"',
          'forbidden ignore directive "eslint-disable"',
        ],
      ),
      bad('lint', ['src/shared/guardrail-ignore-probe.ts'], ['typescript(ban-ts-comment)']),
    ],
  },
  {
    id: 'coding-ignore-string-control',
    category: 'coding',
    files: {
      'src/shared/guardrail-string-control.ts': [
        "export const guardrailSingle = '// @ts-ignore';",
        'export const guardrailDouble = "/* eslint-disable */";',
        'export const guardrailTemplate = `// @ts-nocheck\\n@ts-expect-error`;',
        '',
      ].join('\n'),
    },
    steps: [ok('directives', [], ['Ignore-directive check passed'])],
  },
  {
    id: 'architecture-cycle',
    category: 'architecture',
    files: {
      'src/shared/guardrail-cycle-a.ts':
        "import { guardrailB } from './guardrail-cycle-b.js';\n\nexport const guardrailA = guardrailB + 1;\n",
      'src/shared/guardrail-cycle-b.ts':
        "import { guardrailA } from './guardrail-cycle-a.js';\n\nexport const guardrailB = guardrailA + 1;\n",
    },
    steps: [bad('arch', [], ['no-circular'])],
  },
  {
    id: 'no-tooling-bridge',
    category: 'architecture',
    files: {
      'scripts/bridge.ts': "export {onRequestGet} from '../src/cloud-functions/api/health.js';",
      'src/miniprogram/bridge.ts': "export {onRequestGet} from '../../scripts/bridge.js';",
    },
    steps: [bad('arch', [], ['no-tooling-imports'])],
  },
  {
    id: 'runtime-isolation',
    category: 'architecture',
    files: {
      'src/cloud-functions/adapters/private.ts': 'export const server = 1;',
      'src/miniprogram/client.ts':
        "export {server} from '../cloud-functions/adapters/private.js'; export {readFile} from 'node:fs';",
      'src/cloud-functions/adapters/client.ts': "import '../../miniprogram/app.js';",
      'src/shared/leak.ts': "export {server} from '../cloud-functions/adapters/private.js';",
    },
    steps: [
      bad(
        'arch',
        [],
        [
          'client-isolated',
          'server-isolated',
          'no-node-in-portable-code',
          'shared-cannot-import-modules-or-adapters',
        ],
      ),
    ],
  },
  {
    id: 'runtime-globals',
    category: 'architecture',
    files: {
      'src/miniprogram/node.ts': 'export const platform = process.platform;',
      'src/shared/platform.ts': 'export const platform = wx.getStorageSync;',
      'src/cloud-functions/platform.ts': 'export const platform = wx.getStorageSync;',
    },
    steps: [
      bad('tsc', ['-p', 'src/miniprogram'], ['process']),
      bad('tsc', ['-p', 'src/shared'], ['wx']),
      bad('tsc', [], ['src/cloud-functions/platform.ts', 'wx']),
    ],
  },
  {
    id: 'runtime-legal',
    category: 'architecture',
    files: {
      'src/miniprogram/legal.ts':
        "import {ok} from '../shared/result.js'; export const login = ok(wx.login);",
      'src/cloud-functions/api/legal.ts':
        "import {ok} from '../../shared/result.js'; export const response = ok(Response);",
    },
    steps: [
      ok('tsc', ['-p', 'src/miniprogram']),
      ok('tsc', ['-p', 'src/shared']),
      ok('tsc'),
      ok('arch', [], ['no dependency violations found']),
    ],
  },
  {
    id: 'architecture-illegal-dependency',
    category: 'architecture',
    files: {
      'src/cloud-functions/adapters/guardrail.ts': 'export const adapter = 1;',
      'src/cloud-functions/modules/guardrail/guardrail-adapter-probe.ts':
        "export { adapter } from '../../adapters/guardrail.js';",
    },
    steps: [bad('arch', [], ['modules-cannot-import-adapters'])],
  },
  {
    id: 'architecture-cross-module',
    category: 'architecture',
    files: crossModuleFiles,
    steps: [bad('arch', [], ['cross-module-public-entry-only'])],
  },
  {
    id: 'architecture-undeclared-dependency',
    category: 'architecture',
    files: {
      'src/node_modules/guardrail-undeclared/package.json':
        '{"name":"guardrail-undeclared","version":"1.0.0","main":"index.js"}\n',
      'src/node_modules/guardrail-undeclared/index.js': 'module.exports = 1;\n',
      'src/shared/guardrail-undeclared-probe.ts':
        "import value from 'guardrail-undeclared';\n\nexport const guardrailUndeclared = value;\n",
    },
    steps: [bad('arch', [], ['no-undeclared-dependencies'])],
  },
  {
    id: 'architecture-production-imports-test',
    category: 'architecture',
    files: {
      'src/cloud-functions/modules/guardrail/service.test.ts': 'export {};',
      'src/cloud-functions/modules/guardrail/guardrail-test-import-probe.ts':
        "import './service.test.js';\n\nexport const guardrailTestImport = 1;\n",
    },
    steps: [bad('arch', [], ['production-cannot-import-tests'])],
  },
  {
    id: 'architecture-production-imports-dev',
    category: 'architecture',
    files: {
      'src/cloud-functions/modules/guardrail/guardrail-dev-import-probe.ts':
        "import ts from 'typescript';\n\nexport const guardrailDevDependency = ts;\n",
    },
    steps: [bad('arch', [], ['production-cannot-import-dev-dependencies'])],
  },
  {
    id: 'side-effect-dns',
    category: 'side-effect',
    files: {
      'src/cloud-functions/modules/guardrail/dns.ts': "export { lookup } from 'node:dns/promises';",
      'src/shared/guardrail-dns.ts': "export { lookup } from 'dns/promises';",
    },
    steps: [
      bad(
        'lint',
        ['src/cloud-functions/modules/guardrail/dns.ts', 'src/shared/guardrail-dns.ts'],
        ['no-restricted-imports', "'node:dns/promises'", "'dns/promises'"],
      ),
      bad(
        'arch',
        [],
        ['business-cannot-import-side-effect-core', 'guardrail/dns.ts', 'guardrail-dns.ts'],
      ),
    ],
  },
  {
    id: 'side-effect-imports',
    category: 'side-effect',
    files: {
      'src/shared/guardrail-import-probe.ts': [
        "import fs from 'fs';",
        "import * as readFile from 'node:fs/promises';",
        "import http from 'http';",
        "import https from 'node:https';",
        '',
        'export const guardrailImports = { fs, readFile, http, https };',
        '',
      ].join('\n'),
    },
    steps: [
      bad(
        'lint',
        ['src/shared/guardrail-import-probe.ts'],
        ['no-restricted-imports', "'fs'", "'node:fs/promises'", "'http'", "'node:https'"],
      ),
      bad('arch', [], ['business-cannot-import-side-effect-core']),
    ],
  },
  {
    id: 'side-effect-globals',
    category: 'side-effect',
    files: {
      'src/shared/guardrail-globals-probe.ts': [
        'export function guardrailGlobals(): unknown {',
        "  const env = process.env['PATH'];",
        '  const time = Date.now();',
        '  const current = new Date();',
        "  const response = fetch('https://example.invalid');",
        "  const socket = new WebSocket('wss://example.invalid');",
        '  const perf = performance.now();',
        '  const randomId = crypto.randomUUID();',
        '  return { env, time, current, response, socket, perf, randomId };',
        '}',
        '',
      ].join('\n'),
    },
    steps: [
      bad(
        'lint',
        ['src/shared/guardrail-globals-probe.ts'],
        [
          'no-restricted-globals',
          "Unexpected use of 'process'",
          "Unexpected use of 'Date'",
          "Unexpected use of 'fetch'",
          "Unexpected use of 'WebSocket'",
          "Unexpected use of 'performance'",
          "Unexpected use of 'crypto'",
        ],
      ),
    ],
  },
  {
    id: 'side-effect-random',
    category: 'side-effect',
    files: {
      'src/shared/guardrail-random-probe.ts': [
        'export function guardrailRandom(): number {',
        '  return Math.random();',
        '}',
        '',
        'const { random } = Math;',
        '',
        'export function guardrailRandomAlias(): number {',
        '  return random();',
        '}',
        '',
      ].join('\n'),
    },
    steps: [
      bad(
        'lint',
        ['src/shared/guardrail-random-probe.ts'],
        ['no-restricted-properties', 'Math.random'],
      ),
    ],
  },
  {
    id: 'side-effect-dynamic-code',
    category: 'side-effect',
    files: {
      'src/shared/guardrail-dynamic-probe.ts': [
        'export function guardrailDynamic(): Promise<unknown> {',
        "  return import('node:fs');",
        '}',
        '',
        'export function guardrailRequire(): unknown {',
        "  return require('node:fs');",
        '}',
        '',
        'export function guardrailEval(): unknown {',
        "  return eval('1 + 1');",
        '}',
        '',
        'export function guardrailFunction(): unknown {',
        "  return new Function('return 1')();",
        '}',
        '',
      ].join('\n'),
    },
    steps: [
      bad(
        'lint',
        ['src/shared/guardrail-dynamic-probe.ts'],
        ['no-restricted-imports', 'no-restricted-globals', 'no-eval', 'no-new-func'],
      ),
    ],
  },
  {
    id: 'side-effect-legal-control',
    category: 'side-effect',
    files: {
      'src/cloud-functions/adapters/guardrail-dns.ts':
        "export { lookup } from 'node:dns/promises';",
      'src/shared/guardrail-pure-control.ts': [
        'export function resolve(lookup: (host: string) => Promise<string>, host: string) { return lookup(host); }',
        'interface RandomSource {',
        '  random(): number;',
        '}',
        '',
        'export function guardrailCalculate(source: RandomSource): number {',
        '  return source.random() + Math.floor(Math.max(0, 1));',
        '}',
        '',
        "export const guardrailExampleText = '// @ts-ignore';",
        '',
      ].join('\n'),
    },
    steps: [
      ok('lint', [
        'src/shared/guardrail-pure-control.ts',
        'src/cloud-functions/adapters/guardrail-dns.ts',
      ]),
      ok('arch', [], ['no dependency violations found']),
      ok('directives', [], ['Ignore-directive check passed']),
    ],
  },
  {
    id: 'artifact-layout',
    category: 'gate',
    files: {
      'src/db/migrations/0001_probe.sql': 'SELECT 1;\n',
      'src/miniprogram/skills/probe/SKILL.md': '# Probe\n',
      'src/miniprogram/skills/probe/mcp.json': '{}\n',
      'dist/stale.test.js': '',
    },
    steps: [
      ok('fmt'),
      ok('verify', [], ['Built mini program, cloud function and migrations verified.']),
    ],
  },
  {
    id: 'gate-untested-entry',
    category: 'gate',
    files: {
      'src/cloud-functions/modules/guardrail/index.ts': 'export function uncovered() { return 1; }',
    },
    steps: [
      ok('fmt'),
      bad('coverage', [], ['src/cloud-functions/modules/guardrail/index.ts', 'per-file threshold']),
    ],
  },
  {
    id: 'gate-undiscovered-test',
    category: 'gate',
    files: {
      'scripts/ignored.test.ts': 'export const ignored = true;',
      'src/ignored.test.mts':
        "import { it, expect } from 'vite-plus/test'; it('ignored', () => { expect(1).toBe(2); });",
    },
    steps: [
      ok('fmt'),
      bad(
        'directives',
        [],
        ['src/ignored.test.mts', 'scripts/ignored.test.ts', 'use src/**/*.test.ts'],
      ),
    ],
  },
  {
    id: 'gate-failing-test',
    category: 'gate',
    files: {
      'src/guardrail-gate-failing.test.ts': [
        "import { expect, it } from 'vite-plus/test';",
        '',
        "it('guardrail injected failing test', () => {",
        '  expect(1).toBe(2);',
        '});',
        '',
      ].join('\n'),
    },
    steps: [ok('fmt'), bad('test', [], ['guardrail injected failing test', 'expected 1 to be 2'])],
  },
  {
    id: 'gate-invalid-type',
    category: 'gate',
    files: {
      'src/guardrail-gate-type.ts': "export const guardrailGateInvalidType: number = 'invalid';\n",
    },
    steps: [ok('fmt'), bad('check', [], ['TS2322'])],
  },
  {
    id: 'gate-illegal-architecture',
    category: 'gate',
    files: crossModuleFiles,
    steps: [ok('fmt'), bad('arch', [], ['cross-module-public-entry-only'])],
  },
  {
    id: 'gate-build-failure',
    category: 'gate',
    files: {
      'src/miniprogram/pages/today/index.wxss': "@import './index.wxss';\n",
    },
    steps: [bad('build', [], ['Circular WXSS import'])],
  },
];

function createWorkspace(id: string): string {
  const workspace = mkdtempSync(path.join(tmpdir(), `little-days-guardrails-${id}-`));
  for (const directory of COPY_DIRECTORIES) {
    cpSync(path.join(ROOT, directory), path.join(workspace, directory), { recursive: true });
  }
  for (const file of COPY_FILES) {
    const target = path.join(workspace, file);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(ROOT, file), target);
  }
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(workspace, 'node_modules'), 'dir');
  return workspace;
}

function writeProbeFiles(workspace: string, files: Readonly<Record<string, string>>): void {
  for (const [relativeFile, content] of Object.entries(files)) {
    const target = path.join(workspace, relativeFile);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
}

function commandFor(
  tool: Tool,
  workspace: string,
  args: readonly string[],
): readonly [string, readonly string[]] {
  switch (tool) {
    case 'tsc':
      return [TSC, ['--noEmit', ...args]];
    case 'lint':
      return [VP, ['lint', ...args]];
    case 'arch':
      return [DEPCRUISE, ['src', '--config', '.dependency-cruiser.mjs']];
    case 'directives':
      return [process.execPath, [path.join(workspace, 'scripts/check-ignore-directives.ts')]];
    case 'test':
      return [VP, ['test', ...args]];
    case 'verify':
      return [VP, ['run', 'verify']];
    case 'build':
      return [process.execPath, [path.join(workspace, 'scripts/build.ts')]];
    case 'check':
      return [VP, ['check']];
    case 'coverage':
      return [VP, ['test', '--coverage']];
    case 'fmt':
      return [VP, ['fmt']];
  }
}

function runCommand(
  command: string,
  args: readonly string[],
  workspace: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: workspace,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
      killSignal: 'SIGKILL',
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status: number | null) => {
      resolve({ status, stdout, stderr });
    });
  });
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  const a = [...left].toSorted();
  const b = [...right].toSorted();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function assertSameStrings(
  label: string,
  actual: readonly string[],
  expected: readonly string[],
): void {
  if (sameStrings(actual, expected)) return;
  throw new Error(
    `${label} mismatch: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`,
  );
}

async function readTaskGraph(workspace: string): Promise<TaskGraph> {
  const graphResult = await runCommand(VP, ['run', '--json'], workspace);
  if (graphResult.status !== 0) {
    throw new Error(`verify task graph failed: ${graphResult.stderr || graphResult.stdout}`);
  }
  const graphValue: unknown = JSON.parse(graphResult.stdout);
  return TaskGraphSchema.parse(graphValue);
}

function validateTaskGraph(graph: TaskGraph): void {
  for (const [id, expected] of Object.entries(EXPECTED_VERIFY_TASKS)) {
    const actual = graph.tasks[id];
    if (actual === undefined) {
      throw new Error(`verify task graph missing "${id}"`);
    }
    if (actual.source !== 'config') {
      throw new Error(
        `verify task "${id}" must be defined in vite.config.ts, received ${actual.source}`,
      );
    }
    if (actual.command !== expected.command) {
      throw new Error(
        `verify task "${id}" command mismatch: expected ${JSON.stringify(expected.command)}, received ${JSON.stringify(actual.command)}`,
      );
    }
    assertSameStrings(`verify task "${id}" dependsOn`, actual.dependsOn ?? [], expected.dependsOn);
  }
}

async function checkVerifyPlan(workspace: string): Promise<void> {
  const graph = await readTaskGraph(workspace);
  validateTaskGraph(graph);

  const planResult = await runCommand(VP, ['run', '--dry-run', '--json', 'verify'], workspace);
  if (planResult.status !== 0) {
    throw new Error(`verify run plan failed: ${planResult.stderr || planResult.stdout}`);
  }
  const planValue: unknown = JSON.parse(planResult.stdout);
  const plan = RunPlanSchema.parse(planValue).plan;
  assertSameStrings('verify run plan tasks', Object.keys(plan), Object.keys(EXPECTED_VERIFY_TASKS));
  for (const [id, expected] of Object.entries(EXPECTED_VERIFY_TASKS)) {
    const actual = plan[id];
    if (actual === undefined) {
      throw new Error(`verify run plan missing "${id}"`);
    }
    assertSameStrings(
      `verify run plan dependencies for "${id}"`,
      actual.dependsOn ?? [],
      expected.dependsOn,
    );
    if (actual.steps.length === 0) {
      throw new Error(`verify run plan task "${id}" has no executable steps`);
    }
  }
}

interface SchedulerTask {
  readonly dependsOn: readonly string[];
}

function writeSchedulerConfig(
  workspace: string,
  tasks: Readonly<Record<string, SchedulerTask>>,
  commands: Readonly<Record<string, string>>,
): void {
  const entries = Object.entries(tasks).map(([id, task]) => {
    const command = commands[id];
    if (command === undefined) {
      throw new Error(`scheduler probe missing command for "${id}"`);
    }
    return `      ${JSON.stringify(id)}: { command: ${JSON.stringify(command)}, dependsOn: ${JSON.stringify(task.dependsOn)}, cache: false },`;
  });
  const content = [
    "import { defineConfig } from 'vite-plus';",
    '',
    'export default defineConfig({',
    '  run: {',
    '    tasks: {',
    ...entries,
    '    },',
    '  },',
    '});',
    '',
  ].join('\n');
  writeFileSync(path.join(workspace, 'vite.config.ts'), content, 'utf8');
}

function readShutdownOutput(result: { stdout: string; stderr: string }): string {
  return `${result.stdout}\n${result.stderr}`.replace(ANSI, '').trim().slice(-7000);
}

async function checkVerifyScheduler(workspace: string): Promise<void> {
  const graph = await readTaskGraph(workspace);
  validateTaskGraph(graph);
  const taskIds = Object.keys(EXPECTED_VERIFY_TASKS);
  const tasks: Record<string, SchedulerTask> = {};
  for (const id of taskIds) {
    const actual = graph.tasks[id];
    if (actual === undefined) {
      throw new Error(`verify task graph missing "${id}"`);
    }
    tasks[id] = { dependsOn: actual.dependsOn ?? [] };
  }

  const passCommand = 'node -e "process.exit(0)"';
  const failCommand = 'node -e "process.exit(1)"';
  const markerFiles = ['smoke-ran', 'db-ran'];
  const clearMarkers = (): void => {
    for (const marker of markerFiles) {
      rmSync(path.join(workspace, marker), { force: true });
    }
  };
  const runVerify = async (overrides: Readonly<Record<string, string>>) => {
    const commands: Record<string, string> = {};
    for (const id of taskIds) commands[id] = passCommand;
    for (const [id, command] of Object.entries(overrides)) commands[id] = command;
    writeSchedulerConfig(workspace, tasks, commands);
    return await runCommand(VP, ['run', 'verify'], workspace);
  };

  const positive = await runVerify({});
  if (positive.status !== 0) {
    throw new Error(`scheduler positive control failed\n${readShutdownOutput(positive)}`);
  }

  const markerOverrides = {
    smoke: `node -e "require('node:fs').writeFileSync('smoke-ran','x')"`,
    'test:db': `node -e "require('node:fs').writeFileSync('db-ran','x')"`,
  };
  clearMarkers();
  const markerRun = await runVerify(markerOverrides);
  if (markerRun.status !== 0) {
    throw new Error(`scheduler marker control failed\n${readShutdownOutput(markerRun)}`);
  }
  for (const marker of markerFiles) {
    if (!existsSync(path.join(workspace, marker))) {
      throw new Error(`scheduler positive control did not run "${marker}"`);
    }
  }

  clearMarkers();
  const buildFailure = await runVerify({ ...markerOverrides, build: failCommand });
  if (buildFailure.status === 0) {
    throw new Error('verify succeeded when build failed');
  }
  for (const marker of markerFiles) {
    if (existsSync(path.join(workspace, marker))) {
      throw new Error(`build failure still ran "${marker}"`);
    }
  }

  for (const id of taskIds) {
    const result = await runVerify({ [id]: failCommand });
    if (result.status === 0) {
      throw new Error(`verify succeeded when task "${id}" failed`);
    }
  }
}

async function runProbe(probe: Probe): Promise<void> {
  const workspace = createWorkspace(probe.id);
  try {
    writeProbeFiles(workspace, probe.files ?? {});
    for (const step of probe.steps) {
      const [command, args] = commandFor(step.tool, workspace, step.args);
      const result = await runCommand(command, args, workspace);
      const output = `${result.stdout}\n${result.stderr}`.replace(ANSI, '').trim();
      const failed = result.status !== 0;
      if (step.expect === 'pass' ? failed : result.status === null || !failed) {
        throw new Error(
          `${probe.id} [${step.tool}] expected ${step.expect}, received exit ${String(result.status)}\n${output.slice(-7000)}`,
        );
      }
      for (const token of step.includes) {
        if (!output.includes(token)) {
          throw new Error(
            `${probe.id} [${step.tool}] missing diagnostic "${token}"\n${output.slice(-7000)}`,
          );
        }
      }
      for (const token of step.excludes) {
        if (output.includes(token)) {
          throw new Error(
            `${probe.id} [${step.tool}] unexpected diagnostic "${token}"\n${output.slice(-7000)}`,
          );
        }
      }
    }
    await probe.validate?.(workspace);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  let selected: readonly Probe[] = probes;
  if (args.length === 1 && args[0] === '--list') {
    for (const probe of probes) {
      process.stdout.write(`${probe.id}\t${probe.category}\n`);
    }
    return 0;
  }
  if (args.length === 2 && args[0] === '--probe') {
    const found = probes.find((probe) => probe.id === args[1]);
    if (found === undefined) {
      process.stderr.write(
        `Unknown guardrail probe "${args[1] ?? ''}". Use --list to inspect IDs.\n`,
      );
      return 1;
    }
    selected = [found];
  } else if (args.length > 0) {
    process.stderr.write('Usage: node scripts/guardrails.ts [--list | --probe <id>]\n');
    return 1;
  }

  const failures: string[] = [];
  const concurrency = Math.max(1, Math.min(availableParallelism(), 8));
  let next = 0;
  async function worker(): Promise<void> {
    while (true) {
      const index = next;
      next += 1;
      const probe = selected[index];
      if (probe === undefined) return;
      const started = performance.now();
      try {
        await runProbe(probe);
        process.stdout.write(
          `PASS ${probe.id} [${probe.category}] ${Math.round(performance.now() - started)}ms\n`,
        );
      } catch (error: unknown) {
        failures.push(probe.id);
        process.stderr.write(
          `FAIL ${probe.id} [${probe.category}]\n${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, selected.length) }, () => worker()));
  if (failures.length > 0) {
    failures.sort();
    process.stderr.write(
      `Guardrails verification FAILED: ${failures.length}/${selected.length} failed (${failures.join(', ')}).\n`,
    );
    return 1;
  }
  process.stdout.write(
    `Guardrails verification passed: ${selected.length}/${probes.length} probes.\n`,
  );
  return 0;
}

process.exitCode = await main();
