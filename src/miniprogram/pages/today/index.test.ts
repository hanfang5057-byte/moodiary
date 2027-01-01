import { clearReaderSession } from '../../api-state.js';
import { afterAll, beforeEach, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';
import type { Entry } from '../../../shared/contracts/journal.js';
import type { Media } from '../../../shared/contracts/media.js';
import type { TodayState } from '../../reader/model.js';
import type { EntryMediaView } from '../../reader/media.js';
import { createApiClient } from '../../api-client.js';
import { openSession } from '../../auth.js';
import { readerTextStyle } from '../../reader/preferences.js';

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
  entryViews: EntryMediaView[];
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
  onMediaOpen(
    this: TodayContext,
    event: { currentTarget: { dataset: { entryId?: string; mediaId?: string } } },
  ): Promise<void>;
  onAudioToggle(
    this: TodayContext,
    event: { currentTarget: { dataset: { mediaId?: string } } },
  ): Promise<void>;
  onAudioSeek(
    this: TodayContext,
    event: {
      currentTarget: { dataset: { mediaId?: string } };
      detail: { value: number };
    },
  ): void;
  onAudioSpeed(
    this: TodayContext,
    event: { currentTarget: { dataset: { mediaId?: string } } },
  ): void;
}

interface RequestOptions {
  url: string;
  header: Record<string, string>;
  data?: string;
  success(result: { statusCode: number; data: unknown }): void;
  fail(error: { errMsg: string }): void;
}

interface Measurement {
  readonly view: {
    readonly top: number;
    readonly bottom: number;
    readonly scrollTop: number;
  };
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
};
const accountResponse = {
  today: '2026-12-28',
  zone: 'Asia/Shanghai',
  displayName: null,
  dayCount: 2,
  latestDay: '2026-12-28',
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
let changesThrows = false;
let measurement: Measurement = {
  view: { top: 100, bottom: 819, scrollTop: 0 },
  entries: [],
};
let queryThrows = false;
let deferNextQuery = false;
let deferredQueryCallback: ((result: unknown) => void) | null = null;
let deferNextTick = false;
let deferredNextTickCallback: (() => void) | null = null;
let deferNextSetData = false;
let deferredSetDataCallback: (() => void) | null = null;
let intervalCallback: (() => void) | null = null;
let intervalCleared = 0;
let observerCallback: ((result: { readonly id: string }) => void) | null = null;

function bodyOf(options: RequestOptions): RequestBody {
  const raw: unknown = options.data === undefined ? {} : JSON.parse(options.data);
  return requestBodySchema.parse(raw);
}

const fakeWx = {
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
    const selectors = ['.reader', '.page-top'];
    const query = {
      select(selector: string) {
        expect(selector).toBe(selectors.shift());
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
  createIntersectionObserver() {
    const observer = {
      relativeToViewport() {
        return observer;
      },
      observe(_selector: string, callback: (result: { readonly id: string }) => void) {
        observerCallback = callback;
      },
      disconnect() {
        observerCallback = null;
      },
    };
    return observer;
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
      if (deferNextSetData) {
        deferNextSetData = false;
        deferredSetDataCallback = callback ?? null;
        return;
      }
      callback?.();
    },
  };
}

function applyViewPatches(context: TodayContext): void {
  context.setData = (patch, callback) => {
    const rest: Record<string, unknown> = {};
    const nextViews = [...context.data.entryViews];
    let changed = false;
    for (const [key, value] of Object.entries(patch)) {
      const match = /^entryViews\[(\d+)\]\.(images|others)\[(\d+)\]$/.exec(key);
      if (match === null) {
        rest[key] = value;
        continue;
      }
      const viewIndex = Number(match[1]);
      const bucket = match[2];
      const itemIndex = Number(match[3]);
      const view = nextViews[viewIndex];
      if (view === undefined) continue;
      if (bucket === 'images') {
        const item = view.images[itemIndex];
        if (item === undefined) continue;
        const updated = Object.assign({}, item, value);
        nextViews[viewIndex] = {
          ...view,
          images: view.images.map((candidate, index) =>
            index === itemIndex ? updated : candidate,
          ),
          allMedia: view.allMedia.map((candidate) =>
            candidate.id === item.id ? Object.assign({}, candidate, value) : candidate,
          ),
        };
      } else {
        const item = view.others[itemIndex];
        if (item === undefined) continue;
        const updated = Object.assign({}, item, value);
        nextViews[viewIndex] = {
          ...view,
          others: view.others.map((candidate, index) =>
            index === itemIndex ? updated : candidate,
          ),
          allMedia: view.allMedia.map((candidate) =>
            candidate.id === item.id ? Object.assign({}, candidate, value) : candidate,
          ),
        };
      }
      changed = true;
    }
    Object.assign(context.data, rest);
    if (changed) context.data.entryViews = nextViews;
    callback?.();
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

beforeEach(async () => {
  vi.restoreAllMocks();
  clearReaderSession();
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:00:00Z'));
  if (page !== undefined && activeContext !== null) {
    await page.onUnload.call(activeContext);
  }
  activeContext = null;
  requests = [];
  storage = new Map();
  sessionReply = (options) => options.success({ statusCode: 200, data: sessionResponse });
  accountReply = (options) => options.success({ statusCode: 200, data: accountResponse });
  dayReply = (options) =>
    options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 0, firstAddedId: null, version: 'v_8' },
    });
  changesThrows = false;
  measurement = { view: { top: 100, bottom: 819, scrollTop: 0 }, entries: [] };
  queryThrows = false;
  deferNextQuery = false;
  deferredQueryCallback = null;
  deferNextTick = false;
  deferredNextTickCallback = null;
  deferNextSetData = false;
  deferredSetDataCallback = null;
  intervalCallback = null;
  intervalCleared = 0;
  observerCallback = null;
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
  await page.onReaderScroll.call(context, { detail: { scrollTop: 10 } });
  await page.onReaderScroll.call(context, { detail: { scrollTop: 108 } });
  await page.onHide.call(context);
  await page.onShow.call(context);
  await page.onUnload.call(context);
  activeContext = null;
});

it('reads today, restores targets, polls new records', async () => {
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
    dayHeading: '12 月 28 日',
    scrollHeight: 719,
    readerHeight: 666,
  });
  expect(context.data.view).toMatchObject({
    phase: 'ready',
    version: 'v_7',
  });
  expect(context.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  expect(requests.map((request) => new URL(request.url).pathname)).toStrictEqual([
    '/api/v1/session',
    '/api/v1/days/read',
  ]);
  expect([...storage.keys()].some((key) => key.includes('session'))).toBe(false);
  expect(intervalCallback).not.toBeNull();

  const beforeReturn = requests.length;
  await page.onShow.call(context);
  expect(requests.length - beforeReturn).toBe(1);
  expect(requests.at(-1)?.url).toContain('/api/v1/days/changes');
  await page.onReaderScroll.call(context, { detail: { scrollTop: 40 } });
  expect(context.data.navTitle).toBe('今天');
  await page.onReaderScroll.call(context, { detail: { scrollTop: 108 } });
  expect(context.data.navTitle).toBe('12 月 28 日');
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
    view: { top: 100, bottom: 819, scrollTop: 0 },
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
  expect(context.data.scrollIntoView).toBe('entry-e4');
  expect(context.data.scrollTop).toBe(100);
  await page.onReaderScroll.call(context, { detail: { scrollTop: 108 } });
  expect(context.data.navTitle).toBe('12 月 28 日');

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
    view: { top: 100, bottom: 819, scrollTop: 0 },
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
  expect(context.data.scrollIntoView).toBe('entry-e5');
  expect(context.data).toMatchObject({ targetOffset: -50 });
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
  expect(context.data.view.entries.length).toBeGreaterThan(0);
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
    '/api/v1/days/changes',
  ]);
  expect(context.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  changesThrows = false;
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 2, firstAddedId: 'e4', version: 'v_8' },
    });

  measurement = {
    view: { top: 100, bottom: 819, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 220 }],
  };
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

  changesReply = (options) =>
    options.success({
      statusCode: 401,
      data: {
        error: { code: 'SESSION_EXPIRED', retryable: false },
        requestId: 'req_2',
      },
    });
  const sessionRequests = requests.filter((request) =>
    request.url.endsWith('/api/v1/session'),
  ).length;
  await page.onShow.call(context);
  expect(context.data.view).toMatchObject({
    phase: 'ready',
    authExpired: false,
  });
  expect(context.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  expect([...storage.keys()].some((key) => key.includes('session'))).toBe(false);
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

  measurement = { view: { top: 100, bottom: 819, scrollTop: 0 }, entries: [] };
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
    view: { top: 100, bottom: 819, scrollTop: 0 },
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
    view: { top: 100, bottom: 819, scrollTop: 80 },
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

  measurement = {
    view: { top: 100, bottom: 300, scrollTop: 0 },
    entries: [{ id: 'e4', top: 320, bottom: 420 }],
  };
  await page.onHide.call(context);
  expect(storage.get(`little-days.reader-position.${accountKey}.2026-12-28`)).toBeUndefined();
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
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-29T00:00:00Z'));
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
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-29T00:00:00Z'));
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
    view: { top: 100, bottom: 819, scrollTop: 0 },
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
    view: { top: 100, bottom: 819, scrollTop: 0 },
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
  await page.onUnload.call(old);
  expect(intervalCallback).toBe(timer);
  await page.onShow.call(newer);
  expect(requests.at(-1)?.url).toContain('/api/v1/days/changes');
  await page.onUnload.call(newer);
  activeContext = null;
});

