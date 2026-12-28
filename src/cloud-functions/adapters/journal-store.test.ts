import { expect, it } from 'vite-plus/test';
import fixtures from '../../shared/fixtures/p1.json' with { type: 'json' };
import { err, ok, type Result } from '../../shared/result.js';
import type { ErrorCode } from '../../shared/errors.js';
import { createJournalStore } from './journal-store.js';
import type { DataApi } from './data-api.js';

function fakeApi(result: Result<unknown, ErrorCode>): {
  api: DataApi;
  calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }>;
} {
  const calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }> = [];
  return {
    calls,
    api: {
      rpc: (name, args) => {
        calls.push({ name, args });
        return Promise.resolve(result);
      },
    },
  };
}

const record = {
  accountKey: 'acc_sample',
  sessionRevision: 2,
  operationKey: 'op-1',
  requestDigest: 'digest',
  day: '2026-12-26',
  time: '08:10',
  text: '在楼下吃了一碗面。',
  mediaIds: fixtures.appendRequest.mediaIds,
  recordedAt: '2026-12-24T00:00:00.000Z',
};

it('appends through the idempotent RPC and validates the receipt', async () => {
  const { api, calls } = fakeApi(ok(fixtures.appendResponse));
  expect(await createJournalStore(api).append(record)).toStrictEqual(ok(fixtures.appendResponse));
  expect(calls).toStrictEqual([
    {
      name: 'p1_append',
      args: {
        p_account_id: 'acc_sample',
        p_session_revision: 2,
        p_operation_key: 'op-1',
        p_request_digest: 'digest',
        p_day: '2026-12-26',
        p_local_time: '08:10',
        p_text: '在楼下吃了一碗面。',
        p_recorded_at: '2026-12-24T00:00:00.000Z',
        p_media_ids: fixtures.appendRequest.mediaIds,
      },
    },
  ]);
  expect(
    await createJournalStore(fakeApi(ok({ ...record, time: null })).api).append({
      ...record,
      time: null,
    }),
  ).toStrictEqual(err('UNAVAILABLE'));
  expect(await createJournalStore(fakeApi(err('KEY_CONFLICT')).api).append(record)).toStrictEqual(
    err('KEY_CONFLICT'),
  );
  const invalid = fakeApi(ok(fixtures.appendResponse));
  expect(
    await createJournalStore(invalid.api).append({ ...record, mediaIds: ['m_1'] }),
  ).toStrictEqual(err('NOT_FOUND'));
  expect(invalid.calls).toHaveLength(0);
});
