import { expect, it } from 'vite-plus/test';
import { err, ok } from '../../../shared/result.js';
import { appendEntry } from './service.js';
import type { JournalDeps, JournalStore } from './ports.js';
import type { Principal } from '../identity/index.js';

const resolved = <T>(value: T): Promise<T> => Promise.resolve(value);
const input = {
  day: '2026-12-26',
  time: '08:10',
  text: '在楼下吃了一碗面。',
  mediaIds: ['m_1'],
};

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    accountKey: 'acc_sample',
    zone: 'Asia/Shanghai',
    ...overrides,
  };
}

function baseDeps(overrides: Partial<JournalDeps> = {}): JournalDeps {
  return {
    store: {
      append: () =>
        resolved(
          ok({
            entryId: 'e_1',
            day: '2026-12-26',
            recordedAt: '2026-12-27T00:20:00.000Z',
            version: 'v_7',
          }),
        ),
    },
    digest: {
      sha256: (value) => `sha:${value}`,
      sha256Bytes: (value) => `sha-bytes:${value.length}`,
    },
    clock: {
      nowMs: () => 1798369200000,
      toUtcIso: (ms) => `iso_${ms}`,
    },
    ...overrides,
  };
}

it('appends through a signed-in user session and request digest', async () => {
  let stored: Parameters<JournalStore['append']>[0] | undefined;
  const deps = baseDeps({
    store: {
      append: (record) => {
        stored = record;
        return resolved(
          ok({
            entryId: 'e_1',
            day: '2026-12-26',
            recordedAt: '2026-12-27T00:20:00.000Z',
            version: 'v_7',
          }),
        );
      },
    },
  });
  expect(await appendEntry(deps, principal(), 'op-1', input)).toStrictEqual(
    ok({
      entryId: 'e_1',
      day: '2026-12-26',
      recordedAt: '2026-12-27T00:20:00.000Z',
      version: 'v_7',
    }),
  );
  expect(stored).toStrictEqual({
    accountKey: 'acc_sample',
    operationKey: 'op-1',
    requestDigest: 'sha:["2026-12-26","08:10","在楼下吃了一碗面。",["m_1"]]',
    day: '2026-12-26',
    time: '08:10',
    text: '在楼下吃了一碗面。',
    mediaIds: ['m_1'],
    recordedAt: 'iso_1798369200000',
  });
  expect(
    await appendEntry(deps, principal(), 'op-today', { ...input, day: '2026-12-27' }),
  ).toStrictEqual(
    ok({
      entryId: 'e_1',
      day: '2026-12-26',
      recordedAt: '2026-12-27T00:20:00.000Z',
      version: 'v_7',
    }),
  );
});

it('rejects future entries and propagates idempotency conflicts', async () => {
  let stored = false;
  const deps = baseDeps({
    store: {
      append: () => {
        stored = true;
        return resolved(
          ok({
            entryId: 'e_1',
            day: '2026-12-26',
            recordedAt: '2026-12-27T00:20:00.000Z',
            version: 'v_7',
          }),
        );
      },
    },
  });
  expect(
    await appendEntry(deps, principal(), 'op-1', { ...input, day: '2099-01-01' }),
  ).toStrictEqual(err('INVALID_INPUT'));
  expect(stored).toBe(false);
  expect(
    await appendEntry(
      baseDeps({ store: { append: () => resolved(err('KEY_CONFLICT')) } }),
      principal(),
      'op-1',
      input,
    ),
  ).toStrictEqual(err('KEY_CONFLICT'));
});

it.each([
  [{}, '2027-01-01', '00:05'],
  [{ day: '2026-12-30' }, '2026-12-30', '00:05'],
  [{ time: '08:00' }, '2027-01-01', '08:00'],
  [{ time: null }, '2027-01-01', '00:05'],
  [{ day: '2026-12-30', time: '00:00' }, '2026-12-30', '00:00'],
] as const)('defaults missing fields in Beijing for %j', async (fields, day, time) => {
  let reads = 0;
  const instant = '2026-12-31T16:05:00.000Z';
  const deps = baseDeps({
    clock: {
      nowMs: () => {
        reads += 1;
        return 1798733100000;
      },
      toUtcIso: (ms) => {
        expect(ms).toBe(1798733100000);
        return instant;
      },
    },
    store: {
      append: (record) => {
        expect(record).toMatchObject({ day, time, recordedAt: instant });
        return resolved(err('KEY_CONFLICT'));
      },
    },
  });
  expect(
    await appendEntry(deps, principal({ zone: 'UTC' }), 'op', {
      ...fields,
      text: '记录',
      mediaIds: [],
    }),
  ).toStrictEqual(err('KEY_CONFLICT'));
  expect(reads).toBe(1);
});

it('replays the same receipt across Beijing midnight without changing the digest', async () => {
  const before = 1798732740000;
  let now = before;
  const original = ok({
    entryId: 'e_1',
    day: '2026-12-31',
    recordedAt: '2026-12-31T15:59:00.000Z',
    version: 'v_1',
  });
  const deps = baseDeps({
    clock: { nowMs: () => now, toUtcIso: (ms) => `iso_${ms}` },
    store: {
      append: (record) => {
        expect(record.requestDigest).toBe('sha:[null,null,"记录",[]]');
        expect(record.time).toBe(now === before ? '23:59' : '00:01');
        return resolved(original);
      },
    },
  });
  const submit = () => appendEntry(deps, principal(), 'op', { text: '记录', mediaIds: [] });
  expect(await submit()).toStrictEqual(original);
  now += 120000;
  expect(await submit()).toStrictEqual(original);
});
