import * as measurement from '../reader/measure.js';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { page as calendar } from './memories/index.js';
import { page as detail } from './detail/index.js';
import { page as search } from './search/index.js';
import { page as account } from './account/index.js';
import {
  connect,
  grid,
  highlight,
  readerPageState,
  searchCaption,
  shift,
} from '../reader/history.js';
import { readerTextStyle } from '../reader/preferences.js';
import { ok, err } from '../../shared/result.js';

type Kind = 'account' | 'month' | 'day' | 'search';
type Handler = (input: unknown) => Promise<unknown>;
const KINDS: readonly Kind[] = ['account', 'month', 'day', 'search'];
interface MockClient {
  token: string;
  readAccount: ReturnType<typeof vi.fn<Handler>>;
  readMonth: ReturnType<typeof vi.fn<Handler>>;
  readDay: ReturnType<typeof vi.fn<Handler>>;
  searchEntries: ReturnType<typeof vi.fn<Handler>>;
  setToken: ReturnType<typeof vi.fn<(token: string) => void>>;
}
const { clients, login, config, server, queues } = vi.hoisted(() => {
  const settings: { SERVICE_API_BASE: string | null } = { SERVICE_API_BASE: 'https://example.org' };
  vi.stubGlobal('Page', vi.fn());
  const unavailableResult = {
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  };
  const unavailable: Handler = () => Promise.resolve(unavailableResult);
  return {
    clients: [] as MockClient[],
    login: vi.fn<(api: unknown) => Promise<unknown>>(),
    config: settings,
    queues: {
      account: [] as Handler[],
      month: [] as Handler[],
      day: [] as Handler[],
      search: [] as Handler[],
    },
    server: {
      account: unavailable,
      month: unavailable,
      day: unavailable,
      search: unavailable,
    },
  };
});
vi.mock('../api-client.js', () => ({
  createApiClient: () => {
    const api: MockClient = {
      token: '',
      readAccount: vi.fn<Handler>(() => server.account(undefined)),
      readMonth: vi.fn<Handler>((input) => server.month(input)),
      readDay: vi.fn<Handler>((input) => server.day(input)),
      searchEntries: vi.fn<Handler>((input) => server.search(input)),
      setToken: vi.fn<(token: string) => void>((token) => {
        api.token = token;
      }),
    };
    clients.push(api);
    return api;
  },
}));
vi.mock('../config.js', () => config);
vi.mock('../auth.js', () => ({ openSession: login, authFailure: (code: string) => ({ code }) }));
vi.mock('../layout.js', () => ({
  readPageShellLayout: () => ({ contentHeight: 667, windowWidth: 390 }),
}));

function mount<P extends { data: object }>(options: P) {
  const data = structuredClone(options.data);
  return {
    ...options,
    data,
    setData(patch: Partial<P['data']>, callback?: () => void) {
      Object.assign(data, patch);
      callback?.();
    },
  };
}
const day = '2026-12-24';
const entry = {
  day,
  time: '08:12',
  entryId: '1-id',
  text: '遇见白色狗',
  recordedAt: '2026-12-24T00:00:00.000Z',
  media: [] as const,
};
const batch = { items: [entry], version: 'v_1', total: 1, before: null, after: null };
const fail = err({ code: 'UNAVAILABLE' });
const stale = err({ code: 'CURSOR_STALE' });
const expired = err({ code: 'SESSION_EXPIRED' });
const user = { today: '2026-12-27', latestDay: day, displayName: null, dayCount: 3 };

function deferred<T>() {
  let resolve: ((value: T) => void) | null = null;
  const promise = new Promise<T>((onResolve) => {
    resolve = onResolve;
  });
  return {
    promise,
    resolve(value: T) {
      if (resolve !== null) resolve(value);
    },
  };
}
function reply(kind: Kind, result: unknown) {
  queues[kind].push(() => Promise.resolve(result));
}
function deferReply(kind: Kind) {
  const pending = deferred<unknown>();
  queues[kind].push(() => pending.promise);
  return pending;
}
function client(index: number): MockClient {
  const value = clients[index];
  if (value === undefined) throw new Error(`missing client ${index}`);
  return value;
}
async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}
async function openCalendar() {
  const page = mount(calendar);
  await page.onShow();
  return page;
}
async function openSearch() {
  const page = mount(search);
  page.onLoad();
  await page.onShow();
  return page;
}
async function openDetail(options: Record<string, string | undefined> = { day }) {
  if (options.anchor) vi.stubGlobal('wx', { nextTick: (callback: () => void) => callback() });
  const page = mount(detail);
  page.onLoad(options);
  await page.onShow();
  return page;
}

