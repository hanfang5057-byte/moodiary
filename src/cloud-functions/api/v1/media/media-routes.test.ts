import { expect, it, vi } from 'vite-plus/test';
import type { Media } from '../../../../shared/contracts/media.js';
import { err, ok } from '../../../../shared/result.js';
import type { ErrorCode } from '../../../../shared/errors.js';
import { errorResponseSchema } from '../../../../shared/errors.js';
import { handleUpload, onRequestPost, type UploadRouteDeps } from './upload.js';
import { handleMediaFile, onRequestGet, type FileRouteDeps } from './file.js';
import type { RequestContext } from '../../../http.js';

const media: Media = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'image',
  name: 'photo.png',
  mime: 'image/png',
  bytes: 3,
  hasThumb: false,
  width: 1,
  height: 2,
};
const bytes = Uint8Array.from([1, 2, 3]);

function uploadContext(
  options: {
    readonly operationId?: string | null;
    readonly header?: string | null;
    readonly name?: string;
    readonly file?: boolean;
    readonly contentType?: string;
  } = {},
): RequestContext {
  const form = new FormData();
  const operationId = options.operationId === undefined ? 'op_1' : options.operationId;
  if (operationId !== null) form.append('operationId', operationId);
  if (options.name !== undefined) form.append('name', options.name);
  if (options.file !== false) {
    form.append('file', new File([bytes], 'photo.png', { type: 'image/png' }));
  }
  const headers: Record<string, string> = { authorization: 'Bearer user-token' };
  const key = options.header === undefined ? 'up_1' : options.header;
  if (key !== null) headers['idempotency-key'] = key;
  return {
    request: new Request(
      'https://api.example.test/api/v1/media/upload',
      options.contentType === undefined
        ? { method: 'POST', headers, body: form }
        : {
            method: 'POST',
            headers: { ...headers, 'content-type': options.contentType },
            body: '{}',
          },
    ),
    env: {},
  };
}

function fileContext(url: string): RequestContext {
  return {
    request: new Request(url, { headers: { authorization: 'Bearer user-token' } }),
    env: {},
  };
}

it('validates multipart uploads before calling the runtime', async () => {
  const uploadMedia = vi.fn<UploadRouteDeps['uploadMedia']>(() => Promise.resolve(ok(media)));
  const invalidType = await handleUpload(uploadContext({ contentType: 'application/json' }), {
    uploadMedia,
  });
  expect(invalidType.status).toBe(400);
  expect(await invalidType.json()).toMatchObject({
    error: { code: 'INVALID_INPUT', retryable: false },
  });
  const missingFile = await handleUpload(uploadContext({ file: false }), { uploadMedia });
  expect(missingFile.status).toBe(400);
  const missingKey = await handleUpload(uploadContext({ header: null }), { uploadMedia });
  expect(missingKey.status).toBe(400);
  expect(uploadMedia).not.toHaveBeenCalled();
});

it('forwards the file, operation key and upload key, then maps failures', async () => {
  const uploadMedia = vi.fn<UploadRouteDeps['uploadMedia']>(() => Promise.resolve(ok(media)));
  const response = await handleUpload(uploadContext({ operationId: 'op_2', name: 'name.png' }), {
    uploadMedia,
  });
  expect(response.status).toBe(201);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toStrictEqual(media);
  expect(uploadMedia).toHaveBeenCalledWith('Bearer user-token', 'up_1', 'op_2', {
    name: 'name.png',
    bytes,
  });
  const failing = vi.fn<UploadRouteDeps['uploadMedia']>(() =>
    Promise.resolve(err<ErrorCode>('TOO_LARGE')),
  );
  const failure = await handleUpload(uploadContext(), { uploadMedia: failing });
  expect(failure.status).toBe(413);
  const body = errorResponseSchema.parse(await failure.json());
  expect(failure.headers.get('X-Request-Id')).toBe(body.requestId);
});

it('validates media file queries and returns binary responses', async () => {
  const readMedia = vi.fn<FileRouteDeps['readMedia']>(() =>
    Promise.resolve(ok({ body: bytes, mime: 'image/png' })),
  );
  for (const url of [
    'https://api.example.test/api/v1/media/file?id=x&variant=original&extra=1',
    'https://api.example.test/api/v1/media/file?id=x&id=y&variant=original',
    'https://api.example.test/api/v1/media/file?id=x',
    'https://api.example.test/api/v1/media/file?id=x&variant=poster',
  ]) {
    const invalid = await handleMediaFile(fileContext(url), { readMedia });
    expect(invalid.status).toBe(400);
  }
  expect(readMedia).not.toHaveBeenCalled();

  const success = await handleMediaFile(
    fileContext(
      'https://api.example.test/api/v1/media/file?id=11111111-1111-4111-8111-111111111111&variant=original',
    ),
    { readMedia },
  );
  expect(success.status).toBe(200);
  expect(success.headers.get('Content-Type')).toBe('image/png');
  expect(success.headers.get('Content-Length')).toBe('3');
  expect(success.headers.get('Cache-Control')).toBe('no-store');
  expect(new Uint8Array(await success.arrayBuffer())).toStrictEqual(bytes);
  expect(readMedia).toHaveBeenCalledWith('Bearer user-token', {
    id: '11111111-1111-4111-8111-111111111111',
    variant: 'original',
  });

  const failing = vi.fn<FileRouteDeps['readMedia']>(() =>
    Promise.resolve(err<ErrorCode>('NOT_FOUND')),
  );
  const failure = await handleMediaFile(
    fileContext(
      'https://api.example.test/api/v1/media/file?id=11111111-1111-4111-8111-111111111111&variant=original',
    ),
    { readMedia: failing },
  );
  expect(failure.status).toBe(404);
  expect(await failure.json()).toMatchObject({
    error: { code: 'NOT_FOUND', retryable: false },
  });
});

it('fails closed when runtime configuration is missing', async () => {
  expect((await onRequestPost(uploadContext())).status).toBe(503);
  expect(
    (
      await onRequestGet({
        request: new Request('https://api.example.test/api/v1/media/file?id=x&variant=original'),
        env: {},
      })
    ).status,
  ).toBe(503);
  const env = {
    WECHAT_APP_ID: 'wx_test_app',
    WECHAT_APP_SECRET: 'wechat-secret',
    MY_PG_URL: 'https://db.example.test/rest/v1/',
    MY_PG_SECRET_KEY: 'sk_test',
    P1_CURSOR_SECRET: 'cursor-secret-for-tests',
  };
  expect(
    (await onRequestPost({ ...uploadContext({ contentType: 'application/json' }), env })).status,
  ).toBe(400);
  expect(
    (
      await onRequestGet({
        request: new Request('https://api.example.test/api/v1/media/file?bad=1'),
        env,
      })
    ).status,
  ).toBe(400);
});
