import { beforeEach, expect, it, vi } from 'vite-plus/test';
import { err, ok } from '../../shared/result.js';
import { createObjectStore } from './object-store.js';

const state = vi.hoisted(() => ({
  getStore: vi.fn<() => unknown>(),
  store: {
    set: vi.fn<(key: string, value: unknown, options?: unknown) => Promise<void>>(),
    get: vi.fn<(key: string, options?: unknown) => Promise<unknown>>(),
    delete: vi.fn<(key: string) => Promise<void>>(),
  },
}));
vi.mock('@edgeone/pages-blob', () => ({ getStore: state.getStore }));

beforeEach(() => {
  state.getStore.mockReset().mockReturnValue(state.store);
  state.store.set.mockReset().mockResolvedValue(undefined);
  state.store.get.mockReset().mockResolvedValue(null);
  state.store.delete.mockReset().mockResolvedValue(undefined);
});

it('uses strong consistency and writes isolated buffer copies', async () => {
  const store = createObjectStore();
  expect(state.getStore).not.toHaveBeenCalled();
  const bytes = Uint8Array.from([1, 2, 3]);
  expect(await store.put('k', bytes)).toStrictEqual(ok(undefined));
  expect(state.getStore).toHaveBeenCalledWith({
    name: 'little-days-media',
    consistency: 'strong',
  });
  expect(state.store.set).toHaveBeenCalledWith('k', bytes.buffer);
  bytes[0] = 9;
  const written: unknown = state.store.set.mock.calls[0]?.[1];
  expect(written).toBeInstanceOf(ArrayBuffer);
  if (!(written instanceof ArrayBuffer)) throw new Error('written value was not an ArrayBuffer');
  expect(Array.from(new Uint8Array(written))).toStrictEqual([1, 2, 3]);
  await createObjectStore('custom').delete('k');
  expect(state.getStore).toHaveBeenLastCalledWith({ name: 'custom', consistency: 'strong' });
});

it('maps object storage read, write and delete failures', async () => {
  const store = createObjectStore();
  state.store.set.mockRejectedValueOnce(new Error('write failed'));
  expect(await store.put('k', Uint8Array.from([1]))).toStrictEqual(err('UNAVAILABLE'));

  expect(await store.get('k')).toStrictEqual(ok(null));
  expect(state.store.get).toHaveBeenCalledWith('k', {
    type: 'arrayBuffer',
    consistency: 'strong',
  });
  state.store.get.mockResolvedValueOnce(Uint8Array.from([4, 5]).buffer);
  expect(await store.get('k')).toStrictEqual(ok(Uint8Array.from([4, 5])));
  state.store.get.mockRejectedValueOnce(new Error('read failed'));
  expect(await store.get('k')).toStrictEqual(err('UNAVAILABLE'));

  expect(await store.delete('k')).toStrictEqual(ok(undefined));
  expect(state.store.delete).toHaveBeenCalledWith('k');
  state.store.delete.mockRejectedValueOnce(new Error('delete failed'));
  expect(await store.delete('k')).toStrictEqual(err('UNAVAILABLE'));
});