it('handles media previews, audio controls and nearby-entry loading', async () => {
  await import('./index.js');
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const image: Media = {
    id: 'media-image',
    kind: 'image',
    name: 'photo.jpg',
    mime: 'image/jpeg',
    bytes: 100,
    hasThumb: false,
    width: 100,
    height: 200,
  };
  const video: Media = {
    id: 'media-video',
    kind: 'video',
    name: 'clip.mp4',
    mime: 'video/mp4',
    bytes: 200,
    hasThumb: false,
    width: 320,
    height: 180,
    durationMs: 3000,
  };
  const audio: Media = {
    id: 'media-audio',
    kind: 'audio',
    name: 'note.m4a',
    mime: 'audio/mp4',
    bytes: 300,
    hasThumb: false,
    durationMs: 2000,
  };
  const file: Media = {
    id: 'media-file',
    kind: 'file',
    name: 'report.pdf',
    mime: 'application/pdf',
    bytes: 400,
    hasThumb: false,
  };
  dayReply = (options) => {
    options.success({
      statusCode: 200,
      data: dayResponse([{ ...entry('m1'), media: [image, video, audio, file] }], {
        before: null,
        after: null,
      }),
    });
  };
  const createObserver = vi.fn<typeof fakeWx.createIntersectionObserver>(() =>
    fakeWx.createIntersectionObserver(),
  );
  const context = { ...makeContext(), createIntersectionObserver: createObserver };
  activeContext = context;
  const loading = page.onLoad.call(context);
  await page.onShow.call(context);
  await loading;
  expect(context.data.view.phase).toBe('ready');
  expect(createObserver).toHaveBeenCalledWith({ observeAll: true });
  expect(createObserver.mock.contexts[0]).toBe(context);
  if (observerCallback === null) {
    throw new Error('media observer was not registered');
  }
  observerCallback({ id: 'entry-m1' });
  observerCallback({ id: 'entry-unknown' });
  await flush();
  await page.onMediaOpen.call(context, { currentTarget: { dataset: {} } });
  await page.onMediaOpen.call(context, {
    currentTarget: { dataset: { entryId: 'm1', mediaId: 'missing' } },
  });
  await page.onMediaOpen.call(context, {
    currentTarget: { dataset: { entryId: 'm1', mediaId: 'media-file' } },
  });
  await page.onMediaOpen.call(context, {
    currentTarget: { dataset: { entryId: 'm1', mediaId: 'media-image' } },
  });
  await page.onAudioToggle.call(context, { currentTarget: { dataset: {} } });
  await page.onAudioToggle.call(context, {
    currentTarget: { dataset: { mediaId: 'missing' } },
  });
  await page.onAudioToggle.call(context, {
    currentTarget: { dataset: { mediaId: 'media-audio' } },
  });
  page.onAudioSeek.call(context, {
    currentTarget: { dataset: {} },
    detail: { value: 1 },
  });
  page.onAudioSeek.call(context, {
    currentTarget: { dataset: { mediaId: 'media-audio' } },
    detail: { value: 1 },
  });
  page.onAudioSpeed.call(context, {
    currentTarget: { dataset: {} },
  });
  page.onAudioSpeed.call(context, {
    currentTarget: { dataset: { mediaId: 'media-audio' } },
  });
  await page.onHide.call(context);
  await page.onUnload.call(context);
  await page.onMediaOpen.call(context, {
    currentTarget: { dataset: { entryId: 'm1', mediaId: 'media-image' } },
  });
  activeContext = null;
});

it('ignores a stale render callback and media state after page replacement', async () => {
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const first = makeContext();
  activeContext = first;
  const loading = page.onLoad.call(first);
  await page.onShow.call(first);
  await loading;
  const poll = intervalCallback;
  if (poll === null) throw new Error('polling was not scheduled');
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 1, firstAddedId: 'e4', version: 'v_8' },
    });
  deferNextSetData = true;
  poll();
  await flush();
  const staleCallback = deferredSetDataCallback;
  if (staleCallback === null) throw new Error('render callback was not deferred');

  const second = makeContext();
  activeContext = second;
  const loadingSecond = page.onLoad.call(second);
  await page.onShow.call(second);
  await loadingSecond;
  staleCallback();
  await page.onUnload.call(second);
  activeContext = null;

  const audio: Media = {
    id: 'media-audio',
    kind: 'audio',
    name: 'note.m4a',
    mime: 'audio/mp4',
    bytes: 300,
    hasThumb: false,
    durationMs: 2000,
  };
  const callbacks: Record<string, (() => void) | undefined> = {};
  const audioContext = {
    autoplay: false,
    src: '',
    playbackRate: 1,
    currentTime: 0,
    duration: 2,
    paused: true,
    play() {
      callbacks['play']?.();
    },
    pause() {
      callbacks['pause']?.();
    },
    stop() {},
    seek() {},
    destroy() {},
    onTimeUpdate(listener: () => void) {
      callbacks['time'] = listener;
    },
    onCanplay(listener: () => void) {
      callbacks['canplay'] = listener;
    },
    onEnded(listener: () => void) {
      callbacks['ended'] = listener;
    },
    onError(listener: () => void) {
      callbacks['error'] = listener;
    },
    onPlay(listener: () => void) {
      callbacks['play'] = listener;
    },
    onPause(listener: () => void) {
      callbacks['pause'] = listener;
    },
  };
  vi.stubGlobal('wx', {
    ...fakeWx,
    downloadFile(options: { success(result: { statusCode: number; tempFilePath: string }): void }) {
      const task = {
        onHeadersReceived(listener: (result: { header: Record<string, string> }) => void) {
          listener({ header: { 'Content-Type': 'audio/mp4', 'Content-Length': '300' } });
          options.success({ statusCode: 200, tempFilePath: '/tmp/media-audio' });
          return task;
        },
      };
      return task;
    },
    getFileSystemManager() {
      return {
        unlinkSync() {},
        statSync() {
          return { size: 300 };
        },
      };
    },
    createInnerAudioContext() {
      return audioContext;
    },
  });
  try {
    dayReply = (options) => {
      options.success({
        statusCode: 200,
        data: dayResponse([{ ...entry('audio-entry'), media: [audio] }], {
          before: null,
          after: null,
        }),
      });
    };
    const third = makeContext();
    activeContext = third;
    const loadingThird = page.onLoad.call(third);
    await page.onShow.call(third);
    await loadingThird;
    await page.onAudioToggle.call(third, {
      currentTarget: { dataset: { mediaId: 'media-audio' } },
    });
    await flush();
    await page.onUnload.call(third);
    expect(intervalCallback).toBeNull();
    activeContext = null;
  } finally {
    vi.stubGlobal('wx', fakeWx);
  }
});

it('polls only changes and skips unchanged renders until Beijing midnight', async () => {
  if (!page) throw new Error('missing page');
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T15:59:59Z'));
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  const render = vi.spyOn(c, 'setData');
  requests = [];
  intervalCallback?.();
  await flush();
  expect(requests.map((r) => new URL(r.url).pathname)).toEqual(['/api/v1/days/changes']);
  expect(render).not.toHaveBeenCalled();
  now.mockReturnValue(Date.parse('2026-12-28T16:00:00Z'));
  intervalCallback?.();
  await flush();
  expect(requests[1]?.url).toContain('/api/v1/account');
  await page.onHide.call(c);
  clearReaderSession();
  requests = [];
  await page.onShow.call(c);
  expect(requests[0]?.url).toContain('/api/v1/session');
});

