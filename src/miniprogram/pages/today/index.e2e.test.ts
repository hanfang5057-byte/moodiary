import { afterAll, expect, it, vi } from 'vite-plus/test';

vi.mock('../../config.js', () => ({
  SERVICE_API_BASE: 'https://api.example.test',
}));

interface RequestOptions {
  url: string;
  header: Record<string, string>;
  success(result: { statusCode: number; data: unknown }): void;
}

interface E2EPageData {
  view: {
    phase: string;
    message: string;
    entries: readonly { entryId: string; text: string }[];
  };
  scrollHeight: number;
}

interface E2EContext {
  data: E2EPageData;
  setData(patch: Partial<E2EPageData>): void;
}

interface E2EPage {
  onLoad(this: E2EContext): Promise<void>;
  onUnload(this: E2EContext): Promise<void>;
}

const accountResponse = {
  today: '2026-12-28',
  zone: 'Asia/Shanghai',
  displayName: null,
  dayCount: 1,
  latestDay: '2026-12-28',
};

const entry = {
  entryId: 'e2e-entry-1',
  day: '2026-12-28',
  time: '08:10',
  text: '在楼下吃了一碗面。',
  recordedAt: '2026-12-28T00:10:00.000Z',
  media: [],
};

let page: E2EPage | undefined;
let requests: RequestOptions[] = [];
let accountReply: (options: RequestOptions) => void = (options) => {
  options.success({ statusCode: 200, data: accountResponse });
};

vi.stubGlobal('Page', (options: E2EPage) => {
  page = options;
});
vi.stubGlobal('wx', {
  login(options: { success(reply: { code: string }): void }) {
    options.success({ code: 'login-test' });
  },
  getWindowInfo: () => ({
    windowHeight: 844,
    statusBarHeight: 47,
    windowWidth: 390,
    safeArea: { bottom: 810 },
  }),
  getMenuButtonBoundingClientRect: () => ({ left: 290, top: 51, height: 32 }),
  nextTick(callback: () => void) {
    callback();
  },
  request(options: RequestOptions) {
    requests.push(options);
    if (options.url.endsWith('/api/v1/session')) {
      options.success({
        statusCode: 200,
        data: {
          accountKey: 'test-account',
          token: 'user-token',
          expiresAt: '2026-12-28T02:00:00.000Z',
          zone: accountResponse.zone,
          today: accountResponse.today,
        },
      });
      return;
    }
    if (options.url.endsWith('/api/v1/account')) {
      accountReply(options);
      return;
    }
    if (options.url.endsWith('/api/v1/days/read')) {
      options.success({
        statusCode: 200,
        data: {
          items: [entry],
          total: 1,
          version: 'v_1',
          before: null,
          after: null,
        },
      });
      return;
    }
    throw new Error(`unexpected request ${options.url}`);
  },
});

afterAll(() => {
  vi.unstubAllGlobals();
});

async function flush(): Promise<void> {
  for (let index = 0; index < 30; index += 1) {
    await Promise.resolve();
  }
}

it('reads today directly after login and rechecks the account on date mismatch', async () => {
  await import('./index.js');
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const registered = page;
  const context: E2EContext = {
    data: {
      view: { phase: 'loading', message: '', entries: [] },
      scrollHeight: 0,
    },
    setData(patch) {
      Object.assign(context.data, patch);
    },
  };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T04:00:00Z'));
  await registered.onLoad.call(context);
  expect(context.data.view.phase).toBe('ready');
  expect(context.data.view.entries).toStrictEqual([entry]);
  expect(requests.map((request) => new URL(request.url).pathname)).toStrictEqual([
    '/api/v1/session',
    '/api/v1/days/read',
  ]);
  for (const request of requests) {
    expect(request.header.Cookie).toBeUndefined();
    expect(request.header.Authorization).toBe(
      request.url.endsWith('/session') ? undefined : 'Bearer user-token',
    );
  }
  await registered.onUnload.call(context);
  clock.mockReturnValue(Date.parse('2026-12-29T04:00:00Z'));

  accountReply = (options) => {
    options.success({
      statusCode: 503,
      data: {
        error: { code: 'UNAVAILABLE', retryable: true },
        requestId: 'req_e2e',
      },
    });
  };
  requests = [];
  const failed: E2EContext = {
    data: {
      view: { phase: 'loading', message: '', entries: [] },
      scrollHeight: 0,
    },
    setData(patch) {
      Object.assign(failed.data, patch);
    },
  };
  await registered.onLoad.call(failed);
  expect(failed.data.view.phase).toBe('error');
  expect(failed.data.view.message).toContain('网络');
  expect(requests.map((request) => new URL(request.url).pathname)).toStrictEqual([
    '/api/v1/session',
    '/api/v1/account',
  ]);
  await registered.onUnload.call(failed);

  const pendingAccount: { value: RequestOptions | null } = { value: null };
  accountReply = (options) => {
    pendingAccount.value = options;
  };
  requests = [];
  const stale: E2EContext = {
    data: {
      view: { phase: 'loading', message: '', entries: [] },
      scrollHeight: 0,
    },
    setData(patch) {
      Object.assign(stale.data, patch);
    },
  };
  const loading = registered.onLoad.call(stale);
  await flush();
  const request = pendingAccount.value;
  if (request === null) {
    throw new Error('E2E account request was not sent');
  }
  await registered.onUnload.call(stale);
  request.success({ statusCode: 200, data: accountResponse });
  await loading;
  clock.mockRestore();
  expect(stale.data.view.phase).toBe('loading');
  expect(requests.some((item) => item.url.endsWith('/api/v1/days/read'))).toBe(false);
});
