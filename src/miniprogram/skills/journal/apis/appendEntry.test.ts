import { afterAll, beforeEach, expect, it, vi } from 'vite-plus/test';
import type { AppendEntryRequest } from '../../../../shared/contracts/journal.js';
import { appendEntry } from './appendEntry.js';

vi.mock('../../../config.js', () => ({
  SERVICE_API_BASE: 'https://api.example.test',
}));

const sessionResponse = {
  token: 'writer-token',
  expiresAt: '2026-12-28T02:00:00.000Z',
  accountKey: '11111111-1111-4111-8111-111111111111',
  zone: 'Asia/Shanghai',
  today: '2026-12-28',
};

const appendResponse = {
  entryId: '22222222-2222-4222-8222-222222222222',
  day: '2026-12-28',
  recordedAt: '2026-12-28T00:00:00.000Z',
  version: 'v_7',
};

interface RequestOptions {
  url: string;
  header: Record<string, string>;
  data?: string;
  success(result: { statusCode: number; data: unknown; header?: Record<string, string> }): void;
  fail(error: { errMsg: string }): void;
}

interface UploadOptions {
  url: string;
  filePath: string;
  name: string;
  formData: Record<string, string>;
  header: Record<string, string>;
  success(result: { statusCode: number; data: string }): void;
  fail(error: { errMsg: string }): void;
}

let requests: RequestOptions[] = [];
let uploads: UploadOptions[] = [];
let appendReply: (options: RequestOptions) => void = (options) => {
  options.success({ statusCode: 201, data: appendResponse });
};
let sessionReply: (options: RequestOptions) => void = (options) => {
  options.success({ statusCode: 200, data: sessionResponse });
};
let loginFails = false;
const storage = new Map<string, unknown>();
let storageFails = false;
let storageReadCount = 0;
let storageWriteCount = 0;
let failStorageReadAt: number | null = null;
let failStorageWriteAt: number | null = null;
let randomFails = false;
let randomCounter = 0;
let uploadThrows = false;
let digestFails = false;
let digestThrows = false;
let emptyDigest = false;
const fileDigests = new Map<string, string>();
const digestFailPaths = new Set<string>();
let uploadReply: (options: UploadOptions, index: number) => void = (options, index) => {
  options.success({
    statusCode: 201,
    data: JSON.stringify({
      id: `media-${index}`,
      kind: 'image',
      name: 'photo.png',
      mime: 'image/png',
      bytes: 3,
      hasThumb: false,
      width: 1,
      height: 2,
    }),
  });
};

const original = {
  login(options: {
    success(result: { code?: string }): void;
    fail(error: { errMsg: string }): void;
  }) {
    if (loginFails) {
      options.fail({ errMsg: 'login:fail' });
      return;
    }
    options.success({ code: 'writer-login-code' });
  },
  request(options: RequestOptions) {
    requests.push(options);
    if (options.url.endsWith('/api/v1/session')) {
      sessionReply(options);
      return;
    }
    if (options.url.endsWith('/api/v1/entries/append')) {
      appendReply(options);
      return;
    }
    options.fail({ errMsg: 'unexpected request' });
  },
  uploadFile(options: UploadOptions) {
    uploads.push(options);
    if (uploadThrows) throw new Error('uploadFile:fail');
    uploadReply(options, uploads.length - 1);
  },
  getStorageSync(key: string) {
    storageReadCount += 1;
    if (storageFails || storageReadCount === failStorageReadAt) {
      throw new Error('getStorageSync:fail');
    }
    return storage.get(key) ?? '';
  },
  setStorageSync(key: string, value: unknown) {
    storageWriteCount += 1;
    if (storageFails || storageWriteCount === failStorageWriteAt) {
      throw new Error('setStorageSync:fail');
    }
    storage.set(key, value);
  },
  getFileSystemManager() {
    return {
      getFileInfo(options: {
        filePath: string;
        digestAlgorithm?: string;
        success(result: { digest: string }): void;
        fail(error: { errMsg: string }): void;
      }) {
        if (digestThrows) throw new Error('getFileInfo:throw');
        if (digestFails || digestFailPaths.has(options.filePath)) {
          options.fail({ errMsg: 'getFileInfo:fail' });
          return;
        }
        options.success({
          digest: emptyDigest
            ? ''
            : (fileDigests.get(options.filePath) ?? 'digest:' + options.filePath),
        });
      },
    };
  },
  getRandomValues(options: {
    length: number;
    success(result: { randomValues: ArrayBuffer }): void;
    fail(error: { errMsg: string }): void;
  }) {
    if (randomFails) {
      options.fail({ errMsg: 'random:fail' });
      return;
    }
    randomCounter += 1;
    const buffer = new ArrayBuffer(options.length);
    new Uint8Array(buffer).fill(randomCounter);
    options.success({ randomValues: buffer });
  },
};
vi.stubGlobal('wx', original);

beforeEach(() => {
  requests = [];
  uploads = [];
  storage.clear();
  storageFails = false;
  storageReadCount = 0;
  storageWriteCount = 0;
  failStorageReadAt = null;
  failStorageWriteAt = null;
  randomFails = false;
  randomCounter = 0;
  loginFails = false;
  uploadThrows = false;
  digestFails = false;
  digestThrows = false;
  emptyDigest = false;
  fileDigests.clear();
  digestFailPaths.clear();
  uploadReply = (options, index) => {
    options.success({
      statusCode: 201,
      data: JSON.stringify({
        id: `media-${index}`,
        kind: 'image',
        name: 'photo.png',
        mime: 'image/png',
        bytes: 3,
        hasThumb: false,
        width: 1,
        height: 2,
      }),
    });
  };
  sessionReply = (options) => {
    options.success({ statusCode: 200, data: sessionResponse });
  };
  appendReply = (options) => {
    options.success({ statusCode: 201, data: appendResponse });
  };
  vi.restoreAllMocks();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const validInput = {
  day: '2026-12-28',
  time: '08:00',
  text: '  早上去公园跑了五公里。  ',
};

it('rejects invalid input, attachments before any request', async () => {
  expect(await appendEntry()).toMatchObject({
    isError: true,
    structuredContent: { code: 'INVALID_INPUT', retryable: false },
  });
  expect(await appendEntry({ ...validInput, day: '2026-02-30' })).toMatchObject({
    isError: true,
    structuredContent: { code: 'INVALID_INPUT' },
  });
  expect(await appendEntry({ ...validInput, time: '25:00' })).toMatchObject({
    isError: true,
    structuredContent: { code: 'INVALID_INPUT' },
  });
  expect(await appendEntry({ ...validInput, resources: ['wxfile://photo.jpg'] })).toMatchObject({
    isError: true,
    structuredContent: { code: 'INVALID_INPUT' },
  });
  expect(await appendEntry({ ...validInput, text: '   ' })).toMatchObject({
    isError: true,
    structuredContent: { code: 'INVALID_INPUT' },
  });
  loginFails = true;
  expect(await appendEntry(validInput)).toMatchObject({
    isError: true,
    structuredContent: { code: 'WECHAT_LOGIN_FAILED' },
  });
  expect(requests).toStrictEqual([]);
});

it('keeps a provided retry key on early validation failures and recovers the original receipt', async () => {
  appendReply = (options) => options.fail({ errMsg: 'request:fail timeout' });
  const first = await appendEntry(validInput);
  const retryKey = first.structuredContent?.retryKey;
  if (typeof retryKey !== 'string') throw new Error('pending key was not returned');
  const requestCount = requests.length;
  const uploadCount = uploads.length;

  for (const input of [
    { ...validInput, time: '8:00', operation: retryKey },
    { ...validInput, text: '   ', operation: retryKey },
    { ...validInput, image1: '/tmp/a.jpg', image2: '/tmp/a.jpg', operation: retryKey },
  ]) {
    const result = await appendEntry(input);
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: 'INVALID_INPUT', retryKey },
    });
    expect(result.content[0]?.text).toContain('本次调用未发送');
    expect(result.content[0]?.text).toContain('原记录结果尚未确认');
    expect(result.content[0]?.text).toContain(`原操作键：${retryKey}`);
  }
  expect(requests).toHaveLength(requestCount);
  expect(uploads).toHaveLength(uploadCount);

  const malformed = await appendEntry({
    ...validInput,
    time: '8:00',
    operation: 'op_123',
  });
  expect(malformed).toMatchObject({
    isError: true,
    structuredContent: { code: 'INVALID_INPUT' },
  });
  expect(malformed.structuredContent?.retryKey).toBeUndefined();
  expect(malformed.content[0]?.text).not.toContain('op_123');
  expect(malformed.content[0]?.text).not.toContain('原操作键');

  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const recovered = await appendEntry({ ...validInput, operation: retryKey });
  expect(recovered).toMatchObject({
    isError: false,
    structuredContent: { entryId: appendResponse.entryId, day: appendResponse.day },
  });
  expect(requests.at(-1)?.header['Idempotency-Key']).toBe(retryKey);
});