it('restarts a login interrupted by backgrounding before initialization', async () => {
  if (!page) throw new Error('missing page');
  const c = makeContext();
  activeContext = c;
  const held: RequestOptions[] = [];
  sessionReply = (o) => {
    held.push(o);
  };
  const loading = page.onLoad.call(c);
  await flush();
  clearReaderSession();
  sessionReply = (o) => o.success({ statusCode: 200, data: sessionResponse });
  await page.onShow.call(c);
  held[0]?.success({ statusCode: 200, data: sessionResponse });
  await loading;
  expect(c.data.view.phase).toBe('ready');
});

it('surfaces a change polling failure without dropping loaded entries', async () => {
  if (!page) throw new Error('missing page');
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  const poll = intervalCallback;
  if (poll === null) throw new Error('polling was not scheduled');
  requests = [];
  changesReply = (options) =>
    options.success({
      statusCode: 503,
      data: { error: { code: 'UNAVAILABLE', retryable: true }, requestId: 'req_1' },
    });
  poll();
  await flush();
  expect(requests.map((r) => new URL(r.url).pathname)).toStrictEqual(['/api/v1/days/changes']);
  expect(c.data.view.changeError).toContain('网络');
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 0, firstAddedId: null, version: 'v_8' },
    });
  poll();
  await flush();
  expect(c.data.view.changeError).toBe('');
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
});

it('reuses another page renewal and ignores a late 401 from the old token', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = { ...sessionResponse, token: 'renewed-token' };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  const poll = intervalCallback;
  if (poll === null) throw new Error('polling was not scheduled');
  c.data.scrollTop = 123;
  const heldT1: { value: RequestOptions | null } = { value: null };
  changesReply = (options) => {
    heldT1.value = options;
  };
  poll();
  await flush();
  if (heldT1.value === null) throw new Error('old token request was not sent');
  expect(heldT1.value.header.Authorization).toBe('Bearer reader-token');

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
  sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
  const other = createApiClient({ baseUrl: 'https://api.example.test' });
  expect(await openSession(other, true)).toStrictEqual({ ok: true, value: t2 });
  const sessions = requests.filter((request) => request.url.endsWith('/api/v1/session')).length;
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 0, firstAddedId: null, version: 'v_8' },
    });
  const beforeReturn = requests.length;
  await page.onShow.call(c);
  expect(requests.filter((request) => request.url.endsWith('/api/v1/session'))).toHaveLength(
    sessions,
  );
  const renewed = requests
    .slice(beforeReturn)
    .filter((request) => request.url.endsWith('/api/v1/days/changes'));
  expect(renewed).toHaveLength(1);
  expect(renewed[0]?.header.Authorization).toBe('Bearer renewed-token');
  expect(c.data.scrollTop).toBe(123);
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);

  heldT1.value.success({
    statusCode: 401,
    data: { error: { code: 'SESSION_EXPIRED', retryable: false }, requestId: 'old-token' },
  });
  await flush();
  expect(c.data.view).toMatchObject({ phase: 'ready', authExpired: false });
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  expect(requests.filter((request) => request.url.endsWith('/api/v1/session'))).toHaveLength(
    sessions,
  );
  await page.onUnload.call(c);
  activeContext = null;
});

it('clears old content when the shared session switches account', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = {
    ...sessionResponse,
    token: 'other-token',
    accountKey: '22222222-2222-4222-8222-222222222222',
  };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
  sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
  const other = createApiClient({ baseUrl: 'https://api.example.test' });
  expect(await openSession(other, true)).toStrictEqual({ ok: true, value: t2 });
  const pendingDay: { value: RequestOptions | null } = { value: null };
  dayReply = (options) => {
    pendingDay.value = options;
  };
  requests = [];
  const showing = page.onShow.call(c);
  await flush();
  expect(c.data.view).toMatchObject({ phase: 'loading', entries: [] });
  if (pendingDay.value === null) throw new Error('new account request was not sent');
  expect(pendingDay.value.header.Authorization).toBe('Bearer other-token');
  pendingDay.value.success({ statusCode: 200, data: dayResponse([entry('b1')]) });
  await showing;
  expect(c.data.view.phase).toBe('ready');
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['b1']);
  await page.onUnload.call(c);
  activeContext = null;
});

it('blocks when session renewal fails and recovers on retry', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = { ...sessionResponse, token: 'retry-token' };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
  sessionReply = (options) => options.fail({ errMsg: 'offline' });
  await page.onShow.call(c);
  expect(c.data.view).toMatchObject({ phase: 'blocked', authExpired: true, entries: [] });
  expect(c.data.view.message).toContain('网络');
  sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
  await page.onRetry.call(c);
  expect(c.data.view.phase).toBe('ready');
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  await page.onUnload.call(c);
  activeContext = null;
});

it('blocks when retry cannot renew the session and recovers on a later retry', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = { ...sessionResponse, token: 'retry-token' };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
  sessionReply = (options) => options.fail({ errMsg: 'offline' });
  await page.onRetry.call(c);
  expect(c.data.view).toMatchObject({ phase: 'blocked', authExpired: true, entries: [] });
  expect(c.data.view.message).toContain('网络');
  sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
  await page.onRetry.call(c);
  expect(c.data.view.phase).toBe('ready');
  await page.onUnload.call(c);
  activeContext = null;
});

it('recovers with a fresh login after polling expires the session', async () => {
  if (!page) throw new Error('missing page');
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  const poll = intervalCallback;
  if (poll === null) throw new Error('polling was not scheduled');
  const sessions = requests.filter((request) => request.url.endsWith('/api/v1/session')).length;
  changesReply = (options) =>
    options.success({
      statusCode: 401,
      data: { error: { code: 'SESSION_EXPIRED', retryable: false }, requestId: 'expired' },
    });
  sessionReply = (options) => options.fail({ errMsg: 'offline' });
  poll();
  await flush();
  await flush();
  expect(c.data.view).toMatchObject({ phase: 'blocked', authExpired: true, entries: [] });
  expect(c.data.view.message).toContain('网络');
  sessionReply = (options) =>
    options.success({ statusCode: 200, data: { ...sessionResponse, token: 'fresh-token' } });
  await page.onRetry.call(c);
  expect(c.data.view.phase).toBe('ready');
  expect(requests.filter((request) => request.url.endsWith('/api/v1/session'))).toHaveLength(
    sessions + 2,
  );
  await page.onUnload.call(c);
  activeContext = null;
});

it('discards a session renewal that finishes after unload', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = { ...sessionResponse, token: 'late-token' };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
  const held: { value: RequestOptions | null } = { value: null };
  sessionReply = (options) => {
    held.value = options;
  };
  requests = [];
  const showing = page.onShow.call(c);
  await flush();
  if (held.value === null) throw new Error('renewal request was not sent');
  await page.onUnload.call(c);
  activeContext = null;
  held.value.success({ statusCode: 200, data: t2 });
  await showing;
  expect(requests.filter((request) => request.url.endsWith('/api/v1/session'))).toHaveLength(1);
});

it('discards an account restart that finishes after unload', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = {
    ...sessionResponse,
    token: 'other-token',
    accountKey: '22222222-2222-4222-8222-222222222222',
  };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
  sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
  const other = createApiClient({ baseUrl: 'https://api.example.test' });
  await openSession(other, true);
  const pendingDay: { value: RequestOptions | null } = { value: null };
  dayReply = (options) => {
    pendingDay.value = options;
  };
  requests = [];
  const showing = page.onShow.call(c);
  await flush();
  if (pendingDay.value === null) throw new Error('new account request was not sent');
  await page.onUnload.call(c);
  activeContext = null;
  pendingDay.value.success({ statusCode: 200, data: dayResponse([entry('late')]) });
  await showing;
  expect(requests.filter((request) => request.url.endsWith('/api/v1/session'))).toHaveLength(0);
});

