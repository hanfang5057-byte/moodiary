import { expect, it, vi, beforeEach } from 'vite-plus/test';
import { page as calendar } from './memories/index.js';
import { page as detail } from './detail/index.js';
import { page as search } from './search/index.js';
import { page as account } from './account/index.js';
import { connect, grid, highlight, shift } from '../reader/history.js';
import { ok, err } from '../../shared/result.js';
const { api, login, config } = vi.hoisted(() => {
  const settings: { SERVICE_API_BASE: string | null } = { SERVICE_API_BASE: 'https://example.org' };
  vi.stubGlobal('Page', vi.fn());
  return {
    api: {
      readAccount: vi.fn<() => Promise<unknown>>(),
      readMonth: vi.fn<() => Promise<unknown>>(),
      readDay: vi.fn<() => Promise<unknown>>(),
      searchEntries: vi.fn<() => Promise<unknown>>(),
      setToken: vi.fn<(token: string) => void>(),
    },
    login: vi.fn<() => Promise<unknown>>(),
    config: settings,
  };
});
vi.mock('../api-client.js', () => ({ createApiClient: () => api }));
vi.mock('../config.js', () => config);
vi.mock('../auth.js', () => ({ openSession: login, authFailure: (code: string) => ({ code }) }));
vi.mock('../layout.js', () => ({ readPageShellLayout: () => ({ contentHeight: 667 }) }));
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
const entry = { day, time: '08:12', entryId: '1-id', text: '遇见白色狗' };
const batch = { items: [entry], version: 'v_1', total: 1, before: null, after: null };
const fail = err({ code: 'UNAVAILABLE' });
const stale = err({ code: 'CURSOR_STALE' });
const user = { today: '2026-12-27', latestDay: day, displayName: null, dayCount: 3 };
beforeEach(() => {
  vi.resetAllMocks();
  config.SERVICE_API_BASE = 'https://example.org';
  login.mockResolvedValue(ok({ token: 't' }));
  api.readAccount.mockResolvedValue(ok(user));
  api.readMonth.mockResolvedValue(ok({ days: [{ day, count: 1 }] }));
  api.readDay.mockResolvedValue(ok(batch));
  api.searchEntries.mockResolvedValue(ok({ items: [entry], next: null }));
});
it('uses Monday-first UTC calendar dates and literal case-sensitive highlights', () => {
  expect(grid('2024-02', [])).toHaveLength(32);
  expect(shift('2026-12', 1)).toBe('2027-01');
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
});
it('reads account and reports missing configuration and login failures', async () => {
  const p = mount(account);
  await p.onShow();
  expect(p.data).toMatchObject({ name: '微信用户', count: 3 });
  api.readAccount.mockResolvedValueOnce(ok({ ...user, displayName: '松' }));
  await p.onShow();
  expect(p.data.name).toBe('松');
  login.mockResolvedValueOnce(fail);
  await p.onShow();
  expect(p.data.error).toContain('网络');
  config.SERVICE_API_BASE = null;
  expect(await connect()).toEqual(fail);
});
it('keeps selection, marks and previews across navigation and midnight', async () => {
  const p = mount(calendar);
  await p.onShow();
  expect(p.data).toMatchObject({ day, caption: '12月24日 · 星期四', text: entry.text, count: 1 });
  expect(p.data.cells.filter((c) => c.marked)).toEqual([{ day, number: 24, marked: true }]);
  await p.onNext();
  await p.select('2026-12-28');
  expect(api.readDay).toHaveBeenCalledTimes(1);
  await p.onPrev();
  expect(p.data.day).toBe('2026-11-01');
  await p.onNext();
  expect(p.data.day).toBe(day);
  await p.onPick({ detail: { value: '2024-02' } });
  expect(p.data.title).toBe('2024 年 2 月');
  await p.goToday();
  expect(p.data.day).toBe(user.today);
  api.readDay.mockResolvedValueOnce(ok({ ...batch, items: [], total: 0 }));
  await p.onDay({ currentTarget: { dataset: { day } } });
  expect(p.data.text).toBe('');
  api.readAccount.mockResolvedValueOnce(ok({ ...user, today: '2026-12-28' }));
  await p.onShow();
  expect(p.data.today).toBe('2026-12-28');
  expect(p.data.day).toBe(day);
});
it('ignores stale months and days and blocks selection until marks arrive', async () => {
  const p = mount(calendar);
  await p.onShow();
  await Promise.all([p.onPrev(), p.onNext()]);
  expect(p.data.month).toBe('2026-12');
  await Promise.all([
    p.loadMonth('2026-12'),
    p.onDay({ currentTarget: { dataset: { day: '2026-12-18' } } }),
  ]);
  expect(p.data.cells.some((c) => c.marked)).toBe(true);
  await Promise.all([p.select(day), p.select('2026-12-10')]);
  expect(p.data.day).toBe('2026-12-10');
});
it('recovers failed session, account, month and preview without mixing responses', async () => {
  const p = mount(calendar);
  login.mockResolvedValueOnce(fail);
  await p.onShow();
  expect(p.data.error).toContain('网络');
  api.readAccount.mockResolvedValueOnce(fail);
  await p.onRetry();
  expect(p.data.error).toContain('网络');
  api.readMonth.mockResolvedValueOnce(fail);
  await p.onRetry();
  expect(p.data.error).toContain('网络');
  api.readDay.mockResolvedValueOnce(fail);
  await p.onRetry();
  expect(p.data.error).toContain('网络');
  await Promise.all([p.onRetry(), p.onRetry()]);
  expect(p.data.error).toBe('');
  login.mockResolvedValueOnce(fail);
  await Promise.all([p.onRetry(), p.onRetry()]);
  expect(p.data.text).toBe(entry.text);
  const empty = mount(calendar);
  api.readAccount.mockResolvedValueOnce(ok({ ...user, latestDay: null }));
  await empty.onShow();
  expect(empty.data.day).toBe(user.today);
});
it('retains input, paginates, resets stale cursors and ignores cleared requests', async () => {
  const p = mount(search);
  p.onLoad();
  await p.submit();
  expect(api.searchEntries).not.toHaveBeenCalled();
  p.onInput({ detail: { value: ' 白色狗 ' } });
  login.mockResolvedValueOnce(fail);
  await p.submit();
  expect(p.data.input).toBe('白色狗');
  expect(p.data.error).toContain('网络');
  api.searchEntries.mockResolvedValueOnce(ok({ items: [entry], next: 'cursor' }));
  await p.onRetry();
  expect(p.data.rows[0]?.parts[1]?.hit).toBe(true);
  expect(p.data.rows[0]?.url).toBe('/pages/detail/index?day=2026-12-24&anchor=1-id');
  api.searchEntries.mockResolvedValueOnce(stale);
  await Promise.all([p.more(), p.more()]);
  expect(p.data.next).toBe('');
  await p.onRetry();
  expect(p.data.rows).toHaveLength(1);
  await p.more();
  const request = p.submit();
  p.clear();
  await request;
  expect(p.data.rows).toEqual([]);
});
it('rejects invalid routes and loads calendar details without a search anchor', async () => {
  const p = mount(detail);
  await p.onLoad({ day: 'invalid' });
  await p.onRetry();
  expect(api.readDay).not.toHaveBeenCalled();
  await p.onLoad({ day, anchor: '' });
  expect(p.data.error).toContain('不可用');
  await p.onLoad({ day });
  await p.older();
  expect(p.data.view.entries).toEqual([entry]);
});
it('locates the search hit and retries the failed direction before continuing', async () => {
  const p = mount(detail);
  api.readDay.mockResolvedValueOnce(ok({ ...batch, before: 'b', after: 'a' }));
  await Promise.all([p.onLoad({ day, anchor: '1-id' }), p.onRetry()]);
  expect(p.data.target).toBe('entry-1-id');
  login.mockResolvedValueOnce(fail);
  await p.older();
  expect(p.data.error).toContain('网络');
  await p.onRetry();
  expect(api.readDay).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'b' }));
  expect(p.data.target).toBe('entry-1-id');
  await p.newer();
  expect(api.readDay).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'a' }));
});
it('keeps the reading anchor when older entries are prepended', async () => {
  const p = mount(detail);
  api.readDay.mockResolvedValueOnce(ok({ ...batch, before: 'b', after: 'a' }));
  await p.onLoad({ day });
  const measurements: unknown[] = [
    [{ top: 100, bottom: 500, scrollTop: 350 }, [{ id: 'entry-1-id', top: 80, bottom: 160 }]],
    [
      { top: 100, bottom: 500, scrollTop: 350 },
      [
        { id: 'entry-older', top: 60, bottom: 140 },
        { id: 'entry-1-id', top: 158, bottom: 238 },
      ],
    ],
  ];
  vi.stubGlobal('wx', {
    createSelectorQuery() {
      const query = {
        select(selector: string) {
          expect(selector).toBe('.reader');
          return query;
        },
        selectAll(selector: string) {
          expect(selector).toBe('.entry');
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
  api.readDay.mockResolvedValueOnce(
    ok({
      ...batch,
      items: [{ ...entry, entryId: 'older', text: '更早的记录' }],
      before: null,
      after: '1-id',
      total: 2,
    }),
  );
  await p.older();
  expect(api.readDay).toHaveBeenLastCalledWith({ day, cursor: 'b' });
  expect(p.data.view.entries.map((item) => item.entryId)).toStrictEqual(['older', '1-id']);
  expect(p.data.target).toBe('');
  expect(p.data.scrollTop).toBe(428);
  expect(measurements).toHaveLength(0);

  measurements.push([
    { top: 100, bottom: 500, scrollTop: 428 },
    [{ id: 'entry-older', top: 60, bottom: 140 }],
  ]);
  await p.restoreAnchor({ entryId: 'missing', offset: 0 });
  expect(p.data.scrollTop).toBe(428);

  measurements.push([
    { top: 100, bottom: 500, scrollTop: 428 },
    [{ id: 'entry-1-id', top: 100, bottom: 180 }],
  ]);
  await p.restoreAnchor({ entryId: '1-id', offset: 0 });
  expect(p.data.scrollTop).toBe(428);

  measurements.push([
    { top: 100, bottom: 500, scrollTop: 300 },
    [{ id: 'entry-1-id', top: 0, bottom: 80 }],
  ]);
  await p.restoreAnchor({ entryId: '1-id', offset: 0 });
  expect(p.data.scrollTop).toBe(200);

  measurements.push([
    { top: 100, bottom: 500, scrollTop: 300 },
    [{ id: 'entry-1-id', top: 0, bottom: 80 }],
  ]);
  await p.restoreAnchor({ entryId: '1-id', offset: 0 });
  expect(p.data.scrollTop).toBe(200);

  vi.stubGlobal('wx', {
    createSelectorQuery() {
      throw new Error('measure failed');
    },
  });
  await p.restoreAnchor({ entryId: '1-id', offset: 0 });
  expect(p.data.scrollTop).toBe(200);
});
it('reloads a stale detail page from the current reading anchor', async () => {
  const p = mount(detail);
  api.readDay.mockResolvedValueOnce(ok({ ...batch, before: 'b', after: 'a' }));
  await p.onLoad({ day });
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
  api.readDay.mockResolvedValueOnce(stale);
  await p.older();
  expect(p.data.error).toContain('已变化');
  expect(p.data.retry).toBe('initial');
  expect(p.data.retryAnchor).toBe('1-id');
  expect(p.data.retryOffset).toBe(40);
  api.readDay.mockResolvedValueOnce(ok({ ...batch, before: null, after: null }));
  await p.onRetry();
  expect(api.readDay).toHaveBeenLastCalledWith({ day, anchorId: '1-id' });
  expect(p.data.retryAnchor).toBe('');
  expect(p.data.retryOffset).toBe(0);
  expect(p.data.target).toBe('entry-1-id');
  expect(p.data.scrollTop).toBe(60);
  expect(measurements).toHaveLength(0);
});
it('distinguishes missing anchors from stale snapshots', async () => {
  const p = mount(detail);
  api.readDay.mockResolvedValueOnce(stale).mockResolvedValueOnce(err({ code: 'NOT_FOUND' }));
  await p.onLoad({ day, anchor: 'lost' });
  expect(p.data.error).toContain('已变化');
  await p.onRetry();
  expect(p.data.day).toBe('');
});
