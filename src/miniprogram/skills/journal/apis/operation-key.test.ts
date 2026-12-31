import { afterAll, beforeEach, expect, it, vi } from 'vite-plus/test';
import type { AppendEntryRequest } from '../../../../shared/contracts/journal.js';
import {
  advanceUploadAttempt,
  appendFingerprint,
  getOperationKey,
  getUploadAttempt,
  mediaUploadKey,
  releaseOperationKey,
} from './operation-key.js';

const request: AppendEntryRequest = {
  day: '2026-12-28',
  time: null,
  text: '早上去公园跑了五公里。',
  mediaIds: [],
};

let stored: unknown = '';
let storageReadFails = false;
let storageWriteFails = false;
let randomFails = false;
let randomThrows = false;
let randomCalls = 0;
let randomCounter = 0;
let holdRandom = false;
let heldRandomSuccess: (() => void) | null = null;

vi.stubGlobal('wx', {
  getStorageSync() {
    if (storageReadFails) {
      throw new Error('getStorageSync:fail');
    }
    return stored;
  },
  setStorageSync(_key: string, value: unknown) {
    if (storageWriteFails) {
      throw new Error('setStorageSync:fail');
    }
    stored = value;
  },
  getRandomValues(options: {
    length: number;
    success(result: { randomValues: ArrayBuffer }): void;
    fail?(error: { errMsg: string }): void;
  }) {
    if (randomThrows) {
      throw new Error('getRandomValues:fail');
    }
    if (randomFails) {
      options.fail?.({ errMsg: 'getRandomValues:fail' });
      return;
    }
    randomCalls += 1;
    randomCounter += 1;
    const buffer = new ArrayBuffer(options.length);
    new Uint8Array(buffer).fill(randomCounter);
    if (holdRandom) {
      holdRandom = false;
      heldRandomSuccess = () => {
        options.success({ randomValues: buffer });
      };
      return;
    }
    options.success({ randomValues: buffer });
  },
});

