import { afterAll, beforeEach, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';
import type { Entry } from '../../../shared/contracts/journal.js';
import type { TodayState } from '../../reader/model.js';

vi.mock('../../config.js', () => ({
  SERVICE_API_BASE: 'https://api.example.test',
}));

interface TodayPageData {
  view: TodayState;
  navTitle: string;
  dayHeading: string;
  textStyle: string;
  scrollHeight: number;
  scrollTop: number;
  scrollIntoView: string;
}

interface TodayContext {
  data: TodayPageData;
  setData(patch: Partial<TodayPageData>, callback?: () => void): void;
}

interface TodayPageOptions {
  data: TodayPageData;
  onLoad(this: TodayContext): Promise<void>;
  onShow(this: TodayContext): Promise<void>;
  onHide(this: TodayContext): Promise<void>;
  onUnload(this: TodayContext): Promise<void>;
  onRetry(this: TodayContext): Promise<void>;
  onReaderScroll(
    this: TodayContext,
    event: { readonly detail: { readonly scrollTop: number } },
  ): Promise<void>;
  onScrollToLower(this: TodayContext): Promise<void>;
  onScrollToUpper(this: TodayContext): Promise<void>;
  onRefreshNew(this: TodayContext): Promise<void>;
  onPermissionRetry(this: TodayContext): Promise<void>;
  onPermissionChange(
    this: TodayContext,
    event: { readonly detail: { readonly value: boolean } },
  ): Promise<void>;
}

interface RequestOptions {
  url: string;
  header: Record<string, string>;
  data?: string;
  success(result: { statusCode: number; data: unknown }): void;
  fail(error: { errMsg: string }): void;
}

interface Measurement {
  readonly view: { readonly top: number; readonly scrollTop: number };
  readonly entries: readonly {
    readonly id: string;
    readonly top: number;
    readonly bottom: number;
  }[];
}

const requestBodySchema = z
  .object({
    day: z.string().optional(),
    cursor: z.string().optional(),
    anchorId: z.string().optional(),
    sinceVersion: z.string().optional(),
    enabled: z.boolean().optional(),
    expectedRevision: z.number().optional(),
  })
  .passthrough();

type RequestBody = z.infer<typeof requestBodySchema>;
type Reply = (options: RequestOptions, body: RequestBody) => void;

const accountKey = '11111111-1111-4111-8111-111111111111';
const sessionResponse = {
  token: 'reader-token',
  expiresAt: '2030-01-01T00:00:00.000Z',
  accountKey,
  zone: 'Asia/Shanghai',
  today: '2026-12-28',
  writeEnabled: false,
  revision: 0,
};
const accountResponse = {
  today: '2026-12-28',
  zone: 'Asia/Shanghai',
  displayName: null,
  dayCount: 2,
  latestDay: '2026-12-28',
  writeEnabled: true,
  revision: 2,
};
const entry = (entryId: string): Entry => ({
  entryId,
  day: '2026-12-28',
  time: '08:00',
  text: `text ${entryId}`,
  recordedAt: '2026-12-28T00:00:00.000Z',
  media: [],
});
const dayResponse = (
  items: readonly Entry[],
  overrides: Readonly<Record<string, unknown>> = {},
): unknown => ({
  items: [...items],
  total: items.length,
  version: 'v_7',
  before: 'b',
  after: 'a',
  ...overrides,
});

let page: TodayPageOptions | undefined;
let activeContext: TodayContext | null = null;
let requests: RequestOptions[] = [];
let storage = new Map<string, unknown>();
let sessionReply: Reply = (options) => options.success({ statusCode: 200, data: sessionResponse });
let accountReply: Reply = (options) => options.success({ statusCode: 200, data: accountResponse });
let dayReply: Reply = (options) =>
  options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
let changesReply: Reply = (options) =>
  options.success({
    statusCode: 200,
    data: { addedCount: 0, firstAddedId: null, version: 'v_8' },
  });
let permissionReply: Reply = (options) =>
  options.success({ statusCode: 200, data: { writeEnabled: false, revision: 3 } });
let changesThrows = false;
let measurement: Measurement = {
  view: { top: 100, scrollTop: 0 },
  entries: [],
};
let queryThrows = false;
let deferNextQuery = false;
let deferredQueryCallback: ((result: unknown) => void) | null = null;
let deferNextTick = false;
let deferredNextTickCallback: (() => void) | null = null;
let intervalCallback: (() => void) | null = null;
let intervalCleared = 0;

function bodyOf(options: RequestOptions): RequestBody {
  const raw: unknown = options.data === undefined ? {} : JSON.parse(options.data);
  return requestBodySchema.parse(raw);
}

let files = new Map<string, unknown>();
const fakeWx = {
  env: { USER_DATA_PATH: 'user' },
  getFileSystemManager: () => ({
    readdirSync: (dir: string) => [...files.keys()].map((file) => file.slice(dir.length + 1)),
    readFileSync: (path: string) => JSON.stringify(files.get(path)),
    writeFileSync: (path: string, data: string) => files.set(path, JSON.parse(data)),
    unlinkSync: (path: string) => files.delete(path),
  }),
  getWindowInfo: () => ({
    windowHeight: 844,
    statusBarHeight: 47,
    windowWidth: 390,
    safeArea: { bottom: 810 },
  }),
  getMenuButtonBoundingClientRect: () => ({ left: 290, top: 51, height: 32 }),
  getStorageSync(key: string) {
    return storage.get(key) ?? '';
  },
  setStorageSync(key: string, value: unknown) {
    storage.set(key, value);
  },
  removeStorageSync(key: string) {
    storage.delete(key);
  },
  login(options: { success(result: { code: string }): void }) {
    options.success({ code: 'reader-login-code' });
  },
  request(options: RequestOptions) {
    requests.push(options);
    const body = bodyOf(options);
    if (options.url.endsWith('/api/v1/session')) {
      sessionReply(options, body);
      return;
    }
    if (options.url.endsWith('/api/v1/account')) {
      accountReply(options, body);
      return;
    }
    if (options.url.endsWith('/api/v1/days/read')) {
      dayReply(options, body);
      return;
    }
    if (options.url.endsWith('/api/v1/days/changes')) {
      if (changesThrows) {
        throw new Error('request:fail changes');
      }
      changesReply(options, body);
      return;
    }
    if (options.url.endsWith('/api/v1/permission')) {
      permissionReply(options, body);
      return;
    }
    options.fail({ errMsg: 'unexpected request' });
  },
  nextTick(callback: () => void) {
    if (deferNextTick) {
      deferNextTick = false;
      deferredNextTickCallback = callback;
      return;
    }
    callback();
  },
  createSelectorQuery() {
    if (queryThrows) {
      throw new Error('query:fail');
    }
    const query = {
      select(selector: string) {
        expect(selector).toBe('.reader');
        return {
          fields() {
            return query;
          },
        };
      },
      selectAll(selector: string) {
        expect(selector).toBe('.entry');
        return {
          boundingClientRect() {
            return query;
          },
        };
      },
      exec(callback: (result: unknown) => void) {
        if (deferNextQuery) {
          deferNextQuery = false;
          deferredQueryCallback = callback;
          return query;
        }
        callback([measurement.view, measurement.entries]);
        return query;
      },
    };
    return query;
  },
};

vi.stubGlobal('Page', (options: TodayPageOptions) => {
  page = options;
});
vi.stubGlobal('wx', fakeWx);
vi.stubGlobal('setInterval', (callback: () => void) => {
  intervalCallback = callback;
  return 1;
});
vi.stubGlobal('clearInterval', () => {
  intervalCleared += 1;
  intervalCallback = null;
});

function makeContext(): TodayContext {
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const data: TodayPageData = {
    ...page.data,
    view: { ...page.data.view, entries: [...page.data.view.entries] },
  };
  return {
    data,
    setData(patch, callback) {
      Object.assign(data, patch);
      callback?.();
    },
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

beforeEach(async () => {
  vi.restoreAllMocks();
  if (page !== undefined && activeContext !== null) {
    await page.onUnload.call(activeContext);
  }
  activeContext = null;
  requests = [];
  storage = new Map();
  files = new Map();
  sessionReply = (options) => options.success({ statusCode: 200, data: sessionResponse });
  accountReply = (options) => options.success({ statusCode: 200, data: accountResponse });
  dayReply = (options) =>
    options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 0, firstAddedId: null, version: 'v_8' },
    });
  permissionReply = (options) =>
    options.success({ statusCode: 200, data: { writeEnabled: false, revision: 3 } });
  changesThrows = false;
  measurement = { view: { top: 100, scrollTop: 0 }, entries: [] };
  queryThrows = false;
  deferNextQuery = false;
  deferredQueryCallback = null;
  deferNextTick = false;
  deferredNextTickCallback = null;
  intervalCallback = null;
  intervalCleared = 0;
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it('shows a blocked state on login failure and ignores disabled actions', async () => {
  await import('./index.js');
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const context = makeContext();
  activeContext = context;
  sessionReply = (options) => options.fail({ errMsg: 'offline' });
  const loading = page.onLoad.call(context);
  await page.onShow.call(context);
  await loading;
  expect(context.data.view).toMatchObject({
    phase: 'blocked',
    entries: [],
  });
  expect(context.data.view.message).toContain('网络');
  expect(requests).toHaveLength(1);
  expect(intervalCallback).toBeNull();

  await page.onRetry.call(context);
  expect(context.data.view.phase).toBe('blocked');
  await page.onShow.call(context);
  await page.onScrollToLower.call(context);
  await page.onScrollToUpper.call(context);
  await page.onRefreshNew.call(context);
  await page.onPermissionChange.call(context, { detail: { value: true } });
  await page.onReaderScroll.call(context, { detail: { scrollTop: 10 } });
  await page.onReaderScroll.call(context, { detail: { scrollTop: 100 } });
  await page.onHide.call(context);
  await page.onShow.call(context);
  await page.onUnload.call(context);
  activeContext = null;
});

it('reads today, restores targets, polls new records and switches permission', async () => {
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const context = makeContext();
  activeContext = context;
  const loading = page.onLoad.call(context);
  await page.onShow.call(context);
  await loading;

  expect(context.data).toMatchObject({
    navTitle: '今天',
    dayHeading: '12月28日',
    scrollHeight: 663,
  });
  expect(context.data.view).toMatchObject({
    phase: 'ready',
    version: 'v_7',
    writeEnabled: true,
    revision: 2,
  });
  expect(context.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  expect(requests.map((request) => new URL(request.url).pathname)).toStrictEqual([
    '/api/v1/session',
    '/api/v1/account',
    '/api/v1/days/read',
  ]);
  expect([...storage.keys()].some((key) => key.includes('session'))).toBe(false);
  expect(intervalCallback).not.toBeNull();

  await page.onShow.call(context);
  expect(requests.at(-1)?.url).toContain('/api/v1/days/changes');
  await page.onReaderScroll.call(context, { detail: { scrollTop: 40 } });
  expect(context.data.navTitle).toBe('今天');
  await page.onReaderScroll.call(context, { detail: { scrollTop: 100 } });
  expect(context.data.navTitle).toBe('12月28日');
  await page.onReaderScroll.call(context, { detail: { scrollTop: 10 } });
  expect(context.data.navTitle).toBe('今天');

  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 2, firstAddedId: 'e4', version: 'v_8' },
    });
  await page.onShow.call(context);
  expect(context.data.view).toMatchObject({ pendingCount: 2, pendingFirstId: 'e4' });

  measurement = {
    view: { top: 100, scrollTop: 0 },
    entries: [{ id: 'e4', top: 200, bottom: 300 }],
  };
  dayReply = (options, body) => {
    expect(body).toMatchObject({ day: '2026-12-28', anchorId: 'e4' });
    options.success({
      statusCode: 200,
      data: dayResponse([entry('e4'), entry('e5')], {
        version: 'v_8',
        before: 'b4',
        after: 'a4',
      }),
    });
  };
  await page.onRefreshNew.call(context);
  expect(context.data.view).toMatchObject({
    version: 'v_8',
    pendingCount: 0,
    entries: [{ entryId: 'e4' }, { entryId: 'e5' }],
  });
  expect(context.data.scrollIntoView).toBe('e4');
  expect(context.data.scrollTop).toBe(100);
  await page.onReaderScroll.call(context, { detail: { scrollTop: 100 } });
  expect(context.data.navTitle).toBe('12月28日');

  let lastPermission: RequestBody | null = null;
  permissionReply = (options, body) => {
    lastPermission = body;
    options.success({ statusCode: 200, data: { writeEnabled: false, revision: 3 } });
  };
  await page.onPermissionChange.call(context, { detail: { value: false } });
  expect(lastPermission).toMatchObject({
    enabled: false,
    expectedRevision: 2,
  });
  expect(context.data.view).toMatchObject({
    writeEnabled: false,
    revision: 3,
    switching: false,
  });
  expect(context.data.view.permissionMessage).toContain('历史记录保留');

  const pendingPermission: { value: RequestOptions | null } = { value: null };
  permissionReply = (options) => {
    pendingPermission.value = options;
  };
  const firstSwitch = page.onPermissionChange.call(context, { detail: { value: true } });
  expect(context.data.view.switching).toBe(true);
  await flush();
  expect(pendingPermission.value).not.toBeNull();
  await page.onPermissionChange.call(context, { detail: { value: true } });
  if (pendingPermission.value === null) {
    throw new Error('permission request was not sent');
  }
  pendingPermission.value.success({
    statusCode: 200,
    data: { writeEnabled: true, revision: 4 },
  });
  await firstSwitch;
  expect(context.data.view).toMatchObject({
    writeEnabled: true,
    revision: 4,
    switching: false,
  });

  dayReply = (options, body) => {
    if (body.cursor === 'a4') {
      options.success({
        statusCode: 200,
        data: dayResponse([entry('e6')], {
          version: 'v_8',
          before: 'ignored',
          after: 'a6',
        }),
      });
      return;
    }
    options.success({
      statusCode: 200,
      data: dayResponse([entry('e2'), entry('e3'), entry('e4')], {
        version: 'v_8',
        before: null,
        after: 'ignored',
      }),
    });
  };
  await page.onScrollToLower.call(context);
  expect(context.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e4', 'e5', 'e6']);

  measurement = {
    view: { top: 100, scrollTop: 0 },
    entries: [{ id: 'e5', top: 150, bottom: 250 }],
  };
  await page.onScrollToUpper.call(context);
  expect(context.data.view.entries.map((item) => item.entryId)).toStrictEqual([
    'e2',
    'e3',
    'e4',
    'e5',
    'e6',
  ]);
  expect(context.data.scrollIntoView).toBe('e5');
  expect(context.data.scrollTop).toBe(0);
  await page.onScrollToUpper.call(context);
  queryThrows = true;
  await page.onScrollToUpper.call(context);
  queryThrows = false;

  dayReply = (options) =>
    options.success({
      statusCode: 400,
      data: {
        error: { code: 'INVALID_INPUT', retryable: false },
        requestId: 'req_1',
      },
    });
  await page.onScrollToLower.call(context);
  expect(context.data.view.pageError).toContain('INVALID_INPUT');
  dayReply = (options) =>
    options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
  await page.onRetry.call(context);
  expect(context.data.view).toMatchObject({ phase: 'ready', version: 'v_7' });

  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 1, firstAddedId: 'e4', version: 'v_8' },
    });
  const poll = intervalCallback;
  if (poll === null) {
    throw new Error('polling was not scheduled');
  }
  poll();
  await flush();
  expect(context.data.view.pendingCount).toBe(1);

  const pendingChanges: { value: RequestOptions | null } = { value: null };
  changesReply = (options) => {
    pendingChanges.value = options;
  };
  poll();
  await flush();
  poll();
  if (pendingChanges.value === null) {
    throw new Error('change request was not sent');
  }
  pendingChanges.value.success({
    statusCode: 200,
    data: { addedCount: 2, firstAddedId: 'e4', version: 'v_8' },
  });
  await flush();
  expect(context.data.view.pendingCount).toBe(2);

  changesThrows = true;
  const beforeFailedPoll = requests.length;
  poll();
  await flush();
  expect(requests.slice(beforeFailedPoll).map((r) => new URL(r.url).pathname)).toStrictEqual([
    '/api/v1/account',
    '/api/v1/days/changes',
  ]);
  changesThrows = false;
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 2, firstAddedId: 'e4', version: 'v_8' },
    });

  measurement = {
    view: { top: 100, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 220 }],
  };
  accountReply = (options) =>
    options.success({
      statusCode: 200,
      data: { ...accountResponse, revision: 8, writeEnabled: false },
    });
  poll();
  await flush();
  expect(context.data.view).toMatchObject({
    revision: 8,
    writeEnabled: false,
    permissionMessage: '',
  });
  const pollAfterHide = poll;
  await page.onHide.call(context);
  expect(intervalCleared).toBeGreaterThan(1);
  expect(storage.get(`little-days.reader-position.${accountKey}.2026-12-28`)).toStrictEqual({
    entryId: 'e2',
    offset: 20,
  });
  const requestsAfterHide = requests.length;
  pollAfterHide();
  expect(requests.length).toBe(requestsAfterHide);

  accountReply = (options) =>
    options.success({
      statusCode: 401,
      data: {
        error: { code: 'SESSION_EXPIRED', retryable: false },
        requestId: 'req_2',
      },
    });
  await page.onShow.call(context);
  expect(context.data.view).toMatchObject({
    phase: 'blocked',
    authExpired: true,
    entries: [],
  });
  expect([...storage.keys()].some((key) => key.includes('session'))).toBe(false);
  await page.onPermissionChange.call(context, { detail: { value: true } });
  expect(context.data.view.phase).toBe('blocked');

  accountReply = (options) => options.success({ statusCode: 200, data: accountResponse });
  const sessionRequests = requests.filter((request) =>
    request.url.endsWith('/api/v1/session'),
  ).length;
  await page.onRetry.call(context);
  expect(context.data.view.phase).toBe('ready');
  expect(requests.filter((request) => request.url.endsWith('/api/v1/session')).length).toBe(
    sessionRequests + 1,
  );
  await page.onUnload.call(context);
  activeContext = null;
});

