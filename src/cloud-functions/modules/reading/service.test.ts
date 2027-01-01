import { expect, it } from 'vite-plus/test';
import { err, ok, type Result } from '../../../shared/result.js';
import type { ErrorCode } from '../../../shared/errors.js';
import type { CursorCodec, CursorPayload } from './cursor.js';
import type { DayWindow, ReadEntry, ReadingStore } from './ports.js';
import { readDay, readDayChanges, readMonth, searchEntries } from './service.js';
import type { ReadingDeps } from './service.js';

const resolved = <T>(value: T): Promise<T> => Promise.resolve(value);
const accountKey = 'acc_sample';

function readEntry(overrides: Partial<ReadEntry> = {}): ReadEntry {
  return {
    entryId: 'e_1',
    day: '2026-12-26',
    time: '08:10',
    text: '在楼下吃了一碗面。',
    recordedAt: '2026-12-27T00:20:00.000Z',
    seq: 7,
    media: [],
    ...overrides,
  };
}

function windowOf(overrides: Partial<DayWindow> = {}): DayWindow {
  return {
    items: [readEntry()],
    total: 1,
    hasBefore: false,
    hasAfter: false,
    ...overrides,
  };
}

interface FakeCursor {
  readonly codec: CursorCodec;
  readonly signed: CursorPayload[];
  readonly verified: string[];
  nextVerify: Result<CursorPayload, ErrorCode> | undefined;
}

function fakeCursor(): FakeCursor {
  const state: FakeCursor = {
    signed: [],
    verified: [],
    nextVerify: undefined,
    codec: {
      sign(payload) {
        state.signed.push(payload);
        return `cursor-${state.signed.length}`;
      },
      verify(token) {
        state.verified.push(token);
        return state.nextVerify ?? err('CURSOR_STALE');
      },
      filterHash: (value) => `filter:${value}`,
    },
  };
  return state;
}

function baseStore(overrides: Partial<ReadingStore> = {}): ReadingStore {
  return {
    currentVersion: () => resolved(ok(7)),
    monthDays: () => resolved(ok([{ day: '2026-12-26', count: 1 }])),
    dayWindow: () => resolved(ok(windowOf())),
    dayChanges: () => resolved(ok({ addedCount: 1, firstAddedId: 'e_1', committedSeq: 7 })),
    search: () => resolved(ok({ items: [readEntry()], hasMore: false })),
    ...overrides,
  };
}

function baseDeps(overrides: Partial<ReadingDeps> = {}): ReadingDeps {
  return {
    store: baseStore(),
    cursor: fakeCursor().codec,
    ...overrides,
  };
}