it('restarts a loading day when the session is renewed on another page', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:01:10.000Z' };
  const t2 = { ...sessionResponse, token: 'renewed-token' };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  const pendingDays: RequestOptions[] = [];
  dayReply = (options) => {
    pendingDays.push(options);
  };
  const retrying = page.onRetry.call(c);
  await flush();
  await flush();
  expect(pendingDays).toHaveLength(1);
  const oldDay = pendingDays[0];
  if (oldDay === undefined) throw new Error('loading day request was not sent');
  expect(oldDay.header.Authorization).toBe('Bearer reader-token');

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:02:00Z'));
  sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
  const other = createApiClient({ baseUrl: 'https://api.example.test' });
  await openSession(other, true);
  const showing = page.onShow.call(c);
  await flush();
  await flush();
  expect(pendingDays).toHaveLength(2);
  const newDay = pendingDays[1];
  if (newDay === undefined) throw new Error('renewed day request was not sent');
  expect(newDay.header.Authorization).toBe('Bearer renewed-token');
  newDay.success({
    statusCode: 200,
    data: dayResponse([entry('new')], { version: 'v_9', before: null, after: null }),
  });
  await showing;
  expect(c.data.view).toMatchObject({ phase: 'ready', version: 'v_9' });
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['new']);
  oldDay.success({
    statusCode: 200,
    data: dayResponse([entry('old')], { version: 'v_8', before: null, after: null }),
  });
  await retrying;
  await flush();
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['new']);
  await page.onUnload.call(c);
  activeContext = null;
});

it('restores media api and uses the renewed session after blocked recovery', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = { ...sessionResponse, token: 'restored-token' };
  const image: Media = {
    id: 'img-1',
    kind: 'image',
    name: 'a.jpg',
    mime: 'image/jpeg',
    bytes: 100,
    hasThumb: false,
    width: 100,
    height: 100,
  };
  const file: Media = {
    id: 'pdf-1',
    kind: 'file',
    name: 'a.pdf',
    mime: 'application/pdf',
    bytes: 2048,
    hasThumb: false,
  };
  const audio: Media = {
    id: 'audio-1',
    kind: 'audio',
    name: 'a.m4a',
    mime: 'audio/mp4',
    bytes: 300,
    hasThumb: false,
    durationMs: 1000,
  };
  const video: Media = {
    id: 'video-1',
    kind: 'video',
    name: 'a.mp4',
    mime: 'video/mp4',
    bytes: 200,
    hasThumb: false,
    width: 100,
    height: 100,
    durationMs: 1000,
  };
  const mediaEntries = [
    { ...entry('img-entry'), media: [image] },
    { ...entry('doc-entry'), media: [file] },
    { ...entry('aud-entry'), media: [audio] },
    { ...entry('vid-entry'), media: [video] },
  ];
  const files: Record<string, { mime: string; bytes: number; path: string }> = {
    [image.id]: { mime: image.mime, bytes: image.bytes, path: '/tmp/img' },
    [file.id]: { mime: file.mime, bytes: file.bytes, path: '/tmp/pdf' },
    [audio.id]: { mime: audio.mime, bytes: audio.bytes, path: '/tmp/audio' },
    [video.id]: { mime: video.mime, bytes: video.bytes, path: '/tmp/video' },
  };
  const sizes = new Map(Object.values(files).map((item) => [item.path, item.bytes]));
  const downloads: Array<{ url: string; header: Record<string, string> }> = [];
  const opened: Array<{ filePath: string; fileType?: string; showMenu?: boolean }> = [];
  const previews: unknown[] = [];
  let audioContext: { src: string } | null = null;
  vi.stubGlobal('wx', {
    ...fakeWx,
    downloadFile(options: {
      url: string;
      header: Record<string, string>;
      success(result: { statusCode: number; tempFilePath: string; errMsg: string }): void;
      fail(result: { errMsg: string }): void;
    }) {
      downloads.push({ url: options.url, header: options.header });
      const id = new URL(options.url).searchParams.get('id') ?? '';
      const info = files[id];
      const task = {
        onHeadersReceived(callback: (result: { header: Record<string, unknown> }) => void) {
          if (info === undefined) {
            options.fail({ errMsg: 'missing media' });
            return task;
          }
          callback({
            header: { 'Content-Type': info.mime, 'Content-Length': String(info.bytes) },
          });
          options.success({ statusCode: 200, tempFilePath: info.path, errMsg: 'ok' });
          return task;
        },
      };
      return task;
    },
    getFileSystemManager() {
      return {
        unlinkSync(_path: string) {},
        statSync(path: string) {
          return { size: sizes.get(path) ?? 0 };
        },
      };
    },
    openDocument(options: { filePath: string; fileType?: string; showMenu?: boolean }) {
      opened.push({
        filePath: options.filePath,
        ...(options.fileType === undefined ? {} : { fileType: options.fileType }),
        ...(options.showMenu === undefined ? {} : { showMenu: options.showMenu }),
      });
    },
    previewMedia(options: unknown) {
      previews.push(options);
    },
    createInnerAudioContext() {
      const context = {
        autoplay: false,
        src: '',
        playbackRate: 1,
        currentTime: 0,
        duration: 1,
        paused: true,
        play() {},
        pause() {},
        stop() {},
        destroy() {},
        seek() {},
        onTimeUpdate() {},
        onCanplay() {},
        onEnded() {},
        onError() {},
        onPlay() {},
        onPause() {},
      };
      audioContext = context;
      return context;
    },
  });
  try {
    sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
    dayReply = (options) => options.success({ statusCode: 200, data: dayResponse(mediaEntries) });
    const c = makeContext();
    activeContext = c;
    applyViewPatches(c);
    const loading = page.onLoad.call(c);
    await page.onShow.call(c);
    await loading;
    expect(c.data.view.phase).toBe('ready');
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
    sessionReply = (options) => options.fail({ errMsg: 'offline' });
    await page.onShow.call(c);
    expect(c.data.view).toMatchObject({ phase: 'blocked', authExpired: true });
    sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
    const other = createApiClient({ baseUrl: 'https://api.example.test' });
    expect(await openSession(other, true)).toStrictEqual({ ok: true, value: t2 });
    const sessions = requests.filter((request) => request.url.endsWith('/api/v1/session')).length;
    await page.onShow.call(c);
    expect(c.data.view.phase).toBe('ready');
    expect(requests.filter((request) => request.url.endsWith('/api/v1/session'))).toHaveLength(
      sessions,
    );
    if (observerCallback === null) throw new Error('media observer missing');
    observerCallback({ id: 'entry-img-entry' });
    await flush();
    expect(downloads[0]?.header.Authorization).toBe('Bearer restored-token');
    expect(c.data.entryViews[0]?.images[0]).toMatchObject({
      id: image.id,
      phase: 'ready',
      src: '/tmp/img',
    });
    await page.onMediaOpen.call(c, {
      currentTarget: { dataset: { entryId: 'doc-entry', mediaId: file.id } },
    });
    expect(downloads[1]?.header.Authorization).toBe('Bearer restored-token');
    expect(opened).toStrictEqual([{ filePath: '/tmp/pdf', fileType: 'pdf', showMenu: true }]);
    await page.onAudioToggle.call(c, { currentTarget: { dataset: { mediaId: audio.id } } });
    expect(downloads[2]?.header.Authorization).toBe('Bearer restored-token');
    expect(audioContext).toMatchObject({ src: '/tmp/audio' });
    await page.onMediaOpen.call(c, {
      currentTarget: { dataset: { entryId: 'vid-entry', mediaId: video.id } },
    });
    expect(downloads[3]?.header.Authorization).toBe('Bearer restored-token');
    expect(previews).toMatchObject([
      { sources: [{ url: '/tmp/video', type: 'video' }], current: 0 },
    ]);

    const render = vi.spyOn(c, 'setData');
    c.data.scrollTop = 245;
    for (const [entryId, mediaId] of [
      ['img-entry', image.id],
      ['vid-entry', video.id],
      ['doc-entry', file.id],
    ] as const) {
      await page.onMediaOpen.call(c, { currentTarget: { dataset: { entryId, mediaId } } });
      await page.onHide.call(c);
      clearReaderSession();
      requests = [];
      sessionReply = (options) =>
        options.success({ statusCode: 200, data: { ...t2, token: 'renewed-' + entryId } });
      changesReply = (options) =>
        options.success({
          statusCode: 200,
          data: { addedCount: 1, firstAddedId: 'e4', version: 'v_9' },
        });
      await page.onShow.call(c);
      expect(requests.map((r) => new URL(r.url).pathname)).toStrictEqual([
        '/api/v1/session',
        '/api/v1/days/changes',
      ]);
      expect(c.data.view).toMatchObject({ phase: 'ready', pendingCount: 1 });
      expect(
        render.mock.calls.some(
          ([patch]) => patch.entryViews !== undefined || patch.view?.phase === 'loading',
        ),
      ).toBe(false);
      expect(c.data.scrollTop).toBe(245);
    }
    expect(previews).toHaveLength(3);
    expect(opened).toHaveLength(2);
    expect(downloads).toHaveLength(4);
    await page.onRefreshNew.call(c);
    expect(requests.at(-1)?.url).toContain('/api/v1/days/read');
    expect(c.data.view.pendingCount).toBe(0);
  } finally {
    vi.stubGlobal('wx', fakeWx);
    activeContext = null;
  }
});