it('keeps credentials out of storage and keeps an unrendered scroll target pending', async () => {
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const context = makeContext();
  activeContext = context;
  await page.onLoad.call(context);
  expect(context.data.view.phase).toBe('ready');
  expect(requests.map((request) => new URL(request.url).pathname)).toStrictEqual([
    '/api/v1/session',
    '/api/v1/account',
    '/api/v1/days/read',
  ]);
  expect([...storage.keys()].some((key) => key.includes('session'))).toBe(false);
  expect(intervalCallback).toBeNull();

  await page.onShow.call(context);
  const poll = intervalCallback;
  if (poll === null) {
    throw new Error('polling was not scheduled');
  }
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 1, firstAddedId: 'e4', version: 'v_8' },
    });
  poll();
  await flush();
  expect(context.data.view.pendingCount).toBe(1);

  measurement = { view: { top: 100, scrollTop: 0 }, entries: [] };
  dayReply = (options) =>
    options.success({
      statusCode: 200,
      data: dayResponse([entry('e4')], {
        version: 'v_8',
        before: null,
        after: null,
      }),
    });
  await page.onRefreshNew.call(context);
  expect(context.data.scrollTop).toBe(0);

  measurement = {
    view: { top: 100, scrollTop: 0 },
    entries: [{ id: 'e4', top: 180, bottom: 280 }],
  };
  await page.onReaderScroll.call(context, { detail: { scrollTop: 0 } });
  expect(context.data.scrollTop).toBe(80);

  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 1, firstAddedId: 'e4', version: 'v_9' },
    });
  poll();
  await flush();
  expect(context.data.view.pendingCount).toBe(1);
  measurement = {
    view: { top: 100, scrollTop: 80 },
    entries: [{ id: 'e4', top: 180, bottom: 280 }],
  };
  dayReply = (options) =>
    options.success({
      statusCode: 200,
      data: dayResponse([entry('e4')], {
        version: 'v_9',
        before: null,
        after: null,
      }),
    });
  deferNextQuery = true;
  const refreshing = page.onRefreshNew.call(context);
  await flush();
  expect(deferredQueryCallback).not.toBeNull();
  await page.onReaderScroll.call(context, { detail: { scrollTop: 120 } });
  if (deferredQueryCallback === null) {
    throw new Error('measurement was not deferred');
  }
  deferredQueryCallback([measurement.view, measurement.entries]);
  await refreshing;
  expect(context.data.scrollTop).toBe(160);

  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 1, firstAddedId: 'e4', version: 'v_10' },
    });
  poll();
  await flush();
  dayReply = (options) =>
    options.success({
      statusCode: 200,
      data: dayResponse([entry('e4')], {
        version: 'v_10',
        before: null,
        after: null,
      }),
    });
  queryThrows = true;
  await page.onRefreshNew.call(context);
  queryThrows = false;
  expect(context.data.view).toMatchObject({ version: 'v_10', pendingCount: 0 });

  measurement = { view: { top: 100, scrollTop: 0 }, entries: [] };
  await page.onHide.call(context);
  const persisted: unknown = [...storage.entries()];
  expect(JSON.stringify(persisted)).not.toContain('reader-token');
  expect(JSON.stringify(persisted)).not.toContain('text e4');
  const pollAfterHide = poll;
  const requestsAfterHide = requests.length;
  pollAfterHide();
  expect(requests.length).toBe(requestsAfterHide);
  await page.onUnload.call(context);
  activeContext = null;
});