it('submits once with the shared request body and reuses the key for a retry', async () => {
  appendReply = (options) => {
    options.fail({ errMsg: 'request:fail timeout' });
  };
  const uncertain = await appendEntry(validInput);
  expect(uncertain).toMatchObject({
    isError: true,
    structuredContent: { code: 'UNAVAILABLE', retryable: true },
  });
  const firstAppend = requests.at(-1);
  if (firstAppend === undefined) {
    throw new Error('append request was not sent');
  }
  const firstKey = firstAppend.header['Idempotency-Key'];
  expect(firstKey).toMatch(/^op_[0-9a-f]{32}$/);
  expect(firstAppend.header.Authorization).toBe('Bearer writer-token');
  const firstBody: unknown = JSON.parse(firstAppend.data ?? '{}');
  expect(firstBody).toStrictEqual({
    day: '2026-12-28',
    time: '08:00',
    text: '早上去公园跑了五公里。',
    mediaIds: [],
  } satisfies AppendEntryRequest);

  appendReply = (options) => {
    options.success({ statusCode: 201, data: appendResponse });
  };
  const saved = await appendEntry({ ...validInput, operation: firstKey });
  const secondAppend = requests.at(-1);
  expect(secondAppend?.header['Idempotency-Key']).toBe(firstKey);
  expect(saved).toStrictEqual({
    isError: false,
    content: [{ type: 'text', text: '已记下 2026-12-28 的记录。' }],
    structuredContent: {
      entryId: appendResponse.entryId,
      day: appendResponse.day,
      path: '/pages/today/index',
      linkText: '今天的日记',
    },
  });
});

it('makes failure content self-contained for the model', async () => {
  appendReply = (options) => options.fail({ errMsg: 'request:fail timeout' });
  const uncertain = await appendEntry(validInput);
  const retryKey = uncertain.structuredContent?.retryKey;
  expect(typeof retryKey).toBe('string');
  expect(uncertain.content[0]?.text).toContain('不要声称已记下');
  expect(uncertain.content[0]?.text).toContain('错误码：UNAVAILABLE');
  expect(uncertain.content[0]?.text).toContain(`原操作键：${String(retryKey)}`);

  sessionReply = (options) => {
    options.success({
      statusCode: 403,
      data: {
        error: { code: 'FORBIDDEN', retryable: false },
        requestId: 'req_2',
      },
    });
  };
  const denied = await appendEntry(validInput);
  expect(denied.content[0]?.text).toContain('不要声称已记下');
  expect(denied.content[0]?.text).toContain('错误码：FORBIDDEN');
  expect(denied.content[0]?.text).not.toContain('原操作键');
});

it('keeps the retry key when a retry gets an expired session', async () => {
  appendReply = (options) => options.fail({ errMsg: 'request:fail timeout' });
  const first = await appendEntry(validInput);
  const retryKey = first.structuredContent?.retryKey;
  if (typeof retryKey !== 'string') throw new Error('pending key was not returned');

  appendReply = (options) =>
    options.success({
      statusCode: 401,
      data: {
        error: { code: 'SESSION_EXPIRED', retryable: false },
        requestId: 'req_session_expired',
      },
    });
  const expired = await appendEntry({ ...validInput, operation: retryKey });
  expect(expired).toMatchObject({
    isError: true,
    structuredContent: { code: 'SESSION_EXPIRED', retryKey },
  });
  expect(expired.content[0]?.text).toContain('保持原参数并用原操作键重试');
});

it('omits the today link for a backdated entry and releases keys on definitive failures', async () => {
  appendReply = (options) => {
    options.success({
      statusCode: 201,
      data: { ...appendResponse, day: '2026-12-27' },
    });
  };
  const backdated = await appendEntry({ ...validInput, day: '2026-12-27' });
  expect(backdated.structuredContent).toStrictEqual({
    entryId: appendResponse.entryId,
    day: '2026-12-27',
  });
  const firstKey = requests.at(-1)?.header['Idempotency-Key'];
  appendReply = (options) => {
    options.success({ statusCode: 201, data: appendResponse });
  };
  const again = await appendEntry({ ...validInput, day: '2026-12-27' });
  expect(again.isError).toBe(false);
  expect(requests.at(-1)?.header['Idempotency-Key']).not.toBe(firstKey);

  let keyBeforeFailure: string | undefined;
  appendReply = (options) => {
    keyBeforeFailure = options.header['Idempotency-Key'];
    options.success({
      statusCode: 403,
      data: {
        error: { code: 'FORBIDDEN', retryable: false },
        requestId: 'req_1',
      },
    });
  };
  const denied = await appendEntry(validInput);
  expect(denied.structuredContent).toStrictEqual({
    code: 'FORBIDDEN',
    retryable: false,
  });
  appendReply = (options) => {
    options.success({ statusCode: 201, data: appendResponse });
  };
  await appendEntry(validInput);
  expect(requests.at(-1)?.header['Idempotency-Key']).not.toBe(keyBeforeFailure);
});

it('reports session and local operation-key failures without appending', async () => {
  sessionReply = (options) => {
    options.success({
      statusCode: 403,
      data: {
        error: { code: 'FORBIDDEN', retryable: false },
        requestId: 'req_2',
      },
    });
  };
  const loginDenied = await appendEntry(validInput);
  expect(loginDenied).toMatchObject({
    isError: true,
    structuredContent: { code: 'FORBIDDEN', retryable: false },
  });
  expect(loginDenied.content[0]?.text).toContain('记录未提交');
  expect(loginDenied.content[0]?.text).toContain('停止重试');
  expect(requests.every((request) => request.url.endsWith('/api/v1/session'))).toBe(true);

  requests = [];
  loginFails = true;
  expect(await appendEntry(validInput)).toMatchObject({
    isError: true,
    structuredContent: { code: 'WECHAT_LOGIN_FAILED', retryable: false },
  });
  loginFails = false;

  sessionReply = (options) => {
    options.success({ statusCode: 200, data: sessionResponse });
  };
  requests = [];
  storageFails = true;
  expect(await appendEntry(validInput)).toMatchObject({
    isError: true,
    structuredContent: { code: 'UNAVAILABLE', retryable: true },
  });
  expect(requests.some((request) => request.url.endsWith('/api/v1/entries/append'))).toBe(false);
  storageFails = false;

  requests = [];
  randomFails = true;
  expect(await appendEntry({ ...validInput, text: '另一条新的记录。' })).toMatchObject({
    isError: true,
    structuredContent: { code: 'UNAVAILABLE', retryable: true },
  });
  expect(requests.some((request) => request.url.endsWith('/api/v1/entries/append'))).toBe(false);
  randomFails = false;
});

