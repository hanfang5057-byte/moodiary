import { afterAll, expect, it, vi } from 'vite-plus/test';

const accountKey = 'd'.repeat(64);
const identity = {
  accountKey,
  observedHeaderNames: ['content-type', 'referer'],
};
const transaction = { committed: 2, rolledBack: 0, cleanedUp: 2 };

interface DiagPageData {
  apiBase: string;
  accountStatus: string;
  transactionStatus: string;
  deviceLabel: string;
  scrollHeight: number;
}

interface DiagContext {
  data: DiagPageData;
  setData(patch: Partial<DiagPageData>): void;
}

interface InputEvent {
  readonly type: string;
  readonly timeStamp: number;
  readonly target: {
    readonly id: string;
    readonly dataset: Readonly<Record<string, unknown>>;
    readonly offsetLeft: number;
    readonly offsetTop: number;
  };
  readonly currentTarget: {
    readonly id: string;
    readonly dataset: Readonly<Record<string, unknown>>;
    readonly offsetLeft: number;
    readonly offsetTop: number;
  };
  readonly detail: { readonly value: string; readonly cursor: number };
}

interface DiagPageOptions {
  data: DiagPageData;
  onLoad(this: DiagContext): void;
  onApiBaseInput(this: DiagContext, event: InputEvent): void;
  onProbeAccount(this: DiagContext): Promise<void>;
  onProbeTransaction(this: DiagContext): Promise<void>;
}

interface LoginOptions {
  success(result: { code?: string }): void;
  fail(result: { errMsg: string }): void;
}

interface RequestOptions {
  url: string;
  success(result: { statusCode: number; data: unknown }): void;
  fail(result: { errMsg: string }): void;
}

let page: DiagPageOptions | undefined;
let requestResponse: (options: RequestOptions) => void = () => {};
let loginResponse: (options: LoginOptions) => void = () => {};

vi.stubGlobal('Page', (options: DiagPageOptions) => {
  page = options;
});
vi.stubGlobal('wx', {
  getWindowInfo: () => ({
    windowHeight: 844,
    statusBarHeight: 47,
    windowWidth: 390,
    safeArea: { bottom: 810 },
  }),
  getMenuButtonBoundingClientRect: () => ({ left: 290, top: 51, height: 32 }),
  getAppBaseInfo: () => ({ version: '8.0.60', SDKVersion: '3.16.2' }),
  getDeviceInfo: () => ({
    platform: 'ios',
    system: 'iOS 19.0',
    model: 'iPhone 16 Pro',
  }),
  login: (options: LoginOptions) => loginResponse(options),
  request: (options: RequestOptions) => requestResponse(options),
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const inputEvent: InputEvent = {
  type: 'input',
  timeStamp: 0,
  target: { id: 'api-base', dataset: {}, offsetLeft: 0, offsetTop: 0 },
  currentTarget: { id: 'api-base', dataset: {}, offsetLeft: 0, offsetTop: 0 },
  detail: { value: 'https://example.test', cursor: 21 },
};

it('drives all P0 diagnostic states through wx APIs', async () => {
  await import('./index.js');
  if (page === undefined) {
    throw new Error('diagnostics page was not registered');
  }
  const registered = page;
  const context: DiagContext = {
    data: { ...registered.data },
    setData(patch) {
      Object.assign(context.data, patch);
    },
  };

  registered.onLoad.call(context);
  expect(context.data).toMatchObject({
    deviceLabel: 'ios iOS 19.0 · iPhone 16 Pro · 微信 8.0.60 · 基础库 3.16.2',
    scrollHeight: 719,
  });
  registered.onApiBaseInput.call(context, inputEvent);
  expect(context.data.apiBase).toBe('https://example.test');

  loginResponse = (options) => options.success({ code: 'login-code' });
  requestResponse = (options) => {
    if (options.url.endsWith('/api/p0/identity')) {
      options.success({ statusCode: 200, data: identity });
      return;
    }
    options.success({ statusCode: 200, data: transaction });
  };
  await registered.onProbeAccount.call(context);
  expect(context.data.accountStatus).toContain(accountKey);
  expect(context.data.accountStatus).toContain('content-type、referer');
  expect(context.data.accountStatus).toBe(
    `accountKey：${accountKey}；请求头：content-type、referer`,
  );
  await registered.onProbeTransaction.call(context);
  expect(context.data.transactionStatus).toBe('提交 2 条，回滚 0 条，清理 2 条');

  requestResponse = (options) => {
    if (options.url.endsWith('/api/p0/identity')) {
      options.success({
        statusCode: 200,
        data: { ...identity, observedHeaderNames: [] },
      });
      return;
    }
    options.fail({ errMsg: 'request:fail offline' });
  };
  await registered.onProbeAccount.call(context);
  expect(context.data.accountStatus).toContain('未观察到');
  await registered.onProbeTransaction.call(context);
  expect(context.data.transactionStatus).toContain('request:fail offline');

  context.data.apiBase = 'not-a-url';
  await registered.onProbeAccount.call(context);
  expect(context.data.accountStatus).toContain('https://');
  await registered.onProbeTransaction.call(context);
  expect(context.data.transactionStatus).toContain('https://');
});
