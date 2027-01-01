import { z } from 'zod';
import { mediaSchema } from '../../shared/contracts/media.js';
import { err, ok, type Result } from '../../shared/result.js';
import type { ErrorCode } from '../../shared/errors.js';
import type { MediaStore } from '../modules/media/index.js';
import { decodeRpc, type DataApi } from './data-api.js';
import { isUuid } from './uuid.js';

const cleanupSchema = z.array(z.string());
const commitSchema = z.strictObject({
  created: z.boolean(),
  media: mediaSchema,
});
const fileTargetSchema = z.strictObject({
  objectKey: z.string().min(1),
  mime: z.string().min(1),
  bytes: z.number().int().positive(),
  hasThumb: z.boolean(),
});

export function createMediaStore(api: DataApi): MediaStore {
  async function command(
    name: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result<void, ErrorCode>> {
    const decoded = decodeRpc(await api.rpc(name, args), z.boolean());
    if (!decoded.ok) return decoded;
    return decoded.value ? ok(undefined) : err<ErrorCode>('UNAVAILABLE');
  }
  return {
    async cleanupExpired(input) {
      const result = await api.rpc('p2_media_cleanup', {
        p_account_id: input.accountKey,
        p_now: input.now,
      });
      const decoded = decodeRpc(result, cleanupSchema);
      if (!decoded.ok) return err(decoded.error);
      return ok({ objectKeys: decoded.value });
    },
    async stageObject(input) {
      return command('p2_media_stage_object', {
        p_account_id: input.accountKey,
        p_object_key: input.objectKey,
        p_expires_at: input.expiresAt,
      });
    },
    async markObjectDeleting(input) {
      return command('p2_media_cleanup_mark', {
        p_account_id: input.accountKey,
        p_object_key: input.objectKey,
        p_now: input.now,
      });
    },
    async acknowledgeCleanup(input) {
      return command('p2_media_cleanup_ack', {
        p_account_id: input.accountKey,
        p_object_key: input.objectKey,
      });
    },
    async lookupUpload(input) {
      const result = await api.rpc('p2_media_upload_lookup', {
        p_account_id: input.accountKey,
        p_upload_key: input.uploadKey,
        p_request_digest: input.requestDigest,
        p_now: input.now,
      });
      const decoded = decodeRpc(result, mediaSchema.nullable());
      if (!decoded.ok) return err(decoded.error);
      return ok(
        decoded.value === null ? { state: 'none' } : { state: 'existing', media: decoded.value },
      );
    },
    async commitUpload(input) {
      const media = input.media;
      const width = media.kind === 'image' || media.kind === 'video' ? media.width : null;
      const height = media.kind === 'image' || media.kind === 'video' ? media.height : null;
      const durationMs = media.kind === 'video' || media.kind === 'audio' ? media.durationMs : null;
      const result = await api.rpc('p2_media_upload_commit', {
        p_account_id: input.accountKey,
        p_upload_key: input.uploadKey,
        p_request_digest: input.requestDigest,
        p_media_id: input.mediaId,
        p_operation_key: input.operationKey,
        p_object_key: input.objectKey,
        p_kind: media.kind,
        p_name: media.name,
        p_mime: media.mime,
        p_bytes: media.bytes,
        p_has_thumb: media.hasThumb,
        p_width: width,
        p_height: height,
        p_duration_ms: durationMs,
        p_expires_at: input.expiresAt,
        p_now: input.now,
      });
      return decodeRpc(result, commitSchema);
    },
    async readFile(input) {
      if (!isUuid(input.mediaId)) return err('NOT_FOUND');
      const result = await api.rpc('p2_media_read_target', {
        p_account_id: input.accountKey,
        p_media_id: input.mediaId,
      });
      const decoded = decodeRpc(result, fileTargetSchema.nullable());
      if (!decoded.ok) return err(decoded.error);
      if (decoded.value === null) return err('NOT_FOUND');
      return ok(decoded.value);
    },
  };
}