it('does not claim an unconfirmed retry is unsubmitted when login is forbidden', async () => {
  appendReply = (options) => options.fail({ errMsg: 'request:fail timeout' });
  const first = await appendEntry(validInput);
  const retryKey = first.structuredContent?.retryKey;
  if (typeof retryKey !== 'string') throw new Error('pending key was not returned');

  sessionReply = (options) => {
    options.success({
      statusCode: 403,
      data: {
        error: { code: 'FORBIDDEN', retryable: false },
        requestId: 'req_login_denied',
      },
    });
  };
  const denied = await appendEntry({ ...validInput, operation: retryKey });
  expect(denied).toMatchObject({
    isError: true,
    structuredContent: { code: 'FORBIDDEN', retryKey },
  });
  expect(denied.content[0]?.text).toContain('原记录结果尚未确认');
  expect(denied.content[0]?.text).toContain('停止重试');
  expect(denied.content[0]?.text).not.toContain('记录未提交：当前会话没有写入权限');
});

it('refuses a new operation when unresolved pending keys reach capacity', async () => {
  storage.set(
    'little-days.append.pending-operations.' + sessionResponse.accountKey,
    Array.from({ length: 50 }, (_, index) => ({
      fingerprint: index.toString(16).padStart(16, '0'),
      key: `op_${index}`,
    })),
  );
  const result = await appendEntry(validInput);
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { code: 'UNAVAILABLE', retryable: true },
  });
  expect(result.content[0]?.text).toContain('待确认的操作过多');
  expect(requests.some((request) => request.url.endsWith('/api/v1/entries/append'))).toBe(false);
});

it('retains exact pending identity across lost receipts, account changes and retry denial', async () => {
  appendReply = (o) => o.fail({ errMsg: 'timeout' });
  const first = await appendEntry(validInput);
  const key = requests.at(-1)?.header['Idempotency-Key'];
  expect(first.structuredContent.retryKey).toBe(key);
  sessionReply = (o) =>
    o.success({ statusCode: 200, data: { ...sessionResponse, accountKey: 'B' } });
  appendReply = (o) => o.success({ statusCode: 201, data: appendResponse });
  await appendEntry(validInput);
  expect(requests.at(-1)?.header['Idempotency-Key']).not.toBe(key);
  expect((await appendEntry({ ...validInput, operation: key })).isError).toBe(true);
  expect(requests.at(-1)?.url).toContain('/session');
  sessionReply = (o) => o.success({ statusCode: 200, data: sessionResponse });
  const ambiguous = await appendEntry(validInput);
  expect(ambiguous).toMatchObject({ isError: true, structuredContent: { retryKey: key } });
  expect(requests.at(-1)?.url).toContain('/session');
  appendReply = (o) =>
    o.success({
      statusCode: 403,
      data: { error: { code: 'FORBIDDEN', retryable: false }, requestId: 'denied' },
    });
  const retry = { ...validInput, operation: key };
  const denied = await appendEntry(retry);
  expect(denied.content[0]?.text).toContain('尚未确认');
  expect(denied.content[0]?.text).toContain('停止重试');
  expect(denied.content[0]?.text).not.toContain('用下面给出的原操作键重试');
  expect(denied.structuredContent).toMatchObject({ code: 'FORBIDDEN', retryKey: key });
  appendReply = (o) => o.success({ statusCode: 201, data: appendResponse });
  expect((await appendEntry(retry)).structuredContent.entryId).toBe(appendResponse.entryId);
  expect(requests.at(-1)?.header['Idempotency-Key']).toBe(key);
  expect((await appendEntry(retry)).isError).toBe(true);
  expect(requests.at(-1)?.url).toContain('/session');
});

it('assigns different keys to independent concurrent identical entries', async () => {
  const results = await Promise.all(
    [1, 2].map(() => appendEntry({ ...validInput, operation: 'new' })),
  );
  expect(results.map((r) => r.isError)).toStrictEqual([false, false]);
  expect(
    new Set(
      requests.filter((o) => o.url.endsWith('/append')).map((o) => o.header['Idempotency-Key']),
    ).size,
  ).toBe(2);
});

it('never replaces a retry key when login or storage fails', async () => {
  const retry = { ...validInput, operation: 'op_' + '01'.repeat(16) };
  loginFails = true;
  expect((await appendEntry(retry)).content[0]?.text).toContain('尚未确认');
  loginFails = false;
  storageFails = true;
  expect((await appendEntry(retry)).content[0]?.text).toContain('尚未确认');
  expect(requests.every((item) => item.url.endsWith('/session'))).toBe(true);
});

it.each([{ time: null }, { time: null, image1: undefined }])(
  'sends unknown time as null for %j',
  async (fields) => {
    const input = { day: validInput.day, text: "今天开发了de'v", ...fields };
    expect(await appendEntry(input)).toMatchObject({ isError: false });
    expect(requests).toHaveLength(2);
    expect(JSON.parse(requests.at(-1)?.data ?? '{}')).toStrictEqual({
      day: input.day,
      text: input.text,
      time: null,
      mediaIds: [],
    });
  },
);

it.each([
  [{ day: validInput.day, text: validInput.text, time: '8:00' }, 'time'],
  [{ ...validInput, time: 'null' }, 'time'],
  [{ ...validInput, time: '' }, 'time'],
  [{ ...validInput, day: '2026-02-29' }, 'day'],
  [{ ...validInput, text: '   ' }, 'text'],
  [{ ...validInput, resources: null }, '额外字段'],
  [{ ...validInput, image1: '   ' }, 'image1'],
  [{ ...validInput, operation: '' }, 'operation'],
  [{ ...validInput, operation: null }, 'operation'],
  [{ ...validInput, query: 'private' }, '额外字段'],
] as const)('identifies invalid input %j without echoing data', async (input, field) => {
  const result = await appendEntry(input);
  expect(result.structuredContent).toStrictEqual({ code: 'INVALID_INPUT', retryable: false });
  expect(result.content[0]?.text).toContain(field);
  expect(result.content[0]?.text).not.toContain('private');
  expect(requests).toStrictEqual([]);
});

it.each([{}, { day: validInput.day }, { time: '00:00' }])(
  'passes only supplied date fields %j',
  async (fields) => {
    const body = { text: '记录', ...fields };
    expect(await appendEntry(body)).toMatchObject({ isError: false });
    expect(JSON.parse(requests.at(-1)?.data ?? '{}')).toStrictEqual({ ...body, mediaIds: [] });
  },
);

it('uses a fresh login request UUID without wx.getRandomValues and preserves the retry key', async () => {
  vi.stubGlobal('wx', { ...original, getRandomValues: undefined });
  try {
    let id = 'req_12345678-1234-4234-8234-123456789abc';
    sessionReply = (o) =>
      o.success({ statusCode: 200, data: sessionResponse, header: { 'x-request-id': id } });
    appendReply = (o) => o.fail({ errMsg: 'timeout' });
    const key = 'op_12345678123442348234123456789abc';
    expect(await appendEntry(validInput)).toMatchObject({ structuredContent: { retryKey: key } });
    id = 'req_00000000-0000-4000-8000-000000000000';
    expect(await appendEntry({ ...validInput, operation: key })).toMatchObject({
      structuredContent: { retryKey: key },
    });
    expect(
      requests.filter((o) => o.url.endsWith('/append')).map((o) => o.header['Idempotency-Key']),
    ).toStrictEqual([key, key]);
    sessionReply = (o) => o.success({ statusCode: 200, data: sessionResponse });
    expect((await appendEntry({ ...validInput, text: 'no header' })).content[0]?.text).toContain(
      '生成',
    );
    sessionReply = (o) =>
      o.success({ statusCode: 200, data: sessionResponse, header: { 'X-Request-Id': id } });
    id = 'malformed';
    expect((await appendEntry({ ...validInput, text: 'another' })).content[0]?.text).toContain(
      '生成',
    );
    expect(requests.at(-1)?.url).toMatch(/session$/);
  } finally {
    vi.stubGlobal('wx', original);
  }
});

