import '../../../zod-config.js';
import { z } from 'zod';
import {
  appendEntryRequestSchema,
  type AppendEntryRequest,
} from '../../../../shared/contracts/journal.js';
import { err, ok, type Result } from '../../../../shared/result.js';

const storageKey = (account: string) => 'little-days.append.pending-operations.' + account;
const MAX_PENDING_OPERATIONS = 50;

const attachmentSchema = z.strictObject({
  slot: z.string().min(1).max(16),
  path: z.string().min(1).max(1024),
  name: z.string().min(1).max(1024),
  digest: z.string().min(1).max(128).optional(),
});

const pendingOperationSchema = z.strictObject({
  fingerprint: z.string().length(16),
  key: z.string().min(1).max(128),
  baseFingerprint: z.string().length(16).optional(),
  attachments: z.array(attachmentSchema).max(9).optional(),
  uploadAttempt: z.number().int().nonnegative().optional(),
  mediaIds: z.array(z.string().min(1).max(128)).max(9).optional(),
  stage: z.enum(['uploading', 'appending']).optional(),
  appendRequest: appendEntryRequestSchema.optional(),
});

const pendingSchema = z.array(pendingOperationSchema);

export interface PendingAttachment {
  readonly slot: string;
  readonly path: string;
  readonly name: string;
  readonly digest?: string | undefined;
}

type PendingOperation = z.infer<typeof pendingOperationSchema>;

export interface PendingOperationState {
  readonly fingerprint: string;
  readonly baseFingerprint: string;
  readonly key: string;
  readonly attachments: readonly PendingAttachment[];
  readonly uploadAttempt: number;
  readonly mediaIds: readonly string[];
  readonly stage: 'uploading' | 'appending';
  readonly appendRequest: AppendEntryRequest | null;
}

type StateFailure = 'UNAVAILABLE' | 'STALE';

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

function hashPair(value: string): string {
  return `${fnv1a(value, 2_166_136_261)}${fnv1a(value, 2_654_435_761)}`;
}

export function appendFingerprint(input: AppendEntryRequest): string {
  const value = JSON.stringify([input.day, input.time, input.text, input.mediaIds]);
  return hashPair(value);
}

function attachmentsValue(attachments: readonly PendingAttachment[]): string {
  return JSON.stringify(attachments.map((item) => [item.slot, item.path, item.name]));
}

export function operationFingerprint(
  input: AppendEntryRequest,
  attachments: readonly PendingAttachment[],
): string {
  const base = appendFingerprint(input);
  if (attachments.length === 0) return base;
  return hashPair(JSON.stringify([base, attachmentsValue(attachments)]));
}

function baseFingerprintOf(item: PendingOperation): string {
  return item.baseFingerprint ?? item.fingerprint;
}

function attachmentsOf(item: PendingOperation): readonly PendingAttachment[] {
  return item.attachments ?? [];
}

function sameAttachments(
  left: readonly PendingAttachment[],
  right: readonly PendingAttachment[],
): boolean {
  return attachmentsValue(left) === attachmentsValue(right);
}

