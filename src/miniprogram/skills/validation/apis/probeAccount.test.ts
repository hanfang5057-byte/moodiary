import { afterEach, expect, it, vi } from 'vite-plus/test';
import { probeAccount } from './probeAccount.js';

const accountKey = 'b'.repeat(64);

interface LoginOptions {
  success(result: { code?: string }): void;
  fail(result: { errMsg: string }): void;
}

interface RequestOptions {
  success(result: { statusCode: number; data?: unknown }): void;
  fail(result: { errMsg: string }): void;
}

function stubWx(
  login: (options: LoginOptions) => void,
  request: (options: RequestOptions) => void,
) {
  vi.stubGlobal('wx', { login, request });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('requires an explicit HTTPS diagnostic address', async () => {
  const login = vi.fn<() => void>();
  stubWx(login, vi.fn<() => void>());
  expect(await probeAccount({ apiBase: 'http://example.test' })).toMatchObject({ isError: true });
  expect(await probeAccount({})).toMatchObject({ isError: true });
  expect(login).not.toHaveBeenCalled();
});

it('maps the current mini program login code to the diagnostic account fingerprint', async () => {
  let requestedUrl = '';
  let requestedCode = '';
  stubWx(
    (options) => options.success({ code: 'one-time-code' }),
    (options) => {
      const request = options as RequestOptions & {
        url?: string;
        data?: { code?: string };
      };
      requestedUrl = request.url ?? '';
      requestedCode = request.data?.code ?? '';
      options.success({
        statusCode: 200,
        data: {
          accountKey,
          observedHeaderNames: ['referer'],
          sourceProof: 'unverified',
        },
      });
    },
  );
  const result = await probeAccount({ apiBase: ' https://example.test/ ' });
  expect(requestedUrl).toBe('https://example.test/api/p0/identity');
  expect(requestedCode).toBe('one-time-code');
  expect(result).toStrictEqual({
    isError: false,
    content: [
      {
        type: 'text',
        text: `账户指纹：${accountKey}。请与阅读端「技术诊断」页比较。来源证明：unverified。`,
      },
    ],
    structuredContent: {
      accountKey,
      observedHeaderNames: ['referer'],
      sourceProof: 'unverified',
    },
  });
});

it('reports login and HTTP failures without inventing an account', async () => {
  stubWx((options) => options.success({}), vi.fn<() => void>());
  expect(await probeAccount({ apiBase: 'https://example.test' })).toStrictEqual({
    isError: true,
    content: [{ type: 'text', text: '账户探针失败：微信登录未返回 code' }],
    structuredContent: {},
  });

  stubWx((options) => options.fail({ errMsg: 'login:fail no session' }), vi.fn<() => void>());
  expect(await probeAccount({ apiBase: 'https://example.test' })).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: '账户探针失败：login:fail no session' }],
  });

  stubWx(
    (options) => options.success({ code: 'one-time-code' }),
    (options) => options.fail({ errMsg: 'request:fail timeout' }),
  );
  expect(await probeAccount({ apiBase: 'https://example.test' })).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: '账户探针失败：request:fail timeout' }],
  });
});

it('rejects a non-200 or malformed diagnostic response', async () => {
  stubWx(
    (options) => options.success({ code: 'one-time-code' }),
    (options) => options.success({ statusCode: 503, data: {} }),
  );
  expect(await probeAccount({ apiBase: 'https://example.test' })).toStrictEqual({
    isError: true,
    content: [{ type: 'text', text: '账户诊断接口返回 HTTP 503，未返回账户指纹。' }],
    structuredContent: {},
  });

  stubWx(
    (options) => options.success({ code: 'one-time-code' }),
    (options) =>
      options.success({
        statusCode: 200,
        data: { accountKey: 'not-a-fingerprint', sourceProof: 'unverified' },
      }),
  );
  expect(await probeAccount({ apiBase: 'https://example.test' })).toStrictEqual({
    isError: true,
    content: [{ type: 'text', text: '账户诊断响应格式异常，未返回账户指纹。' }],
    structuredContent: {},
  });
});
