import { afterAll, expect, it, vi } from 'vite-plus/test';
import { measureReader, scrollTopForTarget } from './measure.js';

let execResult: unknown = [];
let createThrows = false;

vi.stubGlobal('wx', {
  createSelectorQuery() {
    if (createThrows) {
      throw new Error('query:fail');
    }
    const query = {
      select(selector: string) {
        expect(selector).toBe('.reader');
        return {
          fields() {
            return query;
          },
        };
      },
      selectAll(selector: string) {
        expect(selector).toBe('.entry');
        return {
          boundingClientRect() {
            return query;
          },
        };
      },
      exec(callback: (result: unknown) => void) {
        callback(execResult);
        return query;
      },
    };
    return query;
  },
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it('measures the scroll view and rendered entries', async () => {
  execResult = [
    { top: 100, bottom: 848, scrollTop: 500 },
    [
      { id: 'entry-e1', top: 120, bottom: 200 },
      { id: '', top: 0, bottom: 10 },
    ],
  ];
  const measurement = await measureReader();
  expect(measurement).toStrictEqual({
    scrollTop: 500,
    viewportTop: 100,
    viewportBottom: 848,
    entries: [{ id: 'e1', top: 120, bottom: 200 }],
  });
  expect(scrollTopForTarget(measurement, { entryId: 'e1', offset: 12 })).toBe(508);
  expect(scrollTopForTarget(measurement, { entryId: 'missing', offset: 12 })).toBeNull();
});

it('rejects malformed measurements and query failures', async () => {
  execResult = [{ top: 100 }];
  await expect(measureReader()).rejects.toThrow('无法读取当前阅读位置');
  createThrows = true;
  await expect(measureReader()).rejects.toThrow('无法读取当前阅读位置：Error: query:fail');
  createThrows = false;
});
