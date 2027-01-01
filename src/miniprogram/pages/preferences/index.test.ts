import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { DEFAULT_READER_PREFERENCES, readerTextStyle } from '../../reader/preferences.js';

const { connectMock, stateOf } = vi.hoisted(() => {
  const states = new WeakMap<
    object,
    { sessionEpoch: number; taskEpoch: number; connection: unknown; accountKey: string }
  >();
  return {
    connectMock: vi.fn<() => Promise<unknown>>(),
    stateOf: (page: object) => {
      let state = states.get(page);
      if (state === undefined) {
        state = { sessionEpoch: 0, taskEpoch: 0, connection: null, accountKey: '' };
        states.set(page, state);
      }
      return state;
    },
  };
});

vi.mock('../../reader/history.js', () => ({
  registerPage: (options: unknown) => options,
  connect: connectMock,
  readerPageState: () => stateOf,
}));
vi.mock('../../layout.js', () => ({
  readPageShellLayout: () => ({ contentHeight: 667, windowWidth: 390 }),
}));

import { page } from './index.js';

const storage = new Map<string, unknown>();

function mount() {
  const data = structuredClone(page.data);
  return {
    ...page,
    data,
    setData(patch: Partial<typeof page.data>) {
      Object.assign(data, patch);
    },
  };
}

