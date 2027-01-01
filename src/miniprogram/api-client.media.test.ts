import { afterEach, expect, it, vi } from 'vite-plus/test';
import type { Media } from '../shared/contracts/media.js';
import { createApiClient } from './api-client.js';
import { clearReaderSession, readerState } from './api-state.js';
import { openSession } from './auth.js';

interface UploadOptions {
  url: string;
  filePath: string;
  name: string;
  formData: Record<string, string>;
  header: Record<string, string>;
  success(result: { statusCode: number; data: string }): void;
  fail(result: { errMsg: string }): void;
}

interface DownloadOptions {
  url: string;
  header: Record<string, string>;
  success(result: { statusCode: number; tempFilePath: string; errMsg: string }): void;
  fail(result: { errMsg: string }): void;
}

type HeaderCallback = (result: { header: Record<string, unknown> }) => void;

let upload: UploadOptions | null = null;
let download: DownloadOptions | null = null;
let headerCallback: HeaderCallback | null = null;
let uploadThrows = false;
let unlinked: string[] = [];
let unlinkThrows = false;

vi.stubGlobal('wx', {
  login(options: { success(result: { code: string }): void }) {
    options.success({ code: 'login-code' });
  },
  request() {
    throw new Error('unexpected request');
  },
  uploadFile(options: UploadOptions) {
    if (uploadThrows) throw new Error('upload:fail');
    upload = options;
  },
  downloadFile(options: DownloadOptions) {
    download = options;
    const task = {
      onHeadersReceived(callback: HeaderCallback) {
        headerCallback = callback;
        return task;
      },
    };
    return task;
  },
  getFileSystemManager() {
    return {
      unlinkSync(path: string) {
        unlinked.push(path);
        if (unlinkThrows) throw new Error('unlink:fail');
      },
    };
  },
});

afterEach(() => {
  clearReaderSession();
  upload = null;
  download = null;
  headerCallback = null;
  uploadThrows = false;
  unlinked = [];
  unlinkThrows = false;
});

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

function uploadReply(options: UploadOptions, statusCode: number, data: string): void {
  options.success({ statusCode, data });
}

it('uploads one file with auth and operation metadata', async () => {
  const client = createApiClient({ baseUrl: 'https://example.test' });
  client.setToken('writer-token');
  const pending = client.uploadMedia({
    filePath: '/tmp/photo.png',
    operationId: 'op_1',
    uploadKey: 'up_1',
    name: 'photo.png',
  });
  if (upload === null) throw new Error('upload was not started');
  expect(upload).toMatchObject({
    url: 'https://example.test/api/v1/media/upload',
    filePath: '/tmp/photo.png',
    name: 'file',
    formData: { operationId: 'op_1', name: 'photo.png' },
    header: { Authorization: 'Bearer writer-token', 'Idempotency-Key': 'up_1' },
  });
  uploadReply(upload, 201, JSON.stringify(media));
  expect(await pending).toStrictEqual({ ok: true, value: media });

  const other = client.uploadMedia({
    filePath: '/tmp/b.png',
    operationId: 'op_2',
    uploadKey: 'up_2',
    name: 'b.png',
  });
  if (upload === null) throw new Error('upload was not started');
  expect(upload.header).toStrictEqual({
    Authorization: 'Bearer writer-token',
    'Idempotency-Key': 'up_2',
  });
  uploadReply(upload, 201, JSON.stringify(media));
  await other;
  client.setToken('');
  const noAuth = client.uploadMedia({
    filePath: '/tmp/c.png',
    operationId: 'op_3',
    uploadKey: 'up_3',
    name: 'c.png',
  });
  if (upload === null) throw new Error('upload was not started');
  expect(upload.header).toStrictEqual({ 'Idempotency-Key': 'up_3' });
  uploadReply(upload, 201, JSON.stringify(media));
  await noAuth;
});

