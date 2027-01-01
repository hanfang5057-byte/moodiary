import { expect, it } from 'vite-plus/test';
import type {
  AccountResponse,
  SessionRequest,
  SessionResponse,
} from '../../shared/contracts/identity.js';
import type { Entry } from '../../shared/contracts/journal.js';
import type {
  DayChangesRequest,
  DayChangesResponse,
  DayReadRequest,
  DayReadResponse,
} from '../../shared/contracts/reading.js';
import { isRetryableError, type ErrorCode } from '../../shared/errors.js';
import type { ApiResult } from '../api-client.js';
import type { ReadingPosition } from './position.js';
import { TODAY_PAGE_SIZE, TodayController, type TodayApi } from './today-controller.js';

const accountKey = '11111111-1111-4111-8111-111111111111';

const session: SessionResponse = {
  token: 'reader-token',
  expiresAt: '2026-12-28T02:00:00.000Z',
  accountKey,
  zone: 'Asia/Shanghai',
  today: '2026-12-28',
};

const account: AccountResponse = {
  today: '2026-12-28',
  zone: 'Asia/Shanghai',
  displayName: null,
  dayCount: 3,
  latestDay: '2026-12-28',
};

const entry = (entryId: string, time: string | null = '08:00'): Entry => ({
  entryId,
  day: '2026-12-28',
  time,
  text: `text ${entryId}`,
  recordedAt: '2026-12-28T00:00:00.000Z',
  media: [],
});

function ok<T>(value: T): ApiResult<T> {
  return { ok: true, value };
}

function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolution) => {
    resolve = resolution;
  });
  return {
    promise,
    resolve(value) {
      resolve?.(value);
    },
  };
}

function fail<T>(code: ErrorCode): ApiResult<T> {
  return {
    ok: false,
    error: { code, retryable: isRetryableError(code), requestId: null },
  };
}

function dayRead(
  items: readonly Entry[] = [entry('e2'), entry('e3')],
  overrides: Partial<DayReadResponse> = {},
): DayReadResponse {
  return {
    items: [...items],
    total: items.length,
    version: 'v_7',
    before: 'b',
    after: 'a',
    ...overrides,
  };
}

function makeApi() {
  const state = {
    token: '',
    accountCalls: 0,
    dayRequests: [] as DayReadRequest[],
    changeRequests: [] as DayChangesRequest[],
    account: (): Promise<ApiResult<AccountResponse>> => Promise.resolve(ok(account)),
    day: (_input: DayReadRequest): Promise<ApiResult<DayReadResponse>> =>
      Promise.resolve(ok(dayRead())),
    changes: (_input: DayChangesRequest): Promise<ApiResult<DayChangesResponse>> =>
      Promise.resolve(ok({ addedCount: 0, firstAddedId: null, version: 'v_8' })),
  };
  const api: TodayApi = {
    setToken(token) {
      state.token = token;
    },
    createSession: (_input: SessionRequest) => Promise.resolve(ok(session)),
    downloadMedia: () => Promise.resolve(fail('UNAVAILABLE')),
    readAccount() {
      state.accountCalls += 1;
      return state.account();
    },
    readDay(input) {
      state.dayRequests.push(input);
      return state.day(input);
    },
    readDayChanges(input) {
      state.changeRequests.push(input);
      return state.changes(input);
    },
  };
  return { api, state };
}

function makePositions() {
  const positions = new Map<string, ReadingPosition>();
  return {
    positions,
    store: {
      read(accountKeyValue: string, day: string): ReadingPosition | null {
        return positions.get(positionKey(accountKeyValue, day)) ?? null;
      },
      write(accountKeyValue: string, day: string, position: ReadingPosition) {
        positions.set(positionKey(accountKeyValue, day), position);
      },
      clear(accountKeyValue: string, day: string) {
        positions.delete(positionKey(accountKeyValue, day));
      },
    },
  };
}

function positionKey(accountKeyValue: string, day: string): string {
  return `${accountKeyValue}:${day}`;
}

function create() {
  const { api, state } = makeApi();
  const { positions, store } = makePositions();
  return {
    controller: new TodayController({
      api,
      positions: store,
    }),
    state,
    positions,
  };
}