function deferred<T>() {
  let resolve: ((value: T) => void) | null = null;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return {
    promise,
    resolve(value: T) {
      if (resolve !== null) resolve(value);
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  connectMock.mockReset();
  storage.clear();
  vi.stubGlobal('wx', {
    getStorageSync(key: string) {
      return storage.get(key) ?? '';
    },
    setStorageSync(key: string, value: unknown) {
      storage.set(key, value);
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('loads account preferences and renders the selected style', async () => {
  const ctx = mount();
  ctx.onLoad();
  expect(ctx.data.height).toBe(667);
  connectMock.mockResolvedValue({ ok: true, value: { accountKey: 'acc-a' } });
  await ctx.onShow();
  expect(ctx.data).toMatchObject({
    accountKey: 'acc-a',
    font: DEFAULT_READER_PREFERENCES.font,
    showLines: DEFAULT_READER_PREFERENCES.showLines,
    textStyle: readerTextStyle(DEFAULT_READER_PREFERENCES),
    error: '',
  });

  storage.set('little-days.reader-preferences.acc-b', { font: 'large', showLines: false });
  connectMock.mockResolvedValue({ ok: true, value: { accountKey: 'acc-b' } });
  await ctx.onShow();
  expect(ctx.data).toMatchObject({
    accountKey: 'acc-b',
    ready: true,
    font: 'large',
    showLines: false,
    textStyle: readerTextStyle({ font: 'large', showLines: false }),
  });

  connectMock.mockResolvedValue({ ok: true, value: { accountKey: 'acc-a' } });
  await ctx.onShow();
  expect(ctx.data).toMatchObject({
    accountKey: 'acc-a',
    ready: true,
    font: DEFAULT_READER_PREFERENCES.font,
    showLines: DEFAULT_READER_PREFERENCES.showLines,
  });
});

it('shows a retry message when the account connection fails', async () => {
  const ctx = mount();
  connectMock.mockResolvedValue({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });
  await ctx.onShow();
  expect(ctx.data.error).toContain('网络');
});

it('ignores a stale connection result', async () => {
  const first = deferred<unknown>();
  connectMock.mockReturnValueOnce(first.promise);
  connectMock.mockResolvedValueOnce({ ok: true, value: { accountKey: 'acc-new' } });
  const ctx = mount();
  const old = ctx.onShow();
  const latest = ctx.onShow();
  first.resolve({ ok: true, value: { accountKey: 'acc-old' } });
  await Promise.all([old, latest]);
  expect(ctx.data.accountKey).toBe('acc-new');
});

it('saves font size and line preference changes for the current account', async () => {
  connectMock.mockResolvedValue({ ok: true, value: { accountKey: 'acc-a' } });
  const ctx = mount();
  await ctx.onShow();
  ctx.onFontSelect({ currentTarget: { dataset: { font: 'xlarge' } } });
  expect(ctx.data.font).toBe('xlarge');
  expect(ctx.data.textStyle).toContain('font-size: 23px');
  expect(storage.get('little-days.reader-preferences.acc-a')).toStrictEqual({
    font: 'xlarge',
    showLines: true,
  });
  ctx.onFontSelect({ currentTarget: { dataset: {} } });
  ctx.onFontSelect({ currentTarget: { dataset: { font: 'invalid' } } });
  expect(ctx.data.font).toBe('xlarge');
  ctx.toggleLines();
  expect(ctx.data.showLines).toBe(false);
  expect(ctx.data.textStyle).not.toContain('background-image');
  expect(storage.get('little-days.reader-preferences.acc-a')).toStrictEqual({
    font: 'xlarge',
    showLines: false,
  });
});

it('ignores changes until an account is connected and clears state on unload', async () => {
  const disconnected = mount();
  disconnected.onFontSelect({ currentTarget: { dataset: { font: 'small' } } });
  disconnected.toggleLines();
  disconnected.persist();
  expect(disconnected.data.font).toBe(DEFAULT_READER_PREFERENCES.font);
  expect(disconnected.data.showLines).toBe(DEFAULT_READER_PREFERENCES.showLines);
  expect(storage.size).toBe(0);

  connectMock.mockResolvedValue({ ok: true, value: { accountKey: 'acc-a' } });
  const connected = mount();
  await connected.onShow();
  const state = stateOf(connected);
  connected.onUnload();
  expect(state.connection).toBeNull();
  expect(state.accountKey).toBe('');
});

it('invalidates failed reconnects and reads back current-account preferences', async () => {
  connectMock.mockResolvedValue({ ok: true, value: { accountKey: 'acc-a' } });
  const ctx = mount();
  await ctx.onShow();
  ctx.onFontSelect({ currentTarget: { dataset: { font: 'xlarge' } } });
  const storedA = storage.get('little-days.reader-preferences.acc-a');

  connectMock.mockResolvedValue({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });
  await ctx.onShow();
  expect(ctx.data).toMatchObject({ accountKey: '', ready: false });
  expect(stateOf(ctx)).toMatchObject({ accountKey: '', connection: null });
  ctx.toggleLines();
  ctx.onFontSelect({ currentTarget: { dataset: { font: 'small' } } });
  expect(ctx.data.font).toBe('xlarge');
  expect(ctx.data.showLines).toBe(true);
  expect(storage.get('little-days.reader-preferences.acc-a')).toStrictEqual(storedA);

  storage.set('little-days.reader-preferences.acc-b', { font: 'small', showLines: false });
  connectMock.mockResolvedValue({ ok: true, value: { accountKey: 'acc-b' } });
  await ctx.onShow();
  expect(ctx.data).toMatchObject({
    accountKey: 'acc-b',
    ready: true,
    font: 'small',
    showLines: false,
  });
  ctx.toggleLines();
  expect(storage.get('little-days.reader-preferences.acc-b')).toStrictEqual({
    font: 'small',
    showLines: true,
  });
  expect(storage.get('little-days.reader-preferences.acc-a')).toStrictEqual(storedA);

  connectMock.mockResolvedValue({ ok: true, value: { accountKey: 'acc-a' } });
  await ctx.onShow();
  expect(ctx.data).toMatchObject({
    accountKey: 'acc-a',
    ready: true,
    font: 'xlarge',
    showLines: true,
  });
});

it('ignores a connection that resolves after unload', async () => {
  const pending = deferred<unknown>();
  connectMock.mockReturnValueOnce(pending.promise);
  const ctx = mount();
  const showing = ctx.onShow();
  ctx.onUnload();
  pending.resolve({ ok: true, value: { accountKey: 'acc-a' } });
  await showing;
  expect(ctx.data).toMatchObject({ accountKey: '', ready: false, error: '' });
  expect(stateOf(ctx)).toMatchObject({ accountKey: '', connection: null });
});