it('maps upload errors, malformed responses and transport failures', async () => {
  const client = createApiClient({ baseUrl: 'https://example.test' });
  const uploadError = async (status: number, data: string) => {
    const pending = client.uploadMedia({
      filePath: '/tmp/a.png',
      operationId: 'op',
      uploadKey: 'up',
      name: 'a.png',
    });
    if (upload === null) throw new Error('upload was not started');
    uploadReply(upload, status, data);
    return pending;
  };
  expect(
    await uploadError(
      415,
      JSON.stringify({
        error: { code: 'UNSUPPORTED_TYPE', retryable: false },
        requestId: 'req_1',
      }),
    ),
  ).toStrictEqual({
    ok: false,
    error: { code: 'UNSUPPORTED_TYPE', retryable: false, requestId: 'req_1' },
  });
  expect(await uploadError(503, 'not-json')).toStrictEqual({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });
  expect(await uploadError(201, 'not-json')).toStrictEqual({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });
  expect(await uploadError(201, JSON.stringify({ unexpected: true }))).toStrictEqual({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });

  const failing = client.uploadMedia({
    filePath: '/tmp/a.png',
    operationId: 'op',
    uploadKey: 'up',
    name: 'a.png',
  });
  if (upload === null) throw new Error('upload was not started');
  upload.fail({ errMsg: 'upload:fail' });
  expect(await failing).toStrictEqual({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });

  uploadThrows = true;
  expect(
    await client.uploadMedia({
      filePath: '/tmp/a.png',
      operationId: 'op',
      uploadKey: 'up',
      name: 'a.png',
    }),
  ).toStrictEqual({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });
});

it('downloads an authorized file after validating response headers', async () => {
  const client = createApiClient({ baseUrl: 'https://example.test' });
  client.setToken('reader-token');
  const pending = client.downloadMedia('id/1', 'original');
  if (download === null || headerCallback === null) throw new Error('download was not started');
  expect(download.url).toBe('https://example.test/api/v1/media/file?id=id%2F1&variant=original');
  expect(download.header).toStrictEqual({ Authorization: 'Bearer reader-token' });
  headerCallback({
    header: { 'Content-Type': 'image/png', 'Content-Length': 3, 'X-Request-Id': 'req_1' },
  });
  download.success({ statusCode: 200, tempFilePath: '/tmp/file', errMsg: 'ok' });
  expect(await pending).toStrictEqual({
    ok: true,
    value: { tempFilePath: '/tmp/file', contentType: 'image/png', contentLength: 3 },
  });

  client.setToken('');
  const anonymous = client.downloadMedia('id', 'thumb');
  if (download === null || headerCallback === null) throw new Error('download was not started');
  expect(download.header).toStrictEqual({});
  headerCallback({ header: { 'content-type': 'image/png', 'content-length': '5' } });
  download.success({ statusCode: 200, tempFilePath: '/tmp/file', errMsg: 'ok' });
  expect(await anonymous).toStrictEqual({
    ok: true,
    value: { tempFilePath: '/tmp/file', contentType: 'image/png', contentLength: 5 },
  });
});

it('rejects incomplete download responses and maps status errors', async () => {
  const client = createApiClient({ baseUrl: 'https://example.test' });
  const finish = async (
    statusCode: number,
    header: Record<string, unknown> | null,
    tempFilePath = '/tmp/file',
  ) => {
    const pending = client.downloadMedia('id', 'original');
    if (download === null) throw new Error('download was not started');
    if (header !== null && headerCallback !== null) headerCallback({ header });
    download.success({ statusCode, tempFilePath, errMsg: 'ok' });
    return pending;
  };
  const unavailable = {
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  };
  expect(await finish(200, null)).toStrictEqual(unavailable);
  expect(await finish(200, { 'content-type': 'image/png' })).toStrictEqual(unavailable);
  expect(
    await finish(200, { 'content-type': 'image/png', 'content-length': 'not-a-number' }),
  ).toStrictEqual(unavailable);
  expect(await finish(200, { 'content-type': 'image/png', 'content-length': '0' })).toStrictEqual(
    unavailable,
  );
  expect(
    await finish(200, { 'content-type': 'image/png', 'content-length': '3' }, ''),
  ).toStrictEqual(unavailable);

  const statuses: Array<[number, string, boolean]> = [
    [401, 'SESSION_EXPIRED', false],
    [403, 'FORBIDDEN', false],
    [404, 'NOT_FOUND', false],
    [410, 'EXPIRED', false],
    [413, 'TOO_LARGE', false],
    [415, 'UNSUPPORTED_TYPE', false],
    [429, 'RATE_LIMITED', true],
    [500, 'UNAVAILABLE', true],
  ];
  for (const [status, code, retryable] of statuses) {
    expect(await finish(status, { 'x-request-id': 'req_1' })).toStrictEqual({
      ok: false,
      error: { code, retryable, requestId: 'req_1' },
    });
  }
  expect(await finish(404, null)).toStrictEqual({
    ok: false,
    error: { code: 'NOT_FOUND', retryable: false, requestId: null },
  });

  const failing = client.downloadMedia('id', 'original');
  if (download === null) throw new Error('download was not started');
  download.fail({ errMsg: 'download:fail' });
  expect(await failing).toStrictEqual(unavailable);
});

