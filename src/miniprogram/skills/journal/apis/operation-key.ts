import '../../../zod-config.js';
import { z } from 'zod';
import type { AppendEntryRequest } from '../../../../shared/contracts/journal.js';
import { err, ok, type Result } from '../../../../shared/result.js';

const STORAGE_KEY = 'little-days.append.pending-operations';
const MAX_PENDING_OPERATIONS = 50;

const pendingOperationSchema = z.strictObject({
  fingerprint: z.string().length(16),
  key: z.string().min(1).max(128),
});

const pendingSchema = z.array(pendingOperationSchema);

type PendingOperation = z.infer<typeof pendingOperationSchema>;

let queue: Promise<void> = Promise.resolve();

function serialize<T>(task: () => Promise<T> | T): Promise<T> {
  const run = queue.then(task, task);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function fnv1a(value: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function appendFingerprint(input: AppendEntryRequest): string {
  const value = JSON.stringify([input.day, input.time, input.text, input.mediaIds]);
  return `${fnv1a(value, 2_166_136_261)}${fnv1a(value, 2_654_435_761)}`;
}

function readPending(): Result<readonly PendingOperation[], 'UNAVAILABLE'> {
  try {
    const stored: unknown = wx.getStorageSync(STORAGE_KEY);
    if (stored === '' || stored === undefined) {
      return ok([]);
    }
    const parsed = pendingSchema.safeParse(stored);
    return parsed.success ? ok(parsed.data) : err('UNAVAILABLE');
  } catch {
    return err('UNAVAILABLE');
  }
}

function writePending(operations: readonly PendingOperation[]): Result<void, 'UNAVAILABLE'> {
  try {
    wx.setStorageSync(STORAGE_KEY, operations);
    return ok(undefined);
  } catch {
    return err('UNAVAILABLE');
  }
}

function randomOperationKey(): Promise<Result<string, 'UNAVAILABLE'>> {
  return new Promise((resolve) => {
    try {
      wx.getRandomValues({
        length: 16,
        success(result) {
          const bytes = new Uint8Array(result.randomValues);
          const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
          resolve(ok(`op_${hex}`));
        },
        fail() {
          resolve(err('UNAVAILABLE'));
        },
      });
    } catch {
      resolve(err('UNAVAILABLE'));
    }
  });
}

export function getOperationKey(
  input: AppendEntryRequest,
): Promise<Result<string, 'UNAVAILABLE' | 'PENDING_LIMIT'>> {
  return serialize(async () => {
    const stored = readPending();
    if (!stored.ok) {
      return err('UNAVAILABLE');
    }
    const fingerprint = appendFingerprint(input);
    const existing = stored.value.find((operation) => operation.fingerprint === fingerprint);
    if (existing !== undefined) {
      return ok(existing.key);
    }
    if (stored.value.length >= MAX_PENDING_OPERATIONS) {
      return err('PENDING_LIMIT');
    }
    const generated = await randomOperationKey();
    if (!generated.ok) {
      return err('UNAVAILABLE');
    }
    const written = writePending([...stored.value, { fingerprint, key: generated.value }]);
    return written.ok ? ok(generated.value) : err('UNAVAILABLE');
  });
}

export function releaseOperationKey(input: AppendEntryRequest): Promise<void> {
  return serialize(() => {
    const stored = readPending();
    if (!stored.ok) {
      return;
    }
    const fingerprint = appendFingerprint(input);
    const remaining = stored.value.filter((operation) => operation.fingerprint !== fingerprint);
    try {
      wx.setStorageSync(STORAGE_KEY, remaining);
    } catch {
      // 释放失败只可能让相同内容再次重放原回执，不会重复写入。
    }
  });
}
