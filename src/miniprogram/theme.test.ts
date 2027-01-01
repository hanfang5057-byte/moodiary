import { expect, it } from 'vite-plus/test';
import {
  FONT_PRESET_IDS,
  FONT_PRESETS,
  THEME_VARIABLES,
  buildReaderTextStyle,
  buildThemeVariables,
  isFontPresetId,
} from './theme.js';

it('keeps the four reader typography presets aligned with the design values', () => {
  expect(FONT_PRESETS).toStrictEqual({
    small: { label: '小', fontSize: 15, lineHeight: 25 },
    standard: { label: '标准', fontSize: 17, lineHeight: 29 },
    large: { label: '大', fontSize: 20, lineHeight: 34 },
    xlarge: { label: '特大', fontSize: 23, lineHeight: 39 },
  });
  expect(FONT_PRESET_IDS).toStrictEqual(['small', 'standard', 'large', 'xlarge']);
  for (const id of FONT_PRESET_IDS) {
    expect(isFontPresetId(id)).toBe(true);
  }
  expect(isFontPresetId('huge')).toBe(false);
});

it('serializes the paper theme variables for Skyline pages', () => {
  const style = buildThemeVariables();
  for (const [name, value] of Object.entries(THEME_VARIABLES)) {
    expect(style).toContain(`${name}: ${value};`);
  }
  expect(style).toContain('--ld-paper: #f4f5f3;');
  expect(style).toContain('--ld-rule: #e4e9e1;');
});

it('builds reader text styles with optional aligned paper rules', () => {
  const withoutLines = buildReaderTextStyle(17, 29, false);
  expect(withoutLines).toBe('font-size: 17px; line-height: 29px;');
  const withLines = buildReaderTextStyle(17, 29, true);
  expect(withLines).toContain('font-size: 17px; line-height: 29px;');
  expect(withLines).toContain(
    'background-image: linear-gradient(to bottom, transparent 28px, #e4e9e1 28px, #e4e9e1 29px);',
  );
  expect(withLines).toContain('background-size: 100% 29px;');
});
