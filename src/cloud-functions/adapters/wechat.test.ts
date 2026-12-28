import { afterEach, expect, it, vi } from 'vite-plus/test';
import { err, ok } from '../../shared/result.js';
import { createWeChatIdentity } from './wechat.js';

type FetchLike = (input: URL | string | Request) => Promise<Response>;

function inputUrl(input: URL | string | Request): string {
  if (input instanceof URL) return input.href;
  return typeof input === 'string' ? input : input.url;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('exchanges a one-time code for openid without exposing the session key', async () => {
  let requested = '';
  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>((input) => {
      requested = inputUrl(input);
      return Promise.resolve(Response.json({ openid: 'openid-a', session_key: 'session-secret' }));
    }),
  );
  const wechat = createWeChatIdentity({ appId: 'wx_test_app', appSecret: 'wechat-secret' });
  expect(await wechat.exchangeCode('one-time-code')).toStrictEqual(ok('openid-a'));
  const url = new URL(requested);
  expect(url.origin + url.pathname).toBe('https://api.weixin.qq.com/sns/jscode2session');
  expect(url.searchParams.get('appid')).toBe('wx_test_app');
  expect(url.searchParams.get('secret')).toBe('wechat-secret');
  expect(url.searchParams.get('js_code')).toBe('one-time-code');
  expect(url.searchParams.get('grant_type')).toBe('authorization_code');
});

it('maps transport, protocol and payload failures to retryable-safe errors', async () => {
  const wechat = createWeChatIdentity({ appId: 'wx_test_app', appSecret: 'secret' });
  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>(() => Promise.reject(new Error('offline'))),
  );
  expect(await wechat.exchangeCode('code')).toStrictEqual(err('UNAVAILABLE'));

  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>(() => Promise.resolve(new Response('down', { status: 503 }))),
  );
  expect(await wechat.exchangeCode('code')).toStrictEqual(err('UNAVAILABLE'));

  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>(() => Promise.resolve(new Response('not-json'))),
  );
  expect(await wechat.exchangeCode('code')).toStrictEqual(err('WECHAT_LOGIN_FAILED'));

  for (const reply of [{ errcode: 40013 }, {}, { openid: '' }]) {
    vi.stubGlobal(
      'fetch',
      vi.fn<FetchLike>(() => Promise.resolve(Response.json(reply))),
    );
    expect(await wechat.exchangeCode('code')).toStrictEqual(err('WECHAT_LOGIN_FAILED'));
  }
});
