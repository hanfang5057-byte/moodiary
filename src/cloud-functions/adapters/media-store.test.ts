import { expect, it } from 'vite-plus/test';
import type { Media } from '../../shared/contracts/media.js';
import { err, ok, type Result } from '../../shared/result.js';
import type { ErrorCode } from '../../shared/errors.js';
import { createMediaStore } from './media-store.js';
import type { DataApi } from './data-api.js';

function fakeApi(result: Result<unknown, ErrorCode>): {
  api: DataApi;
  calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }>;
} {
  const calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }> = [];
  return {
    calls,
    api: {
      rpc: (name, args) => {
        calls.push({ name, args });
        return Promise.resolve(result);
      },
    },
  };
}

const id = '11111111-1111-4111-8111-111111111111';
const image: Media = {
  id,
  kind: 'image',
  name: 'photo.jpg',
  mime: 'image/jpeg',
  bytes: 4,
  hasThumb: false,
  width: 10,
  height: 20,
};
const video: Media = {
  id,
  kind: 'video',
  name: 'clip.mp4',
  mime: 'video/mp4',
  bytes: 8,
  hasThumb: false,
  width: 320,
  height: 180,
  durationMs: 1500,
};
const audio: Media = {
  id,
  kind: 'audio',
  name: 'note.m4a',
  mime: 'audio/mp4',
  bytes: 6,
  hasThumb: false,
  durationMs: 1200,
};
const file: Media = {
  id,
  kind: 'file',
  name: 'report.pdf',
  mime: 'application/pdf',
  bytes: 16,
  hasThumb: false,
};