it('discards foreground and retry responses after unload', async () => {
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const first = makeContext();
  activeContext = first;
  const loading = page.onLoad.call(first);
  await page.onShow.call(first);
  await loading;
  const pendingAccount: { value: RequestOptions | null } = { value: null };
  accountReply = (options) => {
    pendingAccount.value = options;
  };
  const foreground = page.onShow.call(first);
  await flush();
  if (pendingAccount.value === null) {
    throw new Error('foreground request was not sent');
  }
  await page.onUnload.call(first);
  pendingAccount.value.success({ statusCode: 200, data: accountResponse });
  await foreground;
  activeContext = null;
  expect(intervalCallback).toBeNull();

  accountReply = (options) => options.success({ statusCode: 200, data: accountResponse });
  const second = makeContext();
  activeContext = second;
  const loadingSecond = page.onLoad.call(second);
  await page.onShow.call(second);
  await loadingSecond;
  const retryAccount: { value: RequestOptions | null } = { value: null };
  accountReply = (options) => {
    retryAccount.value = options;
  };
  const retry = page.onRetry.call(second);
  await flush();
  const retryRequest = retryAccount.value;
  if (retryRequest === null) {
    throw new Error('retry request was not sent');
  }
  await page.onUnload.call(second);
  retryRequest.success({ statusCode: 200, data: accountResponse });
  await retry;
  activeContext = null;
  expect(intervalCallback).toBeNull();
});

