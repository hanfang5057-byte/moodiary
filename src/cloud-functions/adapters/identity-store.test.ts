import { expect, it } from 'vite-plus/test';
import { err, ok } from '../../shared/result.js';
import type { ErrorCode } from '../../shared/errors.js';
import type { Result } from '../../shared/result.js';
import type { DataApi } from './data-api.js';
import { createIdentityStore } from './identity-store.js';

interface Call {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

function fakeApi(result: Result<unknown, ErrorCode>): { api: DataApi; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    api: {
      rpc: (name, args) => {
        calls.push({ name, args });
        return Promise.resolve(result);
      },
    },
  };
}

const accountSession = {
  accountKey: 'acc_sample',
  zone: 'Asia/Shanghai',
  writeEnabled: false,
  revision: 0,
};
const storedSession = {
  ...accountSession,
  scope: 'reader',
  issuedRevision: 0,
  expiresAtMs: 1798390000000,
};
const summary = {
  ...accountSession,
  displayName: null,
  dayCount: 2,
  latestDay: '2026-12-27',
};

it('creates sessions through the atomic RPC and validates its response', async () => {
  const { api, calls } = fakeApi(ok(accountSession));
  const store = createIdentityStore(api);
  expect(
    await store.create({
      appId: 'wx_test_app',
      openid: 'openid-a',
      codeHash: 'code-hash',
      tokenHash: 'token-hash',
      scope: 'reader',
      expiresAtIso: '2026-12-28T02:00:00.000Z',
    }),
  ).toStrictEqual(ok(accountSession));
  expect(calls).toStrictEqual([
    {
      name: 'p1_session_create',
      args: {
        p_app_id: 'wx_test_app',
        p_openid: 'openid-a',
        p_code_hash: 'code-hash',
        p_token_hash: 'token-hash',
        p_scope: 'reader',
        p_expires_at: '2026-12-28T02:00:00.000Z',
      },
    },
  ]);
  expect(
    await createIdentityStore(fakeApi(err('WRITE_DISABLED')).api).create({
      appId: 'wx_test_app',
      openid: 'openid-a',
      codeHash: 'code-hash',
      tokenHash: 'token-hash',
      scope: 'writer',
      expiresAtIso: '2026-12-28T02:00:00.000Z',
    }),
  ).toStrictEqual(err('WRITE_DISABLED'));
  expect(
    await createIdentityStore(fakeApi(ok({})).api).create({
      appId: 'wx_test_app',
      openid: 'openid-a',
      codeHash: 'code-hash',
      tokenHash: 'token-hash',
      scope: 'reader',
      expiresAtIso: '2026-12-28T02:00:00.000Z',
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('looks up a session or reports that no session exists', async () => {
  const { api, calls } = fakeApi(ok(storedSession));
  expect(await createIdentityStore(api).lookup('token-hash')).toStrictEqual(ok(storedSession));
  expect(calls[0]).toStrictEqual({
    name: 'p1_session_lookup',
    args: { p_token_hash: 'token-hash' },
  });
  expect(await createIdentityStore(fakeApi(ok(null)).api).lookup('token-hash')).toStrictEqual(
    ok(null),
  );
  expect(
    await createIdentityStore(fakeApi(err('UNAVAILABLE')).api).lookup('token-hash'),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await createIdentityStore(fakeApi(ok({ ...storedSession, scope: 'admin' })).api).lookup(
      'token-hash',
    ),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('reads the account summary and treats a missing account as an expired session', async () => {
  const { api, calls } = fakeApi(ok(summary));
  expect(await createIdentityStore(api).summary('acc_sample')).toStrictEqual(ok(summary));
  expect(calls[0]).toStrictEqual({
    name: 'p1_account_summary',
    args: { p_account_id: 'acc_sample' },
  });
  expect(await createIdentityStore(fakeApi(ok(null)).api).summary('acc_sample')).toStrictEqual(
    err('SESSION_EXPIRED'),
  );
  expect(
    await createIdentityStore(fakeApi(err('UNAVAILABLE')).api).summary('acc_sample'),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await createIdentityStore(fakeApi(ok({ ...summary, dayCount: -1 })).api).summary('acc_sample'),
  ).toStrictEqual(err('UNAVAILABLE'));
});