it('loads today from the session and keeps the base state on failure', async () => {
  const { controller, state } = create();
  expect(await controller.retry()).toMatchObject({
    phase: 'blocked',
    entries: [],
  });

  const loaded = await controller.start(session);
  expect(state.accountCalls).toBe(0);
  expect(state.token).toBe('reader-token');
  expect(state.dayRequests).toStrictEqual([{ day: '2026-12-28', limit: TODAY_PAGE_SIZE }]);
  expect(loaded).toMatchObject({
    phase: 'ready',
    day: '2026-12-28',
    version: 'v_7',
    before: 'b',
    after: 'a',
    entries: [{ entryId: 'e2' }, { entryId: 'e3' }],
  });

  controller.forgetSession();
  expect(state.token).toBe('');
  const forgotten = controller.getState();
  expect(await controller.onForeground()).toBe(forgotten);
  expect(await controller.retry()).toMatchObject({ phase: 'blocked' });
});

it('restores a saved anchor and falls back to the first page when it is gone', async () => {
  const { controller, state, positions } = create();
  positions.set(`${accountKey}:2026-12-28`, { entryId: 'e2', offset: 24 });
  const loaded = await controller.start(session);
  expect(state.dayRequests[0]).toStrictEqual({
    day: '2026-12-28',
    anchorId: 'e2',
    limit: TODAY_PAGE_SIZE,
  });
  expect(loaded.scrollTarget).toStrictEqual({ entryId: 'e2', offset: 24 });
  expect(loaded.scrollNonce).toBe(1);

  const missing = create();
  missing.positions.set(`${accountKey}:2026-12-28`, { entryId: 'gone', offset: 0 });
  missing.state.day = (input) =>
    Promise.resolve(input.anchorId === 'gone' ? fail('NOT_FOUND') : ok(dayRead()));
  const fallback = await missing.controller.start(session);
  expect(missing.state.dayRequests).toStrictEqual([
    { day: '2026-12-28', anchorId: 'gone', limit: TODAY_PAGE_SIZE },
    { day: '2026-12-28', limit: TODAY_PAGE_SIZE },
  ]);
  expect(missing.positions.has(`${accountKey}:2026-12-28`)).toBe(false);
  expect(fallback.scrollTarget).toBeNull();
});

it('reports account and anchor failures without exposing stale entries', async () => {
  const dayFailure = create();
  dayFailure.state.day = () => Promise.resolve(fail('UNAVAILABLE'));
  expect(await dayFailure.controller.start(session)).toMatchObject({
    phase: 'error',
    entries: [],
  });
  expect(dayFailure.controller.getState().message).toContain('网络');

  const dayExpired = create();
  dayExpired.state.day = () => Promise.resolve(fail('SESSION_EXPIRED'));
  expect(await dayExpired.controller.start(session)).toMatchObject({
    phase: 'blocked',
    authExpired: true,
  });

  const accountFailure = create();
  accountFailure.state.account = () => Promise.resolve(fail('UNAVAILABLE'));
  expect(await accountFailure.controller.start(session, '2026-12-29')).toMatchObject({
    phase: 'error',
  });
  accountFailure.state.account = () => Promise.resolve(fail('UNAVAILABLE'));
  expect(await accountFailure.controller.onForeground()).toMatchObject({ phase: 'error' });
  accountFailure.state.account = () => Promise.resolve(fail('SESSION_EXPIRED'));
  expect(await accountFailure.controller.start(session, '2026-12-29')).toMatchObject({
    phase: 'blocked',
    authExpired: true,
  });

  const anchorFailure = create();
  anchorFailure.positions.set(`${accountKey}:2026-12-28`, { entryId: 'e2', offset: 0 });
  anchorFailure.state.day = (input) =>
    Promise.resolve(input.anchorId === undefined ? ok(dayRead()) : fail('UNAVAILABLE'));
  expect(await anchorFailure.controller.start(session)).toMatchObject({ phase: 'error' });
  expect(anchorFailure.positions.has(`${accountKey}:2026-12-28`)).toBe(true);
});