it('returns month marks for non-empty days', async () => {
  let received: { accountKey: string; month: string } | undefined;
  const result = await readMonth(
    baseDeps({
      store: baseStore({
        monthDays: (input) => {
          received = input;
          return resolved(ok([{ day: '2026-12-26', count: 2 }]));
        },
      }),
    }),
    { accountKey },
    { month: '2026-12' },
  );
  expect(result).toStrictEqual(ok({ days: [{ day: '2026-12-26', count: 2 }] }));
  expect(received).toStrictEqual({ accountKey, month: '2026-12' });
  expect(
    await readMonth(
      baseDeps({ store: baseStore({ monthDays: () => resolved(err('UNAVAILABLE')) }) }),
      { accountKey },
      { month: '2026-12' },
    ),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('reads a day window with default pagination, snapshot version and both cursors', async () => {
  let received: Parameters<ReadingStore['dayWindow']>[0] | undefined;
  const cursor = fakeCursor();
  const result = await readDay(
    baseDeps({
      cursor: cursor.codec,
      store: baseStore({
        dayWindow: (input) => {
          received = input;
          return resolved(
            ok(
              windowOf({
                items: [readEntry({ seq: 3 }), readEntry({ entryId: 'e_2', seq: 9, time: null })],
                total: 5,
                hasBefore: true,
                hasAfter: true,
              }),
            ),
          );
        },
      }),
    }),
    { accountKey },
    { day: '2026-12-26' },
  );
  expect(result).toStrictEqual(
    ok({
      items: [
        {
          entryId: 'e_1',
          day: '2026-12-26',
          time: '08:10',
          text: '在楼下吃了一碗面。',
          recordedAt: '2026-12-27T00:20:00.000Z',
          media: [],
        },
        {
          entryId: 'e_2',
          day: '2026-12-26',
          time: null,
          text: '在楼下吃了一碗面。',
          recordedAt: '2026-12-27T00:20:00.000Z',
          media: [],
        },
      ],
      total: 5,
      version: 'v_7',
      before: 'cursor-1',
      after: 'cursor-2',
    }),
  );
  expect(received).toStrictEqual({
    accountKey,
    day: '2026-12-26',
    snapshotSeq: 7,
    limit: 20,
    anchorId: null,
    cursor: null,
  });
  expect(cursor.signed).toStrictEqual([
    {
      kind: 'day',
      day: '2026-12-26',
      direction: 'before',
      accountKey,
      snapshotSeq: 7,
      time: '08:10',
      seq: 3,
    },
    {
      kind: 'day',
      day: '2026-12-26',
      direction: 'after',
      accountKey,
      snapshotSeq: 7,
      time: null,
      seq: 9,
    },
  ]);
});

it('passes an anchor and explicit limit without requesting a new snapshot', async () => {
  let received: Parameters<ReadingStore['dayWindow']>[0] | undefined;
  const result = await readDay(
    baseDeps({
      store: baseStore({
        dayWindow: (input) => {
          received = input;
          return resolved(ok(windowOf({ items: [], hasBefore: true, hasAfter: true })));
        },
      }),
    }),
    { accountKey },
    { day: '2026-12-26', anchorId: 'e_1', limit: 5 },
  );
  expect(result).toStrictEqual(
    ok({ items: [], total: 1, version: 'v_7', before: null, after: null }),
  );
  expect(received).toStrictEqual({
    accountKey,
    day: '2026-12-26',
    snapshotSeq: 7,
    limit: 5,
    anchorId: 'e_1',
    cursor: null,
  });
});

it('rejects stale, malformed or cross-account day cursors', async () => {
  const payload = {
    kind: 'day' as const,
    day: '2026-12-26',
    direction: 'after' as const,
    accountKey,
    snapshotSeq: 7,
    time: '08:10',
    seq: 3,
  };
  const cases: Array<Result<CursorPayload, ErrorCode>> = [
    err('CURSOR_STALE'),
    ok({ ...payload, kind: 'search' as const, filterHash: 'f' }),
    ok({ ...payload, accountKey: 'other' }),
    ok({ ...payload, day: '2026-12-27' }),
  ];
  for (const nextVerify of cases) {
    const cursor = fakeCursor();
    cursor.nextVerify = nextVerify;
    const result = await readDay(
      { store: baseStore(), cursor: cursor.codec },
      { accountKey },
      { day: '2026-12-26', cursor: 'c' },
    );
    expect(result).toStrictEqual(err('CURSOR_STALE'));
  }
});

it('continues a day window from a signed cursor and preserves the encoded snapshot', async () => {
  const cursor = fakeCursor();
  cursor.nextVerify = ok({
    kind: 'day',
    day: '2026-12-26',
    direction: 'before',
    accountKey,
    snapshotSeq: 4,
    time: null,
    seq: 2,
  });
  let received: Parameters<ReadingStore['dayWindow']>[0] | undefined;
  let currentVersionCalls = 0;
  const result = await readDay(
    baseDeps({
      cursor: cursor.codec,
      store: baseStore({
        currentVersion: () => {
          currentVersionCalls += 1;
          return resolved(ok(9));
        },
        dayWindow: (input) => {
          received = input;
          return resolved(ok(windowOf()));
        },
      }),
    }),
    { accountKey, committedSeq: 9 },
    { day: '2026-12-26', cursor: 'c', anchorId: 'e_ignored', limit: 1 },
  );
  expect(result).toStrictEqual(
    ok({
      items: [
        {
          entryId: 'e_1',
          day: '2026-12-26',
          time: '08:10',
          text: '在楼下吃了一碗面。',
          recordedAt: '2026-12-27T00:20:00.000Z',
          media: [],
        },
      ],
      total: 1,
      version: 'v_4',
      before: null,
      after: null,
    }),
  );
  expect(received).toStrictEqual({
    accountKey,
    day: '2026-12-26',
    snapshotSeq: 4,
    limit: 1,
    anchorId: null,
    cursor: { direction: 'before', hasTime: false, time: null, seq: 2 },
  });
  expect(currentVersionCalls).toBe(0);
});

it('preserves a known-time boundary when continuing a day cursor', async () => {
  const cursor = fakeCursor();
  cursor.nextVerify = ok({
    kind: 'day',
    day: '2026-12-26',
    direction: 'after',
    accountKey,
    snapshotSeq: 5,
    time: '08:10',
    seq: 3,
  });
  let received: Parameters<ReadingStore['dayWindow']>[0] | undefined;
  await readDay(
    baseDeps({
      cursor: cursor.codec,
      store: baseStore({
        dayWindow: (input) => {
          received = input;
          return resolved(ok(windowOf()));
        },
      }),
    }),
    { accountKey },
    { day: '2026-12-26', cursor: 'c' },
  );
  expect(received?.cursor).toStrictEqual({
    direction: 'after',
    hasTime: true,
    time: '08:10',
    seq: 3,
  });
  expect(received?.anchorId).toBeNull();
});

it('propagates day read data failures', async () => {
  expect(
    await readDay(
      baseDeps({ store: baseStore({ currentVersion: () => resolved(err('UNAVAILABLE')) }) }),
      { accountKey },
      { day: '2026-12-26' },
    ),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await readDay(
      baseDeps({ store: baseStore({ dayWindow: () => resolved(err('NOT_FOUND')) }) }),
      { accountKey },
      { day: '2026-12-26' },
    ),
  ).toStrictEqual(err('NOT_FOUND'));
});

it('reports day changes against a version and formats the current version', async () => {
  let received: { accountKey: string; day: string; sinceSeq: number } | undefined;
  const result = await readDayChanges(
    baseDeps({
      store: baseStore({
        dayChanges: (input) => {
          received = input;
          return resolved(ok({ addedCount: 2, firstAddedId: null, committedSeq: 12 }));
        },
      }),
    }),
    { accountKey },
    { day: '2026-12-26', sinceVersion: 'v_7' },
  );
  expect(result).toStrictEqual(ok({ addedCount: 2, firstAddedId: null, version: 'v_12' }));
  expect(received).toStrictEqual({ accountKey, day: '2026-12-26', sinceSeq: 7 });
  expect(
    await readDayChanges(
      baseDeps({ store: baseStore({ dayChanges: () => resolved(err('UNAVAILABLE')) }) }),
      { accountKey },
      { day: '2026-12-26', sinceVersion: 'v_7' },
    ),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('searches with a snapshot, default pagination and a next cursor', async () => {
  let received: Parameters<ReadingStore['search']>[0] | undefined;
  const cursor = fakeCursor();
  const result = await searchEntries(
    baseDeps({
      cursor: cursor.codec,
      store: baseStore({
        search: (input) => {
          received = input;
          return resolved(ok({ items: [readEntry({ seq: 9, time: null })], hasMore: true }));
        },
      }),
    }),
    { accountKey },
    { query: '面' },
  );
  expect(result).toStrictEqual(
    ok({
      items: [
        {
          entryId: 'e_1',
          day: '2026-12-26',
          time: null,
          text: '在楼下吃了一碗面。',
          recordedAt: '2026-12-27T00:20:00.000Z',
          media: [],
        },
      ],
      next: 'cursor-1',
    }),
  );
  expect(received).toStrictEqual({
    accountKey,
    query: '面',
    snapshotSeq: 7,
    limit: 20,
    cursor: null,
  });
  expect(cursor.signed).toStrictEqual([
    {
      kind: 'search',
      filterHash: 'filter:面',
      accountKey,
      snapshotSeq: 7,
      day: '2026-12-26',
      time: null,
      seq: 9,
    },
  ]);
});

it('uses the authenticated read session snapshot for a fresh search', async () => {
  let received: Parameters<ReadingStore['search']>[0] | undefined;
  let currentVersionCalls = 0;
  const result = await searchEntries(
    baseDeps({
      store: baseStore({
        currentVersion: () => {
          currentVersionCalls += 1;
          return resolved(ok(9));
        },
        search: (input) => {
          received = input;
          return resolved(ok({ items: [], hasMore: false }));
        },
      }),
    }),
    { accountKey, committedSeq: 6 },
    { query: '面' },
  );
  expect(result).toStrictEqual(ok({ items: [], next: null }));
  expect(received).toStrictEqual({
    accountKey,
    query: '面',
    snapshotSeq: 6,
    limit: 20,
    cursor: null,
  });
  expect(currentVersionCalls).toBe(0);
});

it('returns no next cursor when a page is complete or empty', async () => {
  const searches: Array<ReadingStore['search']> = [
    () => resolved(ok({ items: [], hasMore: true })),
    () => resolved(ok({ items: [readEntry()], hasMore: false })),
  ];
  for (const search of searches) {
    const result = await searchEntries(
      baseDeps({ store: baseStore({ search }) }),
      { accountKey },
      { query: '面', limit: 5 },
    );
    if (!result.ok) {
      throw new Error('expected success');
    }
    expect(result.value.next).toBeNull();
  }
});

it('rejects stale search cursors and propagates search failures', async () => {
  const payload = {
    kind: 'search' as const,
    filterHash: 'filter:面',
    accountKey,
    snapshotSeq: 7,
    day: '2026-12-26',
    time: '08:10',
    seq: 3,
  };
  const cases: Array<Result<CursorPayload, ErrorCode>> = [
    err('CURSOR_STALE'),
    ok({ ...payload, kind: 'day' as const, direction: 'after' as const }),
    ok({ ...payload, accountKey: 'other' }),
    ok({ ...payload, filterHash: 'filter:别的' }),
  ];
  for (const nextVerify of cases) {
    const cursor = fakeCursor();
    cursor.nextVerify = nextVerify;
    const result = await searchEntries(
      { store: baseStore(), cursor: cursor.codec },
      { accountKey },
      { query: '面', cursor: 'c' },
    );
    expect(result).toStrictEqual(err('CURSOR_STALE'));
  }
  expect(
    await searchEntries(
      baseDeps({ store: baseStore({ currentVersion: () => resolved(err('UNAVAILABLE')) }) }),
      { accountKey },
      { query: '面' },
    ),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(
    await searchEntries(
      baseDeps({ store: baseStore({ search: () => resolved(err('INVALID_INPUT')) }) }),
      { accountKey },
      { query: '面' },
    ),
  ).toStrictEqual(err('INVALID_INPUT'));
});

it('continues a search from a signed cursor without requesting a new snapshot', async () => {
  const cursor = fakeCursor();
  cursor.nextVerify = ok({
    kind: 'search',
    filterHash: 'filter:面',
    accountKey,
    snapshotSeq: 6,
    day: '2026-12-26',
    time: '08:10',
    seq: 3,
  });
  let received: Parameters<ReadingStore['search']>[0] | undefined;
  let currentVersionCalls = 0;
  const result = await searchEntries(
    baseDeps({
      cursor: cursor.codec,
      store: baseStore({
        currentVersion: () => {
          currentVersionCalls += 1;
          return resolved(ok(9));
        },
        search: (input) => {
          received = input;
          return resolved(ok({ items: [], hasMore: false }));
        },
      }),
    }),
    { accountKey, committedSeq: 9 },
    { query: '面', cursor: 'c', limit: 5 },
  );
  expect(result).toStrictEqual(ok({ items: [], next: null }));
  expect(received).toStrictEqual({
    accountKey,
    query: '面',
    snapshotSeq: 6,
    limit: 5,
    cursor: { day: '2026-12-26', hasTime: true, time: '08:10', seq: 3 },
  });
  expect(currentVersionCalls).toBe(0);
});

it('preserves a null-time search boundary through cursor decoding', async () => {
  const cursor = fakeCursor();
  cursor.nextVerify = ok({
    kind: 'search',
    filterHash: 'filter:面',
    accountKey,
    snapshotSeq: 6,
    day: '2026-12-26',
    time: null,
    seq: 3,
  });
  let received: Parameters<ReadingStore['search']>[0] | undefined;
  await searchEntries(
    baseDeps({
      cursor: cursor.codec,
      store: baseStore({
        search: (input) => {
          received = input;
          return resolved(ok({ items: [], hasMore: false }));
        },
      }),
    }),
    { accountKey },
    { query: '面', cursor: 'c' },
  );
  expect(received?.cursor).toStrictEqual({
    day: '2026-12-26',
    hasTime: false,
    time: null,
    seq: 3,
  });
});