it('discards rejected or invalid downloaded temporary files', async () => {
  const client = createApiClient({ baseUrl: 'https://example.test' });
  const invalidHeaders = client.downloadMedia('id', 'original');
  if (download === null || headerCallback === null) throw new Error('download was not started');
  headerCallback({ header: { 'x-other': 'x' } });
  download.success({ statusCode: 200, tempFilePath: '/tmp/error-body', errMsg: 'ok' });
  expect(await invalidHeaders).toStrictEqual({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });
  expect(unlinked).toStrictEqual(['/tmp/error-body']);

  unlinked = [];
  unlinkThrows = true;
  const failedStatus = client.downloadMedia('id', 'original');
  if (download === null) throw new Error('download was not started');
  download.success({ statusCode: 404, tempFilePath: '/tmp/not-found', errMsg: 'ok' });
  expect(await failedStatus).toMatchObject({
    ok: false,
    error: { code: 'NOT_FOUND' },
  });
  expect(unlinked).toStrictEqual(['/tmp/not-found']);

  unlinkThrows = false;
  unlinked = [];
  const emptyPath = client.downloadMedia('id', 'original');
  if (download === null) throw new Error('download was not started');
  download.success({ statusCode: 404, tempFilePath: '', errMsg: 'ok' });
  expect(await emptyPath).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  expect(unlinked).toStrictEqual([]);
});

it('rejects only the matching cached reader session when media requests expire it', async () => {
  const session = {
    token: 'reader-token',
    expiresAt: '2999-01-01T00:00:00.000Z',
    accountKey: 'acc-a',
    zone: 'Asia/Shanghai',
    today: '2026-12-28',
  };
  const seed = () =>
    openSession(
      {
        createSession: () => Promise.resolve({ ok: true, value: session }),
      },
      true,
    );
  await seed();
  expect(readerState.cached?.token).toBe('reader-token');
  const client = createApiClient({ baseUrl: 'https://example.test' });
  client.setToken('reader-token');
  const uploadPending = client.uploadMedia({
    filePath: '/tmp/a.png',
    operationId: 'op',
    uploadKey: 'up',
    name: 'a.png',
  });
  if (upload === null) throw new Error('upload was not started');
  uploadReply(
    upload,
    401,
    JSON.stringify({
      error: { code: 'SESSION_EXPIRED', retryable: false },
      requestId: 'req_1',
    }),
  );
  expect(await uploadPending).toStrictEqual({
    ok: false,
    error: { code: 'SESSION_EXPIRED', retryable: false, requestId: 'req_1' },
  });
  expect(readerState.cached).toBeUndefined();

  await seed();
  const downloadPending = client.downloadMedia('id', 'original');
  if (download === null) throw new Error('download was not started');
  download.success({ statusCode: 401, tempFilePath: '/tmp/expired', errMsg: 'ok' });
  expect(await downloadPending).toStrictEqual({
    ok: false,
    error: { code: 'SESSION_EXPIRED', retryable: false, requestId: null },
  });
  expect(unlinked).toStrictEqual(['/tmp/expired']);
  expect(readerState.cached).toBeUndefined();

  await seed();
  client.setToken('other-token');
  const otherPending = client.downloadMedia('id', 'original');
  if (download === null) throw new Error('download was not started');
  download.success({ statusCode: 401, tempFilePath: '/tmp/other', errMsg: 'ok' });
  await otherPending;
  expect(readerState.cached?.token).toBe('reader-token');
});