beforeEach(() => {
  stored = '';
  storageReadFails = false;
  storageWriteFails = false;
  randomFails = false;
  randomThrows = false;
  randomCalls = 0;
  randomCounter = 0;
  holdRandom = false;
  heldRandomSuccess = null;
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it('tracks per-operation upload attempts without touching other pending keys', async () => {
  const fingerprint = '0123456789abcdef';
  stored = [
    { fingerprint, key: 'op_x' },
    { fingerprint, key: 'op_y', uploadAttempt: 2 },
  ];
  expect(await getUploadAttempt('A', 'op_x')).toStrictEqual({ ok: true, value: 0 });
  expect(await getUploadAttempt('A', 'op_y')).toStrictEqual({ ok: true, value: 2 });
  expect(await getUploadAttempt('A', 'missing')).toStrictEqual({ ok: true, value: 0 });
  expect(await advanceUploadAttempt('A', 'op_x')).toStrictEqual({ ok: true, value: 1 });
  expect(await advanceUploadAttempt('A', 'op_x')).toStrictEqual({ ok: true, value: 2 });
  expect(stored).toStrictEqual([
    { fingerprint, key: 'op_x', uploadAttempt: 2 },
    { fingerprint, key: 'op_y', uploadAttempt: 2 },
  ]);
  expect(await advanceUploadAttempt('A', 'missing')).toStrictEqual({
    ok: false,
    error: 'UNAVAILABLE',
  });
  storageReadFails = true;
  expect(await getUploadAttempt('A', 'op_x')).toStrictEqual({
    ok: false,
    error: 'UNAVAILABLE',
  });
  expect(await advanceUploadAttempt('A', 'op_x')).toStrictEqual({
    ok: false,
    error: 'UNAVAILABLE',
  });
  storageReadFails = false;
  storageWriteFails = true;
  expect(await advanceUploadAttempt('A', 'op_x')).toStrictEqual({
    ok: false,
    error: 'UNAVAILABLE',
  });
  storageWriteFails = false;
  expect(mediaUploadKey('op_' + 'ab'.repeat(16), 0, 2)).toBe(`up_${'ab'.repeat(16)}_0_2`);
  expect(mediaUploadKey('custom', 1, 0)).toBe('up_custom_1_0');
});

it('reuses a key for the same payload and creates one for different payloads', async () => {
  const first = await getOperationKey('A', request);
  expect(first.ok).toBe(true);
  if (!first.ok) {
    return;
  }
  expect(first.value).toMatch(/^op_[0-9a-f]{32}$/);
  expect(await getOperationKey('A', { ...request }, first.value)).toStrictEqual(first);
  const second = await getOperationKey('A', { ...request, text: '中午和朋友吃饭。' });
  expect(second.ok && second.value !== first.value).toBe(true);
  expect(randomCalls).toBe(2);
  expect(appendFingerprint(request)).toBe(appendFingerprint({ ...request }));
  expect(appendFingerprint(request)).not.toBe(appendFingerprint({ ...request, time: '08:00' }));
});

it('serializes concurrent lookups and keeps a new key when release interleaves', async () => {
  const [left, right] = await Promise.all([
    getOperationKey('A', request, 'new'),
    getOperationKey('A', { ...request }, 'new'),
  ]);
  expect(left.ok && right.ok && left.value !== right.value).toBe(true);
  expect(randomCalls).toBe(2);
  expect(await getOperationKey('A', request)).toStrictEqual({
    ok: false,
    error: { candidate: null },
  });

  const otherRequest = { ...request, text: '另一条已经发出的记录。' };
  const other = await getOperationKey('A', otherRequest);
  expect(other.ok).toBe(true);
  holdRandom = true;
  const pending = getOperationKey('A', { ...request, text: '并发插入的新记录。' });
  await Promise.resolve();
  await Promise.resolve();
  const resume = heldRandomSuccess;
  if (resume === null) {
    throw new Error('random generation was not held');
  }
  const releasing = releaseOperationKey('A', other.ok ? other.value : 'missing');
  resume();
  const inserted = await pending;
  await releasing;
  expect(inserted.ok).toBe(true);

  const repeatedOther = await getOperationKey('A', otherRequest);
  expect(other.ok && repeatedOther.ok && repeatedOther.value !== other.value).toBe(true);
  const storedOperations: unknown = stored;
  expect(Array.isArray(storedOperations) ? storedOperations.length : -1).toBe(4);
});

it('retains keys without eviction and refuses new writes at capacity', async () => {
  for (let index = 0; index < 50; index += 1) {
    const generated = await getOperationKey('A', { ...request, text: `entry ${index}` });
    expect(generated.ok).toBe(true);
  }
  const key = 'op_' + '01'.repeat(16);
  const retained = await getOperationKey('A', { ...request, text: 'entry 0' }, key);
  expect(retained.ok).toBe(true);
  const before = randomCalls;
  expect(await getOperationKey('A', { ...request, text: 'entry 0' }, key)).toStrictEqual(retained);
  expect(randomCalls).toBe(before);
  expect(await getOperationKey('A', { ...request, text: 'one too many' })).toStrictEqual({
    ok: false,
    error: 'PENDING_LIMIT',
  });
  const storedOperations: unknown = stored;
  expect(Array.isArray(storedOperations) ? storedOperations.length : -1).toBe(50);

  await releaseOperationKey('A', key);
  expect((await getOperationKey('A', request)).ok).toBe(true);
  stored = [{ broken: true }];
  expect(await getOperationKey('A', request)).toStrictEqual({ ok: false, error: 'UNAVAILABLE' });
  stored = undefined;
  expect((await getOperationKey('A', request)).ok).toBe(true);
});

it('fails closed when storage or randomness is unavailable', async () => {
  storageReadFails = true;
  expect(await getOperationKey('A', request)).toStrictEqual({ ok: false, error: 'UNAVAILABLE' });
  storageReadFails = false;

  storageWriteFails = true;
  expect(await getOperationKey('A', request)).toStrictEqual({ ok: false, error: 'UNAVAILABLE' });
  storageWriteFails = false;

  randomFails = true;
  expect(await getOperationKey('A', request)).toStrictEqual({ ok: false, error: 'UNAVAILABLE' });
  randomFails = false;
  randomThrows = true;
  expect(await getOperationKey('A', request)).toStrictEqual({ ok: false, error: 'UNAVAILABLE' });
  randomThrows = false;
});

it('releases only the matching pending operation and tolerates storage failures', async () => {
  const first = await getOperationKey('A', request);
  const other = await getOperationKey('A', { ...request, text: '另一条记录' });
  expect(first.ok && other.ok).toBe(true);
  await releaseOperationKey('A', first.ok ? first.value : 'missing');
  const storedOperations: unknown = stored;
  expect(Array.isArray(storedOperations) ? storedOperations : []).toHaveLength(1);

  const repeated = await getOperationKey('A', request);
  expect(first.ok && repeated.ok && repeated.value !== first.value).toBe(true);

  if (!first.ok || !repeated.ok) throw new Error('missing key');
  await releaseOperationKey('A', first.value);
  expect(await getOperationKey('A', request, repeated.value)).toStrictEqual(repeated);
  storageReadFails = true;
  await expect(
    releaseOperationKey('A', first.ok ? first.value : 'missing'),
  ).resolves.toBeUndefined();
  storageReadFails = false;
  storageWriteFails = true;
  await expect(
    releaseOperationKey('A', other.ok ? other.value : 'missing'),
  ).resolves.toBeUndefined();
  storageWriteFails = false;
  stored = [{ broken: true }];
  await expect(
    releaseOperationKey('A', first.ok ? first.value : 'missing'),
  ).resolves.toBeUndefined();
});

it('keeps the serialized queue usable after an unexpected task failure', async () => {
  const throwing: AppendEntryRequest = {
    ...request,
    get text(): string {
      throw new Error('fingerprint boom');
    },
  };
  await expect(getOperationKey('A', throwing)).rejects.toThrow('fingerprint boom');
  expect((await getOperationKey('A', request)).ok).toBe(true);
});

it.each(['fail', 'throw'])(
  'uses the login UUID when wx.getRandomValues reports %s',
  async (mode) => {
    randomFails = mode === 'fail';
    randomThrows = mode === 'throw';
    expect(
      await getOperationKey('A', request, undefined, 'req_12345678-1234-4234-8234-123456789abc'),
    ).toStrictEqual({ ok: true, value: 'op_12345678123442348234123456789abc' });
  },
);
