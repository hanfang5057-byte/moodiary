import { expect, it } from 'vite-plus/test';
import {
  FONT_PRESETS,
  THEME_VARIABLES,
  buildReaderTextStyle,
  buildThemeVariables,
} from './theme.js';

it('keeps the four reader typography presets aligned with the design values', () => {
  expect(FONT_PRESETS).toStrictEqual({
    small: { label: '小', fontSize: 15, lineHeight: 25 },
    standard: { label: '标准', fontSize: 17, lineHeight: 29 },
    large: { label: '大', fontSize: 20, lineHeight: 34 },
    xlarge: { label: '特大', fontSize: 23, lineHeight: 39 },
  });
});

it('serializes the paper theme variables for Skyline pages', () => {
  const style = buildThemeVariables();
  for (const [name, value] of Object.entries(THEME_VARIABLES)) {
    expect(style).toContain(`${name}: ${value};`);
  }
  expect(style).toContain('--ld-paper: #f7f1e5;');
  expect(style).toContain('--ld-rule: #e5dccb;');
});

it('builds reader text styles with optional aligned paper rules', () => {
  const withoutLines = buildReaderTextStyle(17, 29, false);
  expect(withoutLines).toBe('font-size: 17px; line-height: 29px;');
  const withLines = buildReaderTextStyle(17, 29, true);
  expect(withLines).toContain('font-size: 17px; line-height: 29px;');
  expect(withLines).toContain(
    'background-image: linear-gradient(to bottom, transparent 28px, #e5dccb 28px, #e5dccb 29px);',
  );
  expect(withLines).toContain('background-size: 100% 29px;');
});