beforeEach(() => {
  vi.resetAllMocks();
  clients.length = 0;
  config.SERVICE_API_BASE = 'https://example.org';
  login.mockImplementation(() => Promise.resolve(ok({ token: 't', accountKey: 'acc-a' })));
  const defaults: Record<Kind, Handler> = {
    account: () => Promise.resolve(ok(user)),
    month: () => Promise.resolve(ok({ days: [{ day, count: 1 }] })),
    day: () => Promise.resolve(ok(batch)),
    search: () => Promise.resolve(ok({ items: [entry], next: null })),
  };
  for (const kind of KINDS) {
    queues[kind].length = 0;
    server[kind] = (input: unknown) => {
      const handler = queues[kind].shift();
      return handler === undefined ? defaults[kind](input) : handler(input);
    };
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('uses Monday-first UTC dates, case-sensitive literal highlights and per-page state', () => {
  expect(grid('2024-02', [])).toHaveLength(32);
  expect(shift('2026-12', 1)).toBe('2027-01');
  expect(searchCaption('2026-12-24')).toBe('2026 年 12 月 24 日 · 星期四');
  expect(
    highlight('a.*A.*', 'a.*')
      .filter((p) => p.hit)
      .map((p) => p.value),
  ).toEqual(['a.*']);
  expect(
    highlight('a.*A.*', 'A.*')
      .filter((p) => p.hit)
      .map((p) => p.value),
  ).toEqual(['A.*']);
  const stateOf = readerPageState();
  const left = {};
  const right = {};
  const state = stateOf(left);
  expect(stateOf(left)).toBe(state);
  expect(stateOf(right)).not.toBe(state);
});

it('binds a fresh client to the opened session account and reports connection failures', async () => {
  login.mockResolvedValueOnce(ok({ token: 'token-a', accountKey: 'acc-a' }));
  const opened = await connect();
  expect(opened).toMatchObject({ ok: true, value: { accountKey: 'acc-a' } });
  expect(client(0).token).toBe('token-a');
  expect(client(0).setToken).toHaveBeenCalledWith('token-a');
  login.mockResolvedValueOnce(fail);
  expect(await connect()).toStrictEqual(fail);
  config.SERVICE_API_BASE = null;
  expect(await connect()).toStrictEqual(fail);
});

it('reads account, clears stale overview on failure and ignores superseded responses', async () => {
  const p = mount(account);
  await p.onShow();
  expect(p.data).toMatchObject({ name: '微信用户', count: 3, error: '' });
  reply('account', ok({ ...user, displayName: '松' }));
  await p.onShow();
  expect(p.data.name).toBe('松');
  expect(client(1).token).toBe('t');

  login.mockResolvedValueOnce(fail);
  await p.onShow();
  expect(p.data.error).toContain('网络');
  expect(p.data).toMatchObject({ name: '', count: 0 });

  await p.onShow();
  expect(p.data).toMatchObject({ name: '微信用户', count: 3, error: '' });
  reply('account', fail);
  await p.onShow();
  expect(p.data.error).toContain('网络');
  expect(p.data).toMatchObject({ name: '', count: 0 });

  await p.onShow();
  const changed = deferred<unknown>();
  reply('account', changed.promise);
  login.mockResolvedValueOnce(ok({ token: 'tb', accountKey: 'acc-b' }));
  const changing = p.onShow();
  await flush();
  expect(p.data).toMatchObject({ name: '', count: 0 });
  changed.resolve(ok({ ...user, displayName: '新账户', dayCount: 2 }));
  await changing;
  expect(p.data).toMatchObject({ name: '新账户', count: 2, error: '' });

  const slowAccount = deferred<unknown>();
  reply('account', slowAccount.promise);
  const slow = p.onShow();
  await flush();
  reply('account', ok({ ...user, displayName: '新账户', dayCount: 2 }));
  await p.onShow();
  slowAccount.resolve(ok({ ...user, displayName: '旧账户', dayCount: 1 }));
  await slow;
  expect(p.data).toMatchObject({ name: '新账户', count: 2 });

  const slowLogin = deferred<unknown>();
  login.mockReturnValueOnce(slowLogin.promise);
  const pending = p.onShow();
  await flush();
  const slowClient = client(clients.length - 1);
  reply('account', ok({ ...user, displayName: '快速账户', dayCount: 5 }));
  await p.onShow();
  expect(p.data).toMatchObject({ name: '快速账户', count: 5 });
  slowLogin.resolve(ok({ token: 'late', accountKey: 'acc-late' }));
  await pending;
  expect(p.data).toMatchObject({ name: '快速账户', count: 5 });
  expect(slowClient.readAccount).not.toHaveBeenCalled();

  const pendingLogin = deferred<unknown>();
  login.mockReturnValueOnce(pendingLogin.promise);
  const unloading = p.onShow();
  await flush();
  p.onUnload();
  pendingLogin.resolve(ok({ token: 't', accountKey: 'acc-b' }));
  await unloading;
  expect(p.data).toMatchObject({ name: '快速账户', count: 5 });
});

it('shows the saved reader font on the account page', async () => {
  vi.stubGlobal('wx', {
    getStorageSync(key: string) {
      return key === 'little-days.reader-preferences.acc-a'
        ? { font: 'xlarge', showLines: false }
        : '';
    },
  });
  const p = mount(account);
  await p.onShow();
  expect(p.data.fontLabel).toBe('特大字号');
});

it('keeps calendar selection, marks and previews across navigation and midnight', async () => {
  const p = await openCalendar();
  expect(client(0).token).toBe('t');
  expect(p.data).toMatchObject({
    day,
    caption: '12 月 24 日 · 星期四',
    timeLabel: '记录于 08:12',
    text: entry.text,
    count: 1,
  });
  expect(p.data.cells.filter((c) => c.marked)).toEqual([{ day, number: 24, marked: true }]);
  const dayCalls = client(0).readDay.mock.calls.length;
  await p.onNext();
  await p.select('2026-12-28');
  expect(client(0).readDay).toHaveBeenCalledTimes(dayCalls);
  await p.onPrev();
  expect(p.data.day).toBe('2026-11-01');
  await p.onNext();
  expect(p.data.day).toBe(day);
  await p.onPick({ detail: { value: '2024-02' } });
  expect(p.data.title).toBe('2024 年 2 月');
  await p.goToday();
  expect(p.data.day).toBe(user.today);
  reply('day', ok({ ...batch, items: [], total: 0 }));
  reply('day', ok({ ...batch, items: [], total: 0 }));
  await p.onDay({ currentTarget: { dataset: { day } } });
  expect(p.data.text).toBe('');
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T00:00:00Z'));
  reply('account', ok({ ...user, today: '2026-12-28' }));
  await p.onShow();
  expect(p.data.today).toBe('2026-12-28');
  expect(p.data.day).toBe(day);
});

it('ignores stale months and days and blocks selection until marks arrive', async () => {
  const p = await openCalendar();
  const firstMonth = deferReply('month');
  const secondMonth = deferReply('month');
  const prev = p.onPrev();
  const next = p.onNext();
  firstMonth.resolve(ok({ days: [{ day, count: 1 }] }));
  secondMonth.resolve(ok({ days: [{ day, count: 1 }] }));
  await Promise.all([prev, next]);
  expect(p.data.month).toBe('2026-12');
  expect(client(0).token).toBe('t');

  const monthGate = deferReply('month');
  const loading = p.loadMonth('2026-12');
  const callsBefore = client(0).readDay.mock.calls.length;
  await p.onDay({ currentTarget: { dataset: { day: '2026-12-18' } } });
  expect(client(0).readDay).toHaveBeenCalledTimes(callsBefore);
  monthGate.resolve(ok({ days: [{ day, count: 1 }] }));
  await loading;
  expect(p.data.cells.some((c) => c.marked)).toBe(true);

  const dayA = deferReply('day');
  const dayB = deferReply('day');
  const first = p.select(day);
  const second = p.select('2026-12-10');
  dayA.resolve(ok(batch));
  dayB.resolve(ok({ ...batch, items: [{ ...entry, entryId: 'b' }], total: 1 }));
  await Promise.all([first, second]);
  expect(p.data.day).toBe('2026-12-10');
});

it('recovers failed session, account, month and preview without mixing responses', async () => {
  const p = mount(calendar);
  login.mockResolvedValueOnce(fail);
  await p.onShow();
  expect(p.data.error).toContain('网络');
  expect(p.data.month).toBe('');
  reply('account', fail);
  await p.onRetry();
  expect(p.data.error).toContain('网络');
  reply('month', fail);
  await p.onRetry();
  expect(p.data.error).toContain('网络');
  reply('day', fail);
  await p.onRetry();
  expect(p.data.error).toContain('网络');
  await Promise.all([p.onRetry(), p.onRetry()]);
  expect(p.data.error).toBe('');
  login.mockResolvedValueOnce(fail);
  await Promise.all([p.onRetry(), p.onRetry()]);
  expect(p.data.text).toBe(entry.text);
  const empty = mount(calendar);
  reply('account', ok({ ...user, latestDay: null }));
  await empty.onShow();
  expect(empty.data.day).toBe(user.today);
});

it('blocks calendar navigation during re-login and discards the previous session', async () => {
  const p = await openCalendar();
  const oldClient = client(0);
  const oldDayCalls = oldClient.readDay.mock.calls.length;
  const oldMonthCalls = oldClient.readMonth.mock.calls.length;
  const oldMonth = deferReply('month');
  const previousPage = p.onPrev();
  await flush();
  expect(oldClient.readMonth).toHaveBeenCalledTimes(oldMonthCalls + 1);

  const relogin = deferred<unknown>();
  login.mockReturnValueOnce(relogin.promise);
  const showing = p.onShow();
  await flush();
  await p.onNext();
  await p.onPick({ detail: { value: '2026-11' } });
  await p.select(day);
  await p.onDay({ currentTarget: { dataset: { day } } });
  expect(oldClient.readMonth).toHaveBeenCalledTimes(oldMonthCalls + 1);
  expect(oldClient.readDay).toHaveBeenCalledTimes(oldDayCalls);

  relogin.resolve(ok({ token: 'tb', accountKey: 'acc-b' }));
  const newAccount = ok({ ...user, latestDay: '2026-11-05' });
  reply('account', newAccount);
  reply('month', ok({ days: [{ day: '2026-11-05', count: 2 }] }));
  const bEntry = { ...entry, entryId: 'b1', day: '2026-11-05', text: '新账户的日记' };
  reply('day', ok({ items: [bEntry], version: 'v_1', total: 2, before: null, after: null }));
  await flush();
  oldMonth.resolve(ok({ days: [{ day, count: 1 }] }));
  await Promise.all([showing, previousPage]);

  expect(p.data).toMatchObject({
    month: '2026-11',
    day: '2026-11-05',
    text: '新账户的日记',
    count: 2,
    error: '',
  });
  const newClient = client(1);
  expect(newClient.token).toBe('tb');
  expect(newClient.readMonth).toHaveBeenCalledWith({ month: '2026-11' });
  expect(newClient.readDay).toHaveBeenCalledWith({ day: '2026-11-05', limit: 1 });
  expect(oldClient.token).toBe('t');

  reply('month', expired);
  await p.onPrev();
  expect(p.data.error).toContain('会话');
  expect(p.data).toMatchObject({ month: '', day: '', text: '', count: 0, title: '' });
  await p.onShow();
  expect(p.data).toMatchObject({ day, text: entry.text, error: '' });

  reply('day', expired);
  await p.select(day);
  expect(p.data.error).toContain('会话');
  expect(p.data).toMatchObject({ day: '', text: '' });
  await p.onShow();
  expect(p.data).toMatchObject({ day, text: entry.text, error: '' });

  const unloadLogin = deferred<unknown>();
  login.mockReturnValueOnce(unloadLogin.promise);
  const pending = p.onShow();
  await flush();
  const snapshot = structuredClone(p.data);
  p.onUnload();
  unloadLogin.resolve(ok({ token: 't', accountKey: 'acc-c' }));
  await pending;
  expect(p.data).toStrictEqual(snapshot);
});

it('ignores a superseded calendar account query', async () => {
  const p = mount(calendar);
  const slowAccount = deferReply('account');
  const first = p.onShow();
  await flush();
  await p.onShow();
  slowAccount.resolve(ok({ ...user, today: '2026-12-30', latestDay: '2026-12-30' }));
  await first;
  expect(p.data).toMatchObject({ today: user.today, day });
});

it('retains search input, paginates, resets stale cursors and cancels cleared requests', async () => {
  const p = await openSearch();
  const api = client(0);
  expect(api.token).toBe('t');
  await p.submit();
  expect(api.searchEntries).not.toHaveBeenCalled();
  await p.onRetry();
  expect(api.searchEntries).not.toHaveBeenCalled();
  p.onInput({ detail: { value: ' 白色狗 ' } });
  reply('search', ok({ items: [entry], next: 'cursor' }));
  await p.submit();
  expect(p.data.input).toBe('白色狗');
  expect(p.data.rows[0]?.timeLabel).toBe('记录于 08:12');
  expect(p.data.rows[0]?.parts[1]?.hit).toBe(true);
  expect(p.data.rows[0]?.url).toBe('/pages/detail/index?day=2026-12-24&anchor=1-id');
  reply('search', stale);
  await p.more();
  expect(p.data).toMatchObject({ next: '', rows: [] });
  expect(p.data.error).toContain('重新加载');
  reply('search', ok({ items: [entry], next: 'cursor' }));
  await p.onRetry();
  expect(p.data.rows).toHaveLength(1);
  expect(p.data.next).toBe('cursor');
  expect(p.data.error).toBe('');

  const nextPage = deferReply('search');
  const paginating = p.more();
  expect(await p.more()).toBeUndefined();
  nextPage.resolve(ok({ items: [{ ...entry, entryId: '2-id' }], next: null }));
  await paginating;
  expect(p.data.rows).toHaveLength(2);
  expect(p.data.next).toBe('');

  reply('search', fail);
  p.onInput({ detail: { value: '猫' } });
  await p.submit();
  expect(p.data).toMatchObject({ input: '猫', query: '猫' });
  expect(p.data.error).toContain('网络');

  const pendingSearch = deferReply('search');
  p.onInput({ detail: { value: '白色狗' } });
  const searched = p.submit();
  await flush();
  p.clear();
  pendingSearch.resolve(ok({ items: [entry], next: null }));
  await searched;
  expect(p.data).toMatchObject({ input: '', query: '', rows: [], next: '', busy: false });
  expect(api.searchEntries).toHaveBeenCalledTimes(6);
  expect(clients).toHaveLength(1);
});

it('revalidates search on show, binds one account and clears results on changes', async () => {
  const p = await openSearch();
  const api = client(0);
  p.onInput({ detail: { value: '白色狗' } });
  reply('search', ok({ items: [entry], next: 'cursor' }));
  await p.submit();
  expect(p.data.rows).toHaveLength(1);
  await p.onShow();
  expect(p.data).toMatchObject({ input: '白色狗', query: '白色狗', next: 'cursor', error: '' });
  expect(p.data.rows).toHaveLength(1);
  expect(client(1).token).toBe('t');
  expect(api.searchEntries).toHaveBeenCalledTimes(1);

  const relogin = deferred<unknown>();
  login.mockReturnValueOnce(relogin.promise);
  const changing = p.onShow();
  await flush();
  await p.more();
  await p.submit();
  expect(api.searchEntries).toHaveBeenCalledTimes(1);
  expect(client(1).searchEntries).not.toHaveBeenCalled();
  relogin.resolve(ok({ token: 'tb', accountKey: 'acc-b' }));
  await changing;
  expect(p.data).toMatchObject({ input: '', query: '', rows: [], next: '', error: '' });
  const bClient = client(2);
  reply('search', ok({ items: [{ ...entry, entryId: 'b1', text: '猫叫' }], next: null }));
  p.onInput({ detail: { value: '猫' } });
  await p.submit();
  expect(bClient.token).toBe('tb');
  expect(bClient.searchEntries).toHaveBeenCalledWith({ query: '猫', cursor: undefined });
  expect(p.data.rows).toHaveLength(1);
  expect(p.data.rows[0]?.entryId).toBe('b1');

  const oldSearch = deferReply('search');
  p.onInput({ detail: { value: '旧词' } });
  const oldRequest = p.submit();
  await flush();
  login.mockResolvedValueOnce(ok({ token: 'tb2', accountKey: 'acc-b' }));
  await p.onShow();
  reply('search', ok({ items: [{ ...entry, entryId: 'b2', text: '新词' }], next: null }));
  await p.submit();
  expect(p.data.rows).toMatchObject([{ entryId: 'b2' }]);
  p.onInput({ detail: { value: '旧词' } });
  reply('search', ok({ items: [{ ...entry, entryId: 'b2', text: '新词' }], next: null }));
  await p.submit();
  expect(p.data.rows).toMatchObject([{ entryId: 'b2' }]);
  oldSearch.resolve(ok({ items: [{ ...entry, entryId: 'old', text: '旧结果' }], next: null }));
  await oldRequest;
  expect(p.data.rows).toMatchObject([{ entryId: 'b2' }]);

  reply('search', fail);
  p.onInput({ detail: { value: '失败' } });
  await p.submit();
  expect(p.data.error).toContain('网络');
  login.mockResolvedValueOnce(ok({ token: 'tb3', accountKey: 'acc-b' }));
  await p.onShow();
  expect(p.data.error).toContain('网络');
  expect(p.data.rows).toEqual([]);

  login.mockResolvedValueOnce(fail);
  await p.onShow();
  expect(p.data).toMatchObject({ input: '', query: '', rows: [], next: '' });
  expect(p.data.error).toContain('网络');
  await p.onRetry();
  expect(p.data.error).toBe('');
  expect(p.data.rows).toEqual([]);

  reply('search', ok({ items: [entry], next: null }));
  p.onInput({ detail: { value: '白色狗' } });
  await p.submit();
  expect(p.data.rows).toHaveLength(1);
  reply('search', expired);
  await p.submit();
  expect(p.data.error).toContain('会话');
  expect(p.data).toMatchObject({ input: '', query: '', rows: [], next: '' });

  const unloadLogin = deferred<unknown>();
  login.mockReturnValueOnce(unloadLogin.promise);
  const pendingShow = p.onShow();
  await flush();
  p.onUnload();
  unloadLogin.resolve(ok({ token: 't', accountKey: 'acc-b' }));
  await pendingShow;
  expect(p.data).toMatchObject({ input: '', query: '', rows: [] });
});

it('rejects invalid routes and loads calendar details without a search anchor', async () => {
  const invalid = mount(detail);
  invalid.onLoad({ day: 'invalid' });
  await invalid.onRetry();
  expect(clients).toHaveLength(0);
  expect(invalid.data.error).toContain('不可用');
  const badAnchor = mount(detail);
  badAnchor.onLoad({ day, anchor: '' });
  expect(badAnchor.data.error).toContain('不可用');
  const p = await openDetail();
  expect(p.data.view.entries).toEqual([entry]);
  expect(p.data.target).toBe('');
  expect(client(0).readDay).toHaveBeenCalledWith({ day, anchorId: undefined });
});

it('applies stored reader preferences when reading a detail page', async () => {
  vi.stubGlobal('wx', {
    getStorageSync(key: string) {
      return key === 'little-days.reader-preferences.acc-a'
        ? { font: 'large', showLines: false }
        : '';
    },
  });
  const p = await openDetail();
  expect(p.data.textStyle).toBe(readerTextStyle({ font: 'large', showLines: false }));
});

it('locates the search hit and retries the failed direction before continuing', async () => {
  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const p = await openDetail({ day, anchor: '1-id' });
  expect(p.data.target).toBe('entry-1-id');
  reply('day', fail);
  await p.older();
  expect(p.data.error).toContain('网络');
  expect(client(0).readDay).toHaveBeenLastCalledWith({ day, cursor: 'b' });
  await p.onRetry();
  expect(client(0).readDay).toHaveBeenLastCalledWith({ day, cursor: 'b' });
  expect(p.data.target).toBe('entry-1-id');
  await p.newer();
  expect(client(0).readDay).toHaveBeenLastCalledWith({ day, cursor: 'a' });
  expect(clients).toHaveLength(1);
});

it('keeps the reading anchor after prepend with virtualized measurements', async () => {
  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const p = await openDetail();
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 350 }, [{ id: 'entry-1-id', top: 80, bottom: 160 }]],
    [{ top: 100, bottom: 500, scrollTop: 350 }, [{ id: 'entry-older', top: 60, bottom: 140 }]],
    [
      { top: 100, bottom: 500, scrollTop: 350 },
      [
        { id: 'entry-older', top: 60, bottom: 140 },
        { id: 'entry-1-id', top: 158, bottom: 238 },
      ],
    ],
  ];
  let nextTickCalls = 0;
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      nextTickCalls += 1;
      callback();
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  reply(
    'day',
    ok({
      ...batch,
      items: [{ ...entry, entryId: 'older', text: '更早的记录' }],
      before: null,
      after: '1-id',
      total: 2,
    }),
  );
  await p.older();
  expect(client(0).readDay).toHaveBeenLastCalledWith({ day, cursor: 'b' });
  expect(p.data.view.entries.map((item) => item.entryId)).toStrictEqual(['older', '1-id']);
  expect(p.data.target).toBe('entry-1-id');
  expect(p.data).toMatchObject({ targetOffset: 20 });
  expect(p.data.scrollTop).toBe(428);
  expect(p.data.busy).toBe(false);
  expect(measurements).toHaveLength(0);
  expect(nextTickCalls).toBeGreaterThanOrEqual(2);
  await p.onReaderScroll();
  expect(p.data).toMatchObject({ targetOffset: 20 });
  expect(p.data.scrollTop).toBe(428);
});

