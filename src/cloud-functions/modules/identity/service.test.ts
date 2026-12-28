import { expect, it } from 'vite-plus/test';
import type { ErrorCode } from '../../../shared/errors.js';
import { err, ok, type Result } from '../../../shared/result.js';
import {
  SESSION_TTL_MS,
  authenticate,
  createSession,
  readAccountSummary,
  readBearerToken,
  withSession,
  type AuthDeps,
} from './service.js';
import type { IdentityDeps, IdentityStore, Principal, StoredSession, TokenCodec } from './ports.js';

const resolved = <T>(value: T): Promise<T> => Promise.resolve(value);
const now = 1798389000000;
const expiresAt = now + SESSION_TTL_MS;
const sessionRequest = {
  code: 'reader-login-code',
};

function baseDeps(overrides: Partial<IdentityDeps> = {}): IdentityDeps {
  return {
    appId: 'wx_test_app',
    wechat: {
      exchangeCode: () => resolved(ok('openid-a')),
    },
    tokens: {
      issue: () => ({ token: 'token-sample', tokenHash: 'hash-sample' }),
      tokenHash: (token) => `hash:${token}`,
      loginCodeHash: (appId, code) => `login:${appId}:${code}`,
    },
    sessions: {
      create: () =>
        resolved(
          ok({
            accountKey: 'acc_sample',
            zone: 'Asia/Shanghai',
            writeEnabled: false,
            revision: 0,
          }),
        ),
      lookup: () => resolved(ok(null)),
      summary: () =>
        resolved(
          ok({
            accountKey: 'acc_sample',
            zone: 'Asia/Shanghai',
            displayName: null,
            writeEnabled: false,
            revision: 0,
            dayCount: 0,
            latestDay: null,
          }),
        ),
    },
    clock: {
      nowMs: () => now,
      toUtcIso: (ms) => `iso_${ms}`,
    },
    ...overrides,
  };
}

it('creates a session only after WeChat code exchange succeeds', async () => {
  expect(SESSION_TTL_MS).toBe(7_200_000);
  expect(expiresAt).toBe(now + 7_200_000);
  const order: string[] = [];
  let created: Parameters<IdentityStore['create']>[0] | undefined;
  const deps = baseDeps({
    wechat: {
      exchangeCode: (code) => {
        order.push(`code:${code}`);
        return resolved(ok('openid-a'));
      },
    },
    tokens: {
      issue: () => ({ token: 'token-sample', tokenHash: 'hash-sample' }),
      tokenHash: (token) => `hash:${token}`,
      loginCodeHash: (appId, code) => `login:${appId}:${code}`,
    },
    sessions: {
      create: (input) => {
        created = input;
        return resolved(
          ok({
            accountKey: 'acc_sample',
            zone: 'Asia/Shanghai',
            writeEnabled: false,
            revision: 0,
          }),
        );
      },
      lookup: () => resolved(ok(null)),
      summary: () => resolved(err('UNAVAILABLE')),
    },
  });
  const result = await createSession(deps, sessionRequest);
  expect(result).toStrictEqual(
    ok({
      token: 'token-sample',
      expiresAt: `iso_${expiresAt}`,
      accountKey: 'acc_sample',
      zone: 'Asia/Shanghai',
      today: '2026-12-28',
      writeEnabled: false,
      revision: 0,
    }),
  );
  expect(order).toStrictEqual(['code:reader-login-code']);
  expect(created).toStrictEqual({
    appId: 'wx_test_app',
    openid: 'openid-a',
    codeHash: 'login:wx_test_app:reader-login-code',
    tokenHash: 'hash-sample',
    expiresAtIso: `iso_${expiresAt}`,
  });
});

it('propagates WeChat exchange and store failures without issuing a token', async () => {
  let issued = false;
  const tokens: TokenCodec = {
    issue: () => {
      issued = true;
      return { token: 'token', tokenHash: 'hash' };
    },
    tokenHash: (token) => token,
    loginCodeHash: (appId, code) => `${appId}:${code}`,
  };
  const exchangeFailure = await createSession(
    baseDeps({
      tokens,
      wechat: { exchangeCode: () => resolved(err('WECHAT_LOGIN_FAILED')) },
    }),
    sessionRequest,
  );
  expect(exchangeFailure).toStrictEqual(err('WECHAT_LOGIN_FAILED'));
  expect(issued).toBe(false);

  const storeFailure = await createSession(
    baseDeps({
      tokens,
      sessions: {
        create: () => resolved(err('WRITE_DISABLED')),
        lookup: () => resolved(ok(null)),
        summary: () => resolved(err('UNAVAILABLE')),
      },
    }),
    sessionRequest,
  );
  expect(storeFailure).toStrictEqual(err('WRITE_DISABLED'));
  expect(issued).toBe(true);
});

