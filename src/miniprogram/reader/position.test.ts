import { afterAll, expect, it, vi } from 'vite-plus/test';
import { pickReadingPosition, restoreScrollTop, wxPositionStore } from './position.js';

const storage = new Map<string, unknown>();
let storageFails = false;

vi.stubGlobal('wx', {
  getStorageSync(key: string) {
    if (storageFails) {
      throw new Error('getStorageSync:fail');
    }
    return storage.get(key) ?? '';
  },
  setStorageSync(key: string, value: unknown) {
    if (storageFails) {
      throw new Error('setStorageSync:fail');
    }
    storage.set(key, value);
  },
  removeStorageSync(key: string) {
    if (storageFails) {
      throw new Error('removeStorageSync:fail');
    }
    storage.delete(key);
  },
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it('picks the first visible entry and its offset from the viewport', () => {
  const rects = [
    { id: 'above', top: -120, bottom: 0 },
    { id: 'first', top: 40, bottom: 160 },
    { id: 'second', top: 180, bottom: 260 },
  ];
  expect(pickReadingPosition(rects, 0, 200)).toStrictEqual({
    entryId: 'first',
    offset: 40,
  });
  expect(pickReadingPosition([{ id: 'partial', top: -30, bottom: 10 }], 0, 200)).toStrictEqual({
    entryId: 'partial',
    offset: -30,
  });
  expect(pickReadingPosition([{ id: 'below', top: 220, bottom: 300 }], 0, 200)).toBeNull();
});

it('computes a non-negative restoration scroll position', () => {
  expect(restoreScrollTop(500, 60, 40)).toBe(520);
  expect(restoreScrollTop(10, 20, 40)).toBe(0);
});

it('reads, writes, validates and clears positions per account and day', () => {
  const account = '11111111-1111-4111-8111-111111111111';
  wxPositionStore.write(account, '2026-12-28', { entryId: 'e1', offset: 24 });
  expect(wxPositionStore.read(account, '2026-12-28')).toStrictEqual({
    entryId: 'e1',
    offset: 24,
  });
  expect(wxPositionStore.read(account, '2026-12-27')).toBeNull();
  storage.set(`little-days.reader-position.${account}.2026-12-26`, {
    entryId: 'e2',
    offset: 1.5,
  });
  expect(wxPositionStore.read(account, '2026-12-26')).toBeNull();
  wxPositionStore.clear(account, '2026-12-28');
  expect(wxPositionStore.read(account, '2026-12-28')).toBeNull();
});

it('ignores storage failures', () => {
  storageFails = true;
  expect(wxPositionStore.read('account', '2026-12-28')).toBeNull();
  expect(() =>
    wxPositionStore.write('account', '2026-12-28', { entryId: 'e1', offset: 0 }),
  ).not.toThrow();
  expect(() => wxPositionStore.clear('account', '2026-12-28')).not.toThrow();
  storageFails = false;
});