it('keeps an anchor pending when the node is still absent and restores it on scroll', async () => {
  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const p = await openDetail();
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 350 }, [{ id: 'entry-1-id', top: 80, bottom: 160 }]],
    [{ top: 100, bottom: 500, scrollTop: 350 }, [{ id: 'entry-older', top: 60, bottom: 140 }]],
    [{ top: 100, bottom: 500, scrollTop: 350 }, [{ id: 'entry-older', top: 60, bottom: 140 }]],
  ];
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  reply('day', ok({ ...batch, items: [{ ...entry, entryId: 'older' }], before: null, total: 2 }));
  await p.older();
  expect(p.data.scrollTop).toBe(0);
  expect(p.data.busy).toBe(false);

  measurements.push([
    { top: 100, bottom: 500, scrollTop: 350 },
    [{ id: 'entry-older', top: 60, bottom: 140 }],
  ]);
  await p.onReaderScroll();
  expect(p.data.scrollTop).toBe(0);
  measurements.push([
    { top: 100, bottom: 500, scrollTop: 350 },
    [
      { id: 'entry-older', top: 60, bottom: 140 },
      { id: 'entry-1-id', top: 158, bottom: 238 },
    ],
  ]);
  await p.onReaderScroll();
  expect(p.data).toMatchObject({ targetOffset: 20 });
  expect(p.data.scrollTop).toBe(428);
});

