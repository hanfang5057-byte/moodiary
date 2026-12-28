import { afterAll, expect, it, vi } from 'vite-plus/test';
import type { SessionRequest, SessionResponse } from '../shared/contracts/identity.js';
import { openSession, readLoginCode, type SessionApi } from './auth.js';

const session: SessionResponse = {
  token: 'reader-token',
  expiresAt: '2026-12-28T02:00:00.000Z',
  accountKey: '11111111-1111-4111-8111-111111111111',
  zone: 'Asia/Shanghai',
  today: '2026-12-28',
  writeEnabled: false,
  revision: 0,
};

function api(received: SessionRequest[]): SessionApi {
  return {
    createSession(input) {
      received.push(input);
      return Promise.resolve({ ok: true, value: session });
    },
  };
}

afterAll(() => {
  vi.unstubAllGlobals();
});

it('exchanges a login code for a session', async () => {
  const pushed: SessionRequest[] = [];
  const sessionApi = api(pushed);
  vi.stubGlobal('wx', {
    login(options: { success(result: { code?: string }): void }) {
      options.success({ code: 'login-code' });
    },
  });

  expect(await openSession(sessionApi)).toStrictEqual({
    ok: true,
    value: session,
  });
  expect(pushed).toStrictEqual([{ code: 'login-code' }]);

  expect(await readLoginCode()).toBe('login-code');
});

it('maps missing login codes and login failures without issuing a session', async () => {
  const pushed: SessionRequest[] = [];
  const sessionApi = api(pushed);

  vi.stubGlobal('wx', {
    login(options: { success(result: { code?: string }): void }) {
      options.success({});
    },
  });
  expect(await openSession(sessionApi)).toStrictEqual({
    ok: false,
    error: { code: 'WECHAT_LOGIN_FAILED', retryable: false, requestId: null },
  });
  await expect(readLoginCode()).rejects.toThrow('微信登录未返回 code');

  vi.stubGlobal('wx', {
    login(options: { fail(error: { errMsg: string }): void }) {
      options.fail({ errMsg: 'login:fail offline' });
    },
  });
  expect(await openSession(sessionApi)).toStrictEqual({
    ok: false,
    error: { code: 'WECHAT_LOGIN_FAILED', retryable: false, requestId: null },
  });
  await expect(readLoginCode()).rejects.toThrow('login:fail offline');
  expect(pushed).toStrictEqual([]);
});