function errorBody(code: string, retryable: boolean) {
  return { error: { code, retryable }, requestId: 'req_upload' };
}

function uploadError(statusCode: number, code: string, retryable: boolean) {
  return {
    statusCode,
    data: JSON.stringify(errorBody(code, retryable)),
  };
}

function requestError(statusCode: number, code: string, retryable: boolean) {
  return { statusCode, data: errorBody(code, retryable) };
}

it('uploads image and file slots in order with stable per-file keys', async () => {
  const result = await appendEntry({
    ...validInput,
    image1: '/tmp/a.jpg',
    image2: '/tmp/b.png',
    file1: 'C:\\tmp\\report.pdf',
    file2: '/',
  });
  expect(result).toMatchObject({ isError: false });
  expect(uploads.map((item) => item.filePath)).toStrictEqual([
    '/tmp/a.jpg',
    '/tmp/b.png',
    'C:\\tmp\\report.pdf',
    '/',
  ]);
  expect(uploads.map((item) => item.formData.name)).toStrictEqual([
    'a.jpg',
    'b.png',
    'report.pdf',
    '附件',
  ]);
  const appendRequest = requests.at(-1);
  const operationKey = appendRequest?.header['Idempotency-Key'];
  expect(operationKey).toMatch(/^op_[0-9a-f]{32}$/);
  for (const [index, item] of uploads.entries()) {
    expect(item.url).toBe('https://api.example.test/api/v1/media/upload');
    expect(item.name).toBe('file');
    expect(item.formData.operationId).toBe(operationKey);
    expect(item.header).toStrictEqual({
      Authorization: 'Bearer writer-token',
      'Idempotency-Key': `up_${String(operationKey).slice(3)}_0_${index}`,
    });
  }
  expect(JSON.parse(appendRequest?.data ?? '{}')).toMatchObject({
    mediaIds: ['media-0', 'media-1', 'media-2', 'media-3'],
  });
});

it('rejects duplicate attachments and more than nine slots before logging in', async () => {
  const duplicate = await appendEntry({
    ...validInput,
    image1: '/tmp/a.jpg',
    image2: '/tmp/a.jpg',
  });
  expect(duplicate).toMatchObject({ isError: true });
  expect(duplicate.content[0]?.text).toContain('image1');
  const slots: Record<string, string> = {};
  for (let index = 1; index <= 9; index += 1) {
    slots[`image${index}`] = `/tmp/${index}.jpg`;
    slots[`file${index}`] = `/tmp/${index}.pdf`;
  }
  const tooMany = await appendEntry({ ...validInput, ...slots });
  expect(tooMany).toMatchObject({ isError: true });
  expect(requests).toStrictEqual([]);
  expect(uploads).toStrictEqual([]);
});

it('rotates upload keys after an expired upload while keeping the operation key', async () => {
  let calls = 0;
  uploadReply = (options) => {
    calls += 1;
    if (calls === 1) {
      options.success(uploadError(410, 'EXPIRED', false));
      return;
    }
    options.success({
      statusCode: 201,
      data: JSON.stringify({
        id: `media-${calls}`,
        kind: 'image',
        name: 'a.jpg',
        mime: 'image/jpeg',
        bytes: 3,
        hasThumb: false,
        width: 1,
        height: 2,
      }),
    });
  };
  const result = await appendEntry({
    ...validInput,
    image1: '/tmp/a.jpg',
    image2: '/tmp/b.jpg',
  });
  expect(result).toMatchObject({ isError: false });
  expect(uploads).toHaveLength(3);
  const operationKey = requests.at(-1)?.header['Idempotency-Key'];
  const suffix = String(operationKey).slice(3);
  expect(uploads.map((item) => item.header['Idempotency-Key'])).toStrictEqual([
    `up_${suffix}_0_0`,
    `up_${suffix}_1_0`,
    `up_${suffix}_1_1`,
  ]);
  expect(JSON.parse(requests.at(-1)?.data ?? '{}')).toMatchObject({
    mediaIds: ['media-2', 'media-3'],
  });
});

it('rotates upload keys and re-submits the same operation when append reports expiration', async () => {
  let appendCalls = 0;
  appendReply = (options) => {
    appendCalls += 1;
    if (appendCalls === 1) {
      options.success(requestError(410, 'EXPIRED', false));
      return;
    }
    options.success({ statusCode: 201, data: appendResponse });
  };
  const result = await appendEntry({ ...validInput, image1: '/tmp/a.jpg' });
  expect(result).toMatchObject({ isError: false });
  expect(uploads).toHaveLength(2);
  const appendRequests = requests.filter((item) => item.url.endsWith('/append'));
  expect(appendRequests).toHaveLength(2);
  expect(appendRequests[0]?.header['Idempotency-Key']).toBe(
    appendRequests[1]?.header['Idempotency-Key'],
  );
  expect(uploads[0]?.header['Idempotency-Key']).not.toBe(uploads[1]?.header['Idempotency-Key']);
  expect(JSON.parse(appendRequests[0]?.data ?? '{}')).toMatchObject({ mediaIds: ['media-0'] });
  expect(JSON.parse(appendRequests[1]?.data ?? '{}')).toMatchObject({ mediaIds: ['media-1'] });
});

it('keeps or releases operation keys according to upload failure semantics', async () => {
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const retryable = await appendEntry({ ...validInput, image1: '/tmp/a.jpg' });
  const firstKey = uploads[0]?.formData.operationId;
  expect(retryable.structuredContent).toMatchObject({
    code: 'UNAVAILABLE',
    retryable: true,
    retryKey: firstKey,
  });
  expect(retryable.content[0]?.text).toContain('保留原操作键');
  expect(await appendEntry({ ...validInput, image1: '/tmp/a.jpg' })).toMatchObject({
    isError: true,
    structuredContent: { code: 'KEY_CONFLICT' },
  });

  uploadReply = (options) => options.success(uploadError(415, 'UNSUPPORTED_TYPE', false));
  const retryDenied = await appendEntry({
    ...validInput,
    image1: '/tmp/a.jpg',
    operation: firstKey,
  });
  expect(retryDenied.structuredContent).toMatchObject({
    code: 'UNSUPPORTED_TYPE',
    retryKey: firstKey,
  });
  uploadReply = (options) => options.success(uploadError(415, 'UNSUPPORTED_TYPE', false));
  const released = await appendEntry({
    ...validInput,
    text: '另一条被拒绝的记录。',
    image1: '/tmp/b.jpg',
  });
  expect(released.structuredContent).toStrictEqual({
    code: 'UNSUPPORTED_TYPE',
    retryable: false,
  });
  const rejectedKey = uploads.at(-1)?.formData.operationId;
  uploadReply = (options, index) => {
    options.success({
      statusCode: 201,
      data: JSON.stringify({
        id: `media-${index}`,
        kind: 'image',
        name: 'photo.png',
        mime: 'image/png',
        bytes: 3,
        hasThumb: false,
        width: 1,
        height: 2,
      }),
    });
  };
  const next = await appendEntry({
    ...validInput,
    text: '另一条被拒绝的记录。',
    image1: '/tmp/b.jpg',
  });
  expect(next).toMatchObject({ isError: false });
  expect(requests.at(-1)?.header['Idempotency-Key']).not.toBe(rejectedKey);

  uploadThrows = true;
  const thrown = await appendEntry({
    ...validInput,
    text: '上传抛错的记录。',
    file1: '/tmp/x.pdf',
  });
  expect(thrown).toMatchObject({
    isError: true,
    structuredContent: { code: 'UNAVAILABLE', retryable: true },
  });
});

