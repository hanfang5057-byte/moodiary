import { z } from 'zod';
import { entrySchema } from '../../shared/contracts/journal.js';
import { monthDaySchema } from '../../shared/contracts/reading.js';
import { err, ok } from '../../shared/result.js';
import type { ReadingStore } from '../modules/reading/index.js';
import { decodeRpc, type DataApi } from './data-api.js';
import { isUuid } from './uuid.js';

const sequenceSchema = z.number().int().nonnegative();

const storageEntrySchema = z.strictObject({
  ...entrySchema.shape,
  seq: sequenceSchema,
});

const dayWindowSchema = z.strictObject({
  items: z.array(storageEntrySchema),
  total: sequenceSchema,
  hasBefore: z.boolean(),
  hasAfter: z.boolean(),
});

const changesSchema = z.strictObject({
  addedCount: sequenceSchema,
  firstAddedId: z.string().min(1).nullable(),
  committedSeq: sequenceSchema,
});

const searchSchema = z.strictObject({
  items: z.array(storageEntrySchema),
  hasMore: z.boolean(),
});

export function createReadingStore(api: DataApi): ReadingStore {
  return {
    async currentVersion(accountKey) {
      const result = await api.rpc('p1_committed_seq', { p_account_id: accountKey });
      const decoded = decodeRpc(result, sequenceSchema.nullable());
      if (!decoded.ok) {
        return err(decoded.error);
      }
      if (decoded.value === null) {
        return err('SESSION_EXPIRED');
      }
      return ok(decoded.value);
    },
    async monthDays(input) {
      const result = await api.rpc('p1_month_days', {
        p_account_id: input.accountKey,
        p_month: `${input.month}-01`,
      });
      return decodeRpc(result, z.array(monthDaySchema));
    },
    async dayWindow(input) {
      if (input.anchorId !== null && !isUuid(input.anchorId)) {
        return err('NOT_FOUND');
      }
      const result = await api.rpc('p1_day_window', {
        p_account_id: input.accountKey,
        p_day: input.day,
        p_snapshot: input.snapshotSeq,
        p_limit: input.limit,
        p_anchor_id: input.anchorId,
        p_direction: input.cursor?.direction ?? null,
        p_cursor_time: input.cursor?.time ?? null,
        p_cursor_has_time: input.cursor?.hasTime ?? false,
        p_cursor_seq: input.cursor?.seq ?? null,
      });
      return decodeRpc(result, dayWindowSchema);
    },
    async dayChanges(input) {
      const result = await api.rpc('p1_day_changes', {
        p_account_id: input.accountKey,
        p_day: input.day,
        p_since: input.sinceSeq,
      });
      const decoded = decodeRpc(result, changesSchema.nullable());
      if (!decoded.ok) {
        return err(decoded.error);
      }
      if (decoded.value === null) {
        return err('SESSION_EXPIRED');
      }
      return ok(decoded.value);
    },
    async search(input) {
      const result = await api.rpc('p1_search', {
        p_account_id: input.accountKey,
        p_query: input.query,
        p_limit: input.limit,
        p_snapshot: input.snapshotSeq,
        p_cursor_day: input.cursor?.day ?? null,
        p_cursor_has_time: input.cursor?.hasTime ?? false,
        p_cursor_time: input.cursor?.time ?? null,
        p_cursor_seq: input.cursor?.seq ?? null,
      });
      return decodeRpc(result, searchSchema);
    },
  };
}
