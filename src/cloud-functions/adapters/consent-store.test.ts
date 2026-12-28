import { expect, it } from 'vite-plus/test';
import { err, ok, type Result } from '../../shared/result.js';
import type { ErrorCode } from '../../shared/errors.js';
import { createConsentStore } from './consent-store.js';
import type { DataApi } from './data-api.js';

function fakeApi(result: Result<unknown, ErrorCode>): {
  api: DataApi;
  calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }>;
} {
  const calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }> = [];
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

it('updates permission through the atomic RPC and validates the reply', async () => {
  const { api, calls } = fakeApi(ok({ writeEnabled: false, revision: 3 }));
  const store = createConsentStore(api);
  expect(
    await store.setPermission({
      accountKey: 'acc_sample',
      enabled: false,
      expectedRevision: 2,
      confirmationHash: 'confirmation-hash',
    }),
  ).toStrictEqual(ok({ writeEnabled: false, revision: 3 }));
  expect(calls).toStrictEqual([
    {
      name: 'p1_permission_set',
      args: {
        p_account_id: 'acc_sample',
        p_enabled: false,
        p_expected_revision: 2,
        p_confirmation_hash: 'confirmation-hash',
      },
    },
  ]);
  expect(
    await createConsentStore(fakeApi(err('REVISION_CONFLICT')).api).setPermission({
      accountKey: 'acc_sample',
      enabled: true,
      expectedRevision: 2,
      confirmationHash: 'hash',
    }),
  ).toStrictEqual(err('REVISION_CONFLICT'));
  expect(
    await createConsentStore(fakeApi(ok({ revision: 3 })).api).setPermission({
      accountKey: 'acc_sample',
      enabled: true,
      expectedRevision: 2,
      confirmationHash: 'hash',
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
});
