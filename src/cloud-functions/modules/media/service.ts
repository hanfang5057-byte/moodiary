import type { Media, MediaVariant } from '../../../shared/contracts/media.js';
import {
  MAX_MEDIA_FILE_BYTES,
  MAX_MEDIA_NAME_CODE_POINTS,
  MEDIA_UPLOAD_TTL_MS,
} from '../../../shared/limits.js';
import type { ErrorCode } from '../../../shared/errors.js';
import { err, ok, type Result } from '../../../shared/result.js';
import { codePointLength } from '../../../shared/text.js';
import type { Principal } from '../identity/index.js';
import { inspectMedia } from './inspect.js';
import type { MediaDeps } from './ports.js';

export interface MediaUploadInput {
  readonly uploadKey: string;
  readonly operationKey: string;
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface MediaFileResult {
  readonly body: Uint8Array;
  readonly mime: string;
}

function stripControlCharacters(value: string): string {
  let output = '';
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    output += character;
  }
  return output;
}

function isUncertainCommitError(code: ErrorCode): boolean {
  return code === 'UNAVAILABLE' || code === 'RATE_LIMITED';
}

async function drainCleanup(
  deps: Pick<MediaDeps, 'store' | 'objects'>,
  accountKey: string,
  objectKeys: readonly string[],
): Promise<void> {
  for (const objectKey of objectKeys) {
    const deleted = await deps.objects.delete(objectKey);
    if (!deleted.ok) continue;
    await deps.store.acknowledgeCleanup({ accountKey, objectKey });
  }
}

async function abandonStagedObject(
  deps: Pick<MediaDeps, 'store' | 'objects'>,
  accountKey: string,
  objectKey: string,
  now: string,
): Promise<void> {
  const marked = await deps.store.markObjectDeleting({ accountKey, objectKey, now });
  if (!marked.ok) return;
  const deleted = await deps.objects.delete(objectKey);
  if (!deleted.ok) return;
  await deps.store.acknowledgeCleanup({ accountKey, objectKey });
}

export function normalizeMediaName(value: string): string | null {
  const trimmed = value.trim();
  const segments = trimmed.split(/[\\/]/);
  const base = segments.slice(-1).join('');
  const clean = stripControlCharacters(base).trim();
  if (clean.length === 0 || codePointLength(clean) > MAX_MEDIA_NAME_CODE_POINTS) {
    return null;
  }
  return clean;
}

export async function uploadMedia(
  deps: MediaDeps,
  principal: Pick<Principal, 'accountKey'>,
  input: MediaUploadInput,
): Promise<Result<Media, ErrorCode>> {
  if (input.bytes.length === 0) return err('INVALID_INPUT');
  if (input.bytes.length > MAX_MEDIA_FILE_BYTES) return err('TOO_LARGE');
  const name = normalizeMediaName(input.name);
  if (name === null) return err('INVALID_INPUT');
  const nowMs = deps.clock.nowMs();
  const now = deps.clock.toUtcIso(nowMs);
  const requestDigest = deps.digest.sha256(
    JSON.stringify([input.operationKey, name, deps.digest.sha256Bytes(input.bytes)]),
  );
  const cleanup = await deps.store.cleanupExpired({ accountKey: principal.accountKey, now });
  if (!cleanup.ok) return err(cleanup.error);
  await drainCleanup(deps, principal.accountKey, cleanup.value.objectKeys);
  const lookup = await deps.store.lookupUpload({
    accountKey: principal.accountKey,
    uploadKey: input.uploadKey,
    requestDigest,
    now,
  });
  if (!lookup.ok) return err(lookup.error);
  if (lookup.value.state === 'existing') return ok(lookup.value.media);
  const inspected = inspectMedia(input.bytes);
  if (!inspected.ok) return err(inspected.error);
  const mediaId = deps.ids.newId();
  const media: Media =
    inspected.value.kind === 'image'
      ? {
          id: mediaId,
          kind: 'image',
          name,
          mime: inspected.value.mime,
          bytes: input.bytes.length,
          hasThumb: false,
          width: inspected.value.width,
          height: inspected.value.height,
        }
      : inspected.value.kind === 'video'
        ? {
            id: mediaId,
            kind: 'video',
            name,
            mime: inspected.value.mime,
            bytes: input.bytes.length,
            hasThumb: false,
            width: inspected.value.width,
            height: inspected.value.height,
            durationMs: inspected.value.durationMs,
          }
        : inspected.value.kind === 'audio'
          ? {
              id: mediaId,
              kind: 'audio',
              name,
              mime: inspected.value.mime,
              bytes: input.bytes.length,
              hasThumb: false,
              durationMs: inspected.value.durationMs,
            }
          : {
              id: mediaId,
              kind: 'file',
              name,
              mime: inspected.value.mime,
              bytes: input.bytes.length,
              hasThumb: false,
            };
  const objectKey = `media/${deps.ids.newId()}/original`;
  const expiresAt = deps.clock.toUtcIso(nowMs + MEDIA_UPLOAD_TTL_MS);
  const staged = await deps.store.stageObject({
    accountKey: principal.accountKey,
    objectKey,
    expiresAt,
  });
  if (!staged.ok) return err(staged.error);
  const put = await deps.objects.put(objectKey, input.bytes);
  if (!put.ok) {
    // A failed put may still land later. Keep the staging row so later cleanup
    // can delete and acknowledge the object once the outcome is definitive.
    return err(put.error);
  }
  const commit = await deps.store.commitUpload({
    accountKey: principal.accountKey,
    uploadKey: input.uploadKey,
    operationKey: input.operationKey,
    requestDigest,
    mediaId,
    objectKey,
    media,
    expiresAt,
    now,
  });
  if (!commit.ok) {
    if (!isUncertainCommitError(commit.error)) {
      await abandonStagedObject(deps, principal.accountKey, objectKey, now);
    }
    return err(commit.error);
  }
  if (!commit.value.created) {
    await abandonStagedObject(deps, principal.accountKey, objectKey, now);
  }
  return ok(commit.value.media);
}

export async function readMedia(
  deps: Pick<MediaDeps, 'store' | 'objects'>,
  principal: Pick<Principal, 'accountKey'>,
  input: { readonly id: string; readonly variant: MediaVariant },
): Promise<Result<MediaFileResult, ErrorCode>> {
  const target = await deps.store.readFile({
    accountKey: principal.accountKey,
    mediaId: input.id,
  });
  if (!target.ok) return err(target.error);
  if (input.variant === 'thumb' && !target.value.hasThumb) return err('NOT_FOUND');
  const key =
    input.variant === 'thumb' ? `${target.value.objectKey}.thumb` : target.value.objectKey;
  const stored = await deps.objects.get(key);
  if (!stored.ok) return err(stored.error);
  if (stored.value === null) return err('NOT_FOUND');
  return ok({ body: stored.value, mime: target.value.mime });
}
