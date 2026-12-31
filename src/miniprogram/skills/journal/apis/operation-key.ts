import '../../../zod-config.js';
import { z } from 'zod';
import type { AppendEntryRequest } from '../../../../shared/contracts/journal.js';
import { err, ok, type Result } from '../../../../shared/result.js';

const storageKey = (account: string) => 'little-days.append.pending-operations.' + account;
const MAX_PENDING_OPERATIONS = 50;

const pendingOperationSchema = z.strictObject({
  fingerprint: z.string().length(16),
  key: z.string().min(1).max(128),
  uploadAttempt: z.number().int().nonnegative().optional(),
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

function readPending(account: string): Result<readonly PendingOperation[], 'UNAVAILABLE'> {
  try {
    const stored: unknown = wx.getStorageSync(storageKey(account));
    if (stored === '' || stored === undefined) {
      return ok([]);
    }
    const parsed = pendingSchema.safeParse(stored);
    return parsed.success ? ok(parsed.data) : err('UNAVAILABLE');
  } catch {
    return err('UNAVAILABLE');
  }
}

function writePending(
  account: string,
  operations: readonly PendingOperation[],
): Result<void, 'UNAVAILABLE'> {
  try {
    wx.setStorageSync(storageKey(account), operations);
    return ok(undefined);
  } catch {
    return err('UNAVAILABLE');
  }
}

function randomOperationKey(requestId?: string): Promise<Result<string, 'UNAVAILABLE'>> {
  // The independent Skill may lack wx.getRandomValues. Each append opens a fresh
  // session whose X-Request-Id is issued by createRequestId using randomUUID.
  function fromSession(): Result<string, 'UNAVAILABLE'> {
    const uuid = /^req_([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(
      requestId ?? '',
    )?.[1];
    return uuid ? ok('op_' + uuid.replace(/-/g, '')) : err('UNAVAILABLE');
  }
  if (typeof wx.getRandomValues !== 'function') return Promise.resolve(fromSession());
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
          resolve(fromSession());
        },
      });
    } catch {
      resolve(fromSession());
    }
  });
}

type OperationFailure =
  | 'UNAVAILABLE'
  | 'PENDING_LIMIT'
  | 'NO_MATCH'
  | { readonly candidate: string | null };

export function getOperationKey(
  account: string,
  input: AppendEntryRequest,
  operation?: string,
  requestId?: string,
): Promise<Result<string, OperationFailure>> {
  return serialize(async () => {
    const stored = readPending(account);
    if (!stored.ok) return stored;
    const fingerprint = appendFingerprint(input);
    const matches = stored.value.filter((item) => item.fingerprint === fingerprint);
    // Only an explicit retry may reuse a key. Never generate a replacement for a lost key.
    if (operation !== undefined && operation !== 'new') {
      return matches.some((item) => item.key === operation) ? ok(operation) : err('NO_MATCH');
    }
    const [single] = matches;
    if (operation === undefined && single !== undefined) {
      return err({ candidate: matches.length === 1 ? single.key : null });
    }
    if (stored.value.length >= MAX_PENDING_OPERATIONS) return err('PENDING_LIMIT');
    const generated = await randomOperationKey(requestId);
    if (!generated.ok) return generated;
    const written = writePending(account, [...stored.value, { fingerprint, key: generated.value }]);
    return written.ok ? generated : written;
  });
}

export function releaseOperationKey(account: string, key: string): Promise<void> {
  return serialize(() => {
    const stored = readPending(account);
    if (stored.ok)
      writePending(
        account,
        stored.value.filter((item) => item.key !== key),
      );
  });
}

export function getUploadAttempt(
  account: string,
  key: string,
): Promise<Result<number, 'UNAVAILABLE'>> {
  return serialize(() => {
    const stored = readPending(account);
    if (!stored.ok) return stored;
    const item = stored.value.find((entry) => entry.key === key);
    return ok(item?.uploadAttempt ?? 0);
  });
}

export function advanceUploadAttempt(
  account: string,
  key: string,
): Promise<Result<number, 'UNAVAILABLE'>> {
  return serialize(() => {
    const stored = readPending(account);
    if (!stored.ok) return stored;
    const existing = stored.value.find((entry) => entry.key === key);
    if (existing === undefined) return err('UNAVAILABLE');
    const next = (existing.uploadAttempt ?? 0) + 1;
    const written = writePending(
      account,
      stored.value.map((item) => (item.key === key ? { ...item, uploadAttempt: next } : item)),
    );
    return written.ok ? ok(next) : written;
  });
}

export function mediaUploadKey(operationKey: string, attempt: number, index: number): string {
  return `up_${operationKey.replace(/^op_/, '')}_${attempt}_${index}`;
}
