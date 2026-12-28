import { expect, it } from 'vite-plus/test';
import type { AccountResponse } from '../../shared/contracts/identity.js';
import type { Entry } from '../../shared/contracts/journal.js';
import type { DayReadResponse } from '../../shared/contracts/reading.js';
import {
  applyAccount,
  applyChanges,
  applyNewer,
  applyOlder,
  beginNewer,
  beginOlder,
  beginRefresh,
  blockedState,
  failureMessage,
  formatDayHeading,
  initialFailure,
  initialTodayState,
  loadedState,
  loadingState,
  pageFailure,
  permissionBegin,
  permissionFailure,
  permissionSucceeded,
  sessionExpired,
  todayNavigationTitle,
} from './model.js';

const entry = (entryId: string, time: string | null = '08:00'): Entry => ({
  entryId,
  day: '2026-12-28',
  time,
  text: `text ${entryId}`,
  recordedAt: '2026-12-28T00:00:00.000Z',
  media: [],
});

const response = (
  items: readonly Entry[],
  overrides: Partial<DayReadResponse> = {},
): DayReadResponse => ({
  items: [...items],
  total: items.length,
  version: 'v_7',
  before: null,
  after: null,
  ...overrides,
});

const account: AccountResponse = {
  today: '2026-12-28',
  zone: 'Asia/Shanghai',
  displayName: null,
  dayCount: 1,
  latestDay: '2026-12-28',
  writeEnabled: true,
  revision: 2,
};

const failure = (code: Parameters<typeof failureMessage>[0]['code']) => ({
  code,
  retryable: false,
  requestId: null,
});

it('separates blocked, loading, empty, ready and error states', () => {
  const initial = initialTodayState();
  expect(initial).toMatchObject({ phase: 'loading', entries: [], scrollNonce: 0 });
  expect(blockedState('暂不可用')).toMatchObject({ phase: 'blocked', message: '暂不可用' });

  const loading = loadingState({ ...initial, before: 'b', pendingCount: 2 }, '2026-12-28');
  expect(loading).toMatchObject({
    phase: 'loading',
    day: '2026-12-28',
    entries: [],
    before: null,
    pendingCount: 0,
  });

  const empty = loadedState(loading, response([]));
  expect(empty).toMatchObject({ phase: 'empty', entries: [], version: 'v_7' });
  const ready = loadedState(loading, response([entry('e1')]), {
    entryId: 'e1',
    offset: 12,
  });
  expect(ready).toMatchObject({
    phase: 'ready',
    entries: [{ entryId: 'e1' }],
    scrollTarget: { entryId: 'e1', offset: 12 },
    scrollNonce: 1,
  });

  expect(initialFailure(ready, '加载失败')).toMatchObject({
    phase: 'error',
    message: '加载失败',
    entries: [],
    version: null,
  });
  expect(pageFailure(ready, '续载失败')).toMatchObject({
    phase: 'ready',
    pageError: '续载失败',
    entries: [{ entryId: 'e1' }],
  });
});

it('maps failures into distinct actionable messages', () => {
  expect(failureMessage(failure('SESSION_EXPIRED'))).toContain('会话已过期');
  expect(failureMessage(failure('FORBIDDEN'))).toContain('授权');
  expect(failureMessage(failure('UNAVAILABLE'))).toContain('网络');
  expect(failureMessage(failure('RATE_LIMITED'))).toContain('网络');
  expect(failureMessage(failure('CURSOR_STALE'))).toContain('重新加载');
  expect(failureMessage(failure('NOT_FOUND'))).toContain('没有找到');
  expect(failureMessage(failure('INVALID_INPUT'))).toContain('INVALID_INPUT');
});