it('reloads media with the renewed session and ignores old-token 401', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = { ...sessionResponse, token: 'renewed-token' };
  const image: Media = {
    id: 'img-1',
    kind: 'image',
    name: 'a.jpg',
    mime: 'image/jpeg',
    bytes: 100,
    hasThumb: false,
    width: 100,
    height: 100,
  };
  const downloads: Array<{
    url: string;
    header: Record<string, string>;
    respond(status: number): void;
  }> = [];
  const sizes = new Map([['/tmp/img-1', 100]]);
  vi.stubGlobal('wx', {
    ...fakeWx,
    downloadFile(options: {
      url: string;
      header: Record<string, string>;
      success(result: { statusCode: number; tempFilePath: string; errMsg: string }): void;
      fail(result: { errMsg: string }): void;
    }) {
      const state: { headers?: (result: { header: Record<string, unknown> }) => void } = {};
      downloads.push({
        url: options.url,
        header: options.header,
        respond(status: number) {
          if (status === 200) {
            state.headers?.({
              header: { 'Content-Type': 'image/jpeg', 'Content-Length': '100' },
            });
            options.success({ statusCode: 200, tempFilePath: '/tmp/img-1', errMsg: 'ok' });
            return;
          }
          options.success({ statusCode: status, tempFilePath: '/tmp/error', errMsg: 'error' });
        },
      });
      const task = {
        onHeadersReceived(callback: (result: { header: Record<string, unknown> }) => void) {
          state.headers = callback;
          return task;
        },
      };
      return task;
    },
    getFileSystemManager() {
      return {
        unlinkSync(_path: string) {},
        statSync(path: string) {
          return { size: sizes.get(path) ?? 0 };
        },
      };
    },
  });
  try {
    sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
    dayReply = (options) =>
      options.success({
        statusCode: 200,
        data: dayResponse([{ ...entry('img-entry'), media: [image] }]),
      });
    const c = makeContext();
    activeContext = c;
    applyViewPatches(c);
    const loading = page.onLoad.call(c);
    await page.onShow.call(c);
    await loading;
    if (observerCallback === null) throw new Error('media observer missing');
    observerCallback({ id: 'entry-img-entry' });
    await flush();
    expect(downloads).toHaveLength(1);
    expect(downloads[0]?.header.Authorization).toBe('Bearer reader-token');
    const oldDownload = downloads[0];
    if (oldDownload === undefined) throw new Error('old media request missing');

    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
    sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
    const other = createApiClient({ baseUrl: 'https://api.example.test' });
    await openSession(other, true);
    await page.onShow.call(c);
    expect(c.data.entryViews[0]?.images[0]).toMatchObject({ id: image.id, phase: 'idle' });
    if (observerCallback === null) throw new Error('renewed media observer missing');
    observerCallback({ id: 'entry-img-entry' });
    await flush();
    expect(downloads).toHaveLength(2);
    expect(downloads[1]?.header.Authorization).toBe('Bearer renewed-token');
    const newDownload = downloads[1];
    if (newDownload === undefined) throw new Error('new media request missing');
    oldDownload.respond(401);
    await flush();
    expect(c.data.entryViews[0]?.images[0]).toMatchObject({
      id: image.id,
      phase: 'loading',
      error: '',
    });
    expect(c.data.view).toMatchObject({ phase: 'ready', authExpired: false });
    newDownload.respond(200);
    await flush();
    expect(c.data.entryViews[0]?.images[0]).toMatchObject({
      id: image.id,
      phase: 'ready',
      src: '/tmp/img-1',
    });
  } finally {
    vi.stubGlobal('wx', fakeWx);
    activeContext = null;
  }
});

it('restores the saved reading anchor across repeated same-account rebuilds', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = {
    ...sessionResponse,
    token: 't2-token',
    expiresAt: '2026-12-28T06:02:20.000Z',
  };
  const t3 = { ...sessionResponse, token: 't3-token' };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  storage.set(`little-days.reader-position.${accountKey}.2026-12-28`, {
    entryId: 'e2',
    offset: 24,
  });
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 200, bottom: 300 }],
  };
  const anchored: string[] = [];
  dayReply = (options, body) => {
    if (body.anchorId !== undefined) anchored.push(body.anchorId);
    options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
  };
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  expect(c.data.scrollIntoView).toBe('entry-e2');
  expect(c.data.scrollTop).toBe(176);
  expect(anchored).toStrictEqual(['e2']);

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
  sessionReply = (options) => options.fail({ errMsg: 'offline' });
  await page.onShow.call(c);
  expect(c.data.view).toMatchObject({ phase: 'blocked', authExpired: true });
  sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
  const other = createApiClient({ baseUrl: 'https://api.example.test' });
  await openSession(other, true);
  const sessions = requests.filter((request) => request.url.endsWith('/api/v1/session')).length;
  c.data.scrollIntoView = '';
  c.data.scrollTop = 0;
  await page.onShow.call(c);
  expect(c.data.view.phase).toBe('ready');
  expect(requests.filter((request) => request.url.endsWith('/api/v1/session'))).toHaveLength(
    sessions,
  );
  expect(c.data.scrollIntoView).toBe('entry-e2');
  expect(c.data.scrollTop).toBe(176);
  expect(anchored).toStrictEqual(['e2', 'e2']);

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:03:00Z'));
  sessionReply = (options) => options.fail({ errMsg: 'offline' });
  await page.onShow.call(c);
  expect(c.data.view).toMatchObject({ phase: 'blocked', authExpired: true });
  sessionReply = (options) => options.success({ statusCode: 200, data: t3 });
  const another = createApiClient({ baseUrl: 'https://api.example.test' });
  await openSession(another, true);
  const laterSessions = requests.filter((request) =>
    request.url.endsWith('/api/v1/session'),
  ).length;
  c.data.scrollIntoView = '';
  c.data.scrollTop = 0;
  await page.onShow.call(c);
  expect(c.data.view.phase).toBe('ready');
  expect(requests.filter((request) => request.url.endsWith('/api/v1/session'))).toHaveLength(
    laterSessions,
  );
  expect(c.data.scrollIntoView).toBe('entry-e2');
  expect(c.data.scrollTop).toBe(176);
  expect(anchored).toStrictEqual(['e2', 'e2', 'e2']);
  await page.onUnload.call(c);
  activeContext = null;
});

it('restores the saved reading anchor when retry rebuilds after blocked', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const t2 = { ...sessionResponse, token: 't2-token' };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  storage.set(`little-days.reader-position.${accountKey}.2026-12-28`, {
    entryId: 'e2',
    offset: 24,
  });
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 200, bottom: 300 }],
  };
  const anchored: string[] = [];
  dayReply = (options, body) => {
    if (body.anchorId !== undefined) anchored.push(body.anchorId);
    options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
  };
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  expect(c.data.scrollIntoView).toBe('entry-e2');
  expect(c.data.scrollTop).toBe(176);

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
  sessionReply = (options) => options.fail({ errMsg: 'offline' });
  await page.onShow.call(c);
  expect(c.data.view).toMatchObject({ phase: 'blocked', authExpired: true });
  sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
  const other = createApiClient({ baseUrl: 'https://api.example.test' });
  await openSession(other, true);
  const sessions = requests.filter((request) => request.url.endsWith('/api/v1/session')).length;
  c.data.scrollIntoView = '';
  c.data.scrollTop = 0;
  await page.onRetry.call(c);
  expect(c.data.view.phase).toBe('ready');
  expect(requests.filter((request) => request.url.endsWith('/api/v1/session'))).toHaveLength(
    sessions,
  );
  expect(anchored).toStrictEqual(['e2', 'e2']);
  expect(c.data.scrollIntoView).toBe('entry-e2');
  expect(c.data.scrollTop).toBe(176);
  await page.onUnload.call(c);
  activeContext = null;
});