it('guards anchor restoration without stale callbacks and handles failed measurements', async () => {
  const p = await openDetail();
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 300 }, [{ id: 'entry-1-id', top: 0, bottom: 80 }]],
    [{ top: 100, bottom: 500, scrollTop: 300 }, [{ id: 'entry-1-id', top: 0, bottom: 80 }]],
    [{ top: 100, bottom: 500, scrollTop: 300 }, [{ id: 'entry-1-id', top: 0, bottom: 80 }]],
    [{ top: 100, bottom: 500, scrollTop: 300 }, [{ id: 'entry-1-id', top: 128, bottom: 208 }]],
    [{ top: 100, bottom: 500, scrollTop: 428 }, [{ id: 'entry-1-id', top: 100, bottom: 180 }]],
  ];
  vi.stubGlobal('wx', {
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  expect(await p.restoreAnchor({ entryId: '1-id', offset: 0 }, () => true)).toBe(true);
  expect(p.data.scrollTop).toBe(200);
  expect(await p.restoreAnchor({ entryId: '1-id', offset: 0 }, () => true)).toBe(true);
  expect(p.data.scrollTop).toBe(200);
  expect(await p.restoreAnchor({ entryId: '1-id', offset: 0 }, () => false)).toBe(false);
  expect(await p.restoreAnchor({ entryId: '1-id', offset: 0 }, () => true)).toBe(true);
  expect(p.data.scrollTop).toBe(328);
  expect(await p.restoreAnchor({ entryId: '1-id', offset: 0 }, () => true)).toBe(true);
  expect(p.data.scrollTop).toBe(328);

  const originalSetData = p.setData.bind(p);
  const captured: { callback: (() => void) | null } = { callback: null };
  p.setData = (patch, callback) => {
    if (callback === undefined) {
      originalSetData(patch);
      return;
    }
    captured.callback = callback;
    Object.assign(p.data, patch);
  };
  p.data.scrollTop = 328;
  measurements.push([
    { top: 100, bottom: 500, scrollTop: 300 },
    [{ id: 'entry-1-id', top: 128, bottom: 208 }],
  ]);
  let current = true;
  expect(await p.restoreAnchor({ entryId: '1-id', offset: 0 }, () => current)).toBe(true);
  current = false;
  if (captured.callback !== null) captured.callback();
  expect(p.data.scrollTop).toBe(300);
  p.setData = originalSetData;
  vi.stubGlobal('wx', {
    createSelectorQuery() {
      throw new Error('measure failed');
    },
  });
  expect(await p.restoreAnchor({ entryId: '1-id', offset: 0 }, () => true)).toBe(false);
  expect(p.data.scrollTop).toBe(300);
});

