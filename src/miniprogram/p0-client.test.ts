import { afterEach, expect, it, vi } from 'vite-plus/test';
import { probeP0Account, probeP0Transaction, readLoginCode, requestP0Json } from './p0-client.js';

const accountKey = 'c'.repeat(64);
const identity = {
  accountKey,
  observedHeaderNames: ['content-type', 'referer'],
  sourceProof: 'unverified',
};
const transaction = { committed: 2, rolledBack: 0, cleanedUp: 2 };

interface LoginOptions {
  success(result: { code?: string }): void;
  fail(result: { errMsg: string }): void;
}

interface RequestOptions {
  url: string;
  method: string;
  header: Record<string, string>;
  data: unknown;
  success(result: { statusCode: number; data: unknown }): void;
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

it('reads a login code and unwraps wx.request responses', async () => {
  stubWx(
    (options) => options.success({ code: 'login-code' }),
    (options) => {
      expect(options.url).toBe('https://example.test/api/p0/identity');
      expect(options.method).toBe('POST');
      expect(options.header).toStrictEqual({ 'content-type': 'application/json' });
      expect(options.data).toStrictEqual({ code: 'login-code' });
      options.success({ statusCode: 200, data: identity });
    },
  );
  expect(await readLoginCode()).toBe('login-code');
  expect(
    await requestP0Json('https://example.test/api/p0/identity', { code: 'login-code' }),
  ).toStrictEqual({
    statusCode: 200,
    data: identity,
  });
});

it('surfaces login and network failures from wx callbacks', async () => {
  stubWx(
    (options) => options.success({}),
    (options) => options.fail({ errMsg: 'request:fail offline' }),
  );
  await expect(readLoginCode()).rejects.toThrow('微信登录未返回 code');
  await expect(requestP0Json('https://example.test', {})).rejects.toThrow('request:fail offline');

  stubWx((options) => options.fail({ errMsg: 'login:fail offline' }), vi.fn<() => void>());
  await expect(readLoginCode()).rejects.toThrow('login:fail offline');
});

it('compares account mapping only through the shared diagnostic schema', async () => {
  stubWx(
    (options) => options.success({ code: 'login-code' }),
    (options) => options.success({ statusCode: 200, data: identity }),
  );
  expect(await probeP0Account('https://example.test/')).toStrictEqual(identity);

  await expect(probeP0Account('http://example.test')).rejects.toThrow('https://');

  stubWx(
    (options) => options.success({ code: 'login-code' }),
    (options) => options.success({ statusCode: 403, data: identity }),
  );
  await expect(probeP0Account('https://example.test')).rejects.toThrow('HTTP 403');

  stubWx(
    (options) => options.success({ code: 'login-code' }),
    (options) => options.success({ statusCode: 200, data: { accountKey: 'short' } }),
  );
  await expect(probeP0Account('https://example.test')).rejects.toThrow('格式异常');
});

it('runs the transaction probe and rejects malformed or unsupported responses', async () => {
  const request = vi.fn<(options: RequestOptions) => void>((options) => {
    expect(options.url).toBe('https://example.test/api/p0/transaction');
    options.success({ statusCode: 200, data: transaction });
  });
  stubWx(vi.fn<() => void>(), request);
  expect(await probeP0Transaction(' https://example.test/// ')).toStrictEqual(transaction);
  expect(request).toHaveBeenCalledOnce();

  await expect(probeP0Transaction('ftp://example.test')).rejects.toThrow('https://');

  stubWx(vi.fn<() => void>(), (options) => options.success({ statusCode: 502, data: transaction }));
  await expect(probeP0Transaction('https://example.test')).rejects.toThrow('HTTP 502');

  stubWx(vi.fn<() => void>(), (options) =>
    options.success({ statusCode: 200, data: { committed: 2 } }),
  );
  await expect(probeP0Transaction('https://example.test')).rejects.toThrow('格式异常');
});
