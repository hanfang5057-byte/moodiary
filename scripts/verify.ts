import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'node_modules/.bin');
const VP = path.join(BIN, 'vp');
const TSC = path.join(BIN, 'tsc');
const DEPCRUISE = path.join(BIN, 'depcruise');

interface Task {
  readonly id: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly needs?: readonly string[];
}

interface TaskResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

type TaskStatus = 'pending' | 'running' | 'success' | 'failed' | 'blocked';

interface TaskState {
  readonly task: Task;
  status: TaskStatus;
}

// Root TypeScript diagnostics already run as part of `vp check`; the three
// remaining tsc projects cover the shared, miniprogram and test boundaries.
const tasks: readonly Task[] = [
  {
    id: 'build',
    command: process.execPath,
    args: [path.join(ROOT, 'scripts/build.ts')],
  },
  {
    id: 'smoke',
    command: process.execPath,
    args: [path.join(ROOT, 'scripts/smoke.ts')],
    needs: ['build'],
  },
  {
    id: 'db',
    command: process.execPath,
    args: [path.join(ROOT, 'scripts/verify-db.ts')],
    needs: ['build'],
  },
  { id: 'check', command: VP, args: ['check'] },
  { id: 'coverage', command: VP, args: ['test', '--coverage'] },
  { id: 'typecheck-tests', command: TSC, args: ['-p', 'tsconfig.tests.json'] },
  { id: 'typecheck-miniprogram', command: TSC, args: ['-p', 'src/miniprogram'] },
  { id: 'typecheck-shared', command: TSC, args: ['-p', 'src/shared'] },
  { id: 'arch', command: DEPCRUISE, args: ['src', '--config', '.dependency-cruiser.mjs'] },
  {
    id: 'directives',
    command: process.execPath,
    args: [path.join(ROOT, 'scripts/check-ignore-directives.ts')],
  },
];

function runTask(task: Task): Promise<TaskResult> {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(task.command, [...task.args], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => stdout.push(chunk));
    child.stderr?.on('data', (chunk: string) => stderr.push(chunk));
    child.on('error', (error: Error) => {
      stderr.push(`${error.message}\n`);
    });
    child.on('close', (code: number | null) => {
      resolve({
        code,
        stdout: stdout.join(''),
        stderr: stderr.join(''),
        durationMs: performance.now() - started,
      });
    });
  });
}

function writeBlock(text: string): void {
  if (text === '') return;
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

function printResult(task: Task, result: TaskResult): void {
  const passed = result.code === 0;
  process.stdout.write(
    `\n${passed ? 'pass' : 'fail'}: ${task.id} (${Math.round(result.durationMs)}ms)\n`,
  );
  writeBlock(result.stdout);
  if (result.stderr !== '') {
    process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
  }
}

async function runAll(): Promise<number> {
  const states = new Map<string, TaskState>(
    tasks.map((task) => [task.id, { task, status: 'pending' }]),
  );
  const concurrency = Math.max(1, Math.min(availableParallelism(), 4));
  let running = 0;
  let failed = false;

  return await new Promise<number>((resolve) => {
    const finishIfDone = (): void => {
      const allDone = [...states.values()].every(
        (state) =>
          state.status === 'success' || state.status === 'failed' || state.status === 'blocked',
      );
      if (!allDone || running > 0) return;
      const unsuccessful = [...states.values()].filter((state) => state.status !== 'success');
      if (unsuccessful.length === 0) {
        process.stdout.write(`\nverify: ${tasks.length}/${tasks.length} tasks passed.\n`);
        resolve(0);
        return;
      }
      const failedTasks = unsuccessful.filter((state) => state.status === 'failed');
      const blockedTasks = unsuccessful.filter((state) => state.status === 'blocked');
      const details = [
        `failed (${failedTasks.map((state) => state.task.id).join(', ') || 'none'})`,
        ...(blockedTasks.length > 0
          ? [`blocked (${blockedTasks.map((state) => state.task.id).join(', ')})`]
          : []),
      ].join('; ');
      process.stderr.write(`\nverify: ${details}.\n`);
      resolve(1);
    };

    const launch = (): void => {
      if (!failed) {
        let progressed = true;
        while (progressed && running < concurrency) {
          progressed = false;
          for (const state of states.values()) {
            if (running >= concurrency) break;
            if (state.status !== 'pending') continue;
            const needs = state.task.needs ?? [];
            const unmet = needs.filter((need) => states.get(need)?.status !== 'success');
            if (unmet.length === 0) {
              state.status = 'running';
              running += 1;
              progressed = true;
              runTask(state.task).then(
                (result) => {
                  running -= 1;
                  state.status = result.code === 0 ? 'success' : 'failed';
                  printResult(state.task, result);
                  if (state.status === 'failed') {
                    failed = true;
                    for (const pending of states.values()) {
                      if (pending.status === 'pending') pending.status = 'blocked';
                    }
                  }
                  launch();
                },
                (error: unknown) => {
                  running -= 1;
                  state.status = 'failed';
                  failed = true;
                  for (const pending of states.values()) {
                    if (pending.status === 'pending') pending.status = 'blocked';
                  }
                  process.stderr.write(
                    `\nfail: ${state.task.id}\n${error instanceof Error ? error.message : String(error)}\n`,
                  );
                  launch();
                },
              );
            } else if (
              unmet.some((need) => {
                const status = states.get(need)?.status;
                return status === 'failed' || status === 'blocked';
              })
            ) {
              state.status = 'blocked';
              progressed = true;
            }
          }
        }
      }
      finishIfDone();
    };

    launch();
  });
}

async function main(): Promise<number> {
  const rawArgs = process.argv.slice(2);
  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  if (args.length === 1 && args[0] === '--list') {
    for (const task of tasks) {
      process.stdout.write(`${task.id}\t${task.command} ${task.args.join(' ')}\n`);
    }
    return 0;
  }
  if (args.length > 0) {
    process.stderr.write('Usage: node scripts/verify.ts [--list]\n');
    return 1;
  }
  return await runAll();
}

process.exitCode = await main();