it('aligns immediately when the anchor is already measurable', async () => {
  const p = await openDetail();
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 300 }, [{ id: 'entry-1-id', top: 140, bottom: 220 }]],
  ];
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  await p.align({ entryId: '1-id', offset: 0 }, () => true);
  expect(p.data.scrollTop).toBe(340);
  expect(measurements).toHaveLength(0);
});

it('ignores scroll callbacks for stale pending anchors and without pending work', async () => {
  const p = await openDetail();
  await p.onReaderScroll();
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 350 }, [{ id: 'entry-1-id', top: 80, bottom: 160 }]],
  ];
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  const position = { entryId: '1-id', offset: -20 };
  await p.align(position, () => false);
  measurements.push([
    { top: 100, bottom: 500, scrollTop: 350 },
    [
      { id: 'entry-older', top: 60, bottom: 140 },
      { id: 'entry-1-id', top: 158, bottom: 238 },
    ],
  ]);
  await p.onReaderScroll();
  expect(p.data.scrollTop).toBe(0);
});

it('reloads a stale detail page from the current reading anchor', async () => {
  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const p = await openDetail();
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 200 }, [{ id: 'entry-1-id', top: 140, bottom: 220 }]],
    [{ top: 100, bottom: 500, scrollTop: 100 }, [{ id: 'entry-1-id', top: 100, bottom: 180 }]],
  ];
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  reply('day', stale);
  await p.older();
  expect(p.data.error).toContain('已变化');
  expect(p.data.retry).toBe('initial');
  expect(p.data.retryAnchor).toBe('1-id');
  expect(p.data.retryOffset).toBe(40);
  reply('day', ok({ ...batch, before: null, after: null }));
  await p.onRetry();
  expect(client(0).readDay).toHaveBeenLastCalledWith({ day, anchorId: '1-id' });
  expect(p.data.retryAnchor).toBe('');
  expect(p.data.retryOffset).toBe(0);
  expect(p.data.target).toBe('entry-1-id');
  expect(p.data.scrollTop).toBe(60);
  expect(measurements).toHaveLength(0);
});

it('reloads a version mismatch from the current anchor and falls back without measurements', async () => {
  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const p = await openDetail();
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 200 }, [{ id: 'entry-1-id', top: 140, bottom: 220 }]],
    [{ top: 100, bottom: 500, scrollTop: 100 }, [{ id: 'entry-1-id', top: 100, bottom: 180 }]],
  ];
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  reply('day', ok({ ...batch, version: 'v_2', items: [{ ...entry, entryId: 'older' }] }));
  await p.older();
  expect(p.data.error).toContain('已更新');
  expect(p.data.retry).toBe('initial');
  expect(p.data.retryAnchor).toBe('1-id');
  expect(p.data.retryOffset).toBe(40);
  expect(p.data.target).toBe('');
  reply('day', ok({ ...batch, version: 'v_3', before: null, after: null }));
  await p.onRetry();
  expect(client(0).readDay).toHaveBeenLastCalledWith({ day, anchorId: '1-id' });
  expect(p.data.target).toBe('entry-1-id');
  expect(p.data.retryAnchor).toBe('');
  expect(p.data.scrollTop).toBe(60);

  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  reply('day', ok({ ...batch, version: 'v_2', items: [{ ...entry, entryId: 'older' }] }));
  const fallback = await openDetail();
  await fallback.older();
  expect(fallback.data.error).toContain('已更新');
  expect(fallback.data.retryAnchor).toBe('');
  expect(fallback.data.target).toBe('');
});

it('distinguishes initial stale and missing anchors', async () => {
  reply('day', stale);
  reply('day', err({ code: 'NOT_FOUND' }));
  const p = await openDetail({ day, anchor: 'lost' });
  expect(p.data.error).toContain('已变化');
  expect(p.data.retryAnchor).toBe('');
  await p.onRetry();
  expect(p.data.day).toBe('');
  expect(p.data.view.entries).toEqual([]);
  const missing = mount(detail);
  missing.onLoad({ day, anchor: 'lost' });
  reply('day', err({ code: 'NOT_FOUND' }));
  await missing.onShow();
  expect(missing.data.day).toBe('');
  expect(missing.data.error).toBe('');
});

