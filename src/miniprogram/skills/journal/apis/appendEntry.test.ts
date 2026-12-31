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

let requests: RequestOptions[] = [];
let appendReply: (options: RequestOptions) => void = (options) => {
  options.success({ statusCode: 201, data: appendResponse });
};
let sessionReply: (options: RequestOptions) => void = (options) => {
  options.success({ statusCode: 200, data: sessionResponse });
};
let loginFails = false;
const storage = new Map<string, unknown>();
let storageFails = false;
let randomFails = false;
let randomCounter = 0;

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
  getStorageSync(key: string) {
    if (storageFails) {
      throw new Error('getStorageSync:fail');
    }
    return storage.get(key) ?? '';
  },
  setStorageSync(key: string, value: unknown) {
    if (storageFails) {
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
  storage.clear();
  storageFails = false;
  randomFails = false;
  randomCounter = 0;
  loginFails = false;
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

it.each([{ time: null }, { time: null, resources: [] }])(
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
  [{ ...validInput, resources: null }, 'resources'],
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