it('cleans expired objects and decodes failures', async () => {
  const success = fakeApi(ok(['a', 'b']));
  expect(
    await createMediaStore(success.api).cleanupExpired({ accountKey: 'acc', now: 'n' }),
  ).toStrictEqual(ok({ objectKeys: ['a', 'b'] }));
  expect(success.calls).toStrictEqual([
    { name: 'p2_media_cleanup', args: { p_account_id: 'acc', p_now: 'n' } },
  ]);
  const failure = fakeApi(err('SESSION_EXPIRED'));
  expect(
    await createMediaStore(failure.api).cleanupExpired({ accountKey: 'acc', now: 'n' }),
  ).toStrictEqual(err('SESSION_EXPIRED'));
  const malformed = fakeApi(ok('not-an-array'));
  expect(
    await createMediaStore(malformed.api).cleanupExpired({ accountKey: 'acc', now: 'n' }),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('looks up upload receipts and distinguishes none from replay', async () => {
  const none = fakeApi(ok(null));
  expect(
    await createMediaStore(none.api).lookupUpload({
      accountKey: 'acc',
      uploadKey: 'up',
      requestDigest: 'dg',
      now: 'n',
    }),
  ).toStrictEqual(ok({ state: 'none' }));
  expect(none.calls[0]).toStrictEqual({
    name: 'p2_media_upload_lookup',
    args: {
      p_account_id: 'acc',
      p_upload_key: 'up',
      p_request_digest: 'dg',
      p_now: 'n',
    },
  });
  const existing = fakeApi(ok(image));
  expect(
    await createMediaStore(existing.api).lookupUpload({
      accountKey: 'acc',
      uploadKey: 'up',
      requestDigest: 'dg',
      now: 'n',
    }),
  ).toStrictEqual(ok({ state: 'existing', media: image }));
  const failure = fakeApi(err('KEY_CONFLICT'));
  expect(
    await createMediaStore(failure.api).lookupUpload({
      accountKey: 'acc',
      uploadKey: 'up',
      requestDigest: 'dg',
      now: 'n',
    }),
  ).toStrictEqual(err('KEY_CONFLICT'));
  const malformed = fakeApi(ok({ unexpected: true }));
  expect(
    await createMediaStore(malformed.api).lookupUpload({
      accountKey: 'acc',
      uploadKey: 'up',
      requestDigest: 'dg',
      now: 'n',
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('commits each media kind with nulls for absent metadata', async () => {
  const recordBase = {
    accountKey: 'acc',
    uploadKey: 'up',
    operationKey: 'op',
    requestDigest: 'dg',
    mediaId: id,
    objectKey: `media/${id}/original`,
    expiresAt: 'exp',
    now: 'n',
  };
  for (const media of [image, video, audio, file]) {
    const { api, calls } = fakeApi(ok({ created: true, media }));
    expect(await createMediaStore(api).commitUpload({ ...recordBase, media })).toStrictEqual(
      ok({ created: true, media }),
    );
    expect(calls[0]).toStrictEqual({
      name: 'p2_media_upload_commit',
      args: {
        p_account_id: 'acc',
        p_upload_key: 'up',
        p_request_digest: 'dg',
        p_media_id: id,
        p_operation_key: 'op',
        p_object_key: `media/${id}/original`,
        p_kind: media.kind,
        p_name: media.name,
        p_mime: media.mime,
        p_bytes: media.bytes,
        p_has_thumb: false,
        p_width: media.kind === 'image' || media.kind === 'video' ? media.width : null,
        p_height: media.kind === 'image' || media.kind === 'video' ? media.height : null,
        p_duration_ms: media.kind === 'video' || media.kind === 'audio' ? media.durationMs : null,
        p_expires_at: 'exp',
        p_now: 'n',
      },
    });
  }
  const failure = fakeApi(err('KEY_CONFLICT'));
  expect(
    await createMediaStore(failure.api).commitUpload({ ...recordBase, media: image }),
  ).toStrictEqual(err('KEY_CONFLICT'));
  const malformed = fakeApi(ok({ created: true }));
  expect(
    await createMediaStore(malformed.api).commitUpload({ ...recordBase, media: image }),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('reads only bound target files and rejects invalid or missing ids', async () => {
  const target = {
    objectKey: `media/${id}/original`,
    mime: 'image/jpeg',
    bytes: 4,
    hasThumb: false,
  };
  const success = fakeApi(ok(target));
  expect(
    await createMediaStore(success.api).readFile({ accountKey: 'acc', mediaId: id }),
  ).toStrictEqual(ok(target));
  expect(success.calls[0]).toStrictEqual({
    name: 'p2_media_read_target',
    args: { p_account_id: 'acc', p_media_id: id },
  });
  const missing = fakeApi(ok(null));
  expect(
    await createMediaStore(missing.api).readFile({ accountKey: 'acc', mediaId: id }),
  ).toStrictEqual(err('NOT_FOUND'));
  const invalid = fakeApi(ok(target));
  expect(
    await createMediaStore(invalid.api).readFile({ accountKey: 'acc', mediaId: 'not-a-uuid' }),
  ).toStrictEqual(err('NOT_FOUND'));
  expect(invalid.calls).toHaveLength(0);
  const failure = fakeApi(err('UNAVAILABLE'));
  expect(
    await createMediaStore(failure.api).readFile({ accountKey: 'acc', mediaId: id }),
  ).toStrictEqual(err('UNAVAILABLE'));
  const malformed = fakeApi(ok({ objectKey: 'x' }));
  expect(
    await createMediaStore(malformed.api).readFile({ accountKey: 'acc', mediaId: id }),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('stages objects and acknowledges tracked cleanup commands', async () => {
  const staged = fakeApi(ok(true));
  expect(
    await createMediaStore(staged.api).stageObject({
      accountKey: 'acc',
      objectKey: 'media/x/original',
      expiresAt: 'exp',
    }),
  ).toStrictEqual(ok(undefined));
  expect(staged.calls).toStrictEqual([
    {
      name: 'p2_media_stage_object',
      args: { p_account_id: 'acc', p_object_key: 'media/x/original', p_expires_at: 'exp' },
    },
  ]);
  const refused = fakeApi(ok(false));
  expect(
    await createMediaStore(refused.api).stageObject({
      accountKey: 'acc',
      objectKey: 'key',
      expiresAt: 'exp',
    }),
  ).toStrictEqual(err('UNAVAILABLE'));

  const marked = fakeApi(ok(true));
  expect(
    await createMediaStore(marked.api).markObjectDeleting({
      accountKey: 'acc',
      objectKey: 'key',
      now: 'now',
    }),
  ).toStrictEqual(ok(undefined));
  expect(marked.calls).toStrictEqual([
    {
      name: 'p2_media_cleanup_mark',
      args: { p_account_id: 'acc', p_object_key: 'key', p_now: 'now' },
    },
  ]);
  const acknowledged = fakeApi(ok(true));
  expect(
    await createMediaStore(acknowledged.api).acknowledgeCleanup({
      accountKey: 'acc',
      objectKey: 'key',
    }),
  ).toStrictEqual(ok(undefined));
  expect(acknowledged.calls).toStrictEqual([
    {
      name: 'p2_media_cleanup_ack',
      args: { p_account_id: 'acc', p_object_key: 'key' },
    },
  ]);
  const failure = fakeApi(err('SESSION_EXPIRED'));
  expect(
    await createMediaStore(failure.api).stageObject({
      accountKey: 'acc',
      objectKey: 'key',
      expiresAt: 'exp',
    }),
  ).toStrictEqual(err('SESSION_EXPIRED'));
});