it('clears detail on session expiry, account change and unload races', async () => {
  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const p = await openDetail();
  expect(p.data.view.entries).toEqual([entry]);
  const readDayCalls = client(0).readDay.mock.calls.length;
  await p.onShow();
  expect(client(0).readDay).toHaveBeenCalledTimes(readDayCalls);
  expect(p.data.view.entries).toEqual([entry]);
  expect(clients).toHaveLength(2);

  const relogin = deferred<unknown>();
  login.mockReturnValueOnce(relogin.promise);
  const changing = p.onShow();
  await flush();
  await p.older();
  await p.newer();
  expect(client(0).readDay).toHaveBeenCalledTimes(readDayCalls);
  const newDay = deferReply('day');
  relogin.resolve(ok({ token: 'tb', accountKey: 'acc-b' }));
  await flush();
  expect(p.data.view.entries).toEqual([]);
  expect(p.data.scrollTop).toBe(0);
  const bEntry = { ...entry, entryId: 'b1', text: 'B 的日记' };
  newDay.resolve(ok({ items: [bEntry], version: 'v_1', total: 1, before: 'b2', after: 'a2' }));
  await changing;
  expect(p.data.view.entries).toEqual([bEntry]);
  expect(client(2).token).toBe('tb');
  expect(client(2).readDay).toHaveBeenCalledWith({ day, anchorId: undefined });

  reply('day', expired);
  await p.older();
  expect(p.data.error).toContain('会话');
  expect(p.data.view.entries).toEqual([]);
  expect(p.data.scrollTop).toBe(0);
  reply('day', ok(batch));
  await p.onRetry();
  expect(p.data.error).toBe('');
  expect(p.data.view.entries).toEqual([entry]);

  login.mockResolvedValueOnce(fail);
  await p.onShow();
  expect(p.data.error).toContain('网络');
  expect(p.data.view.entries).toEqual([]);
  await p.onRetry();
  expect(p.data.view.entries).toEqual([entry]);

  const pendingLoad = deferReply('day');
  const unloading = mount(detail);
  unloading.onLoad({ day });
  const loading = unloading.onShow();
  await flush();
  const beforeUnload = structuredClone(unloading.data);
  unloading.onUnload();
  pendingLoad.resolve(ok({ ...batch, items: [{ ...entry, entryId: 'late' }] }));
  await loading;
  expect(unloading.data).toStrictEqual(beforeUnload);
});

it('handles initial read failures and retries on the bound connection', async () => {
  reply('day', fail);
  const p = await openDetail();
  expect(p.data.error).toContain('网络');
  expect(p.data.busy).toBe(false);
  reply('day', ok(batch));
  await p.onShow();
  expect(p.data.error).toBe('');
  expect(p.data.view.entries).toEqual([entry]);
});

it('ignores a superseded detail login', async () => {
  const p = await openDetail();
  const slowLogin = deferred<unknown>();
  login.mockReturnValueOnce(slowLogin.promise);
  const pending = p.onShow();
  await flush();
  await p.onShow();
  slowLogin.resolve(ok({ token: 'late', accountKey: 'acc-b' }));
  await pending;
  expect(p.data.view.entries).toEqual([entry]);
  expect(p.data.scrollTop).toBe(0);
});

it('loads older entries into an initially empty detail view', async () => {
  reply('day', ok({ items: [], version: 'v_1', total: 0, before: 'b', after: null }));
  const p = await openDetail();
  expect(p.data.view.entries).toEqual([]);
  reply('day', ok({ ...batch, items: [{ ...entry, entryId: 'older' }], before: null, total: 1 }));
  await p.older();
  expect(p.data.view.entries.map((item) => item.entryId)).toEqual(['older']);
  expect(p.data.target).toBe('');
  expect(p.data.busy).toBe(false);
});

it('discards anchor captures that finish after unload', async () => {
  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const stalePage = await openDetail();
  const pendingMeasure: { callback: ((result: unknown) => void) | null } = { callback: null };
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          pendingMeasure.callback = callback;
          return query;
        },
      };
      return query;
    },
  });
  reply('day', stale);
  const staleLoading = stalePage.older();
  await flush();
  expect(pendingMeasure.callback).not.toBeNull();
  stalePage.onUnload();
  if (pendingMeasure.callback !== null)
    pendingMeasure.callback([{ top: 100, bottom: 500, scrollTop: 0 }, []]);
  await staleLoading;
  expect(stalePage.data.error).toBe('');
  expect(stalePage.data.busy).toBe(true);

  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const successPage = await openDetail();
  const measure: { callback: ((result: unknown) => void) | null } = { callback: null };
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          measure.callback = callback;
          return query;
        },
      };
      return query;
    },
  });
  reply('day', ok({ ...batch, items: [{ ...entry, entryId: 'older' }], before: null }));
  const loading = successPage.older();
  await flush();
  expect(measure.callback).not.toBeNull();
  successPage.onUnload();
  if (measure.callback !== null) measure.callback([{ top: 100, bottom: 500, scrollTop: 0 }, []]);
  await loading;
  expect(successPage.data.view.entries).toEqual([entry]);
  expect(successPage.data.busy).toBe(true);
});

it('aborts a pending detail render and anchor alignment after unload', async () => {
  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const renderPage = await openDetail();
  const originalSetData = renderPage.setData.bind(renderPage);
  const renderCallback: { callback: (() => void) | null } = { callback: null };
  renderPage.setData = (patch, callback) => {
    originalSetData(patch);
    if (callback !== undefined) renderCallback.callback = callback;
  };
  reply('day', ok({ ...batch, items: [{ ...entry, entryId: 'older' }], before: null }));
  const rendering = renderPage.older();
  await flush();
  expect(renderCallback.callback).not.toBeNull();
  renderPage.onUnload();
  if (renderCallback.callback !== null) renderCallback.callback();
  await rendering;
  expect(renderPage.data.busy).toBe(true);

  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const alignPage = await openDetail();
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 350 }, [{ id: 'entry-1-id', top: 80, bottom: 160 }]],
  ];
  const tick: { callback: (() => void) | null } = { callback: null };
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      tick.callback = callback;
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  reply('day', ok({ ...batch, items: [{ ...entry, entryId: 'older' }], before: null }));
  const aligning = alignPage.older();
  await flush();
  expect(tick.callback).not.toBeNull();
  alignPage.onUnload();
  if (tick.callback !== null) tick.callback();
  await aligning;
  expect(alignPage.data.busy).toBe(true);
  expect(alignPage.data.scrollTop).toBe(0);
});

