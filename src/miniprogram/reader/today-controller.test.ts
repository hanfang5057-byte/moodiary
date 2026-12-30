import { expect, it } from 'vite-plus/test';
import type {
  AccountResponse,
  PermissionRequest,
  PermissionResponse,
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
  writeEnabled: false,
  revision: 0,
};

const account: AccountResponse = {
  today: '2026-12-28',
  zone: 'Asia/Shanghai',
  displayName: null,
  dayCount: 3,
  latestDay: '2026-12-28',
  writeEnabled: true,
  revision: 2,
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
    permissionRequests: [] as PermissionRequest[],
    account: (): Promise<ApiResult<AccountResponse>> => Promise.resolve(ok(account)),
    day: (_input: DayReadRequest): Promise<ApiResult<DayReadResponse>> =>
      Promise.resolve(ok(dayRead())),
    changes: (_input: DayChangesRequest): Promise<ApiResult<DayChangesResponse>> =>
      Promise.resolve(ok({ addedCount: 0, firstAddedId: null, version: 'v_8' })),
    permission: (_input: PermissionRequest): Promise<ApiResult<PermissionResponse>> =>
      Promise.resolve(ok({ writeEnabled: true, revision: 3 })),
  };
  const api: TodayApi = {
    setToken(token) {
      state.token = token;
    },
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
    setPermission(input) {
      state.permissionRequests.push(input);
      return state.permission(input);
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
  const saved = new Map<string, PermissionRequest>();
  return {
    controller: new TodayController({
      api,
      positions: store,
      permissions: {
        read: (key) => ({ ok: true, value: saved.get(key) ?? null }),
        save(key, request) {
          saved.set(key, request);
          return true;
        },
        clear(key) {
          saved.delete(key);
        },
      },
    }),
    state,
    positions,
  };
}

it('loads today from the account and keeps the base state on failure', async () => {
  const { controller, state } = create();
  expect(await controller.retry()).toMatchObject({
    phase: 'blocked',
    entries: [],
  });

  const loaded = await controller.start(session);
  expect(state.token).toBe('reader-token');
  expect(state.dayRequests).toStrictEqual([{ day: '2026-12-28', limit: TODAY_PAGE_SIZE }]);
  expect(loaded).toMatchObject({
    phase: 'ready',
    day: '2026-12-28',
    version: 'v_7',
    before: 'b',
    after: 'a',
    writeEnabled: true,
    revision: 2,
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
  expect(await accountFailure.controller.start(session)).toMatchObject({ phase: 'error' });
  accountFailure.state.account = () => Promise.resolve(fail('UNAVAILABLE'));
  expect(await accountFailure.controller.onForeground()).toMatchObject({ phase: 'error' });
  accountFailure.state.account = () => Promise.resolve(fail('SESSION_EXPIRED'));
  expect(await accountFailure.controller.start(session)).toMatchObject({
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
  const pendingStart = staleAccount.controller.start(session);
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
  expect(await controller.checkChanges()).toMatchObject({ pendingCount: 1 });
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

it('switches permission with the current revision and re-reads on conflicts', async () => {
  const { controller, state } = create();
  expect(await controller.setPermission(true)).toMatchObject({ phase: 'loading' });
  await controller.start(session);
  const success = await controller.setPermission(true);
  expect(state.permissionRequests[0]).toStrictEqual({
    enabled: true,
    expectedRevision: 2,
  });
  expect(success).toMatchObject({
    writeEnabled: true,
    revision: 3,
    switching: false,
  });

  const conflict = create();
  await conflict.controller.start(session);
  conflict.state.permission = () => Promise.resolve(fail('REVISION_CONFLICT'));
  conflict.state.account = () =>
    Promise.resolve(ok({ ...account, writeEnabled: false, revision: 4 }));
  expect(await conflict.controller.setPermission(true)).toMatchObject({
    switching: false,
    writeEnabled: false,
    revision: 4,
  });
  expect(conflict.controller.getState().permissionMessage).toContain('已重新读取');

  const conflictExpired = create();
  await conflictExpired.controller.start(session);
  conflictExpired.state.permission = () => Promise.resolve(fail('REVISION_CONFLICT'));
  conflictExpired.state.account = () => Promise.resolve(fail('SESSION_EXPIRED'));
  expect(await conflictExpired.controller.setPermission(true)).toMatchObject({
    phase: 'blocked',
    authExpired: true,
  });

  const conflictFailed = create();
  await conflictFailed.controller.start(session);
  conflictFailed.state.permission = () => Promise.resolve(fail('REVISION_CONFLICT'));
  conflictFailed.state.account = () => Promise.resolve(fail('UNAVAILABLE'));
  expect(await conflictFailed.controller.setPermission(true)).toMatchObject({
    switching: false,
    writeEnabled: true,
    revision: 2,
  });
  expect(conflictFailed.controller.getState().permissionMessage).toContain('重新读取失败');

  const denied = create();
  await denied.controller.start(session);
  denied.state.permission = () => Promise.resolve(fail('FORBIDDEN'));
  expect(await denied.controller.setPermission(true)).toMatchObject({
    switching: false,
    permissionMessage: '当前账户未获授权，暂时无法读取日记。',
  });
  denied.state.permission = () => Promise.resolve(fail('SESSION_EXPIRED'));
  expect(await denied.controller.setPermission(true)).toMatchObject({
    authExpired: true,
  });

  const busy = create();
  await busy.controller.start(session);
  const permissionGate = deferred<ApiResult<PermissionResponse>>();
  busy.state.permission = () => permissionGate.promise;
  const firstSwitch = busy.controller.setPermission(true);
  expect(await busy.controller.setPermission(false)).toMatchObject({
    switching: true,
  });
  permissionGate.resolve(ok({ writeEnabled: true, revision: 3 }));
  await firstSwitch;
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

it('keeps a newer permission revision when an older account response arrives', async () => {
  const { controller, state } = create();
  await controller.start(session);
  state.permission = () => Promise.resolve(ok({ writeEnabled: true, revision: 3 }));
  await controller.setPermission(true);
  state.account = () => Promise.resolve(ok({ ...account, writeEnabled: false, revision: 2 }));
  const refreshed = await controller.onForeground();
  expect(refreshed).toMatchObject({ writeEnabled: true, revision: 3 });
});

it('drops permission responses when an in-flight session expires or is forgotten', async () => {
  const expired = create();
  await expired.controller.start(session);
  const permissionGate = deferred<ApiResult<PermissionResponse>>();
  expired.state.permission = () => permissionGate.promise;
  const pending = expired.controller.setPermission(true);
  expired.state.changes = () => Promise.resolve(fail('SESSION_EXPIRED'));
  await expired.controller.checkChanges();
  permissionGate.resolve(ok({ writeEnabled: true, revision: 3 }));
  expect(await pending).toMatchObject({
    phase: 'blocked',
    authExpired: true,
    writeEnabled: false,
  });

  const forgotten = create();
  await forgotten.controller.start(session);
  const accountGate = deferred<ApiResult<AccountResponse>>();
  forgotten.state.permission = () => Promise.resolve(fail('REVISION_CONFLICT'));
  forgotten.state.account = () => accountGate.promise;
  const conflict = forgotten.controller.setPermission(true);
  await Promise.resolve();
  await Promise.resolve();
  forgotten.controller.forgetSession();
  accountGate.resolve(ok({ ...account, revision: 4 }));
  expect(await conflict).toMatchObject({ switching: true });
  expect(forgotten.controller.getState().permissionMessage).toBe('');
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

it('does not let an older permission response override a newer account revision', async () => {
  const { controller, state } = create();
  await controller.start(session);
  const permissionGate = deferred<ApiResult<PermissionResponse>>();
  state.permission = () => permissionGate.promise;
  const pending = controller.setPermission(true);
  state.account = () => Promise.resolve(ok({ ...account, writeEnabled: false, revision: 4 }));
  await controller.onForeground();
  permissionGate.resolve(ok({ writeEnabled: true, revision: 3 }));
  expect(await pending).toMatchObject({
    writeEnabled: false,
    revision: 4,
    switching: false,
  });
});

it.each([true, false])(
  'reconciles a committed switch to %s after losing the response',
  async (enabled) => {
    const { state, controller } = create();
    state.account = () => Promise.resolve(ok({ ...account, writeEnabled: !enabled }));
    await controller.start(session);
    state.permission = () => Promise.resolve(fail('UNAVAILABLE'));
    state.account = () => Promise.resolve(ok({ ...account, writeEnabled: enabled, revision: 3 }));
    expect(await controller.setPermission(enabled)).toMatchObject({
      switching: false,
      writeEnabled: enabled,
      revision: 3,
      pendingPermission: null,
    });
  },
);

it('blocks another change until an uncertain permission is reconciled', async () => {
  const { state, controller } = create();
  await controller.start(session);
  state.permission = () => Promise.resolve(fail('UNAVAILABLE'));
  state.account = () => Promise.resolve(fail('UNAVAILABLE'));
  expect(await controller.setPermission(false)).toMatchObject({
    pendingPermission: { enabled: false, expectedRevision: 2 },
    switching: false,
  });
  await controller.setPermission(true);
  expect(state.permissionRequests).toHaveLength(1);
  state.account = () => Promise.resolve(ok({ ...account, revision: 3, writeEnabled: false }));
  expect(await controller.onForeground()).toMatchObject({
    pendingPermission: null,
    writeEnabled: false,
    revision: 3,
  });
});

it('ignores a stale conflict read arriving after a newer foreground revision', async () => {
  const { controller, state } = create();
  await controller.start(session);
  const gate = deferred<ApiResult<AccountResponse>>();
  state.permission = () => Promise.resolve(fail('REVISION_CONFLICT'));
  state.account = () => gate.promise;
  const pending = controller.setPermission(true);
  await Promise.resolve();
  state.account = () => Promise.resolve(ok({ ...account, revision: 4, writeEnabled: false }));
  await controller.onForeground();
  gate.resolve(ok(account));
  expect(await pending).toMatchObject({ revision: 4, writeEnabled: false, switching: false });
});

it('keeps a switch in flight across a day change and ignores stale refreshes', async () => {
  const { controller, state } = create();
  await controller.start(session);
  const gate = deferred<ApiResult<PermissionResponse>>();
  state.permission = () => gate.promise;
  const pending = controller.setPermission(false);
  state.account = () => Promise.resolve(ok({ ...account, today: '2026-12-29' }));
  expect(await controller.onForeground()).toMatchObject({ switching: true, day: '2026-12-29' });
  gate.resolve(ok({ revision: 3, writeEnabled: false }));
  expect(await pending).toMatchObject({ switching: false, revision: 3, writeEnabled: false });
  expect(await controller.retry()).toMatchObject({ revision: 3, writeEnabled: false });
});

it('does not clear an unknown permission with a refresh started before reconciliation', async () => {
  const { controller, state } = create();
  await controller.start(session);
  const gate = deferred<ApiResult<AccountResponse>>();
  state.permission = () => Promise.resolve(fail('UNAVAILABLE'));
  const pending = controller.setPermission(false);
  state.account = () => gate.promise;
  const refresh = controller.retry();
  state.account = () => Promise.resolve(fail('UNAVAILABLE'));
  expect(await pending).toMatchObject({
    pendingPermission: { enabled: false, expectedRevision: 2 },
  });
  gate.resolve(ok(account));
  expect(await refresh).toMatchObject({
    pendingPermission: { enabled: false, expectedRevision: 2 },
  });
});

it.each([true, false])(
  'keeps %s uncertain until the delayed write advances the revision',
  async (enabled) => {
    const { controller, state } = create();
    let current = { ...account, writeEnabled: !enabled };
    state.account = () => Promise.resolve(ok(current));
    await controller.start(session);
    state.permission = () => Promise.resolve(fail('UNAVAILABLE'));
    const pendingPermission = { enabled, expectedRevision: 2 };
    const result = await controller.setPermission(enabled);
    expect(result.permissionMessage).toContain('未确认');
    expect(result).toMatchObject({ pendingPermission, switching: false });
    await controller.setPermission(!enabled);
    expect(await controller.onForeground()).toMatchObject({ pendingPermission });
    current = { ...current, today: '2026-12-29' };
    expect(await controller.onForeground()).toMatchObject({
      pendingPermission,
      day: current.today,
    });
    expect(await controller.retry()).toMatchObject({ pendingPermission });
    current = { ...current, writeEnabled: enabled, revision: 3 };
    expect(await controller.onForeground()).toMatchObject({
      pendingPermission: null,
      revision: 3,
      writeEnabled: enabled,
    });
    await controller.retryPermission();
    expect(state.permissionRequests).toStrictEqual([pendingPermission]);
  },
);

it.each([true, false])('retries a missing %s write with the original CAS only', async (enabled) => {
  const { controller, state } = create();
  state.account = () => Promise.resolve(ok({ ...account, writeEnabled: !enabled }));
  await controller.start(session);
  state.permission = () => Promise.resolve(fail('UNAVAILABLE'));
  await controller.setPermission(enabled);
  const gate = deferred<ApiResult<PermissionResponse>>();
  state.permission = () => gate.promise;
  const retry = controller.retryPermission();
  expect(await controller.retryPermission()).toMatchObject({ switching: true });
  gate.resolve(ok({ writeEnabled: enabled, revision: 3 }));
  expect(await retry).toMatchObject({
    pendingPermission: null,
    switching: false,
    writeEnabled: enabled,
    revision: 3,
  });
  const request = { enabled, expectedRevision: 2 };
  expect(state.permissionRequests).toStrictEqual([request, request]);
});

it('resolves to another device’s newer choice without overwriting it on retry', async () => {
  const { controller, state } = create();
  await controller.start(session);
  state.permission = () => Promise.resolve(fail('UNAVAILABLE'));
  await controller.setPermission(false);
  const request = { enabled: false, expectedRevision: 2 };
  expect(await controller.retryPermission()).toMatchObject({
    pendingPermission: request,
    switching: false,
  });
  state.permission = () => Promise.resolve(fail('REVISION_CONFLICT'));
  state.account = () => Promise.resolve(ok({ ...account, revision: 4, writeEnabled: true }));
  expect(await controller.retryPermission()).toMatchObject({
    pendingPermission: null,
    revision: 4,
    writeEnabled: true,
    switching: false,
  });
  await controller.retryPermission();
  expect(state.permissionRequests).toStrictEqual([request, request, request]);
});
