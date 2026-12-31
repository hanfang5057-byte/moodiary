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
    },
  });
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
  expect(await appendEntry(validInput)).toMatchObject({
    isError: true,
    structuredContent: { code: 'FORBIDDEN', retryable: false },
  });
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
  expect(readFailed.content[0]?.text).toContain('无法读取附件上传状态');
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
  expect(secondUploadExpired.structuredContent).toStrictEqual({
    code: 'EXPIRED',
    retryable: false,
  });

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
  failStorageWriteAt = storageWriteCount + 2;
  const appendAdvanceFailed = await appendEntry({
    ...validInput,
    text: '追加时更新状态失败。',
    image1: '/tmp/d.jpg',
  });
  expect(appendAdvanceFailed.structuredContent).toStrictEqual({
    code: 'EXPIRED',
    retryable: false,
  });
  expect(appendCalls).toBe(1);
  failStorageWriteAt = null;

  const appendSecondExpired = await appendEntry({
    ...validInput,
    text: '第二轮追加仍过期。',
    image1: '/tmp/e.jpg',
  });
  expect(appendSecondExpired.structuredContent).toStrictEqual({
    code: 'EXPIRED',
    retryable: false,
  });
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