it('drops stale account and day responses after a session or page change', async () => {
  const staleAccount = create();
  const accountGate = deferred<ApiResult<AccountResponse>>();
  staleAccount.state.account = () => accountGate.promise;
  const pendingStart = staleAccount.controller.start(session, '2026-12-29');
  staleAccount.controller.forgetSession();
  accountGate.resolve(ok(account));
  expect(await pendingStart).toMatchObject({ phase: 'loading' });
  expect(staleAccount.state.dayRequests).toStrictEqual([]);

  const staleAnchor = create();
  staleAnchor.positions.set(`${accountKey}:2026-12-28`, { entryId: 'e2', offset: 0 });
  const anchorGate = deferred<ApiResult<DayReadResponse>>();
  staleAnchor.state.day = () => anchorGate.promise;
  const pendingAnchor = staleAnchor.controller.start(session);
  await Promise.resolve();
  await Promise.resolve();
  staleAnchor.controller.forgetSession();
  anchorGate.resolve(ok(dayRead()));
  expect(await pendingAnchor).toMatchObject({ phase: 'loading', entries: [] });

  const staleDay = create();
  let first = true;
  const dayGate = deferred<ApiResult<DayReadResponse>>();
  staleDay.state.day = () => {
    if (first) {
      first = false;
      return dayGate.promise;
    }
    return Promise.resolve(ok(dayRead([entry('new')], { version: 'v_8' })));
  };
  const firstStart = staleDay.controller.start(session);
  await Promise.resolve();
  await Promise.resolve();
  const retry = staleDay.controller.retry();
  expect(await retry).toMatchObject({ version: 'v_8' });
  dayGate.resolve(ok(dayRead()));
  expect(await firstStart).toMatchObject({ version: 'v_8' });
});

