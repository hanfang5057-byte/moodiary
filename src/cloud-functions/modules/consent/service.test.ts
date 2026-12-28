import { expect, it } from 'vite-plus/test';
import { err, ok } from '../../../shared/result.js';
import { setPermission } from './service.js';
import type { ConsentDeps, PermissionStore } from './ports.js';

const resolved = <T>(value: T): Promise<T> => Promise.resolve(value);
const request = {
  enabled: false,
  expectedRevision: 2,
  confirmation: 'confirmation-close',
};

function baseDeps(overrides: Partial<ConsentDeps> = {}): ConsentDeps {
  return {
    store: {
      setPermission: () => resolved(ok({ writeEnabled: false, revision: 3 })),
    },
    confirmations: {
      verify: () => resolved(ok(true)),
    },
    digest: {
      sha256: (value) => `sha:${value}`,
    },
    ...overrides,
  };
}

it('changes permission only after a binding confirmation verifies', async () => {
  const verified: unknown[] = [];
  let stored: Parameters<PermissionStore['setPermission']>[0] | undefined;
  const deps = baseDeps({
    confirmations: {
      verify: (input) => {
        verified.push(input);
        return resolved(ok(true));
      },
    },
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
  expect(verified).toStrictEqual([
    {
      accountKey: 'acc_sample',
      enabled: false,
      expectedRevision: 2,
      confirmation: 'confirmation-close',
    },
  ]);
  expect(stored).toStrictEqual({
    accountKey: 'acc_sample',
    enabled: false,
    expectedRevision: 2,
    confirmationHash: 'sha:confirmation-close',
  });
});

it('rejects invalid confirmations, verifier failures and store failures', async () => {
  let stored = false;
  const deps = baseDeps({
    store: {
      setPermission: () => {
        stored = true;
        return resolved(ok({ writeEnabled: true, revision: 3 }));
      },
    },
    confirmations: { verify: () => resolved(ok(false)) },
  });
  expect(await setPermission(deps, { accountKey: 'acc_sample' }, request)).toStrictEqual(
    err('FORBIDDEN'),
  );
  expect(stored).toBe(false);
  expect(
    await setPermission(
      baseDeps({ confirmations: { verify: () => resolved(err('UNAVAILABLE')) } }),
      { accountKey: 'acc_sample' },
      request,
    ),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await setPermission(
      baseDeps({ store: { setPermission: () => resolved(err('REVISION_CONFLICT')) } }),
      { accountKey: 'acc_sample' },
      request,
    ),
  ).toStrictEqual(err('REVISION_CONFLICT'));
});
