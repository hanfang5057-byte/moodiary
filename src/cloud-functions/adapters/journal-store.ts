import { appendEntryResponseSchema } from '../../shared/contracts/journal.js';
import { err } from '../../shared/result.js';
import type { JournalStore } from '../modules/journal/index.js';
import { decodeRpc, type DataApi } from './data-api.js';
import { isUuid } from './uuid.js';

export function createJournalStore(api: DataApi): JournalStore {
  return {
    async append(input) {
      if (input.mediaIds.some((id) => !isUuid(id))) {
        return err('NOT_FOUND');
      }
      const result = await api.rpc('p1_append', {
        p_account_id: input.accountKey,
        p_session_revision: input.sessionRevision,
        p_operation_key: input.operationKey,
        p_request_digest: input.requestDigest,
        p_day: input.day,
        p_local_time: input.time,
        p_text: input.text,
        p_recorded_at: input.recordedAt,
        p_media_ids: input.mediaIds,
      });
      return decodeRpc(result, appendEntryResponseSchema);
    },
  };
}
