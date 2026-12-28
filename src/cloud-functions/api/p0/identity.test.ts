import { afterEach, expect, it, vi } from 'vite-plus/test';
import { createHmac } from 'node:crypto';
import { onRequestPost } from './identity.js';

const env = {
  P0_DIAGNOSTICS: 'true',
  WECHAT_APP_ID: 'wx_test_app',
  WECHAT_APP_SECRET: 'wechat-secret',
  P0_ACCOUNT_KEY_SECRET: 'diagnostic-secret',
};

type FetchLike = (input: URL | string | Request) => Promise<Response>;

function inputUrl(input: URL | string | Request): string {
  if (input instanceof URL) return input.href;
  return typeof input === 'string' ? input : input.url;
}

interface ContextOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

function context(options: ContextOptions = {}) {
  return {
    request: new Request('https://example.test/api/p0/identity', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-trace': '1', ...options.headers },
      body: typeof options.body === 'string' ? options.body : JSON.stringify(options.body ?? {}),
    }),
    env: options.env ?? env,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('stays disabled unless the P0 diagnostic gate is explicitly on', async () => {
  const response = await onRequestPost(context({ env: {} }));
  expect(response.status).toBe(404);
  expect(await response.json()).toStrictEqual({
    error: { code: 'P0_DIAGNOSTICS_DISABLED', retryable: false },
  });
  expect(response.headers.get('Cache-Control')).toBe('no-store');
});

it('fails closed when WeChat credentials or the account-key secret are missing', async () => {
  const response = await onRequestPost(context({ env: { P0_DIAGNOSTICS: 'true' } }));
  expect(response.status).toBe(500);
  expect(await response.json()).toStrictEqual({
    error: { code: 'P0_CONFIG_MISSING', retryable: false },
  });
});

it('rejects malformed request bodies and unknown fields', async () => {
  for (const body of ['not json', { code: '' }, { code: 'valid-code', extra: true }]) {
    const response = await onRequestPost(context({ body }));
    expect(response.status).toBe(400);
    expect(await response.json()).toStrictEqual({
      error: { code: 'INVALID_INPUT', retryable: false },
    });
  }
});

it('maps one WeChat identity to a stable HMAC account key and never leaks the session key', async () => {
  let loginUrl = '';
  const fetchMock = vi.fn<FetchLike>((input) => {
    loginUrl = inputUrl(input);
    return Promise.resolve(
      Response.json({
        openid: 'openid-a',
        session_key: 'session-secret',
      }),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  const response = await onRequestPost(
    context({
      body: { code: 'one-time-code' },
      headers: { 'X-Zeta': '1', 'X-Alpha': '2' },
    }),
  );
  expect(response.status).toBe(200);
  const parsed = new URL(loginUrl);
  expect(parsed.origin + parsed.pathname).toBe('https://api.weixin.qq.com/sns/jscode2session');
  expect(parsed.searchParams.get('appid')).toBe('wx_test_app');
  expect(parsed.searchParams.get('secret')).toBe('wechat-secret');
  expect(parsed.searchParams.get('js_code')).toBe('one-time-code');
  expect(parsed.searchParams.get('grant_type')).toBe('authorization_code');
  const expectedKey = createHmac('sha256', 'diagnostic-secret')
    .update('wx_test_app:openid-a')
    .digest('hex');
  const body: unknown = await response.json();
  expect(body).toStrictEqual({
    accountKey: expectedKey,
    observedHeaderNames: ['content-type', 'x-alpha', 'x-trace', 'x-zeta'],
    sourceProof: 'unverified',
  });
  expect(JSON.stringify(body)).not.toContain('session-secret');
  expect(JSON.stringify(body)).not.toContain('openid-a');
});

it('maps WeChat transport and protocol failures to a fixed 502 error', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>(() => Promise.reject(new Error('network down'))),
  );
  const network = await onRequestPost(context({ body: { code: 'code' } }));
  expect(network.status).toBe(502);
  expect(await network.json()).toStrictEqual({
    error: { code: 'UNAVAILABLE', retryable: false },
  });

  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>(() => Promise.resolve(new Response('down', { status: 503 }))),
  );
  const http = await onRequestPost(context({ body: { code: 'code' } }));
  expect(http.status).toBe(502);
  expect(await http.json()).toStrictEqual({
    error: { code: 'UNAVAILABLE', retryable: false },
  });

  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>(() => Promise.resolve(new Response('not-json'))),
  );
  const invalidJson = await onRequestPost(context({ body: { code: 'code' } }));
  expect(invalidJson.status).toBe(502);
  expect(await invalidJson.json()).toStrictEqual({
    error: { code: 'WECHAT_LOGIN_FAILED', retryable: false },
  });

  for (const reply of [{ errcode: 40013, errmsg: 'invalid appid' }, {}]) {
    vi.stubGlobal(
      'fetch',
      vi.fn<FetchLike>(() => Promise.resolve(Response.json(reply))),
    );
    const failed = await onRequestPost(context({ body: { code: 'code' } }));
    expect(failed.status).toBe(502);
    expect(await failed.json()).toStrictEqual({
      error: { code: 'WECHAT_LOGIN_FAILED', retryable: false },
    });
  }
});