it('surfaces local upload-state failures and second-cycle expiration', async () => {
  failStorageReadAt = 2;
  const readFailed = await appendEntry({
    ...validInput,
    text: '读状态失败。',
    image1: '/tmp/a.jpg',
  });
  expect(readFailed.structuredContent).toMatchObject({ code: 'UNAVAILABLE', retryable: true });
  expect(readFailed.content[0]?.text).toContain('无法读取待确认操作');
  expect(uploads).toStrictEqual([]);
  failStorageReadAt = null;

  uploadReply = (options) => options.success(uploadError(410, 'EXPIRED', false));
  failStorageWriteAt = storageWriteCount + 2;
  const advanceFailed = await appendEntry({
    ...validInput,
    text: '更新状态失败。',
    image1: '/tmp/b.jpg',
  });
  expect(advanceFailed.structuredContent).toMatchObject({
    code: 'UNAVAILABLE',
    retryable: true,
  });
  expect(advanceFailed.content[0]?.text).toContain('无法更新附件上传状态');
  failStorageWriteAt = null;

  const secondUploadExpired = await appendEntry({
    ...validInput,
    text: '再次上传仍过期。',
    image1: '/tmp/c.jpg',
  });
  expect(secondUploadExpired.structuredContent).toMatchObject({
    code: 'EXPIRED',
    retryable: false,
  });
  expect(typeof secondUploadExpired.structuredContent?.retryKey).toBe('string');
  expect(secondUploadExpired.content[0]?.text).toContain('不要复用原操作键');

  uploadReply = (options, index) => {
    options.success({
      statusCode: 201,
      data: JSON.stringify({
        id: `media-${index}`,
        kind: 'image',
        name: 'x.jpg',
        mime: 'image/jpeg',
        bytes: 3,
        hasThumb: false,
        width: 1,
        height: 2,
      }),
    });
  };
  let appendCalls = 0;
  appendReply = (options) => {
    appendCalls += 1;
    options.success(requestError(410, 'EXPIRED', false));
  };
  failStorageWriteAt = storageWriteCount + 4;
  const appendAdvanceFailed = await appendEntry({
    ...validInput,
    text: '追加时更新状态失败。',
    image1: '/tmp/d.jpg',
  });
  expect(appendAdvanceFailed.structuredContent).toMatchObject({
    code: 'UNAVAILABLE',
    retryable: true,
  });
  expect(typeof appendAdvanceFailed.structuredContent?.retryKey).toBe('string');
  expect(appendAdvanceFailed.content[0]?.text).toContain('无法更新附件上传状态');
  expect(appendCalls).toBe(1);
  failStorageWriteAt = null;

  const appendSecondExpired = await appendEntry({
    ...validInput,
    text: '第二轮追加仍过期。',
    image1: '/tmp/e.jpg',
  });
  expect(appendSecondExpired.structuredContent).toMatchObject({
    code: 'EXPIRED',
    retryable: false,
  });
  expect(typeof appendSecondExpired.structuredContent?.retryKey).toBe('string');
  expect(appendCalls).toBe(3);

  const textOnlyExpired = await appendEntry({ ...validInput, text: '纯文字追加过期。' });
  expect(textOnlyExpired.structuredContent).toStrictEqual({
    code: 'EXPIRED',
    retryable: false,
  });

  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const pending = await appendEntry({
    ...validInput,
    text: '需要保留键的过期记录。',
    image1: '/tmp/f.jpg',
  });
  const pendingKey = pending.structuredContent?.retryKey;
  expect(typeof pendingKey).toBe('string');
  if (typeof pendingKey !== 'string') return;
  uploadReply = (options) => options.success(uploadError(410, 'EXPIRED', false));
  const finalExpired = await appendEntry({
    ...validInput,
    text: '需要保留键的过期记录。',
    image1: '/tmp/f.jpg',
    operation: pendingKey,
  });
  expect(finalExpired.structuredContent).toStrictEqual({
    code: 'EXPIRED',
    retryable: false,
    retryKey: pendingKey,
  });
});

function mediaResponse(id: string) {
  return JSON.stringify({
    id,
    kind: 'image',
    name: 'photo.png',
    mime: 'image/png',
    bytes: 3,
    hasThumb: false,
    width: 1,
    height: 2,
  });
}

it('replays the stored final append request after a lost receipt even when local files are gone', async () => {
  appendReply = (options) => options.fail({ errMsg: 'timeout' });
  const first = await appendEntry({ ...validInput, image1: '/tmp/gone.jpg' });
  const key = first.structuredContent?.retryKey;
  expect(typeof key).toBe('string');
  expect(first.content[0]?.text).toContain('尚未确认');
  expect(uploads).toHaveLength(1);
  const firstAppend = requests.filter((item) => item.url.endsWith('/append'));
  expect(firstAppend).toHaveLength(1);
  expect(JSON.parse(firstAppend[0]?.data ?? '{}')).toMatchObject({ mediaIds: ['media-0'] });

  uploadThrows = true;
  digestFailPaths.add('/tmp/gone.jpg');
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const retry = await appendEntry({
    ...validInput,
    image1: '/tmp/gone.jpg',
    operation: key,
  });
  expect(retry).toStrictEqual({
    isError: false,
    content: [{ type: 'text', text: '已记下 2026-12-28 的记录。' }],
    structuredContent: {
      entryId: appendResponse.entryId,
      day: appendResponse.day,
      path: '/pages/today/index',
      linkText: '今天的日记',
    },
  });
  expect(uploads).toHaveLength(1);
  const appendRequests = requests.filter((item) => item.url.endsWith('/append'));
  expect(appendRequests).toHaveLength(2);
  expect(appendRequests[1]?.header['Idempotency-Key']).toBe(key);
  expect(JSON.parse(appendRequests[1]?.data ?? '{}')).toStrictEqual({
    day: '2026-12-28',
    time: '08:00',
    text: '早上去公园跑了五公里。',
    mediaIds: ['media-0'],
  });
  expect(requests.at(-1)?.url).toContain('/append');
});

