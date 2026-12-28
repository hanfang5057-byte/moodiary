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
    vi.fn(() => Promise.reject(new Error('network must not be needed for this assertion'))),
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
    'readMonth',
    'searchEntries',
    'setPermission',
  ]);
  expect(
    await runtime.value.createSession({
      code: 'reader-code',
      mode: 'writer',
      proof: 'unverified-proof',
    }),
  ).toStrictEqual(err('SOURCE_UNVERIFIED'));
});
