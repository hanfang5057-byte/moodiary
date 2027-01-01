import { afterEach, expect, it, vi } from 'vite-plus/test';
import { err } from '../shared/result.js';
import { createP1Runtime } from './runtime.js';

const env = {
  WECHAT_APP_ID: 'wx_test_app',
  WECHAT_APP_SECRET: 'wechat-secret',
  MY_PG_URL: 'https://db.example.test/rest/v1/',
  MY_PG_SECRET_KEY: 'sk_test',
  P1_CURSOR_SECRET: 'cursor-secret-for-tests',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it('fails closed when required runtime environment is missing', () => {
  expect(createP1Runtime({})).toStrictEqual(err('UNAVAILABLE'));
  expect(createP1Runtime({ ...env, P1_CURSOR_SECRET: 'too-short' })).toStrictEqual(
    err('UNAVAILABLE'),
  );
});

it('builds all P1 use cases from environment configuration', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('WeChat unavailable'))),
  );
  const runtime = createP1Runtime(env);
  expect(runtime.ok).toBe(true);
  if (!runtime.ok) {
    return;
  }
  expect(Object.keys(runtime.value).toSorted()).toStrictEqual([
    'appendEntry',
    'createSession',
    'readAccount',
    'readDay',
    'readDayChanges',
    'readMedia',
    'readMonth',
    'searchEntries',
    'uploadMedia',
  ]);
  expect(
    await runtime.value.createSession({
      code: 'reader-code',
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await runtime.value.uploadMedia(null, 'up', 'op', {
      name: 'photo.png',
      bytes: Uint8Array.from([1]),
    }),
  ).toStrictEqual(err('SESSION_EXPIRED'));
  expect(
    await runtime.value.readMedia(null, {
      id: '11111111-1111-4111-8111-111111111111',
      variant: 'original',
    }),
  ).toStrictEqual(err('SESSION_EXPIRED'));
});

it('invokes media use cases for an authenticated session', async () => {
  const session = {
    accountKey: '11111111-1111-4111-8111-111111111111',
    zone: 'Asia/Shanghai',
    expiresAtMs: Date.now() + 60_000,
  };
  const responses = [
    Response.json(session),
    Response.json({ message: 'UNAVAILABLE' }),
    Response.json(session),
    Response.json(null),
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(responses.shift() ?? Response.json({ message: 'UNAVAILABLE' }))),
  );
  const runtime = createP1Runtime(env);
  if (!runtime.ok) {
    throw new Error('runtime configuration was rejected');
  }
  expect(
    await runtime.value.uploadMedia('Bearer token', 'up', 'op', {
      name: 'photo.png',
      bytes: Uint8Array.from([1]),
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await runtime.value.readMedia('Bearer token', {
      id: '11111111-1111-4111-8111-111111111111',
      variant: 'original',
    }),
  ).toStrictEqual(err('NOT_FOUND'));
});
