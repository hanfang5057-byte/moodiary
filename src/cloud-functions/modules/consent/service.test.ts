import { expect, it } from 'vite-plus/test';
import { err, ok } from '../../../shared/result.js';
import { setPermission } from './service.js';
import type { ConsentDeps, PermissionStore } from './ports.js';

const resolved = <T>(value: T): Promise<T> => Promise.resolve(value);
const request = {
  enabled: false,
  expectedRevision: 2,
};

function baseDeps(overrides: Partial<ConsentDeps> = {}): ConsentDeps {
  return {
    store: {
      setPermission: () => resolved(ok({ writeEnabled: false, revision: 3 })),
    },
    ...overrides,
  };
}

it('changes permission for the authenticated account and expected revision', async () => {
  let stored: Parameters<PermissionStore['setPermission']>[0] | undefined;
  const deps = baseDeps({
    store: {
      setPermission: (input) => {
        stored = input;
        return resolved(ok({ writeEnabled: false, revision: 3 }));
      },
    },
  });
  expect(await setPermission(deps, { accountKey: 'acc_sample' }, request)).toStrictEqual(
    ok({ writeEnabled: false, revision: 3 }),
  );
  expect(stored).toStrictEqual({
    accountKey: 'acc_sample',
    enabled: false,
    expectedRevision: 2,
  });
});

it('propagates revision conflicts', async () => {
  expect(
    await setPermission(
      baseDeps({ store: { setPermission: () => resolved(err('REVISION_CONFLICT')) } }),
      { accountKey: 'acc_sample' },
      request,
    ),
  ).toStrictEqual(err('REVISION_CONFLICT'));
});
