import { afterAll, expect, it, vi } from 'vite-plus/test';
import { DEFAULT_READER_PREFERENCES, readerTextStyle, wxPreferenceStore } from './preferences.js';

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
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it('reads defaults, saves and validates preferences per account', () => {
  const account = '11111111-1111-4111-8111-111111111111';
  expect(wxPreferenceStore.read(account)).toStrictEqual(DEFAULT_READER_PREFERENCES);
  wxPreferenceStore.write(account, { font: 'large', showLines: false });
  expect(wxPreferenceStore.read(account)).toStrictEqual({ font: 'large', showLines: false });
  expect(wxPreferenceStore.read('another-account')).toStrictEqual(DEFAULT_READER_PREFERENCES);
  storage.set(`little-days.reader-preferences.${account}`, { font: 'huge', showLines: true });
  expect(wxPreferenceStore.read(account)).toStrictEqual(DEFAULT_READER_PREFERENCES);
});

it('ignores storage failures and renders the selected reader style', () => {
  storageFails = true;
  expect(wxPreferenceStore.read('account')).toStrictEqual(DEFAULT_READER_PREFERENCES);
  expect(() =>
    wxPreferenceStore.write('account', { font: 'small', showLines: true }),
  ).not.toThrow();
  storageFails = false;
  expect(readerTextStyle({ font: 'small', showLines: false })).toBe(
    'font-size: 15px; line-height: 25px;',
  );
  expect(readerTextStyle({ font: 'xlarge', showLines: true })).toContain(
    'font-size: 23px; line-height: 39px;',
  );
});