it('rejects changed, omitted or reordered attachments for a pending operation', async () => {
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const initial = await appendEntry({
    ...validInput,
    text: '附件变化测试。',
    image1: '/tmp/a.jpg',
    image2: '/tmp/b.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  expect(uploads).toHaveLength(1);
  const uploadCount = uploads.length;
  const appendCount = requests.filter((item) => item.url.endsWith('/append')).length;

  const changed = await appendEntry({
    ...validInput,
    text: '附件变化测试。',
    image1: '/tmp/a.jpg',
    image2: '/tmp/c.jpg',
    operation: key,
  });
  expect(changed.structuredContent).toMatchObject({ code: 'KEY_CONFLICT', retryable: false });
  expect(changed.content[0]?.text).toContain('没有匹配');
  expect(changed.content[0]?.text).toContain(`原操作键：${key}`);
  const reordered = await appendEntry({
    ...validInput,
    text: '附件变化测试。',
    image1: '/tmp/b.jpg',
    image2: '/tmp/a.jpg',
    operation: key,
  });
  expect(reordered.structuredContent).toMatchObject({ code: 'KEY_CONFLICT' });
  const omitted = await appendEntry({
    ...validInput,
    text: '附件变化测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(omitted.structuredContent).toMatchObject({ code: 'KEY_CONFLICT' });

  const ambiguous = await appendEntry({
    ...validInput,
    text: '附件变化测试。',
    image1: '/tmp/a.jpg',
    image2: '/tmp/c.jpg',
  });
  expect(ambiguous.structuredContent).toStrictEqual({
    code: 'KEY_CONFLICT',
    retryKey: key,
    retryable: false,
  });
  expect(ambiguous.content[0]?.text).toContain('同文记录');
  expect(uploads).toHaveLength(uploadCount);
  expect(requests.filter((item) => item.url.endsWith('/append')).length).toBe(appendCount);

  uploadReply = (options, index) => {
    options.success({ statusCode: 201, data: mediaResponse(`media-new-${index}`) });
  };
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const fresh = await appendEntry({
    ...validInput,
    text: '附件变化测试。',
    image1: '/tmp/c.jpg',
    operation: 'new',
  });
  expect(fresh).toMatchObject({ isError: false });
  expect(uploads.length).toBe(uploadCount + 1);
  expect(requests.at(-1)?.header['Idempotency-Key']).not.toBe(key);
});

it('coalesces concurrent same-key retries into one upload group and one receipt', async () => {
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const initial = await appendEntry({
    ...validInput,
    text: '并发重试测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  const uploadBaseline = uploads.length;
  const appendBaseline = requests.filter((item) => item.url.endsWith('/append')).length;
  let calls = 0;
  uploadReply = (options) => {
    calls += 1;
    if (calls === 1) {
      options.success(uploadError(410, 'EXPIRED', false));
      return;
    }
    options.success({ statusCode: 201, data: mediaResponse(`media-concurrent-${calls}`) });
  };
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const retry = {
    ...validInput,
    text: '并发重试测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  };
  const [left, right] = await Promise.all([appendEntry(retry), appendEntry(retry)]);
  expect(left.structuredContent).toMatchObject({ entryId: appendResponse.entryId });
  expect(right.structuredContent).toMatchObject({ entryId: appendResponse.entryId });
  const newUploads = uploads.slice(uploadBaseline);
  const suffix = key.slice(3);
  expect(newUploads.map((item) => item.header['Idempotency-Key'])).toStrictEqual([
    `up_${suffix}_0_0`,
    `up_${suffix}_1_0`,
  ]);
  const appends = requests.filter(
    (item) => item.url.endsWith('/append') && item.header['Idempotency-Key'] === key,
  );
  expect(appends.length).toBe(appendBaseline + 1);
  expect(JSON.parse(appends.at(-1)?.data ?? '{}')).toMatchObject({
    mediaIds: ['media-concurrent-2'],
  });
});

it('isolates attachment operation state across accounts and restores it on return', async () => {
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const first = await appendEntry({
    ...validInput,
    text: '账户隔离附件。',
    image1: '/tmp/a.jpg',
  });
  const keyA = first.structuredContent?.retryKey;
  if (typeof keyA !== 'string') throw new Error('pending key was not returned');

  sessionReply = (options) =>
    options.success({
      statusCode: 200,
      data: { ...sessionResponse, accountKey: 'B', token: 'writer-token-b' },
    });
  const onB = await appendEntry({
    ...validInput,
    text: '账户隔离附件。',
    image1: '/tmp/a.jpg',
  });
  const keyB = onB.structuredContent?.retryKey;
  expect(typeof keyB).toBe('string');
  expect(keyB).not.toBe(keyA);
  const cross = await appendEntry({
    ...validInput,
    text: '账户隔离附件。',
    image1: '/tmp/a.jpg',
    operation: keyA,
  });
  expect(cross.structuredContent).toMatchObject({ code: 'KEY_CONFLICT' });
  expect(cross.structuredContent).toMatchObject({ code: 'KEY_CONFLICT', retryKey: keyA });
  expect(cross.content[0]?.text).toContain(`原操作键：${keyA}`);

  sessionReply = (options) => options.success({ statusCode: 200, data: sessionResponse });
  uploadReply = (options, index) => {
    options.success({ statusCode: 201, data: mediaResponse(`media-${index}`) });
  };
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const restored = await appendEntry({
    ...validInput,
    text: '账户隔离附件。',
    image1: '/tmp/a.jpg',
    operation: keyA,
  });
  expect(restored).toMatchObject({ isError: false });
  expect(restored.structuredContent).toMatchObject({ entryId: appendResponse.entryId });
  expect(uploads.at(-1)?.formData.operationId).toBe(keyA);
});

const pendingStorageKey = 'little-days.append.pending-operations.' + sessionResponse.accountKey;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function recordsOf(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function pendingOperations(): Array<Record<string, unknown>> {
  return recordsOf(storage.get(pendingStorageKey));
}

function updatePending(
  key: string,
  update: (item: Record<string, unknown>) => Record<string, unknown>,
): void {
  storage.set(
    pendingStorageKey,
    pendingOperations().map((item) => (item['key'] === key ? update(item) : item)),
  );
}

function restoreWx(): void {
  vi.stubGlobal('wx', original);
}

it('fails closed when pending state disappears or loses its final request', async () => {
  const baseGet = (key: string) => original.getStorageSync(key);
  let reads = 0;
  vi.stubGlobal('wx', {
    ...original,
    getStorageSync(key: string) {
      const value = baseGet(key);
      reads += 1;
      return reads === 2 && key === pendingStorageKey ? '' : value;
    },
  });
  try {
    const vanished = await appendEntry({
      ...validInput,
      text: '状态消失测试。',
      image1: '/tmp/a.jpg',
    });
    expect(vanished.structuredContent).toMatchObject({ code: 'KEY_CONFLICT' });
    expect(vanished.content[0]?.text).toContain('没有匹配');
    expect(
      vanished.content[0]?.text.includes(
        `原操作键：${String(vanished.structuredContent?.retryKey)}`,
      ),
    ).toBe(true);
  } finally {
    restoreWx();
  }

  appendReply = (options) => options.fail({ errMsg: 'timeout' });
  const first = await appendEntry({
    ...validInput,
    text: '最终请求缺失测试。',
    image1: '/tmp/a.jpg',
  });
  const key = first.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  updatePending(key, (item) => {
    const copy = { ...item };
    delete copy.appendRequest;
    return copy;
  });
  uploadThrows = true;
  const before = requests.filter((item) => item.url.endsWith('/append')).length;
  const missing = await appendEntry({
    ...validInput,
    text: '最终请求缺失测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(missing.structuredContent).toMatchObject({
    code: 'UNAVAILABLE',
    retryable: true,
    retryKey: key,
  });
  expect(missing.content[0]?.text).toContain('最终请求缺失');
  expect(requests.filter((item) => item.url.endsWith('/append')).length).toBe(before);
});

it('reloads state when recording an upload or rotating an attempt is stale', async () => {
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const initial = await appendEntry({
    ...validInput,
    text: '上传记录过期测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  let mutated = false;
  uploadReply = (options, index) => {
    if (!mutated) {
      mutated = true;
      updatePending(key, (item) => ({ ...item, uploadAttempt: 1 }));
    }
    options.success({ statusCode: 201, data: mediaResponse(`media-record-${index}`) });
  };
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const recorded = await appendEntry({
    ...validInput,
    text: '上传记录过期测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(recorded).toMatchObject({ isError: false });

  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const expiredInitial = await appendEntry({
    ...validInput,
    text: '上传轮次过期测试。',
    image1: '/tmp/b.jpg',
  });
  const expiredKey = expiredInitial.structuredContent?.retryKey;
  if (typeof expiredKey !== 'string') throw new Error('pending key was not returned');
  let expiredOnce = false;
  uploadReply = (options, index) => {
    if (!expiredOnce) {
      expiredOnce = true;
      updatePending(expiredKey, (item) => ({ ...item, uploadAttempt: 1 }));
      options.success(uploadError(410, 'EXPIRED', false));
      return;
    }
    options.success({ statusCode: 201, data: mediaResponse(`media-expired-${index}`) });
  };
  const rotated = await appendEntry({
    ...validInput,
    text: '上传轮次过期测试。',
    image1: '/tmp/b.jpg',
    operation: expiredKey,
  });
  expect(rotated).toMatchObject({ isError: false });
  expect(uploads.filter((item) => item.formData.operationId === expiredKey)).toHaveLength(3);
});

it('reloads state when appending is stale and preserves operation keys on state write failures', async () => {
  appendReply = (options) => options.fail({ errMsg: 'timeout' });
  const initial = await appendEntry({
    ...validInput,
    text: '追加轮次过期测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  let expiredOnce = false;
  appendReply = (options) => {
    if (!expiredOnce) {
      expiredOnce = true;
      updatePending(key, (item) => ({ ...item, uploadAttempt: 1 }));
      options.success(requestError(410, 'EXPIRED', false));
      return;
    }
    options.success({ statusCode: 201, data: appendResponse });
  };
  uploadReply = (options, index) => {
    options.success({ statusCode: 201, data: mediaResponse(`media-retry-${index}`) });
  };
  const rotated = await appendEntry({
    ...validInput,
    text: '追加轮次过期测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(rotated).toMatchObject({ isError: false });

  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const recordPending = await appendEntry({
    ...validInput,
    text: '记录状态写入失败。',
    image1: '/tmp/c.jpg',
  });
  const recordKey = recordPending.structuredContent?.retryKey;
  if (typeof recordKey !== 'string') throw new Error('pending key was not returned');
  uploadReply = (options, index) => {
    options.success({ statusCode: 201, data: mediaResponse(`media-fail-${index}`) });
  };
  failStorageWriteAt = storageWriteCount + 1;
  const recordFailed = await appendEntry({
    ...validInput,
    text: '记录状态写入失败。',
    image1: '/tmp/c.jpg',
    operation: recordKey,
  });
  failStorageWriteAt = null;
  expect(recordFailed.structuredContent).toMatchObject({
    code: 'UNAVAILABLE',
    retryable: true,
    retryKey: recordKey,
  });
  expect(recordFailed.content[0]?.text).toContain('无法保存已上传附件状态');

  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const markPending = await appendEntry({
    ...validInput,
    text: '标记状态写入失败。',
    image1: '/tmp/d.jpg',
    operation: 'new',
  });
  const markKey = markPending.structuredContent?.retryKey;
  if (typeof markKey !== 'string') throw new Error('pending key was not returned');
  uploadReply = (options, index) => {
    options.success({ statusCode: 201, data: mediaResponse(`media-mark-${index}`) });
  };
  failStorageWriteAt = storageWriteCount + 2;
  const markFailed = await appendEntry({
    ...validInput,
    text: '标记状态写入失败。',
    image1: '/tmp/d.jpg',
    operation: markKey,
  });
  failStorageWriteAt = null;
  expect(markFailed.structuredContent).toMatchObject({
    code: 'UNAVAILABLE',
    retryable: true,
    retryKey: markKey,
  });
  expect(markFailed.content[0]?.text).toContain('无法保存最终追加请求');
});

it('reloads state when marking appending is stale', async () => {
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const initial = await appendEntry({
    ...validInput,
    text: '标记过期测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  const baseSet = (storageKey: string, value: unknown) =>
    original.setStorageSync(storageKey, value);
  let mutated = false;
  vi.stubGlobal('wx', {
    ...original,
    setStorageSync(storageKey: string, value: unknown) {
      baseSet(storageKey, value);
      if (!mutated && Array.isArray(value)) {
        const operations = recordsOf(value);
        const item = operations.find((entry) => entry['key'] === key);
        if (item !== undefined && Array.isArray(item['mediaIds']) && item['mediaIds'].length > 0) {
          mutated = true;
          storage.set(
            storageKey,
            operations.map((entry) =>
              entry['key'] === key ? { ...entry, uploadAttempt: 1, mediaIds: [] } : entry,
            ),
          );
        }
      }
    },
  });
  try {
    uploadReply = (options, index) => {
      options.success({ statusCode: 201, data: mediaResponse(`media-stale-${index}`) });
    };
    appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
    const result = await appendEntry({
      ...validInput,
      text: '标记过期测试。',
      image1: '/tmp/a.jpg',
      operation: key,
    });
    expect(result).toMatchObject({ isError: false });
    expect(mutated).toBe(true);
  } finally {
    restoreWx();
  }
});

it('explains retry uncertainty when a retried upload is temporarily unavailable', async () => {
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const initial = await appendEntry({
    ...validInput,
    text: '重试上传不可用。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const retried = await appendEntry({
    ...validInput,
    text: '重试上传不可用。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(retried.structuredContent).toMatchObject({
    code: 'UNAVAILABLE',
    retryable: true,
    retryKey: key,
  });
  expect(retried.content[0]?.text).toContain('尚未确认');
});

it('rejects a concurrent retry with a different identity and contains unexpected failures', async () => {
  appendReply = (options) => options.fail({ errMsg: 'timeout' });
  const initial = await appendEntry({
    ...validInput,
    text: '并发身份测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  const held: { options: RequestOptions | null } = { options: null };
  appendReply = (options) => {
    held.options = options;
  };
  const first = appendEntry({
    ...validInput,
    text: '并发身份测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  for (let index = 0; index < 30; index += 1) await Promise.resolve();
  if (held.options === null) throw new Error('append request was not held');
  const different = await appendEntry({
    ...validInput,
    text: '并发身份测试（改动）。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(different.structuredContent).toMatchObject({ code: 'KEY_CONFLICT', retryKey: key });
  expect(different.content[0]?.text).toContain('同一操作键');
  held.options.success({ statusCode: 201, data: appendResponse });
  await first;

  appendReply = (options) => options.fail({ errMsg: 'timeout' });
  const pendingAgain = await appendEntry({
    ...validInput,
    text: '异常中断测试。',
    image1: '/tmp/b.jpg',
  });
  const boomKey = pendingAgain.structuredContent?.retryKey;
  if (typeof boomKey !== 'string') throw new Error('pending key was not returned');
  appendReply = () => {
    throw new Error('append boom');
  };
  await expect(
    appendEntry({
      ...validInput,
      text: '异常中断测试。',
      image1: '/tmp/b.jpg',
      operation: boomKey,
    }),
  ).rejects.toThrow('append boom');
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  expect((await appendEntry({ ...validInput, text: '恢复后的新记录。' })).isError).toBe(false);
});

it('reuses confirmed attachment uploads when retrying the remaining slots', async () => {
  let calls = 0;
  uploadReply = (options, index) => {
    calls += 1;
    if (calls === 1) {
      options.success({ statusCode: 201, data: mediaResponse(`media-first-${index}`) });
      return;
    }
    if (calls === 2) {
      options.success(uploadError(503, 'UNAVAILABLE', true));
      return;
    }
    options.success({ statusCode: 201, data: mediaResponse(`media-second-${index}`) });
  };
  const initial = await appendEntry({
    ...validInput,
    text: '部分附件复用测试。',
    image1: '/tmp/a.jpg',
    image2: '/tmp/b.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  const uploadCount = uploads.length;
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const retry = await appendEntry({
    ...validInput,
    text: '部分附件复用测试。',
    image1: '/tmp/a.jpg',
    image2: '/tmp/b.jpg',
    operation: key,
  });
  expect(retry).toMatchObject({ isError: false });
  expect(uploads).toHaveLength(uploadCount + 1);
  expect(uploads.at(-1)?.header['Idempotency-Key']).toBe(`up_${key.slice(3)}_0_1`);
  expect(JSON.parse(requests.at(-1)?.data ?? '{}')).toMatchObject({
    mediaIds: ['media-first-0', 'media-second-2'],
  });
});

it('rejects changed attachment bytes after upload attempt rotation', async () => {
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const initial = await appendEntry({
    ...validInput,
    text: '附件内容变化测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');

  let calls = 0;
  uploadReply = (options) => {
    calls += 1;
    if (calls === 1) {
      options.success(uploadError(410, 'EXPIRED', false));
      return;
    }
    options.success(uploadError(503, 'UNAVAILABLE', true));
  };
  const rotated = await appendEntry({
    ...validInput,
    text: '附件内容变化测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(rotated.structuredContent).toMatchObject({ code: 'UNAVAILABLE', retryKey: key });
  const uploadCount = uploads.length;

  fileDigests.set('/tmp/a.jpg', 'changed-digest');
  uploadReply = (options, index) => {
    options.success({ statusCode: 201, data: mediaResponse(`media-changed-${index}`) });
  };
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const rejected = await appendEntry({
    ...validInput,
    text: '附件内容变化测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(rejected.structuredContent).toMatchObject({ code: 'KEY_CONFLICT', retryKey: key });
  expect(rejected.content[0]?.text).toContain('附件内容已变化');
  expect(uploads).toHaveLength(uploadCount);
});

it('rejects retrying when the original attachment digest is missing', async () => {
  digestFails = true;
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const initial = await appendEntry({
    ...validInput,
    text: '摘要不可用测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  const uploadCount = uploads.length;

  digestFails = false;
  uploadReply = (options) => options.success(uploadError(410, 'EXPIRED', false));
  const rejected = await appendEntry({
    ...validInput,
    text: '摘要不可用测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(rejected.structuredContent).toMatchObject({ code: 'KEY_CONFLICT', retryKey: key });
  expect(rejected.content[0]?.text).toContain('附件内容已变化或无法核对');
  expect(uploads).toHaveLength(uploadCount);
});

it('does not rotate or reupload for an arbitrary NOT_FOUND append result', async () => {
  appendReply = (options) => options.fail({ errMsg: 'timeout' });
  const initial = await appendEntry({
    ...validInput,
    text: '任意未找到测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  const uploadCount = uploads.length;

  appendReply = (options) => options.success(requestError(404, 'NOT_FOUND', false));
  const rejected = await appendEntry({
    ...validInput,
    text: '任意未找到测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(rejected.structuredContent).toMatchObject({ code: 'NOT_FOUND', retryKey: key });
  expect(rejected.content[0]?.text).toContain('尚未确认');
  expect(uploads).toHaveLength(uploadCount);
});

it('allows initial uploads when file digests are unavailable', async () => {
  const modes = ['fail', 'throw', 'empty'] as const;
  for (const mode of modes) {
    if (mode === 'fail') digestFails = true;
    if (mode === 'throw') digestThrows = true;
    if (mode === 'empty') emptyDigest = true;
    const result = await appendEntry({
      ...validInput,
      text: `摘要不可用首次上传-${mode}。`,
      image1: `/tmp/${mode}.jpg`,
    });
    expect(result).toMatchObject({ isError: false });
    digestFails = false;
    digestThrows = false;
    emptyDigest = false;
  }
  vi.stubGlobal('wx', { ...original, getFileSystemManager: undefined });
  try {
    const result = await appendEntry({
      ...validInput,
      text: '缺少文件系统摘要接口。',
      image1: '/tmp/no-fs.jpg',
    });
    expect(result).toMatchObject({ isError: false });
  } finally {
    restoreWx();
  }
});

it('rejects changed remaining attachment bytes on an attempt-zero retry', async () => {
  let calls = 0;
  uploadReply = (options, index) => {
    calls += 1;
    if (calls === 1) {
      options.success({ statusCode: 201, data: mediaResponse(`media-a-${index}`) });
      return;
    }
    options.success(uploadError(503, 'UNAVAILABLE', true));
  };
  const initial = await appendEntry({
    ...validInput,
    text: '未轮换内容变化测试。',
    image1: '/tmp/a.jpg',
    image2: '/tmp/b.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  const uploadCount = uploads.length;
  const appendCount = requests.filter((item) => item.url.endsWith('/append')).length;

  fileDigests.set('/tmp/b.jpg', 'b-changed');
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  uploadReply = (options, index) => {
    options.success({ statusCode: 201, data: mediaResponse(`media-new-${index}`) });
  };
  const rejected = await appendEntry({
    ...validInput,
    text: '未轮换内容变化测试。',
    image1: '/tmp/a.jpg',
    image2: '/tmp/b.jpg',
    operation: key,
  });
  expect(rejected.structuredContent).toMatchObject({ code: 'KEY_CONFLICT', retryKey: key });
  expect(rejected.content[0]?.text).toContain('附件内容已变化或无法核对');
  expect(uploads).toHaveLength(uploadCount);
  expect(requests.filter((item) => item.url.endsWith('/append')).length).toBe(appendCount);
});

it('recovers a remaining attachment when a confirmed attachment file is gone', async () => {
  let calls = 0;
  uploadReply = (options, index) => {
    calls += 1;
    if (calls === 1) {
      options.success({ statusCode: 201, data: mediaResponse(`media-a-${index}`) });
      return;
    }
    options.success(uploadError(503, 'UNAVAILABLE', true));
  };
  const initial = await appendEntry({
    ...validInput,
    text: '确认附件文件消失测试。',
    image1: '/tmp/a.jpg',
    image2: '/tmp/b.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  const uploadCount = uploads.length;

  digestFailPaths.add('/tmp/a.jpg');
  uploadReply = (options, index) => {
    options.success({ statusCode: 201, data: mediaResponse(`media-b-${index}`) });
  };
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const recovered = await appendEntry({
    ...validInput,
    text: '确认附件文件消失测试。',
    image1: '/tmp/a.jpg',
    image2: '/tmp/b.jpg',
    operation: key,
  });
  expect(recovered).toMatchObject({ isError: false });
  expect(uploads).toHaveLength(uploadCount + 1);
  expect(uploads.at(-1)?.filePath).toBe('/tmp/b.jpg');
  expect(JSON.parse(requests.at(-1)?.data ?? '{}')).toMatchObject({
    mediaIds: ['media-a-0', 'media-b-2'],
  });
});

it('rejects an attempt-zero retry when the stored original digest is missing', async () => {
  digestFails = true;
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const initial = await appendEntry({
    ...validInput,
    text: '原始摘要缺失测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');
  const uploadCount = uploads.length;

  digestFails = false;
  uploadReply = (options, index) => {
    options.success({ statusCode: 201, data: mediaResponse(`media-new-${index}`) });
  };
  const rejected = await appendEntry({
    ...validInput,
    text: '原始摘要缺失测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(rejected.structuredContent).toMatchObject({ code: 'KEY_CONFLICT', retryKey: key });
  expect(rejected.content[0]?.text).toContain('附件内容已变化或无法核对');
  expect(uploads).toHaveLength(uploadCount);
});

it('does not coalesce concurrent retries with different attachment digests', async () => {
  uploadReply = (options) => options.success(uploadError(503, 'UNAVAILABLE', true));
  const initial = await appendEntry({
    ...validInput,
    text: '并发摘要隔离测试。',
    image1: '/tmp/a.jpg',
  });
  const key = initial.structuredContent?.retryKey;
  if (typeof key !== 'string') throw new Error('pending key was not returned');

  const held: { options: UploadOptions | null } = { options: null };
  uploadReply = (options) => {
    held.options = options;
  };
  appendReply = (options) => options.success({ statusCode: 201, data: appendResponse });
  const first = appendEntry({
    ...validInput,
    text: '并发摘要隔离测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  for (let index = 0; index < 50; index += 1) await Promise.resolve();
  if (held.options === null) throw new Error('upload request was not held');
  const uploadCount = uploads.length;

  fileDigests.set('/tmp/a.jpg', 'changed-during-retry');
  const second = await appendEntry({
    ...validInput,
    text: '并发摘要隔离测试。',
    image1: '/tmp/a.jpg',
    operation: key,
  });
  expect(second.structuredContent).toMatchObject({ code: 'KEY_CONFLICT', retryKey: key });
  expect(second.content[0]?.text).toContain('同一操作键');
  expect(uploads).toHaveLength(uploadCount);

  held.options.success({ statusCode: 201, data: mediaResponse('media-held') });
  expect(await first).toMatchObject({ isError: false });
});