it('ignores a rejected scroll measurement after the page unloads', async () => {
  if (!page) throw new Error('missing page');
  storage.set(`little-days.reader-position.${accountKey}.2026-12-28`, {
    entryId: 'e2',
    offset: 24,
  });
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 200, bottom: 300 }],
  };
  dayReply = (options) =>
    options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
  deferNextQuery = true;
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await flush();
  await flush();
  await flush();
  if (deferredQueryCallback === null) throw new Error('measurement was not deferred');
  await page.onUnload.call(c);
  activeContext = null;
  deferredQueryCallback(null);
  await loading;
  expect(c.data.view.phase).toBe('ready');
});

it('applies stored reading preferences at load and while reading', async () => {
  if (!page) throw new Error('missing page');
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'large',
    showLines: true,
  });
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 200 }],
  };
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  expect(c.data.textStyle).toContain('font-size: 20px;');
  expect(c.data.view.phase).toBe('ready');

  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'small',
    showLines: false,
  });
  await page.onShow.call(c);
  expect(c.data.textStyle).toBe('font-size: 15px; line-height: 25px;');
  expect(c.data.scrollIntoView).toBe('entry-e2');
});

it('applies stored preferences after background re-entry while keeping the saved anchor', async () => {
  if (!page) throw new Error('missing page');
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'standard',
    showLines: true,
  });
  storage.set(`little-days.reader-position.${accountKey}.2026-12-28`, {
    entryId: 'e2',
    offset: 120,
  });
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 200 }],
  };
  const anchored: string[] = [];
  dayReply = (options, body) => {
    if (body.anchorId !== undefined) anchored.push(body.anchorId);
    options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
  };
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  expect(c.data.scrollIntoView).toBe('entry-e2');

  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'large',
    showLines: false,
  });
  await page.onHide.call(c);
  clearReaderSession();
  await page.onShow.call(c);
  expect(c.data.textStyle).toBe(readerTextStyle({ font: 'large', showLines: false }));
  expect(c.data.view.phase).toBe('ready');
  expect(c.data.scrollIntoView).toBe('entry-e2');
  expect(anchored).toStrictEqual(['e2']);
});

it('does not capture the old account anchor when the shared session switches accounts', async () => {
  if (!page) throw new Error('missing page');
  const t1 = { ...sessionResponse, expiresAt: '2026-12-28T06:00:20.000Z' };
  const otherAccountKey = '22222222-2222-4222-8222-222222222222';
  const t2 = { ...sessionResponse, token: 'other-token', accountKey: otherAccountKey };
  sessionReply = (options) => options.success({ statusCode: 200, data: t1 });
  storage.set(`little-days.reader-preferences.${otherAccountKey}`, {
    font: 'large',
    showLines: false,
  });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  expect(c.data.view.phase).toBe('ready');

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T06:01:00Z'));
  sessionReply = (options) => options.success({ statusCode: 200, data: t2 });
  const other = createApiClient({ baseUrl: 'https://api.example.test' });
  expect(await openSession(other, true)).toStrictEqual({ ok: true, value: t2 });
  const pendingDay: { value: RequestOptions | null } = { value: null };
  dayReply = (options) => {
    pendingDay.value = options;
  };
  deferNextQuery = true;
  requests = [];
  const showing = page.onShow.call(c);
  await flush();
  expect(c.data.view).toMatchObject({ phase: 'loading', entries: [] });
  expect(deferredQueryCallback).toBeNull();
  if (pendingDay.value === null) throw new Error('new account day request was not sent');
  pendingDay.value.success({ statusCode: 200, data: dayResponse([entry('b1')]) });
  await showing;
  expect(c.data.textStyle).toBe(readerTextStyle({ font: 'large', showLines: false }));
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['b1']);
  expect(deferredQueryCallback).toBeNull();
  deferNextQuery = false;
});

it('ignores a stale foreground preference measurement after another account takes over', async () => {
  if (!page) throw new Error('missing page');
  sessionReply = (options) => options.success({ statusCode: 200, data: sessionResponse });
  const first = makeContext();
  activeContext = first;
  const firstLoad = page.onLoad.call(first);
  await page.onShow.call(first);
  await firstLoad;
  expect(first.data.view.phase).toBe('ready');
  const originalStyle = first.data.textStyle;

  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'xlarge',
    showLines: false,
  });
  deferNextQuery = true;
  clearReaderSession();
  const firstShow = page.onShow.call(first);
  await flush();
  const pendingMeasure = deferredQueryCallback;
  if (pendingMeasure === null) throw new Error('preference measurement was not deferred');

  const otherAccountKey = '22222222-2222-4222-8222-222222222222';
  const otherSession = {
    ...sessionResponse,
    token: 'other-token',
    accountKey: otherAccountKey,
  };
  storage.set(`little-days.reader-preferences.${otherAccountKey}`, {
    font: 'small',
    showLines: false,
  });
  sessionReply = (options) => options.success({ statusCode: 200, data: otherSession });
  clearReaderSession();
  dayReply = (options) => options.success({ statusCode: 200, data: dayResponse([entry('b1')]) });
  const second = makeContext();
  const secondLoad = page.onLoad.call(second);
  activeContext = second;
  await page.onShow.call(second);
  await secondLoad;
  expect(second.data.view.phase).toBe('ready');
  expect(second.data.textStyle).toBe(readerTextStyle({ font: 'small', showLines: false }));
  expect(second.data.view.entries.map((item) => item.entryId)).toStrictEqual(['b1']);

  pendingMeasure([measurement.view, measurement.entries]);
  await firstShow;
  expect(first.data.textStyle).toBe(originalStyle);
  expect(second.data.textStyle).toBe(readerTextStyle({ font: 'small', showLines: false }));
  expect(second.data.view.entries.map((item) => item.entryId)).toStrictEqual(['b1']);

  requests = [];
  await page.onShow.call(second);
  const changes = requests.find((request) => request.url.endsWith('/api/v1/days/changes'));
  expect(changes?.header.Authorization).toBe('Bearer other-token');
});

it('ignores a stored preference measurement that finishes after unload', async () => {
  if (!page) throw new Error('missing page');
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  const originalStyle = c.data.textStyle;

  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'xlarge',
    showLines: false,
  });
  deferNextQuery = true;
  clearReaderSession();
  const showing = page.onShow.call(c);
  await flush();
  const pendingMeasure = deferredQueryCallback;
  if (pendingMeasure === null) throw new Error('preference measurement was not deferred');
  await page.onUnload.call(c);
  activeContext = null;
  pendingMeasure([measurement.view, measurement.entries]);
  await showing;
  expect(c.data.textStyle).toBe(originalStyle);
  expect(intervalCallback).toBeNull();
});

it('keeps the latest preference update across overlapping onShow calls', async () => {
  if (!page) throw new Error('missing page');
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'large',
    showLines: false,
  });
  deferNextQuery = true;
  const firstShow = page.onShow.call(c);
  await flush();
  const pendingMeasure = deferredQueryCallback;
  if (pendingMeasure === null) throw new Error('preference measurement was not deferred');
  await page.onShow.call(c);
  const nextStyle = readerTextStyle({ font: 'large', showLines: false });
  expect(c.data.textStyle).toBe(nextStyle);
  pendingMeasure([measurement.view, measurement.entries]);
  await firstShow;
  expect(c.data.textStyle).toBe(nextStyle);
});

it('applies stored preferences without measuring a view that is not ready', async () => {
  if (!page) throw new Error('missing page');
  dayReply = (options) =>
    options.success({
      statusCode: 200,
      data: { items: [], total: 0, version: 'v_7', before: null, after: null },
    });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  expect(c.data.view.phase).toBe('empty');
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'large',
    showLines: false,
  });
  deferNextQuery = true;
  await page.onShow.call(c);
  expect(c.data.textStyle).toBe(readerTextStyle({ font: 'large', showLines: false }));
  expect(deferredQueryCallback).toBeNull();
  deferNextQuery = false;
});

it('stops a stored preference update when the page unloads before its scroll settles', async () => {
  if (!page) throw new Error('missing page');
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 200 }],
  };
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'large',
    showLines: false,
  });
  deferNextTick = true;
  const showing = page.onShow.call(c);
  await flush();
  const settled = deferredNextTickCallback;
  if (settled === null) throw new Error('nextTick was not deferred');
  await page.onUnload.call(c);
  activeContext = null;
  settled();
  await showing;
  expect(intervalCallback).toBeNull();
});

