import '../zod-config.js';
import { z } from 'zod';
import {
  FONT_PRESET_IDS,
  FONT_PRESETS,
  buildReaderTextStyle,
  type FontPresetId,
} from '../theme.js';

export interface ReaderPreferences {
  readonly font: FontPresetId;
  readonly showLines: boolean;
}

export const DEFAULT_READER_PREFERENCES: ReaderPreferences = {
  font: 'standard',
  showLines: true,
};

const preferenceSchema = z
  .strictObject({
    font: z.enum(FONT_PRESET_IDS),
    showLines: z.boolean(),
  })
  .readonly();

export interface PreferenceStore {
  read(accountKey: string): ReaderPreferences;
  write(accountKey: string, preferences: ReaderPreferences): void;
}

function preferenceStorageKey(accountKey: string): string {
  return `little-days.reader-preferences.${accountKey}`;
}

export function readerTextStyle(preferences: ReaderPreferences): string {
  const preset = FONT_PRESETS[preferences.font];
  return buildReaderTextStyle(preset.fontSize, preset.lineHeight, preferences.showLines);
}

export const wxPreferenceStore: PreferenceStore = {
  read(accountKey) {
    try {
      const stored: unknown = wx.getStorageSync(preferenceStorageKey(accountKey));
      const parsed = preferenceSchema.safeParse(stored);
      return parsed.success ? parsed.data : DEFAULT_READER_PREFERENCES;
    } catch {
      return DEFAULT_READER_PREFERENCES;
    }
  },
  write(accountKey, preferences) {
    try {
      wx.setStorageSync(preferenceStorageKey(accountKey), preferences);
    } catch {
      // 阅读偏好是可恢复的本地设置，写入失败不影响当前阅读。
    }
  },
};
