import { expect, it } from 'vite-plus/test';
import { err, ok } from '../../../shared/result.js';
import { appendEntry } from './service.js';
import type { JournalDeps, JournalStore } from './ports.js';
import type { Principal } from '../identity/index.js';

const resolved = <T>(value: T): Promise<T> => Promise.resolve(value);
const input = {
  day: '2026-12-26',
  time: '08:10',
  text: '在楼下吃了一碗面。',
  mediaIds: ['m_1'],
};

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    accountKey: 'acc_sample',
    zone: 'Asia/Shanghai',
    writeEnabled: true,
    revision: 2,
    scope: 'writer',
    issuedRevision: 2,
    ...overrides,
  };
}

function baseDeps(overrides: Partial<JournalDeps> = {}): JournalDeps {
  return {
    store: {
      append: () =>
        resolved(
          ok({
            entryId: 'e_1',
            day: '2026-12-26',
            recordedAt: '2026-12-27T00:20:00.000Z',
            version: 'v_7',
          }),
        ),
    },
    digest: {
      sha256: (value) => `sha:${value}`,
    },
    clock: {
      nowMs: () => 1798369200000,
      toUtcIso: (ms) => `iso_${ms}`,
    },
    ...overrides,
  };
}

it('appends through a writer token bound to the current revision and request digest', async () => {
  let stored: Parameters<JournalStore['append']>[0] | undefined;
  const deps = baseDeps({
    store: {
      append: (record) => {
        stored = record;
        return resolved(
          ok({
            entryId: 'e_1',
            day: '2026-12-26',
            recordedAt: '2026-12-27T00:20:00.000Z',
            version: 'v_7',
          }),
        );
      },
    },
  });
  expect(await appendEntry(deps, principal(), 'op-1', input)).toStrictEqual(
    ok({
      entryId: 'e_1',
      day: '2026-12-26',
      recordedAt: '2026-12-27T00:20:00.000Z',
      version: 'v_7',
    }),
  );
  expect(stored).toStrictEqual({
    accountKey: 'acc_sample',
    sessionRevision: 2,
    operationKey: 'op-1',
    requestDigest: 'sha:["2026-12-26","08:10","在楼下吃了一碗面。",["m_1"]]',
    day: '2026-12-26',
    time: '08:10',
    text: '在楼下吃了一碗面。',
    mediaIds: ['m_1'],
    recordedAt: 'iso_1798369200000',
  });
  expect(
    await appendEntry(deps, principal(), 'op-today', { ...input, day: '2026-12-27' }),
  ).toStrictEqual(
    ok({
      entryId: 'e_1',
      day: '2026-12-26',
      recordedAt: '2026-12-27T00:20:00.000Z',
      version: 'v_7',
    }),
  );
});

it('rejects writes from the wrong scope, disabled consent and stale revisions', async () => {
  let stored = false;
  const deps = baseDeps({
    store: {
      append: () => {
        stored = true;
        return resolved(
          ok({
            entryId: 'e_1',
            day: '2026-12-26',
            recordedAt: '2026-12-27T00:20:00.000Z',
            version: 'v_7',
          }),
        );
      },
    },
  });
  expect(await appendEntry(deps, principal({ scope: 'reader' }), 'op-1', input)).toStrictEqual(
    err('FORBIDDEN'),
  );
  expect(await appendEntry(deps, principal({ writeEnabled: false }), 'op-1', input)).toStrictEqual(
    err('WRITE_DISABLED'),
  );
  expect(await appendEntry(deps, principal({ issuedRevision: 1 }), 'op-1', input)).toStrictEqual(
    err('FORBIDDEN'),
  );
  expect(
    await appendEntry(deps, principal(), 'op-1', { ...input, day: '2099-01-01' }),
  ).toStrictEqual(err('INVALID_INPUT'));
  expect(stored).toBe(false);
  expect(
    await appendEntry(
      baseDeps({ store: { append: () => resolved(err('KEY_CONFLICT')) } }),
      principal(),
      'op-1',
      input,
    ),
  ).toStrictEqual(err('KEY_CONFLICT'));
});