it('ignores a load result that arrives after the page unloads', async () => {
  if (!page) throw new Error('missing page');
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  const pending: { value: RequestOptions | null } = { value: null };
  dayReply = (options, body) => {
    if (body.cursor !== undefined) {
      pending.value = options;
      return;
    }
    options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
  };
  const loadingMore = page.onScrollToLower.call(c);
  await flush();
  if (pending.value === null) throw new Error('pagination request was not sent');
  await page.onUnload.call(c);
  activeContext = null;
  pending.value.success({
    statusCode: 200,
    data: dayResponse([entry('e4')], { version: 'v_8', before: 'b', after: null }),
  });
  await loadingMore;
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
});

it('skips loading older entries when the page changes during anchor capture', async () => {
  if (!page) throw new Error('missing page');
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 200 }],
  };
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  requests = [];
  deferNextQuery = true;
  const loadingOlder = page.onScrollToUpper.call(c);
  await flush();
  const anchor = deferredQueryCallback;
  if (anchor === null) throw new Error('anchor measurement was not deferred');
  await page.onUnload.call(c);
  activeContext = null;
  anchor([measurement.view, measurement.entries]);
  await loadingOlder;
  expect(requests.some((request) => request.url.endsWith('/api/v1/days/read'))).toBe(false);
});

it('shows empty-day polling failures without dropping the empty state and retries into entries', async () => {
  if (!page) throw new Error('missing page');
  dayReply = (options) =>
    options.success({
      statusCode: 200,
      data: { items: [], total: 0, version: 'v_7', before: null, after: null },
    });
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  const poll = intervalCallback;
  if (poll === null) throw new Error('polling was not scheduled');
  changesReply = (options) =>
    options.success({
      statusCode: 503,
      data: { error: { code: 'UNAVAILABLE', retryable: true }, requestId: 'req_empty' },
    });
  poll();
  await flush();
  expect(c.data.view).toMatchObject({
    phase: 'empty',
    entries: [],
    changeError: '请检查网络连接后重试。',
  });
  dayReply = (options) => options.success({ statusCode: 200, data: dayResponse([entry('e4')]) });
  await page.onRetry.call(c);
  expect(c.data.view).toMatchObject({ phase: 'ready', changeError: '' });
  expect(c.data.view.entries.map((item) => item.entryId)).toStrictEqual(['e4']);
});

it('keeps the new poll when a stale onShow finishes after another page takes over', async () => {
  if (!page) throw new Error('missing page');
  const first = makeContext();
  activeContext = first;
  const firstLoad = page.onLoad.call(first);
  await page.onShow.call(first);
  await firstLoad;
  const staleObserver = observerCallback;
  if (staleObserver === null) throw new Error('observer was not installed');

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-29T04:00:00Z'));
  accountReply = (options) =>
    options.success({
      statusCode: 200,
      data: { ...accountResponse, today: '2026-12-29' },
    });
  storage.set(`little-days.reader-position.${accountKey}.2026-12-29`, {
    entryId: 'e2',
    offset: 24,
  });
  const image: Media = {
    id: 'img-1',
    kind: 'image',
    name: 'a.jpg',
    mime: 'image/jpeg',
    bytes: 100,
    hasThumb: false,
    width: 100,
    height: 100,
  };
  dayReply = (options) =>
    options.success({
      statusCode: 200,
      data: dayResponse([{ ...entry('e2'), media: [image] }, entry('e3')]),
    });
  deferNextTick = true;
  const showing = page.onShow.call(first);
  for (let attempt = 0; attempt < 4; attempt += 1) await flush();
  const pendingTick = deferredNextTickCallback;
  if (pendingTick === null) throw new Error('nextTick was not deferred');

  const second = makeContext();
  activeContext = second;
  const secondLoad = page.onLoad.call(second);
  await page.onShow.call(second);
  await secondLoad;
  expect(second.data.view.phase).toBe('ready');
  const poll = intervalCallback;
  if (poll === null) throw new Error('polling was not scheduled');
  const cleared = intervalCleared;
  pendingTick();
  await showing;
  await flush();
  expect(intervalCallback).toBe(poll);
  expect(intervalCleared).toBe(cleared);

  requests = [];
  staleObserver({ id: 'entry-e2' });
  expect(requests).toHaveLength(0);
  changesReply = (options) =>
    options.success({
      statusCode: 200,
      data: { addedCount: 1, firstAddedId: 'e4', version: 'v_8' },
    });
  intervalCallback?.();
  await flush();
  expect(second.data.view.pendingCount).toBe(1);
  expect(first.data.view.pendingCount).toBe(0);
});

it('does not let an old poll clear the new poll lock', async () => {
  if (!page) throw new Error('missing page');
  const first = makeContext();
  activeContext = first;
  const firstLoad = page.onLoad.call(first);
  await page.onShow.call(first);
  await firstLoad;

  const held: RequestOptions[] = [];
  changesReply = (options) => {
    held.push(options);
  };
  const firstPoll = intervalCallback;
  if (firstPoll === null) throw new Error('polling was not scheduled');
  firstPoll();
  await flush();
  expect(held).toHaveLength(1);

  const second = makeContext();
  activeContext = second;
  const secondLoad = page.onLoad.call(second);
  await page.onShow.call(second);
  await secondLoad;
  const secondPoll = intervalCallback;
  if (secondPoll === null) throw new Error('new polling was not scheduled');
  secondPoll();
  await flush();
  expect(held).toHaveLength(2);
  secondPoll();
  await flush();
  expect(held).toHaveLength(2);

  const firstCheck = held[0];
  if (firstCheck === undefined) throw new Error('first poll request was not sent');
  firstCheck.success({
    statusCode: 200,
    data: { addedCount: 1, firstAddedId: 'a4', version: 'v_8' },
  });
  await flush();
  secondPoll();
  await flush();
  expect(held).toHaveLength(2);

  const secondCheck = held[1];
  if (secondCheck === undefined) throw new Error('second poll request was not sent');
  secondCheck.success({
    statusCode: 200,
    data: { addedCount: 1, firstAddedId: 'b4', version: 'v_8' },
  });
  await flush();
  expect(second.data.view.pendingCount).toBe(1);
  expect(first.data.view.pendingCount).toBe(0);
});

it('ignores a delayed scroll callback after another page takes over', async () => {
  if (!page) throw new Error('missing page');
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 200 }],
  };
  const first = makeContext();
  activeContext = first;
  const firstLoad = page.onLoad.call(first);
  await page.onShow.call(first);
  await firstLoad;
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'large',
    showLines: false,
  });
  deferNextTick = true;
  const showing = page.onShow.call(first);
  await flush();
  const pendingTick = deferredNextTickCallback;
  if (pendingTick === null) throw new Error('nextTick was not deferred');
  deferNextSetData = true;
  pendingTick();
  await flush();
  const staleCallback = deferredSetDataCallback;
  if (staleCallback === null) throw new Error('scroll callback was not deferred');

  const second = makeContext();
  activeContext = second;
  const secondLoad = page.onLoad.call(second);
  await page.onShow.call(second);
  await secondLoad;
  second.data.scrollIntoView = 'entry-B1';
  const setData = vi.spyOn(first, 'setData');
  staleCallback();
  await showing;
  await flush();
  expect(setData).not.toHaveBeenCalled();
  expect(second.data.scrollIntoView).toBe('entry-B1');
});

it('replaces an in-flight scroll correction with a newer target in the same window', async () => {
  if (!page) throw new Error('missing page');
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 200 }],
  };
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'large',
    showLines: false,
  });
  deferNextTick = true;
  const firstShowing = page.onShow.call(c);
  await flush();
  const pendingTick = deferredNextTickCallback;
  if (pendingTick === null) throw new Error('nextTick was not deferred');
  deferNextQuery = true;
  pendingTick();
  await flush();
  const staleMeasurement = deferredQueryCallback;
  if (staleMeasurement === null) throw new Error('scroll measurement was not deferred');

  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 100 },
    entries: [{ id: 'e3', top: 300, bottom: 380 }],
  };
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'small',
    showLines: false,
  });
  await page.onShow.call(c);
  staleMeasurement([{ top: 0, bottom: 800, scrollTop: 0 }, [{ id: 'e2', top: 120, bottom: 200 }]]);
  await firstShowing;
  await flush();
  expect(c.data.textStyle).toBe(readerTextStyle({ font: 'small', showLines: false }));
  expect(c.data.scrollIntoView).toBe('entry-e3');
  expect(c.data.scrollTop).toBe(100);
});