it('discards bootstrap results after unload during session or account startup', async () => {
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const gate: { value: RequestOptions | null } = { value: null };
  sessionReply = (options) => {
    gate.value = options;
  };
  const first = makeContext();
  activeContext = first;
  const loading = page.onLoad.call(first);
  await flush();
  await page.onUnload.call(first);
  if (!gate.value) throw new Error('session missing');
  gate.value.success({ statusCode: 200, data: sessionResponse });
  await loading;
  activeContext = null;
  expect(intervalCallback).toBeNull();
  expect(requests.some((request) => request.url.endsWith('/api/v1/account'))).toBe(false);
  sessionReply = (options) => options.success({ statusCode: 200, data: sessionResponse });

  requests = [];
  const second = makeContext();
  activeContext = second;
  const pendingAccount: { value: RequestOptions | null } = { value: null };
  accountReply = (options) => {
    pendingAccount.value = options;
  };
  const loadingSecond = page.onLoad.call(second);
  await flush();
  if (pendingAccount.value === null) {
    throw new Error('startup account request was not sent');
  }
  await page.onUnload.call(second);
  pendingAccount.value.success({ statusCode: 200, data: accountResponse });
  await loadingSecond;
  activeContext = null;
  expect(intervalCallback).toBeNull();
  expect(requests.some((request) => request.url.endsWith('/api/v1/days/read'))).toBe(false);
});

