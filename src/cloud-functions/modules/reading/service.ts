import type {
  DayChangesRequest,
  DayChangesResponse,
  DayReadRequest,
  DayReadResponse,
  MonthRequest,
  MonthResponse,
  SearchRequest,
  SearchResponse,
} from '../../../shared/contracts/reading.js';
import type { Entry } from '../../../shared/contracts/journal.js';
import { formatVersion, versionSequence } from '../../../shared/datetime.js';
import type { ErrorCode } from '../../../shared/errors.js';
import { DEFAULT_PAGE_SIZE } from '../../../shared/limits.js';
import { err, ok, type Result } from '../../../shared/result.js';
import type { Principal } from '../identity/index.js';
import type { CursorCodec, DayCursorPayload, SearchCursorPayload } from './cursor.js';
import type { DayCursorBoundary, ReadEntry, ReadingStore, SearchCursorBoundary } from './ports.js';

export interface ReadingDeps {
  readonly store: ReadingStore;
  readonly cursor: CursorCodec;
}

function toEntry(entry: ReadEntry): Entry {
  return {
    entryId: entry.entryId,
    day: entry.day,
    time: entry.time,
    text: entry.text,
    recordedAt: entry.recordedAt,
    media: entry.media,
  };
}

export async function readMonth(
  deps: ReadingDeps,
  principal: Pick<Principal, 'accountKey'>,
  input: MonthRequest,
): Promise<Result<MonthResponse, ErrorCode>> {
  const result = await deps.store.monthDays({
    accountKey: principal.accountKey,
    month: input.month,
  });
  if (!result.ok) {
    return err(result.error);
  }
  return ok({ days: result.value });
}

export async function readDay(
  deps: ReadingDeps,
  principal: Pick<Principal, 'accountKey' | 'committedSeq'>,
  input: DayReadRequest,
): Promise<Result<DayReadResponse, ErrorCode>> {
  const limit = input.limit ?? DEFAULT_PAGE_SIZE;
  let snapshotSeq: number;
  let cursor: DayCursorBoundary | null = null;
  if (input.cursor !== undefined) {
    const decoded = deps.cursor.verify(input.cursor);
    if (!decoded.ok) {
      return err(decoded.error);
    }
    const payload = decoded.value;
    if (
      payload.kind !== 'day' ||
      payload.accountKey !== principal.accountKey ||
      payload.day !== input.day
    ) {
      return err('CURSOR_STALE');
    }
    snapshotSeq = payload.snapshotSeq;
    cursor = {
      direction: payload.direction,
      hasTime: payload.time !== null,
      time: payload.time,
      seq: payload.seq,
    };
  } else if (principal.committedSeq !== undefined) {
    snapshotSeq = principal.committedSeq;
  } else {
    const version = await deps.store.currentVersion(principal.accountKey);
    if (!version.ok) {
      return err(version.error);
    }
    snapshotSeq = version.value;
  }
  const window = await deps.store.dayWindow({
    accountKey: principal.accountKey,
    day: input.day,
    snapshotSeq,
    limit,
    anchorId: cursor === null ? (input.anchorId ?? null) : null,
    cursor,
  });
  if (!window.ok) {
    return err(window.error);
  }
  const items = window.value.items;
  const first = items[0];
  const last = items[items.length - 1];
  const before: string | null =
    window.value.hasBefore && first !== undefined
      ? deps.cursor.sign({
          kind: 'day',
          day: input.day,
          direction: 'before',
          accountKey: principal.accountKey,
          snapshotSeq,
          time: first.time,
          seq: first.seq,
        } satisfies DayCursorPayload)
      : null;
  const after: string | null =
    window.value.hasAfter && last !== undefined
      ? deps.cursor.sign({
          kind: 'day',
          day: input.day,
          direction: 'after',
          accountKey: principal.accountKey,
          snapshotSeq,
          time: last.time,
          seq: last.seq,
        } satisfies DayCursorPayload)
      : null;
  return ok({
    items: items.map(toEntry),
    total: window.value.total,
    version: formatVersion(snapshotSeq),
    before,
    after,
  });
}

export async function readDayChanges(
  deps: ReadingDeps,
  principal: Pick<Principal, 'accountKey'>,
  input: DayChangesRequest,
): Promise<Result<DayChangesResponse, ErrorCode>> {
  const result = await deps.store.dayChanges({
    accountKey: principal.accountKey,
    day: input.day,
    sinceSeq: versionSequence(input.sinceVersion),
  });
  if (!result.ok) {
    return err(result.error);
  }
  return ok({
    addedCount: result.value.addedCount,
    firstAddedId: result.value.firstAddedId,
    version: formatVersion(result.value.committedSeq),
  });
}

export async function searchEntries(
  deps: ReadingDeps,
  principal: Pick<Principal, 'accountKey' | 'committedSeq'>,
  input: SearchRequest,
): Promise<Result<SearchResponse, ErrorCode>> {
  const limit = input.limit ?? DEFAULT_PAGE_SIZE;
  const filterHash = deps.cursor.filterHash(input.query);
  let snapshotSeq: number;
  let cursor: SearchCursorBoundary | null = null;
  if (input.cursor !== undefined) {
    const decoded = deps.cursor.verify(input.cursor);
    if (!decoded.ok) {
      return err(decoded.error);
    }
    const payload = decoded.value;
    if (
      payload.kind !== 'search' ||
      payload.accountKey !== principal.accountKey ||
      payload.filterHash !== filterHash
    ) {
      return err('CURSOR_STALE');
    }
    snapshotSeq = payload.snapshotSeq;
    cursor = {
      day: payload.day,
      hasTime: payload.time !== null,
      time: payload.time,
      seq: payload.seq,
    };
  } else if (principal.committedSeq !== undefined) {
    snapshotSeq = principal.committedSeq;
  } else {
    const version = await deps.store.currentVersion(principal.accountKey);
    if (!version.ok) {
      return err(version.error);
    }
    snapshotSeq = version.value;
  }
  const result = await deps.store.search({
    accountKey: principal.accountKey,
    query: input.query,
    snapshotSeq,
    limit,
    cursor,
  });
  if (!result.ok) {
    return err(result.error);
  }
  const items = result.value.items;
  const last = items[items.length - 1];
  const next: string | null =
    result.value.hasMore && last !== undefined
      ? deps.cursor.sign({
          kind: 'search',
          filterHash,
          accountKey: principal.accountKey,
          snapshotSeq,
          day: last.day,
          time: last.time,
          seq: last.seq,
        } satisfies SearchCursorPayload)
      : null;
  return ok({ items: items.map(toEntry), next });
}