it('cancels anchor alignment before and after the first retry tick', async () => {
  const p = await openDetail();
  let current = false;
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
  });
  await p.align({ entryId: '1-id', offset: 0 }, () => current);
  expect(p.data.scrollTop).toBe(0);

  const ticks: Array<() => void> = [];
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 300 }, [{ id: 'entry-older', top: 60, bottom: 140 }]],
  ];
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      ticks.push(callback);
    },
    createSelectorQuery() {
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  current = true;
  const aligning = p.align({ entryId: '1-id', offset: 0 }, () => current);
  await flush();
  expect(ticks).toHaveLength(1);
  ticks[0]?.();
  await flush();
  expect(ticks).toHaveLength(2);
  current = false;
  ticks[1]?.();
  await aligning;
  expect(p.data.scrollTop).toBe(0);
});

it('captures the detail anchor after the network wait so user scrolling wins', async () => {
  reply('day', ok({ ...batch, before: 'b', after: 'a' }));
  const p = await openDetail();
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 210 }, [{ id: 'entry-1-id', top: 130, bottom: 210 }]],
    [
      { top: 100, bottom: 500, scrollTop: 210 },
      [
        { id: 'entry-older', top: 40, bottom: 120 },
        { id: 'entry-1-id', top: 100, bottom: 180 },
      ],
    ],
  ];
  let queries = 0;
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
    createSelectorQuery() {
      queries += 1;
      const query = {
        select() {
          return query;
        },
        selectAll() {
          return query;
        },
        fields() {
          return query;
        },
        boundingClientRect() {
          return query;
        },
        exec(callback: (result: unknown) => void) {
          callback(measurements.shift());
          return query;
        },
      };
      return query;
    },
  });
  const pending = deferReply('day');
  const loading = p.older();
  await flush();
  expect(queries).toBe(0);
  pending.resolve(
    ok({ ...batch, items: [{ ...entry, entryId: 'older' }], before: null, total: 2 }),
  );
  await loading;
  expect(queries).toBe(2);
  expect(p.data.view.entries.map((item) => item.entryId)).toEqual(['older', '1-id']);
  expect(p.data.target).toBe('entry-1-id');
  expect(p.data.scrollTop).toBe(180);
  expect(measurements).toHaveLength(0);
});

it('handles detail media previews, audio controls and nearby-entry loading', async () => {
  const observer: { callback: ((result: { readonly id: string }) => void) | null } = {
    callback: null,
  };
  vi.stubGlobal('wx', {
    nextTick(callback: () => void) {
      callback();
    },
    createIntersectionObserver() {
      const instance = {
        relativeToViewport() {
          return instance;
        },
        observe(_selector: string, callback: (result: { readonly id: string }) => void) {
          observer.callback = callback;
        },
        disconnect() {
          observer.callback = null;
        },
      };
      return instance;
    },
  });
  const image = {
    id: 'media-image',
    kind: 'image',
    name: 'photo.jpg',
    mime: 'image/jpeg',
    bytes: 100,
    hasThumb: false,
    width: 100,
    height: 200,
  };
  const video = {
    id: 'media-video',
    kind: 'video',
    name: 'clip.mp4',
    mime: 'video/mp4',
    bytes: 200,
    hasThumb: false,
    width: 320,
    height: 180,
    durationMs: 3000,
  };
  const audio = {
    id: 'media-audio',
    kind: 'audio',
    name: 'note.m4a',
    mime: 'audio/mp4',
    bytes: 300,
    hasThumb: false,
    durationMs: 2000,
  };
  const file = {
    id: 'media-file',
    kind: 'file',
    name: 'report.pdf',
    mime: 'application/pdf',
    bytes: 400,
    hasThumb: false,
  };
  const mediaEntry = { ...entry, entryId: 'media-entry', media: [image, video, audio, file] };
  reply('day', ok({ ...batch, items: [mediaEntry], total: 1 }));
  const p = await openDetail();
  expect(p.data.view.phase).toBe('ready');
  if (observer.callback === null) {
    throw new Error('detail media observer was not registered');
  }
  const notify = observer.callback;
  notify({ id: 'entry-media-entry' });
  notify({ id: 'entry-missing' });
  await flush();
  await p.onMediaOpen({ currentTarget: { dataset: {} } });
  await p.onMediaOpen({
    currentTarget: { dataset: { entryId: 'media-entry', mediaId: 'missing' } },
  });
  await p.onMediaOpen({
    currentTarget: { dataset: { entryId: 'media-entry', mediaId: 'media-file' } },
  });
  await p.onMediaOpen({
    currentTarget: { dataset: { entryId: 'media-entry', mediaId: 'media-image' } },
  });
  await p.onAudioToggle({ currentTarget: { dataset: {} } });
  await p.onAudioToggle({ currentTarget: { dataset: { mediaId: 'missing' } } });
  await p.onAudioToggle({ currentTarget: { dataset: { mediaId: 'media-audio' } } });
  p.onAudioSeek({ currentTarget: { dataset: {} }, detail: { value: 1 } });
  p.onAudioSeek({
    currentTarget: { dataset: { mediaId: 'media-audio' } },
    detail: { value: 1 },
  });
  p.onAudioSpeed({ currentTarget: { dataset: {} } });
  p.onAudioSpeed({ currentTarget: { dataset: { mediaId: 'media-audio' } } });
  p.onHide();
  p.onUnload();
});

it('starts a known preview alongside marks and keeps it visible during refresh', async () => {
  const p = mount(calendar);
  const marks = deferReply('month');
  const showing = p.onShow();
  await flush();
  expect(client(0).readDay).toHaveBeenCalledTimes(1);
  marks.resolve(ok({ days: [] }));
  await showing;
  const next = deferReply('month');
  const refresh = p.onShow();
  await flush();
  expect(p.data.busy).toBe(false);
  expect(p.data.text).toBe(entry.text);
  expect(p.data.cells.length).toBeGreaterThan(0);
  next.resolve(ok({ days: [] }));
  await refresh;
});

it('runs a confirmed search after login unless edited', async () => {
  const p = mount(search);
  p.onLoad();
  const showing = p.onShow();
  p.onInput({ detail: { value: 'abc' } });
  await p.submit();
  await showing;
  expect(client(0).searchEntries).toHaveBeenCalledTimes(1);
  const returning = p.onShow();
  await p.submit();
  p.clear();
  await returning;
  expect(client(1).searchEntries).not.toHaveBeenCalled();
});

it('uses the current selection without an account request until the date changes', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-27T15:59:59Z'));
  const p = await openCalendar();
  await p.onShow();
  expect(client(1).readAccount).not.toHaveBeenCalled();
  expect(client(1).readMonth).toHaveBeenCalledTimes(1);
  expect(client(1).readDay).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(Date.parse('2026-12-27T16:00:00Z'));
  reply('account', ok({ ...user, today: '2026-12-28' }));
  await p.onShow();
  expect(client(2).readAccount).toHaveBeenCalledTimes(1);
  expect(p.data.today).toBe('2026-12-28');
});
it('renders a cached month immediately, refreshes the latest mark and skips empty previews', async () => {
  const p = await openCalendar();
  reply('month', ok({ days: [] }));
  await p.onPrev();
  expect(client(0).readDay).toHaveBeenCalledTimes(1);
  expect(p.data.count).toBe(0);
  const gate = deferReply('month');
  const pending = p.onNext();
  expect(p.data.cells.some((c) => c.day === day && c.marked)).toBe(true);
  expect(p.data.text).toBe(entry.text);
  expect(p.data.busy).toBe(false);
  const newer = '2026-12-26';
  reply('day', ok({ ...batch, items: [{ ...entry, day: newer, text: 'new' }] }));
  gate.resolve(ok({ days: [{ day: newer, count: 1 }] }));
  await pending;
  expect(p.data).toMatchObject({ day: newer, text: 'new', count: 1 });
});