it('ignores stale scroll corrections after unload', async () => {
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const registered = page;
  const boot = async (): Promise<TodayContext> => {
    const context = makeContext();
    activeContext = context;
    const loading = registered.onLoad.call(context);
    await registered.onShow.call(context);
    await loading;
    return context;
  };

  const first = await boot();
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 1, firstAddedId: 'e4', version: 'v_8' },
    });
  await page.onShow.call(first);
  measurement = {
    view: { top: 100, scrollTop: 0 },
    entries: [{ id: 'e4', top: 200, bottom: 300 }],
  };
  dayReply = (options) =>
    options.success({
      statusCode: 200,
      data: dayResponse([entry('e4')], {
        version: 'v_8',
        before: null,
        after: null,
      }),
    });
  deferNextQuery = true;
  const refreshing = page.onRefreshNew.call(first);
  await flush();
  if (deferredQueryCallback === null) {
    throw new Error('measurement was not deferred');
  }
  await page.onUnload.call(first);
  activeContext = null;
  deferredQueryCallback([measurement.view, measurement.entries]);
  await refreshing;
  expect(first.data.view.phase).toBe('ready');

  const second = await boot();
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 1, firstAddedId: 'e4', version: 'v_9' },
    });
  await page.onShow.call(second);
  dayReply = (options) =>
    options.success({
      statusCode: 200,
      data: dayResponse([entry('e4')], {
        version: 'v_9',
        before: null,
        after: null,
      }),
    });
  deferNextTick = true;
  const refreshingAgain = page.onRefreshNew.call(second);
  await flush();
  if (deferredNextTickCallback === null) {
    throw new Error('nextTick was not deferred');
  }
  await page.onUnload.call(second);
  activeContext = null;
  deferredNextTickCallback();
  await refreshingAgain;
  expect(second.data.view.phase).toBe('ready');
  expect(intervalCallback).toBeNull();
});

