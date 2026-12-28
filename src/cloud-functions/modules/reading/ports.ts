import type { Media } from '../../../shared/contracts/journal.js';
import type { MonthDay } from './types.js';
import type { ErrorCode } from '../../../shared/errors.js';
import type { Result } from '../../../shared/result.js';

export interface ReadEntry {
  readonly entryId: string;
  readonly day: string;
  readonly time: string | null;
  readonly text: string;
  readonly recordedAt: string;
  readonly seq: number;
  readonly media: Media[];
}

export interface DayCursorBoundary {
  readonly direction: 'before' | 'after';
  readonly hasTime: boolean;
  readonly time: string | null;
  readonly seq: number;
}

export interface SearchCursorBoundary {
  readonly day: string;
  readonly hasTime: boolean;
  readonly time: string | null;
  readonly seq: number;
}

export interface DayWindow {
  readonly items: readonly ReadEntry[];
  readonly total: number;
  readonly hasBefore: boolean;
  readonly hasAfter: boolean;
}

export interface ReadingStore {
  currentVersion(accountKey: string): Promise<Result<number, ErrorCode>>;
  monthDays(input: {
    readonly accountKey: string;
    readonly month: string;
  }): Promise<Result<MonthDay[], ErrorCode>>;
  dayWindow(input: {
    readonly accountKey: string;
    readonly day: string;
    readonly snapshotSeq: number;
    readonly limit: number;
    readonly anchorId: string | null;
    readonly cursor: DayCursorBoundary | null;
  }): Promise<Result<DayWindow, ErrorCode>>;
  dayChanges(input: {
    readonly accountKey: string;
    readonly day: string;
    readonly sinceSeq: number;
  }): Promise<
    Result<
      {
        readonly addedCount: number;
        readonly firstAddedId: string | null;
        readonly committedSeq: number;
      },
      ErrorCode
    >
  >;
  search(input: {
    readonly accountKey: string;
    readonly query: string;
    readonly snapshotSeq: number;
    readonly limit: number;
    readonly cursor: SearchCursorBoundary | null;
  }): Promise<
    Result<{ readonly items: readonly ReadEntry[]; readonly hasMore: boolean }, ErrorCode>
  >;
}