it('does not scroll after an older-entry request stops owning the page', async () => {
  if (!page) throw new Error('missing page');
  const registered = page;
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 200 }],
  };
  const first = makeContext();
  activeContext = first;
  const firstLoad = page.onLoad.call(first);
  await page.onShow.call(first);
  await firstLoad;
  dayReply = (options, body) => {
    if (body.cursor !== undefined) {
      options.success({
        statusCode: 200,
        data: dayResponse([entry('e2'), entry('e3'), entry('e4')], {
          version: 'v_7',
          before: null,
          after: 'a',
        }),
      });
      return;
    }
    options.success({ statusCode: 200, data: dayResponse([entry('e2'), entry('e3')]) });
  };
  const second = makeContext();
  const secondLoad: { pending: Promise<void> | null } = { pending: null };
  let swapped = false;
  const scrollWrites: string[] = [];
  const originalSetData = first.setData.bind(first);
  first.setData = (patch, callback) => {
    if (typeof patch.scrollIntoView === 'string') scrollWrites.push(patch.scrollIntoView);
    originalSetData(patch, callback);
    if (!swapped && 'view' in patch) {
      swapped = true;
      queueMicrotask(() => {
        activeContext = second;
        secondLoad.pending = registered.onLoad.call(second);
      });
    }
  };
  await page.onScrollToUpper.call(first);
  if (secondLoad.pending === null) throw new Error('second page was not started');
  await secondLoad.pending;
  expect(swapped).toBe(true);
  expect(scrollWrites).toStrictEqual([]);
  expect(second.data.scrollIntoView).not.toBe('entry-e2');
});

it('keeps the new controller after a preference read lets another page take over', async () => {
  if (!page) throw new Error('missing page');
  const registered = page;
  const first = makeContext();
  activeContext = first;
  const firstLoad = page.onLoad.call(first);
  await page.onShow.call(first);
  await firstLoad;
  const originalStyle = first.data.textStyle;
  const otherAccountKey = '22222222-2222-4222-8222-222222222222';
  const second = makeContext();
  const secondLoad: { pending: Promise<void> | null } = { pending: null };
  const originalGetStorageSync = fakeWx.getStorageSync.bind(fakeWx);
  let triggered = false;
  fakeWx.getStorageSync = (key: string) => {
    const value = originalGetStorageSync(key);
    if (!triggered && key === `little-days.reader-preferences.${accountKey}`) {
      triggered = true;
      queueMicrotask(() => {
        sessionReply = (options) =>
          options.success({
            statusCode: 200,
            data: { ...sessionResponse, token: 'other-token', accountKey: otherAccountKey },
          });
        clearReaderSession();
        activeContext = second;
        secondLoad.pending = registered.onLoad.call(second);
      });
    }
    return value;
  };
  try {
    clearReaderSession();
    await page.onShow.call(first);
    if (secondLoad.pending === null) throw new Error('second page was not started');
    await secondLoad.pending;
    await flush();
    expect(triggered).toBe(true);
    expect(second.data.view.phase).toBe('ready');
    requests = [];
    await page.onShow.call(second);
    const changes = requests.find((request) => request.url.endsWith('/api/v1/days/changes'));
    expect(changes?.header.Authorization).toBe('Bearer other-token');
    expect(first.data.textStyle).toBe(originalStyle);
  } finally {
    fakeWx.getStorageSync = originalGetStorageSync;
  }
});

it('ignores retry invoked on a page that no longer owns the reader', async () => {
  if (!page) throw new Error('missing page');
  const first = makeContext();
  activeContext = first;
  const firstLoad = page.onLoad.call(first);
  await page.onShow.call(first);
  await firstLoad;
  const second = makeContext();
  activeContext = second;
  const secondLoad = page.onLoad.call(second);
  await page.onShow.call(second);
  await secondLoad;
  const poll = intervalCallback;
  if (poll === null) throw new Error('polling was not scheduled');
  const cleared = intervalCleared;
  await page.onShow.call(first);
  await page.onHide.call(first);
  await page.onMediaOpen.call(first, { currentTarget: { dataset: {} } });
  await page.onAudioToggle.call(first, { currentTarget: { dataset: {} } });
  page.onAudioSeek.call(first, {
    currentTarget: { dataset: {} },
    detail: { value: 1 },
  });
  page.onAudioSpeed.call(first, { currentTarget: { dataset: {} } });
  requests = [];
  await page.onRetry.call(first);
  expect(requests).toHaveLength(0);
  expect(intervalCallback).toBe(poll);
  expect(intervalCleared).toBe(cleared);
  expect(second.data.view.phase).toBe('ready');
});

it('keeps correcting a newer target after an older measurement fails', async () => {
  if (!page) throw new Error('missing page');
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 200 }],
  };
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'large',
    showLines: false,
  });
  deferNextTick = true;
  const firstShowing = page.onShow.call(c);
  await flush();
  const pendingTick = deferredNextTickCallback;
  if (pendingTick === null) throw new Error('nextTick was not deferred');
  deferNextQuery = true;
  pendingTick();
  await flush();
  const staleMeasurement = deferredQueryCallback;
  if (staleMeasurement === null) throw new Error('scroll measurement was not deferred');

  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 100 },
    entries: [{ id: 'e3', top: 300, bottom: 380 }],
  };
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'small',
    showLines: false,
  });
  await page.onShow.call(c);
  staleMeasurement(null);
  await firstShowing;
  await flush();
  expect(c.data.textStyle).toBe(readerTextStyle({ font: 'small', showLines: false }));
  expect(c.data.scrollIntoView).toBe('entry-e3');
  expect(c.data.scrollTop).toBe(100);
});

it('cancels a pending preference measurement when session renewal fails', async () => {
  if (!page) throw new Error('missing page');
  measurement = {
    view: { top: 0, bottom: 800, scrollTop: 0 },
    entries: [{ id: 'e2', top: 120, bottom: 200 }],
  };
  const c = makeContext();
  activeContext = c;
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  storage.set(`little-days.reader-preferences.${accountKey}`, {
    font: 'large',
    showLines: false,
  });
  deferNextQuery = true;
  const updating = page.onShow.call(c);
  await flush();
  const pendingMeasurement = deferredQueryCallback;
  if (pendingMeasurement === null) throw new Error('preference measurement was not deferred');

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2031-01-01T00:00:00Z'));
  sessionReply = (options) => options.fail({ errMsg: 'offline' });
  await page.onShow.call(c);
  expect(c.data.view).toMatchObject({ phase: 'blocked', authExpired: true });
  const blockedStyle = c.data.textStyle;
  const setData = vi.spyOn(c, 'setData');
  pendingMeasurement([measurement.view, measurement.entries]);
  await updating;
  await flush();
  expect(c.data.textStyle).toBe(blockedStyle);
  expect(c.data.scrollIntoView).not.toBe('entry-e2');
  expect(setData).not.toHaveBeenCalled();
});

it('滚动期间丢弃旧矩形，按最新位置恢复今天的阅读偏移', async () => {
  if (!page) throw new Error('missing page');
  const c = makeContext();
  activeContext = c;
  storage.set(`little-days.reader-position.${accountKey}.2026-12-28`, {
    entryId: 'e2',
    offset: 24,
  });
  const loading = page.onLoad.call(c);
  await page.onShow.call(c);
  await loading;
  deferNextQuery = true;
  const first = page.onReaderScroll.call(c, { detail: { scrollTop: 300 } });
  await flush();
  const stale = deferredQueryCallback;
  if (!stale) throw new Error('missing initial measurement');
  await page.onReaderScroll.call(c, { detail: { scrollTop: 410 } });
  await page.onReaderScroll.call(c, { detail: { scrollTop: 500 } });
  measurement = {
    view: { top: 100, bottom: 819, scrollTop: 500 },
    entries: [{ id: 'e2', top: 150, bottom: 220 }],
  };
  stale([{ top: 100, bottom: 819 }, measurement.entries]);
  await first;
  expect(c.data.scrollTop).toBe(526);
  expect(500 + 50 - c.data.scrollTop).toBe(24);
});