it('renders empty and initial error states and recovers through retry', async () => {
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  dayReply = (options) =>
    options.success({
      statusCode: 200,
      data: { items: [], total: 0, version: 'v_7', before: null, after: null },
    });
  const empty = makeContext();
  activeContext = empty;
  const loadingEmpty = page.onLoad.call(empty);
  await page.onShow.call(empty);
  await loadingEmpty;
  expect(empty.data.view).toMatchObject({ phase: 'empty', entries: [], version: 'v_7' });
  dayReply = (options) => options.success({ statusCode: 200, data: dayResponse([entry('e2')]) });
  await page.onRetry.call(empty);
  expect(empty.data.view.phase).toBe('ready');
  await page.onUnload.call(empty);
  activeContext = null;

  dayReply = (options) =>
    options.success({
      statusCode: 503,
      data: {
        error: { code: 'UNAVAILABLE', retryable: true },
        requestId: 'req_unavailable',
      },
    });
  const failed = makeContext();
  activeContext = failed;
  const loadingFailed = page.onLoad.call(failed);
  await page.onShow.call(failed);
  await loadingFailed;
  expect(failed.data.view.phase).toBe('error');
  expect(failed.data.view.message).toContain('网络');
  dayReply = (options) => options.success({ statusCode: 200, data: dayResponse([entry('e2')]) });
  await page.onRetry.call(failed);
  expect(failed.data.view.phase).toBe('ready');
  await page.onUnload.call(failed);
  activeContext = null;
});