it('reads only a bounded bearer token from the authorization header', () => {
  expect(readBearerToken(null)).toBeNull();
  expect(readBearerToken('Basic abc')).toBeNull();
  expect(readBearerToken('Bearer ')).toBeNull();
  expect(readBearerToken(`Bearer ${'x'.repeat(513)}`)).toBeNull();
  expect(readBearerToken('Bearer abc')).toBe('abc');
  expect(readBearerToken(`Bearer ${'x'.repeat(512)}`)).toBe('x'.repeat(512));
});

function storedSession(overrides: Partial<StoredSession> = {}): StoredSession {
  return {
    accountKey: 'acc_sample',
    zone: 'Asia/Shanghai',
    writeEnabled: true,
    revision: 2,
    issuedRevision: 2,
    expiresAtMs: now + 1,
    ...overrides,
  };
}

function authDeps(
  result: Result<StoredSession | null, ErrorCode>,
  overrides: Partial<AuthDeps> = {},
): AuthDeps {
  return {
    tokens: { tokenHash: (token) => `hash:${token}` },
    sessions: { lookup: () => resolved(result) },
    clock: { nowMs: () => now },
    ...overrides,
  };
}

it('authenticates a live session and rejects missing, unknown and expired tokens', async () => {
  const hashes: string[] = [];
  const deps = authDeps(ok(storedSession()), {
    tokens: {
      tokenHash: (token) => {
        hashes.push(token);
        return `hash:${token}`;
      },
    },
  });
  expect(await authenticate(deps, 'Bearer abc')).toStrictEqual(
    ok({
      accountKey: 'acc_sample',
      zone: 'Asia/Shanghai',
      writeEnabled: true,
      revision: 2,
      issuedRevision: 2,
    }),
  );
  expect(hashes).toStrictEqual(['abc']);
  expect(await authenticate(deps, null)).toStrictEqual(err('SESSION_EXPIRED'));
  expect(await authenticate(authDeps(err('UNAVAILABLE')), 'Bearer abc')).toStrictEqual(
    err('UNAVAILABLE'),
  );
  expect(await authenticate(authDeps(ok(null)), 'Bearer abc')).toStrictEqual(
    err('SESSION_EXPIRED'),
  );
  expect(
    await authenticate(authDeps(ok(storedSession({ expiresAtMs: now }))), 'Bearer abc'),
  ).toStrictEqual(err('SESSION_EXPIRED'));
});

it('runs an action only for an authenticated account', async () => {
  const deps = authDeps(ok(storedSession({})));
  const seen: string[] = [];
  const action = (user: Principal) => {
    seen.push(user.accountKey);
    return resolved(ok(user.accountKey));
  };
  expect(await withSession(deps, null, action)).toStrictEqual(err('SESSION_EXPIRED'));
  expect(seen).toStrictEqual([]);
  expect(await withSession(deps, 'Bearer abc', action)).toStrictEqual(
    ok(storedSession({}).accountKey),
  );
});
it('returns the account summary with today derived from the account zone', async () => {
  const principal: Principal = {
    accountKey: 'acc_sample',
    zone: 'Asia/Shanghai',
    writeEnabled: false,
    revision: 0,
    issuedRevision: 0,
  };
  const deps = baseDeps();
  expect(await readAccountSummary(deps, principal)).toStrictEqual(
    ok({
      today: '2026-12-28',
      zone: 'Asia/Shanghai',
      displayName: null,
      dayCount: 0,
      latestDay: null,
      writeEnabled: false,
      revision: 0,
    }),
  );
  expect(
    await readAccountSummary(
      baseDeps({ sessions: { ...deps.sessions, summary: () => resolved(err('SESSION_EXPIRED')) } }),
      principal,
    ),
  ).toStrictEqual(err('SESSION_EXPIRED'));
});
