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
  for (const objectKey of cleanup.value.objectKeys) {
    await deps.objects.delete(objectKey);
  }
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
  const put = await deps.objects.put(objectKey, input.bytes);
  if (!put.ok) return err(put.error);
  const commit = await deps.store.commitUpload({
    accountKey: principal.accountKey,
    uploadKey: input.uploadKey,
    operationKey: input.operationKey,
    requestDigest,
    mediaId,
    objectKey,
    media,
    expiresAt: deps.clock.toUtcIso(nowMs + MEDIA_UPLOAD_TTL_MS),
    now,
  });
  if (!commit.ok) {
    if (!isUncertainCommitError(commit.error)) {
      await deps.objects.delete(objectKey);
    }
    return err(commit.error);
  }
  if (!commit.value.created) await deps.objects.delete(objectKey);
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