it('does not let an older unload clear a newer page that already started', async () => {
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const old = makeContext();
  activeContext = old;
  const loadingOld = page.onLoad.call(old);
  await page.onShow.call(old);
  await loadingOld;
  measurement = {
    view: { top: 100, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 220 }],
  };
  deferNextQuery = true;
  const unloading = page.onUnload.call(old);
  await flush();
  const delayedMeasurement = deferredQueryCallback;
  if (delayedMeasurement === null) {
    throw new Error('old unload measurement was not deferred');
  }

  const newer = makeContext();
  activeContext = newer;
  const loadingNew = page.onLoad.call(newer);
  await page.onShow.call(newer);
  await loadingNew;
  expect(newer.data.view.phase).toBe('ready');
  const timer = intervalCallback;
  expect(timer).not.toBeNull();
  delayedMeasurement([measurement.view, measurement.entries]);
  await unloading;
  expect(intervalCallback).toBe(timer);
  await page.onShow.call(newer);
  expect(requests.at(-1)?.url).toContain('/api/v1/days/changes');
  await page.onUnload.call(newer);
  activeContext = null;
});

it('keeps an uncertain switch hidden across polls and retries only on explicit action', async () => {
  if (!page) throw new Error('missing page');
  const context = makeContext();
  activeContext = context;
  await page.onLoad.call(context);
  await page.onShow.call(context);
  const sent: unknown[] = [];
  permissionReply = (options, body) => {
    sent.push(body);
    options.fail({ errMsg: 'timeout' });
  };
  await page.onPermissionChange.call(context, { detail: { value: false } });
  const request = { enabled: false, expectedRevision: 2 };
  expect(context.data.view.permissionMessage).toContain('未确认');
  if (!intervalCallback) throw new Error('missing timer');
  intervalCallback();
  await flush();
  await page.onHide.call(context);
  await page.onShow.call(context);
  expect(context.data.view.pendingPermission).toStrictEqual(request);
  expect(sent).toStrictEqual([request]);
  permissionReply = (options, body) => {
    sent.push(body);
    options.success({ statusCode: 200, data: { writeEnabled: false, revision: 3 } });
  };
  await page.onPermissionRetry.call(context);
  expect(sent).toStrictEqual([request, request]);
  expect(context.data.view).toMatchObject({
    pendingPermission: null,
    revision: 3,
    writeEnabled: false,
  });
});

const permissionKey = 'user/little-days.pending-permission.' + accountKey;
async function enterToday(enabled: boolean, revision = 2, owner = accountKey) {
  if (!page) throw new Error('missing page');
  const context = makeContext();
  activeContext = context;
  sessionReply = (o) =>
    o.success({
      statusCode: 200,
      data: { ...sessionResponse, accountKey: owner, writeEnabled: enabled, revision },
    });
  accountReply = (o) =>
    o.success({ statusCode: 200, data: { ...accountResponse, writeEnabled: enabled, revision } });
  await page.onLoad.call(context);
  return { context, screen: page };
}

it.each([true, false])(
  'persists %s before POST and ignores a detached callback after a new operation',
  async (enabled) => {
    const { context, screen } = await enterToday(!enabled);
    const held: RequestOptions[] = [];
    permissionReply = (o) => {
      held.push(o);
    };
    const pending = screen.onPermissionChange.call(context, { detail: { value: enabled } });
    const original = { enabled, expectedRevision: 2 };
    expect(files.get(permissionKey)).toStrictEqual(original);
    await screen.onUnload.call(context);
    const next = (await enterToday(!enabled)).context;
    expect(next.data.view.pendingPermission).toStrictEqual(original);
    expect(held).toHaveLength(1);
    accountReply = (o) =>
      o.success({
        statusCode: 200,
        data: { ...accountResponse, revision: 3, writeEnabled: enabled },
      });
    await screen.onShow.call(next);
    expect(next.data.view).toMatchObject({
      pendingPermission: null,
      revision: 3,
      writeEnabled: enabled,
    });
    expect(files.has(permissionKey)).toBe(false);
    permissionReply = (o) => o.fail({ errMsg: 'timeout' });
    await screen.onPermissionChange.call(next, { detail: { value: !enabled } });
    held[0]?.success({ statusCode: 200, data: { writeEnabled: enabled, revision: 3 } });
    await pending;
    expect(files.get(permissionKey)).toStrictEqual({ enabled: !enabled, expectedRevision: 3 });
  },
);

