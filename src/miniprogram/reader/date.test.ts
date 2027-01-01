import { expect, it } from 'vite-plus/test';
import { entryTimeLabel } from './date.js';

it('labels entry times as record time while leaving unknown times unmarked', () => {
  expect(entryTimeLabel('08:12')).toBe('记录于 08:12');
  expect(entryTimeLabel(null)).toBe('时间未记');
});
