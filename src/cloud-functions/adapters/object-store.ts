import { getStore } from '@edgeone/pages-blob';
import { err, ok } from '../../shared/result.js';
import type { ObjectStore } from '../modules/media/index.js';

const DEFAULT_STORE = 'little-days-media';

export function createObjectStore(name = DEFAULT_STORE): ObjectStore {
  let cached: ReturnType<typeof getStore> | null = null;
  const store = (): ReturnType<typeof getStore> => {
    if (cached === null) cached = getStore({ name, consistency: 'strong' });
    return cached;
  };
  return {
    async put(key, bytes) {
      try {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        await store().set(key, copy.buffer);
        return ok(undefined);
      } catch {
        return err('UNAVAILABLE');
      }
    },
    async get(key) {
      try {
        const value = await store().get(key, {
          type: 'arrayBuffer',
          consistency: 'strong',
        });
        return ok(value === null ? null : new Uint8Array(value));
      } catch {
        return err('UNAVAILABLE');
      }
    },
    async delete(key) {
      try {
        await store().delete(key);
        return ok(undefined);
      } catch {
        return err('UNAVAILABLE');
      }
    },
  };
}