it('updates on foreground, refreshes the account and detects new records', async () => {
  const { controller, state } = create();
  await controller.start(session);

  state.account = () => Promise.resolve(fail('UNAVAILABLE'));
  const degraded = await controller.onForeground();
  expect(degraded.phase).toBe('ready');
  expect(degraded.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  expect(degraded.pageError).toContain('网络');
  state.account = () => Promise.resolve(ok(account));
  await controller.onForeground();

  state.changes = () => Promise.resolve(ok({ addedCount: 1, firstAddedId: 'e4', version: 'v_8' }));
  expect(await controller.onForeground()).toMatchObject({
    pendingCount: 1,
    pendingFirstId: 'e4',
  });
  expect(state.changeRequests[0]).toStrictEqual({
    day: '2026-12-28',
    sinceVersion: 'v_7',
  });
  state.changes = () => Promise.resolve(fail('UNAVAILABLE'));
  const failedChanges = await controller.checkChanges();
  expect(failedChanges).toMatchObject({
    pendingCount: 1,
    changeError: '网络暂时不可用，请稍后重试。',
  });
  expect(failedChanges.pageError).toContain('网络');
  expect(failedChanges.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
  state.changes = () => Promise.resolve(fail('UNAVAILABLE'));
  expect(await controller.checkChanges()).toBe(failedChanges);
  state.changes = () => Promise.resolve(ok({ addedCount: 1, firstAddedId: 'e4', version: 'v_8' }));
  const recoveredChanges = await controller.checkChanges();
  expect(recoveredChanges).toMatchObject({
    pendingCount: 1,
    pendingFirstId: 'e4',
    changeError: '',
  });
  expect(recoveredChanges.pageError).toContain('网络');
  expect(recoveredChanges).not.toBe(failedChanges);
  state.changes = () => Promise.resolve(fail('SESSION_EXPIRED'));
  expect(await controller.checkChanges()).toMatchObject({
    phase: 'blocked',
    authExpired: true,
    entries: [],
  });

  const nextDay = create();
  await nextDay.controller.start(session);
  nextDay.state.account = () => Promise.resolve(ok({ ...account, today: '2026-12-29' }));
  nextDay.state.day = () => Promise.resolve(ok(dayRead([entry('next')], { version: 'v_8' })));
  const switched = await nextDay.controller.onForeground();
  expect(switched).toMatchObject({ day: '2026-12-29', version: 'v_8' });
  expect(nextDay.state.changeRequests).toStrictEqual([]);
});

it('ignores a foreground response whose page load was superseded', async () => {
  const { controller, state } = create();
  await controller.start(session);
  const gate = deferred<ApiResult<AccountResponse>>();
  state.account = () => gate.promise;
  const foreground = controller.onForeground();
  controller.forgetSession();
  gate.resolve(ok(account));
  const settled = await foreground;
  expect(settled.phase).toBe('ready');
  expect(settled.entries.map((item) => item.entryId)).toStrictEqual(['e2', 'e3']);
});

it('loads older and newer windows, guards duplicates and reports page failures', async () => {
  const { controller, state } = create();
  await controller.start(session);
  state.day = (input) =>
    Promise.resolve(
      ok(
        input.cursor === 'b'
          ? dayRead([entry('e1'), entry('e2')], { before: null })
          : dayRead([entry('e3'), entry('e4')], { after: 'a2' }),
      ),
    );
  const older = await controller.loadOlder();
  expect(older.entries.map((item) => item.entryId)).toStrictEqual(['e1', 'e2', 'e3']);
  expect(older).toMatchObject({ before: null, after: 'a', loadingOlder: false });
  expect(await controller.loadOlder()).toBe(older);

  const newer = await controller.loadNewer();
  expect(newer.entries.map((item) => item.entryId)).toStrictEqual(['e1', 'e2', 'e3', 'e4']);
  expect(newer.after).toBe('a2');

  const failure = create();
  await failure.controller.start(session);
  failure.state.day = () => Promise.resolve(fail('UNAVAILABLE'));
  expect((await failure.controller.loadOlder()).pageError).toContain('网络');
  expect((await failure.controller.loadNewer()).pageError).toContain('网络');
  failure.controller.forgetSession();
  expect(await failure.controller.loadOlder()).toMatchObject({ phase: 'ready' });
  expect(await failure.controller.loadNewer()).toMatchObject({ phase: 'ready' });

  const busy = create();
  await busy.controller.start(session);
  const olderGate = deferred<ApiResult<DayReadResponse>>();
  const newerGate = deferred<ApiResult<DayReadResponse>>();
  busy.state.day = (input) => (input.cursor === 'b' ? olderGate.promise : newerGate.promise);
  const loadingOlder = busy.controller.loadOlder();
  expect(await busy.controller.loadOlder()).toMatchObject({ loadingOlder: true });
  const loadingNewer = busy.controller.loadNewer();
  expect(await busy.controller.loadNewer()).toMatchObject({ loadingNewer: true });
  olderGate.resolve(ok(dayRead([entry('e1')], { before: null })));
  newerGate.resolve(ok(dayRead([entry('e4')], { after: null })));
  await loadingOlder;
  await loadingNewer;
});

it('keeps paging and refresh locks when a poll fails', async () => {
  const { controller, state } = create();
  await controller.start(session);
  state.changes = () => Promise.resolve(ok({ addedCount: 1, firstAddedId: 'e4', version: 'v_8' }));
  await controller.checkChanges();
  const olderGate = deferred<ApiResult<DayReadResponse>>();
  const newerGate = deferred<ApiResult<DayReadResponse>>();
  const refreshGate = deferred<ApiResult<DayReadResponse>>();
  state.day = (input) => {
    if (input.cursor === 'b') return olderGate.promise;
    if (input.cursor === 'a') return newerGate.promise;
    return refreshGate.promise;
  };
  const older = controller.loadOlder();
  const newer = controller.loadNewer();
  const refresh = controller.refreshNew();
  expect(controller.getState()).toMatchObject({
    loadingOlder: true,
    loadingNewer: true,
    refreshing: true,
  });
  state.changes = () => Promise.resolve(fail('UNAVAILABLE'));
  const failed = await controller.checkChanges();
  expect(failed).toMatchObject({
    loadingOlder: true,
    loadingNewer: true,
    refreshing: true,
    changeError: '网络暂时不可用，请稍后重试。',
  });
  const requests = state.dayRequests.length;
  expect(await controller.loadOlder()).toBe(failed);
  expect(await controller.loadNewer()).toBe(failed);
  expect(await controller.refreshNew()).toBe(failed);
  expect(state.dayRequests).toHaveLength(requests);
  olderGate.resolve(ok(dayRead([entry('e1')], { before: null })));
  newerGate.resolve(ok(dayRead([entry('e4')], { after: null })));
  refreshGate.resolve(
    ok(dayRead([entry('e4'), entry('e5')], { version: 'v_9', before: null, after: null })),
  );
  await Promise.all([older, newer, refresh]);
  expect(controller.getState()).toMatchObject({
    loadingOlder: false,
    loadingNewer: false,
    refreshing: false,
    version: 'v_9',
  });
});

it('keeps the latest polling request and ignores older out-of-order responses', async () => {
  const { controller, state } = create();
  await controller.start(session);
  const first = deferred<ApiResult<DayChangesResponse>>();
  const second = deferred<ApiResult<DayChangesResponse>>();
  let calls = 0;
  state.changes = () => {
    calls += 1;
    return calls === 1 ? first.promise : second.promise;
  };
  const older = controller.checkChanges();
  const newer = controller.checkChanges();
  second.resolve(ok({ addedCount: 2, firstAddedId: 'e4', version: 'v_9' }));
  expect(await newer).toMatchObject({ pendingCount: 2, pendingFirstId: 'e4' });
  first.resolve(ok({ addedCount: 1, firstAddedId: 'e4', version: 'v_8' }));
  expect(await older).toMatchObject({ pendingCount: 2, pendingFirstId: 'e4' });
});

it('records and clears polling errors on an empty day without wiping page errors', async () => {
  const { controller, state } = create();
  state.day = () =>
    Promise.resolve(ok(dayRead([], { before: null, after: null, version: 'v_7', total: 0 })));
  await controller.start(session);
  expect(controller.getState().phase).toBe('empty');
  state.changes = () => Promise.resolve(fail('UNAVAILABLE'));
  const failed = await controller.checkChanges();
  expect(failed).toMatchObject({
    phase: 'empty',
    changeError: '网络暂时不可用，请稍后重试。',
  });
  state.changes = () => Promise.resolve(ok({ addedCount: 0, firstAddedId: null, version: 'v_8' }));
  expect(await controller.checkChanges()).toMatchObject({ phase: 'empty', changeError: '' });

  const paging = create();
  await paging.controller.start(session);
  paging.state.day = () => Promise.resolve(fail('UNAVAILABLE'));
  expect((await paging.controller.loadOlder()).pageError).toContain('网络');
  paging.state.changes = () =>
    Promise.resolve(ok({ addedCount: 0, firstAddedId: null, version: 'v_8' }));
  const checked = await paging.controller.checkChanges();
  expect(checked.pageError).toContain('网络');
  expect(checked.changeError).toBe('');
});

it('discards paged responses after the day changes', async () => {
  const olderCase = create();
  await olderCase.controller.start(session);
  const olderGate = deferred<ApiResult<DayReadResponse>>();
  let first = true;
  olderCase.state.day = () => {
    if (first) {
      first = false;
      return olderGate.promise;
    }
    return Promise.resolve(ok(dayRead([entry('new')], { version: 'v_8' })));
  };
  const older = olderCase.controller.loadOlder();
  olderCase.state.account = () => Promise.resolve(ok({ ...account, today: '2026-12-29' }));
  await olderCase.controller.onForeground();
  olderGate.resolve(ok(dayRead([entry('e1')])));
  expect(await older).toMatchObject({ day: '2026-12-29' });

  const newerCase = create();
  await newerCase.controller.start(session);
  const newerGate = deferred<ApiResult<DayReadResponse>>();
  first = true;
  newerCase.state.day = () => {
    if (first) {
      first = false;
      return newerGate.promise;
    }
    return Promise.resolve(ok(dayRead([entry('new')], { version: 'v_8' })));
  };
  const newer = newerCase.controller.loadNewer();
  newerCase.state.account = () => Promise.resolve(ok({ ...account, today: '2026-12-29' }));
  await newerCase.controller.onForeground();
  newerGate.resolve(ok(dayRead([entry('e4')])));
  expect(await newer).toMatchObject({ day: '2026-12-29' });
});

it('checks changes only for loaded snapshots and ignores stale checks', async () => {
  const { controller, state } = create();
  expect(await controller.checkChanges()).toMatchObject({ phase: 'loading' });
  await controller.start(session);
  const gate = deferred<ApiResult<DayChangesResponse>>();
  state.changes = () => gate.promise;
  const checking = controller.checkChanges();
  state.day = () => Promise.resolve(ok(dayRead([entry('fresh')], { version: 'v_8' })));
  await controller.retry();
  gate.resolve(ok({ addedCount: 2, firstAddedId: 'e9', version: 'v_9' }));
  expect(await checking).toMatchObject({ version: 'v_8', pendingCount: 0 });

  const dayChanged = create();
  await dayChanged.controller.start(session);
  const changeGate = deferred<ApiResult<DayChangesResponse>>();
  dayChanged.state.changes = () => changeGate.promise;
  const pending = dayChanged.controller.checkChanges();
  dayChanged.state.account = () => Promise.resolve(ok({ ...account, today: '2026-12-29' }));
  dayChanged.state.day = () => Promise.resolve(ok(dayRead([entry('next')], { version: 'v_8' })));
  await dayChanged.controller.onForeground();
  changeGate.resolve(ok({ addedCount: 1, firstAddedId: 'e9', version: 'v_9' }));
  expect(await pending).toMatchObject({ day: '2026-12-29', pendingCount: 0 });

  const failed = create();
  failed.state.day = () => Promise.resolve(fail('UNAVAILABLE'));
  await failed.controller.start(session);
  expect(await failed.controller.checkChanges()).toMatchObject({ phase: 'error' });
});

it('refreshes to the first added record from a new snapshot', async () => {
  const { controller, state } = create();
  await controller.start(session);
  expect(await controller.refreshNew()).toMatchObject({ pendingCount: 0 });
  state.changes = () => Promise.resolve(ok({ addedCount: 2, firstAddedId: 'e4', version: 'v_9' }));
  await controller.checkChanges();
  state.day = () =>
    Promise.resolve(
      ok(dayRead([entry('e4'), entry('e5')], { version: 'v_9', before: null, after: null })),
    );
  const refreshed = await controller.refreshNew();
  expect(state.dayRequests.at(-1)).toStrictEqual({
    day: '2026-12-28',
    anchorId: 'e4',
    limit: TODAY_PAGE_SIZE,
  });
  expect(refreshed).toMatchObject({
    pendingCount: 0,
    refreshing: false,
    version: 'v_9',
    scrollTarget: { entryId: 'e4', offset: 0 },
  });

  const withoutId = create();
  await withoutId.controller.start(session);
  withoutId.state.changes = () =>
    Promise.resolve(ok({ addedCount: 1, firstAddedId: null, version: 'v_8' }));
  await withoutId.controller.checkChanges();
  withoutId.state.day = () => Promise.resolve(ok(dayRead([entry('e4')], { version: 'v_8' })));
  const refreshedWithoutId = await withoutId.controller.refreshNew();
  expect(withoutId.state.dayRequests.at(-1)).toStrictEqual({
    day: '2026-12-28',
    limit: TODAY_PAGE_SIZE,
  });
  expect(refreshedWithoutId.scrollTarget).toBeNull();

  const failed = create();
  await failed.controller.start(session);
  failed.state.changes = () =>
    Promise.resolve(ok({ addedCount: 1, firstAddedId: 'e4', version: 'v_8' }));
  await failed.controller.checkChanges();
  failed.state.day = () => Promise.resolve(fail('UNAVAILABLE'));
  expect(await failed.controller.refreshNew()).toMatchObject({
    pendingCount: 1,
    refreshing: false,
  });
  expect(failed.controller.getState().pageError).toContain('网络');

  const expired = create();
  await expired.controller.start(session);
  expired.state.changes = () =>
    Promise.resolve(ok({ addedCount: 1, firstAddedId: 'e4', version: 'v_8' }));
  await expired.controller.checkChanges();
  expired.state.day = () => Promise.resolve(fail('SESSION_EXPIRED'));
  expect(await expired.controller.refreshNew()).toMatchObject({
    phase: 'blocked',
    authExpired: true,
  });
});

it('discards a refresh response after the day changes', async () => {
  const { controller, state } = create();
  await controller.start(session);
  state.changes = () => Promise.resolve(ok({ addedCount: 1, firstAddedId: 'e4', version: 'v_8' }));
  await controller.checkChanges();
  const refreshGate = deferred<ApiResult<DayReadResponse>>();
  let first = true;
  state.day = () => {
    if (first) {
      first = false;
      return refreshGate.promise;
    }
    return Promise.resolve(ok(dayRead([entry('next')], { version: 'v_8' })));
  };
  const refreshing = controller.refreshNew();
  state.account = () => Promise.resolve(ok({ ...account, today: '2026-12-29' }));
  await controller.onForeground();
  refreshGate.resolve(ok(dayRead([entry('e4')], { version: 'v_8' })));
  expect(await refreshing).toMatchObject({ day: '2026-12-29' });
});

it('remembers only loaded entries with clamped offsets', async () => {
  const { controller, positions } = create();
  controller.rememberPosition('e2', 10);
  expect(positions.size).toBe(0);
  await controller.start(session);
  controller.rememberPosition('e2', -10.4);
  expect(positions.get(`${accountKey}:2026-12-28`)).toStrictEqual({
    entryId: 'e2',
    offset: -10,
  });
  controller.rememberPosition('unknown', 0);
  expect(positions.get(`${accountKey}:2026-12-28`)).toStrictEqual({
    entryId: 'e2',
    offset: -10,
  });
  controller.rememberPosition('e3', 500_000);
  expect(positions.get(`${accountKey}:2026-12-28`)).toStrictEqual({
    entryId: 'e3',
    offset: 100_000,
  });
});

it('drops paged and change responses after the session is replaced', async () => {
  const olderCase = create();
  await olderCase.controller.start(session);
  const olderGate = deferred<ApiResult<DayReadResponse>>();
  olderCase.state.day = (input) =>
    input.cursor === 'b' ? olderGate.promise : Promise.resolve(ok(dayRead()));
  const older = olderCase.controller.loadOlder();
  olderCase.state.changes = () => Promise.resolve(fail('SESSION_EXPIRED'));
  await olderCase.controller.checkChanges();
  olderGate.resolve(ok(dayRead([entry('e1')], { before: null })));
  expect(await older).toMatchObject({ phase: 'blocked', authExpired: true, entries: [] });

  const changesCase = create();
  await changesCase.controller.start(session);
  const changeGate = deferred<ApiResult<DayChangesResponse>>();
  changesCase.state.changes = () => changeGate.promise;
  const changes = changesCase.controller.checkChanges();
  await changesCase.controller.retry();
  changeGate.resolve(ok({ addedCount: 4, firstAddedId: 'e9', version: 'v_9' }));
  expect(await changes).toMatchObject({ pendingCount: 0, version: 'v_7' });
});

it('ignores a second refresh while one is already in flight', async () => {
  const { controller, state } = create();
  await controller.start(session);
  state.changes = () => Promise.resolve(ok({ addedCount: 1, firstAddedId: 'e4', version: 'v_8' }));
  await controller.checkChanges();
  const refreshGate = deferred<ApiResult<DayReadResponse>>();
  state.day = () => refreshGate.promise;
  const first = controller.refreshNew();
  expect((await controller.refreshNew()).refreshing).toBe(true);
  refreshGate.resolve(ok(dayRead([entry('e4')], { version: 'v_8' })));
  await first;
  expect(state.dayRequests).toHaveLength(2);
});

it('keeps the original window stable when a record arrives during paging', async () => {
  const { controller, state } = create();
  await controller.start(session);
  const olderGate = deferred<ApiResult<DayReadResponse>>();
  state.day = (input) => {
    if (input.cursor === 'b') return olderGate.promise;
    if (input.anchorId === 'e4') {
      return Promise.resolve(
        ok(dayRead([entry('e4')], { version: 'v_8', before: null, after: null, total: 1 })),
      );
    }
    return Promise.resolve(ok(dayRead([entry('e2'), entry('e3')])));
  };
  const loading = controller.loadOlder();
  olderGate.resolve(ok(dayRead([entry('e1')], { before: null, total: 3 })));
  const older = await loading;
  expect(older.entries.map((item) => item.entryId)).toStrictEqual(['e1', 'e2', 'e3']);
  expect(older).toMatchObject({ version: 'v_7', pendingCount: 0 });

  state.changes = () => Promise.resolve(ok({ addedCount: 1, firstAddedId: 'e4', version: 'v_8' }));
  const checked = await controller.onForeground();
  expect(checked).toMatchObject({
    version: 'v_7',
    pendingCount: 1,
    pendingFirstId: 'e4',
  });
  expect(checked.entries.map((item) => item.entryId)).toStrictEqual(['e1', 'e2', 'e3']);

  const refreshed = await controller.refreshNew();
  expect(state.dayRequests.at(-1)).toStrictEqual({
    day: '2026-12-28',
    anchorId: 'e4',
    limit: TODAY_PAGE_SIZE,
  });
  expect(refreshed).toMatchObject({
    version: 'v_8',
    pendingCount: 0,
    scrollTarget: { entryId: 'e4', offset: 0 },
  });
  expect(refreshed.entries.map((item) => item.entryId)).toStrictEqual(['e4']);
});