it('refreshes a cached preview in parallel, evicts old months and clears on account change', async () => {
  const p = await openCalendar();
  reply('month', ok({ days: [] }));
  await p.onPrev();
  const pending = deferReply('month');
  const next = p.onNext();
  expect(client(0).readDay).toHaveBeenCalledTimes(2);
  expect(p.data.text).toBe(entry.text);
  pending.resolve(ok({ days: [{ day, count: 1 }] }));
  await next;
  for (let i = 0; i < 3; i++) {
    reply('month', ok({ days: [] }));
    await p.onPrev();
  }
  const evicted = p.loadMonth('2026-12');
  expect(p.data.cells).toHaveLength(0);
  expect(p.data.text).toBe('');
  await evicted;
  login.mockResolvedValueOnce(ok({ token: 'tb', accountKey: 'acc-b' }));
  reply('account', ok({ ...user, latestDay: '2026-11-05' }));
  await p.onShow();
  const another = p.onNext();
  expect(p.data.cells).toHaveLength(0);
  expect(p.data.text).toBe('');
  await another;
});

it('reconciles a stale preview against the newer month count', async () => {
  reply('month', ok({ days: [{ day, count: 1 }] }));
  reply('day', ok({ ...batch, items: [], total: 0 }));
  reply('day', ok({ ...batch, items: [{ ...entry, text: 'fresh' }], total: 1 }));
  const p = await openCalendar();
  expect(client(0).readDay).toHaveBeenCalledTimes(2);
  expect(p.data).toMatchObject({ day, count: 1, text: 'fresh', busy: false });
  expect(p.data.cells.find((cell) => cell.day === day)?.marked).toBe(true);
});

it('updates a stale mark when the preview has a newer entry', async () => {
  reply('month', ok({ days: [] }));
  reply('day', ok({ ...batch, items: [entry], total: 1 }));
  const p = await openCalendar();
  expect(client(0).readDay).toHaveBeenCalledTimes(1);
  expect(p.data).toMatchObject({ day, count: 1, text: entry.text, busy: false });
  expect(p.data.cells.find((cell) => cell.day === day)?.marked).toBe(true);
});

it('discards a preview retry that resolves after switching months', async () => {
  reply('month', ok({ days: [{ day, count: 1 }] }));
  reply('day', ok({ ...batch, items: [], total: 0 }));
  const retry = deferReply('day');
  const p = mount(calendar);
  const showing = p.onShow();
  await flush();
  expect(client(0).readDay).toHaveBeenCalledTimes(2);
  reply('month', ok({ days: [] }));
  const previous = p.onPrev();
  await flush();
  await previous;
  retry.resolve(ok({ ...batch, items: [entry], total: 1 }));
  await showing;
  expect(p.data).toMatchObject({ month: '2026-11', day: '2026-11-01', count: 0, text: '' });
});

it('corrects a search jump that only reached the top of the paper', async () => {
  vi.spyOn(measurement, 'measureReader').mockResolvedValue({
    scrollTop: 0,
    viewportTop: 100,
    viewportBottom: 500,
    entries: [{ id: '1-id', top: 680, bottom: 760 }],
  });
  const p = await openDetail({ day, anchor: '1-id' });
  expect(p.data.scrollTop).toBe(580);
});

it.each([1, 2])('等待搜索命中在第 %i 次未渲染后出现', async (misses) => {
  const viewport = { viewportTop: 100, viewportBottom: 500, scrollTop: 0 };
  const measure = vi.spyOn(measurement, 'measureReader');
  for (let i = 0; i < misses; i++) measure.mockResolvedValueOnce({ ...viewport, entries: [] });
  measure.mockResolvedValue({ ...viewport, entries: [{ id: '1-id', top: 680, bottom: 760 }] });
  const p = await openDetail({ day, anchor: '1-id' });
  if (misses === 2) await p.onReaderScroll({ detail: { scrollTop: 10 } });
  expect(p.data.scrollTop).toBe(580);
  await p.onReaderScroll();
  expect(measure).toHaveBeenCalledTimes(misses + 1);
});

it('卸载后丢弃迟到的搜索命中测量', async () => {
  const viewport = { viewportTop: 100, viewportBottom: 500, scrollTop: 0 };
  const measure = vi
    .spyOn(measurement, 'measureReader')
    .mockResolvedValue({ ...viewport, entries: [] });
  const p = await openDetail({ day, anchor: '1-id' });
  measure.mockResolvedValue({ ...viewport, entries: [{ id: '1-id', top: 680, bottom: 760 }] });
  const pending = p.onReaderScroll();
  p.onUnload();
  await pending;
  expect(p.data.scrollTop).toBe(0);
});

it('切换账号后旧搜索测量不能覆盖新会话位置', async () => {
  const viewport = { viewportTop: 100, viewportBottom: 500, scrollTop: 0 };
  const measure = vi
    .spyOn(measurement, 'measureReader')
    .mockResolvedValue({ ...viewport, entries: [] });
  const p = await openDetail({ day, anchor: '1-id' });
  const late = deferred<measurement.ReaderMeasurement>();
  measure.mockReturnValueOnce(late.promise);
  const pending = p.onReaderScroll();
  login.mockResolvedValueOnce(ok({ token: 'tb', accountKey: 'acc-b' }));
  await p.onShow();
  late.resolve({ ...viewport, entries: [{ id: '1-id', top: 680, bottom: 760 }] });
  await pending;
  expect(p.data.scrollTop).toBe(0);
});

it('详情前插恢复忽略连续滚动中迟到的旧帧', async () => {
  const p = await openDetail();
  vi.stubGlobal('wx', { nextTick: (done: () => void) => done() });
  const frame = {
    viewportTop: 100,
    viewportBottom: 819,
    entries: [{ id: '1-id', top: 150, bottom: 220 }],
  };
  const late = deferred<measurement.ReaderMeasurement>();
  vi.spyOn(measurement, 'measureReader')
    .mockReturnValueOnce(late.promise)
    .mockResolvedValue({ ...frame, scrollTop: 500 });
  await p.onReaderScroll({ detail: { scrollTop: 300 } });
  const restore = p.align({ entryId: '1-id', offset: 24 }, () => true);
  await flush();
  await p.onReaderScroll({ detail: { scrollTop: 500 } });
  late.resolve({ ...frame, scrollTop: 300 });
  await restore;
  expect(p.data.scrollTop).toBe(526);
  expect(500 + 50 - p.data.scrollTop).toBe(24);
});