it('loads older and newer windows without duplicates and rejects mixed snapshots', () => {
  const ready = loadedState(
    initialTodayState(),
    response([entry('e2'), entry('e3')], { before: 'before-2', after: 'after-3' }),
  );
  expect(beginOlder(ready)).toMatchObject({ loadingOlder: true });
  expect(beginOlder(beginOlder(ready)).loadingOlder).toBe(true);
  const older = applyOlder(
    ready,
    response([entry('e1'), entry('e2')], { before: null, after: 'ignored', total: 3 }),
  );
  expect(older.entries.map((item) => item.entryId)).toStrictEqual(['e1', 'e2', 'e3']);
  expect(older).toMatchObject({ before: null, after: 'after-3', loadingOlder: false });
  expect(applyOlder(ready, response([entry('e0')], { version: 'v_8' })).pageError).toContain(
    '重新加载',
  );

  expect(beginNewer(ready)).toMatchObject({ loadingNewer: true });
  expect(beginNewer(beginNewer(ready)).loadingNewer).toBe(true);
  const newer = applyNewer(
    ready,
    response([entry('e3'), entry('e4')], { before: 'ignored', after: 'after-4', total: 3 }),
  );
  expect(newer.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3', 'e4']);
  expect(newer).toMatchObject({ before: 'before-2', after: 'after-4', loadingNewer: false });
  expect(applyNewer(ready, response([entry('e4')], { version: 'v_8' })).pageError).toContain(
    '重新加载',
  );

  const blocked = blockedState('x');
  expect(beginOlder(blocked)).toBe(blocked);
  expect(beginNewer(blocked)).toBe(blocked);
  const noCursors = loadedState(initialTodayState(), response([entry('e1')]));
  expect(beginOlder(noCursors)).toBe(noCursors);
  expect(beginNewer(noCursors)).toBe(noCursors);
});

it('tracks new records against the reading snapshot and resets after refresh', () => {
  const ready = loadedState(initialTodayState(), response([entry('e1')]));
  const pending = applyChanges(ready, {
    addedCount: 2,
    firstAddedId: 'e2',
    version: 'v_9',
  });
  expect(pending).toMatchObject({ pendingCount: 2, pendingFirstId: 'e2', version: 'v_7' });
  expect(
    applyChanges(pending, {
      addedCount: 0,
      firstAddedId: null,
      version: 'v_9',
    }),
  ).toMatchObject({ pendingCount: 0, pendingFirstId: null, version: 'v_7' });
  expect(beginRefresh(pending)).toMatchObject({ refreshing: true, pendingCount: 2 });
  const refreshed = loadedState(pending, response([entry('e2'), entry('e3')], { version: 'v_9' }), {
    entryId: 'e2',
    offset: 0,
  });
  expect(refreshed).toMatchObject({
    pendingCount: 0,
    pendingFirstId: null,
    version: 'v_9',
    refreshing: false,
    scrollTarget: { entryId: 'e2', offset: 0 },
  });
});

it('applies account and permission state while keeping failed switches rolled back', () => {
  const state = loadedState(initialTodayState(), response([entry('e1')]));
  expect(applyAccount(state, account)).toMatchObject({
    writeEnabled: true,
    revision: 2,
  });
  const switching = permissionBegin({ ...state, writeEnabled: true, revision: 2 });
  expect(switching.switching).toBe(true);
  expect(permissionFailure(switching, '失败')).toMatchObject({
    switching: false,
    writeEnabled: true,
    revision: 2,
    permissionMessage: '失败',
  });
  expect(permissionSucceeded(switching, true, 3)).toMatchObject({
    writeEnabled: true,
    revision: 3,
    switching: false,
  });
  expect(permissionSucceeded(switching, false, 3).permissionMessage).toContain('历史记录保留');
});

it('clears private entries when the session expires', () => {
  const state = loadedState({ ...initialTodayState(), day: '2026-12-28' }, response([entry('e1')]));
  expect(sessionExpired(state)).toMatchObject({
    phase: 'blocked',
    authExpired: true,
    entries: [],
    day: '2026-12-28',
  });
});

it('formats the day header and switches the navigation title after scrolling', () => {
  expect(formatDayHeading('2026-12-28')).toBe('12月28日');
  expect(formatDayHeading('bad')).toBe('bad');
  expect(todayNavigationTitle('2026-12-28', false)).toBe('今天');
  expect(todayNavigationTitle('2026-12-28', true)).toBe('12月28日');
});
