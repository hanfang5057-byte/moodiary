import { expect, it } from 'vite-plus/test';
import { buildReaderTextStyle } from '../../theme.js';
import { P0_ENTRY_COUNT, createP0Entries } from './sample.js';

it('builds the deterministic 200-entry reading sample', () => {
  const entries = createP0Entries();
  expect(entries).toHaveLength(P0_ENTRY_COUNT);
  expect(entries[0]).toStrictEqual({
    entryId: 'e_0001',
    time: '06:00',
    timeLabel: '记录于 06:00',
    text: '第 1 条 P0 样张：今天把一件小事认真记下来。长文连续滚动时不应该被切成翻页，也不应该为了横线把正文变成图片。',
    showMedia: false,
  });
  expect(entries[6]?.text).toContain('第 7 条 P0 长文样张');
  expect(entries[11]?.showMedia).toBe(true);
  expect(entries[12]?.time).toBeNull();
  expect(entries[12]?.timeLabel).toBe('时间未记');
  expect(entries[96]?.showMedia).toBe(true);
});

it('builds ruled and plain text styles from the current font preset', () => {
  expect(buildReaderTextStyle(17, 29, true)).toBe(
    'font-size: 17px; line-height: 29px; background-image: linear-gradient(to bottom, transparent 28px, #e4e9e1 28px, #e4e9e1 29px); background-size: 100% 29px; background-repeat: repeat-y;',
  );
  expect(buildReaderTextStyle(20, 34, false)).toBe('font-size: 20px; line-height: 34px;');
});
