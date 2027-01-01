import { afterEach, expect, it, vi } from 'vite-plus/test';
import type { SessionRequest, SessionResponse } from '../shared/contracts/identity.js';
import { clearReaderSession, rejectReaderToken } from './api-state.js';
import { openSession, readLoginCode, type SessionApi } from './auth.js';

const session: SessionResponse = {
  token: 'reader-token',
  expiresAt: '2026-12-28T02:00:00.000Z',
  accountKey: '11111111-1111-4111-8111-111111111111',
  zone: 'Asia/Shanghai',
  today: '2026-12-28',
};

function api(received: SessionRequest[]): SessionApi {
  return {
    createSession(input) {
      received.push(input);
      return Promise.resolve({ ok: true, value: session });
    },
  };
}

afterEach(() => {
  clearReaderSession();
  vi.useRealTimers();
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

it('shares only foreground reader sessions and renews expired tokens', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-28T01:00:00Z'));
  const pushed: SessionRequest[] = [];
  vi.stubGlobal('wx', {
    login(options: { success(result: { code: string }): void }) {
      options.success({ code: 'test' });
    },
  });
  const read = () => openSession(api(pushed), true);
  await Promise.all([read(), read()]);
  await read();
  expect(pushed).toHaveLength(1);
  await openSession(api(pushed));
  expect(pushed).toHaveLength(2);
  vi.setSystemTime(new Date(session.expiresAt));
  await read();
  expect(pushed).toHaveLength(3);
});

it('shares pending logins within one runtime without using the app object', async () => {
  const getApp = vi.fn<() => object>(() => ({}));
  vi.stubGlobal('getApp', getApp);
  vi.stubGlobal('wx', {
    login(options: { success(result: { code: string }): void }) {
      options.success({ code: 'test' });
    },
  });
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-28T01:00:00Z'));
  const pushed: SessionRequest[] = [];
  const other = await import('./auth.js');
  const a = openSession(api(pushed), true);
  const b = other.openSession(api(pushed), true);
  clearReaderSession();
  expect((await a).ok).toBe(false);
  expect((await b).ok).toBe(false);
  expect(pushed).toHaveLength(1);
  await other.openSession(api(pushed), true);
  rejectReaderToken('old');
  await openSession(api(pushed), true);
  expect(pushed).toHaveLength(2);
  rejectReaderToken(session.token);
  await openSession(api(pushed), true);
  expect(pushed).toHaveLength(3);
  expect(getApp).not.toHaveBeenCalled();
});

it('keeps a separate module runtime independent even with the same app object', async () => {
  const app = {};
  vi.stubGlobal('getApp', () => app);
  vi.stubGlobal('wx', {
    login(options: { success(result: { code: string }): void }) {
      options.success({ code: 'test' });
    },
  });
  vi.resetModules();
  const independent = await import('./auth.js');
  const pushed: SessionRequest[] = [];
  const first = openSession(api(pushed), true);
  const second = independent.openSession(api(pushed), true);
  clearReaderSession();
  expect((await first).ok).toBe(false);
  expect((await second).ok).toBe(true);
  expect(pushed).toHaveLength(2);
});
