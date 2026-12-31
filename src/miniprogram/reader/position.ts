import '../zod-config.js';
import { z } from 'zod';

export interface ReadingPosition {
  readonly entryId: string;
  readonly offset: number;
}

export interface EntryRect {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
}

export interface PositionStore {
  read(accountKey: string, day: string): ReadingPosition | null;
  write(accountKey: string, day: string, position: ReadingPosition): void;
  clear(accountKey: string, day: string): void;
}

const positionSchema = z
  .strictObject({
    entryId: z.string().min(1).max(128),
    offset: z.number().int().min(-100_000).max(100_000),
  })
  .readonly();

function positionStorageKey(accountKey: string, day: string): string {
  return `little-days.reader-position.${accountKey}.${day}`;
}

export function pickReadingPosition(
  rects: readonly EntryRect[],
  viewportTop: number,
  viewportBottom: number,
): ReadingPosition | null {
  let first: EntryRect | undefined;
  for (const rect of rects) {
    const visible = rect.bottom > viewportTop && rect.top < viewportBottom;
    if (visible && (first === undefined || rect.top < first.top)) {
      first = rect;
    }
  }
  if (first === undefined) {
    return null;
  }
  return {
    entryId: first.id,
    offset: Math.round(first.top - viewportTop),
  };
}

export function restoreScrollTop(
  currentScrollTop: number,
  anchorTopRelativeToViewport: number,
  savedOffset: number,
): number {
  return Math.max(0, Math.round(currentScrollTop + anchorTopRelativeToViewport - savedOffset));
}

export const wxPositionStore: PositionStore = {
  read(accountKey, day) {
    let stored: unknown;
    try {
      stored = wx.getStorageSync(positionStorageKey(accountKey, day));
    } catch {
      return null;
    }
    const parsed = positionSchema.safeParse(stored);
    return parsed.success ? parsed.data : null;
  },
  write(accountKey, day, position) {
    try {
      wx.setStorageSync(positionStorageKey(accountKey, day), position);
    } catch {
      // 阅读位置是可恢复的本地偏好，写入失败不影响阅读。
    }
  },
  clear(accountKey, day) {
    try {
      wx.removeStorageSync(positionStorageKey(accountKey, day));
    } catch {
      // 清空失败不会影响服务端数据。
    }
  },
};