it.each([true, false])(
  'recovers %s after timeout, switching accounts and session expiry without automatic POST',
  async (enabled) => {
    const { context, screen } = await enterToday(!enabled);
    permissionReply = (o) => o.fail({ errMsg: 'timeout' });
    await screen.onPermissionChange.call(context, { detail: { value: enabled } });
    await screen.onUnload.call(context);
    files = structuredClone(files);
    storage = new Map(); // DevTools can roll back wx storage on immediate process exit.
    const other = (await enterToday(!enabled, 2, 'other')).context;
    expect(other.data.view.pendingPermission).toBeNull();
    await screen.onUnload.call(other);
    const next = (await enterToday(!enabled)).context;
    const request = { enabled, expectedRevision: 2 };
    expect(next.data.view.pendingPermission).toStrictEqual(request);
    expect(next.data.view.permissionMessage).toContain('未确认');
    expect(writes()).toStrictEqual([request]);
    permissionReply = (o) =>
      o.success({
        statusCode: 403,
        data: { error: { code: 'FORBIDDEN', retryable: false }, requestId: 'denied' },
      });
    await screen.onPermissionRetry.call(next);
    expect(files.get(permissionKey)).toStrictEqual(request);
    expect(next.data.view.pendingPermission).toStrictEqual(request);
    permissionReply = (o) =>
      o.success({
        statusCode: 401,
        data: { error: { code: 'SESSION_EXPIRED', retryable: false }, requestId: 'expired' },
      });
    await screen.onPermissionRetry.call(next);
    expect(next.data.view.authExpired).toBe(true);
    await screen.onRetry.call(next);
    expect(next.data.view.pendingPermission).toStrictEqual(request);
    expect(writes()).toStrictEqual([request, request, request]);
    permissionReply = (o) =>
      o.success({ statusCode: 200, data: { writeEnabled: enabled, revision: 3 } });
    await screen.onPermissionRetry.call(next);
    expect(writes()).toStrictEqual([request, request, request, request]);
    expect(files.has(permissionKey)).toBe(false);
    expect(next.data.view).toMatchObject({
      pendingPermission: null,
      revision: 3,
      writeEnabled: enabled,
    });
  },
);

it('does not send a permission change when storage cannot record it', async () => {
  const { context, screen } = await enterToday(true);
  vi.spyOn(files, 'set').mockImplementation(() => {
    throw new Error('full');
  });
  await screen.onPermissionChange.call(context, { detail: { value: false } });
  expect(requests.filter((o) => o.url.endsWith('/permission'))).toHaveLength(0);
  expect(context.data.view.permissionMessage).toContain('未发送');
});

it('blocks changes on unreadable storage and reconciles a stale record after recovery', async () => {
  files.set(permissionKey, { invalid: true });
  const { context, screen } = await enterToday(true);
  expect(context.data.view.permissionStorageError).toBe(true);
  await screen.onPermissionChange.call(context, { detail: { value: false } });
  expect(writes()).toStrictEqual([]);
  files.set(permissionKey, { enabled: true, expectedRevision: 1 });
  await screen.onShow.call(context);
  expect(files.has(permissionKey)).toBe(false);
  expect(context.data.view).toMatchObject({
    permissionStorageError: false,
    pendingPermission: null,
  });
});

it('protects another operation when storage changes before a retry or a late receipt', async () => {
  const { context, screen } = await enterToday(true);
  const other = { enabled: true, expectedRevision: 3 };
  permissionReply = (o) => {
    files.set(permissionKey, other);
    o.success({ statusCode: 200, data: { revision: 3, writeEnabled: false } });
  };
  await screen.onPermissionChange.call(context, { detail: { value: false } });
  expect(files.get(permissionKey)).toStrictEqual(other);
  await screen.onPermissionChange.call(context, { detail: { value: true } });
  expect(context.data.view.pendingPermission).toStrictEqual(other);
  const newest = { enabled: false, expectedRevision: 4 };
  files.set(permissionKey, newest);
  await screen.onPermissionRetry.call(context);
  expect(context.data.view.pendingPermission).toStrictEqual(newest);
  expect(writes()).toHaveLength(1);
});

it('leaves the record recoverable when removing it fails or reading throws', async () => {
  const { context, screen } = await enterToday(true);
  vi.spyOn(files, 'delete').mockImplementationOnce(() => {
    throw new Error('locked');
  });
  await screen.onPermissionChange.call(context, { detail: { value: false } });
  expect(files.get(permissionKey)).toStrictEqual({ enabled: false, expectedRevision: 2 });
  await screen.onUnload.call(context);
  const restored = (await enterToday(false, 3)).context;
  expect(restored.data.view.pendingPermission).toBeNull();
  expect(files.has(permissionKey)).toBe(false);
  const read = vi.spyOn(files, 'keys').mockImplementation(() => {
    throw new Error('read failed');
  });
  await screen.onPermissionChange.call(restored, { detail: { value: true } });
  expect(writes()).toHaveLength(1);
  expect(restored.data.view.permissionStorageError).toBe(true);
  read.mockRestore();
});
function writes() {
  return requests.filter((o) => o.url.endsWith('/permission')).map(bodyOf);
}

it('does not POST when the file read-back fails after writing', async () => {
  const { context, screen } = await enterToday(true);
  vi.spyOn(files, 'get').mockImplementationOnce(() => {
    throw new Error('unreadable');
  });
  await screen.onPermissionChange.call(context, { detail: { value: false } });
  expect(writes()).toHaveLength(0);
  expect(context.data.view.permissionMessage).toContain('未发送');
});
