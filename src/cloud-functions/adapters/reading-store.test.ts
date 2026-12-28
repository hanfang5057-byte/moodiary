import { expect, it } from 'vite-plus/test';
import { err, ok, type Result } from '../../shared/result.js';
import type { ErrorCode } from '../../shared/errors.js';
import { createReadingStore } from './reading-store.js';
import type { DataApi } from './data-api.js';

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

const storedEntry = {
  entryId: 'e_1',
  day: '2026-12-26',
  time: '08:10',
  text: '在楼下吃了一碗面。',
  recordedAt: '2026-12-27T00:20:00.000Z',
  seq: 7,
  media: [],
};

it('reads the current committed version and maps a missing account to an expired session', async () => {
  const { api, calls } = fakeApi(ok(7));
  expect(await createReadingStore(api).currentVersion('acc_sample')).toStrictEqual(ok(7));
  expect(calls[0]).toStrictEqual({
    name: 'p1_committed_seq',
    args: { p_account_id: 'acc_sample' },
  });
  expect(await createReadingStore(fakeApi(ok(null)).api).currentVersion('acc')).toStrictEqual(
    err('SESSION_EXPIRED'),
  );
  expect(await createReadingStore(fakeApi(ok('7')).api).currentVersion('acc')).toStrictEqual(
    err('UNAVAILABLE'),
  );
  expect(
    await createReadingStore(fakeApi(err('UNAVAILABLE')).api).currentVersion('acc'),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('reads month marks and validates their shape', async () => {
  const { api, calls } = fakeApi(ok([{ day: '2026-12-26', count: 2 }]));
  expect(
    await createReadingStore(api).monthDays({ accountKey: 'acc_sample', month: '2026-12' }),
  ).toStrictEqual(ok([{ day: '2026-12-26', count: 2 }]));
  expect(calls[0]).toStrictEqual({
    name: 'p1_month_days',
    args: { p_account_id: 'acc_sample', p_month: '2026-12-01' },
  });
  expect(
    await createReadingStore(fakeApi(ok([{ day: '2026-12-26', count: 0 }])).api).monthDays({
      accountKey: 'acc_sample',
      month: '2026-12',
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await createReadingStore(fakeApi(err('UNAVAILABLE')).api).monthDays({
      accountKey: 'acc_sample',
      month: '2026-12',
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('reads a day window with and without a cursor', async () => {
  const { api, calls } = fakeApi(
    ok({ items: [storedEntry], total: 1, hasBefore: false, hasAfter: true }),
  );
  const store = createReadingStore(api);
  const baseInput = {
    accountKey: 'acc_sample',
    day: '2026-12-26',
    snapshotSeq: 7,
    limit: 20,
    anchorId: null,
    cursor: null,
  };
  expect(await store.dayWindow(baseInput)).toStrictEqual(
    ok({ items: [storedEntry], total: 1, hasBefore: false, hasAfter: true }),
  );
  expect(calls[0]).toStrictEqual({
    name: 'p1_day_window',
    args: {
      p_account_id: 'acc_sample',
      p_day: '2026-12-26',
      p_snapshot: 7,
      p_limit: 20,
      p_anchor_id: null,
      p_direction: null,
      p_cursor_time: null,
      p_cursor_has_time: false,
      p_cursor_seq: null,
    },
  });
  await store.dayWindow({
    ...baseInput,
    cursor: { direction: 'before', hasTime: true, time: '08:10', seq: 3 },
  });
  expect(calls[1]?.args).toStrictEqual({
    p_account_id: 'acc_sample',
    p_day: '2026-12-26',
    p_snapshot: 7,
    p_limit: 20,
    p_anchor_id: null,
    p_direction: 'before',
    p_cursor_time: '08:10',
    p_cursor_has_time: true,
    p_cursor_seq: 3,
  });
  expect(
    await createReadingStore(fakeApi(ok({ items: [] })).api).dayWindow(baseInput),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await createReadingStore(fakeApi(err('NOT_FOUND')).api).dayWindow(baseInput),
  ).toStrictEqual(err('NOT_FOUND'));
  const invalidAnchor = fakeApi(ok({ items: [], total: 0, hasBefore: false, hasAfter: false }));
  expect(
    await createReadingStore(invalidAnchor.api).dayWindow({
      ...baseInput,
      anchorId: 'not-a-uuid',
    }),
  ).toStrictEqual(err('NOT_FOUND'));
  expect(invalidAnchor.calls).toHaveLength(0);
});

it('reads day changes and maps a missing account to an expired session', async () => {
  const { api, calls } = fakeApi(ok({ addedCount: 1, firstAddedId: 'e_1', committedSeq: 7 }));
  expect(
    await createReadingStore(api).dayChanges({
      accountKey: 'acc_sample',
      day: '2026-12-26',
      sinceSeq: 6,
    }),
  ).toStrictEqual(ok({ addedCount: 1, firstAddedId: 'e_1', committedSeq: 7 }));
  expect(calls[0]).toStrictEqual({
    name: 'p1_day_changes',
    args: { p_account_id: 'acc_sample', p_day: '2026-12-26', p_since: 6 },
  });
  expect(
    await createReadingStore(fakeApi(ok(null)).api).dayChanges({
      accountKey: 'acc_sample',
      day: '2026-12-26',
      sinceSeq: 6,
    }),
  ).toStrictEqual(err('SESSION_EXPIRED'));
  expect(
    await createReadingStore(fakeApi(ok({ addedCount: 1 })).api).dayChanges({
      accountKey: 'acc_sample',
      day: '2026-12-26',
      sinceSeq: 6,
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await createReadingStore(fakeApi(err('UNAVAILABLE')).api).dayChanges({
      accountKey: 'acc_sample',
      day: '2026-12-26',
      sinceSeq: 6,
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('searches with and without a cursor and validates the page shape', async () => {
  const { api, calls } = fakeApi(ok({ items: [storedEntry], hasMore: false }));
  const store = createReadingStore(api);
  const baseInput = {
    accountKey: 'acc_sample',
    query: '面',
    snapshotSeq: 7,
    limit: 20,
    cursor: null,
  };
  expect(await store.search(baseInput)).toStrictEqual(ok({ items: [storedEntry], hasMore: false }));
  expect(calls[0]).toStrictEqual({
    name: 'p1_search',
    args: {
      p_account_id: 'acc_sample',
      p_query: '面',
      p_limit: 20,
      p_snapshot: 7,
      p_cursor_day: null,
      p_cursor_has_time: false,
      p_cursor_time: null,
      p_cursor_seq: null,
    },
  });
  await store.search({
    ...baseInput,
    cursor: { day: '2026-12-26', hasTime: false, time: null, seq: 3 },
  });
  expect(calls[1]?.args).toStrictEqual({
    p_account_id: 'acc_sample',
    p_query: '面',
    p_limit: 20,
    p_snapshot: 7,
    p_cursor_day: '2026-12-26',
    p_cursor_has_time: false,
    p_cursor_time: null,
    p_cursor_seq: 3,
  });
  await store.search({
    ...baseInput,
    cursor: { day: '2026-12-26', hasTime: true, time: '08:10', seq: 3 },
  });
  expect(calls[2]?.args).toMatchObject({
    p_cursor_has_time: true,
    p_cursor_time: '08:10',
  });
  expect(await createReadingStore(fakeApi(ok({ items: [] })).api).search(baseInput)).toStrictEqual(
    err('UNAVAILABLE'),
  );
  expect(await createReadingStore(fakeApi(err('UNAVAILABLE')).api).search(baseInput)).toStrictEqual(
    err('UNAVAILABLE'),
  );
});