function stateOf(item: PendingOperation): PendingOperationState {
  return {
    fingerprint: item.fingerprint,
    baseFingerprint: baseFingerprintOf(item),
    key: item.key,
    attachments: attachmentsOf(item),
    uploadAttempt: item.uploadAttempt ?? 0,
    mediaIds: item.mediaIds ?? [],
    stage: item.stage ?? 'uploading',
    appendRequest: item.appendRequest ?? null,
  };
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
  attachments: readonly PendingAttachment[] = [],
): Promise<Result<string, OperationFailure>> {
  return serialize(async () => {
    const stored = readPending(account);
    if (!stored.ok) return stored;
    const base = appendFingerprint(input);
    const fingerprint = operationFingerprint(input, attachments);
    // Only an explicit retry may reuse a key. Never generate a replacement for a lost key.
    if (operation !== undefined && operation !== 'new') {
      const existing = stored.value.find((item) => item.key === operation);
      if (
        existing === undefined ||
        existing.fingerprint !== fingerprint ||
        !sameAttachments(attachmentsOf(existing), attachments)
      ) {
        return err('NO_MATCH');
      }
      return ok(operation);
    }
    if (operation === undefined) {
      const sameText = stored.value.filter((item) => baseFingerprintOf(item) === base);
      if (sameText.length > 0) {
        const exact = sameText.filter(
          (item) =>
            item.fingerprint === fingerprint && sameAttachments(attachmentsOf(item), attachments),
        );
        const candidates = sameText.length === 1 ? sameText : exact.length === 1 ? exact : [];
        const candidate = candidates.map((item) => item.key)[0] ?? null;
        return err({ candidate });
      }
    }
    if (stored.value.length >= MAX_PENDING_OPERATIONS) return err('PENDING_LIMIT');
    const generated = await randomOperationKey(requestId);
    if (!generated.ok) return generated;
    const entry: PendingOperation = {
      fingerprint,
      key: generated.value,
      ...(attachments.length === 0 ? {} : { baseFingerprint: base, attachments: [...attachments] }),
    };
    const written = writePending(account, [...stored.value, entry]);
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

export function getOperationState(
  account: string,
  key: string,
): Promise<Result<PendingOperationState | null, 'UNAVAILABLE'>> {
  return serialize(() => {
    const stored = readPending(account);
    if (!stored.ok) return stored;
    const item = stored.value.find((entry) => entry.key === key);
    return ok(item === undefined ? null : stateOf(item));
  });
}

export function advanceUploadAttempt(
  account: string,
  key: string,
  expectedAttempt?: number,
): Promise<Result<number, 'UNAVAILABLE' | 'STALE'>> {
  return serialize(() => {
    const stored = readPending(account);
    if (!stored.ok) return stored;
    const existing = stored.value.find((entry) => entry.key === key);
    if (existing === undefined) return err('UNAVAILABLE');
    if (expectedAttempt !== undefined && (existing.uploadAttempt ?? 0) !== expectedAttempt) {
      return err('STALE');
    }
    const next = (existing.uploadAttempt ?? 0) + 1;
    const written = writePending(
      account,
      stored.value.map((item) =>
        item.key === key
          ? {
              fingerprint: item.fingerprint,
              key: item.key,
              ...(item.baseFingerprint === undefined
                ? {}
                : { baseFingerprint: item.baseFingerprint }),
              ...(item.attachments === undefined ? {} : { attachments: item.attachments }),
              uploadAttempt: next,
            }
          : item,
      ),
    );
    return written.ok ? ok(next) : written;
  });
}

export function recordUploadedMedia(
  account: string,
  key: string,
  expectedAttempt: number,
  index: number,
  mediaId: string,
): Promise<Result<void, StateFailure>> {
  return serialize(() => {
    const stored = readPending(account);
    if (!stored.ok) return stored;
    const existing = stored.value.find((entry) => entry.key === key);
    if (existing === undefined) return err('UNAVAILABLE');
    if ((existing.uploadAttempt ?? 0) !== expectedAttempt) return err('STALE');
    if ((existing.stage ?? 'uploading') !== 'uploading') return err('STALE');
    const current = existing.mediaIds ?? [];
    if (index > current.length) return err('UNAVAILABLE');
    if (index < current.length) {
      return current[index] === mediaId ? ok(undefined) : err('UNAVAILABLE');
    }
    const written = writePending(
      account,
      stored.value.map((item) =>
        item.key === key
          ? {
              fingerprint: item.fingerprint,
              key: item.key,
              ...(item.baseFingerprint === undefined
                ? {}
                : { baseFingerprint: item.baseFingerprint }),
              ...(item.attachments === undefined ? {} : { attachments: item.attachments }),
              uploadAttempt: expectedAttempt,
              mediaIds: [...current, mediaId],
            }
          : item,
      ),
    );
    return written.ok ? ok(undefined) : written;
  });
}

export function markAppendRequested(
  account: string,
  key: string,
  expectedAttempt: number,
  request: AppendEntryRequest,
): Promise<Result<void, StateFailure>> {
  return serialize(() => {
    const stored = readPending(account);
    if (!stored.ok) return stored;
    const existing = stored.value.find((entry) => entry.key === key);
    if (existing === undefined) return err('UNAVAILABLE');
    if ((existing.uploadAttempt ?? 0) !== expectedAttempt) return err('STALE');
    if (appendFingerprint({ ...request, mediaIds: [] }) !== baseFingerprintOf(existing)) {
      return err('UNAVAILABLE');
    }
    if ((existing.stage ?? 'uploading') === 'appending') {
      return existing.appendRequest !== undefined &&
        JSON.stringify(existing.appendRequest) === JSON.stringify(request)
        ? ok(undefined)
        : err('UNAVAILABLE');
    }
    const already = existing.mediaIds ?? [];
    if (
      already.length !== request.mediaIds.length ||
      already.some((id, index) => id !== request.mediaIds[index])
    ) {
      return err('UNAVAILABLE');
    }
    const written = writePending(
      account,
      stored.value.map((item) =>
        item.key === key
          ? {
              fingerprint: item.fingerprint,
              key: item.key,
              ...(item.baseFingerprint === undefined
                ? {}
                : { baseFingerprint: item.baseFingerprint }),
              ...(item.attachments === undefined ? {} : { attachments: item.attachments }),
              uploadAttempt: expectedAttempt,
              ...(already.length === 0 ? {} : { mediaIds: already }),
              stage: 'appending' as const,
              appendRequest: request,
            }
          : item,
      ),
    );
    return written.ok ? ok(undefined) : written;
  });
}

export function mediaUploadKey(operationKey: string, attempt: number, index: number): string {
  return `up_${operationKey.replace(/^op_/, '')}_${attempt}_${index}`;
}
