import { afterAll, expect, it, vi } from 'vite-plus/test';
import { fitPaperEnd, measureReader, scrollTopForTarget } from './measure.js';

let execResult: unknown = [];
let createThrows = false;

vi.stubGlobal('wx', {
  createSelectorQuery() {
    if (createThrows) {
      throw new Error('query:fail');
    }
    const selectors = ['.reader', '.page-top'];
    const query = {
      select(selector: string) {
        expect(selector).toBe(selectors.shift());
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

it('补齐短页，满页、长页和未挂载的页尾只保留底边', () => {
  const data = { paperEnd: 24, readerHeight: 664, entryViews: [1] };
  const query = {
    select: (selector: string) => {
      expect(['.page-top', '.paper-end']).toContain(selector);
      return query;
    },
    fields: vi.fn<() => void>(),

    exec: (callback: (result: unknown) => void) => callback(execResult),
  };
  const page = {
    data,
    createSelectorQuery: () => query,
    setData: (patch: { paperEnd: number }) => Object.assign(data, patch),
  };
  for (const [end, expected] of [
    [{ top: 300 }, 464],
    [{ top: 740 }, 24],
    [{ top: 900 }, 24],
    [null, 24],
  ] as const) {
    execResult = [{ top: 100 }, end];
    fitPaperEnd(page, () => true);
    expect(data.paperEnd).toBe(expected);
  }
  query.exec = (callback) => {
    data.entryViews = Array.from({ length: 20 }, (_, index) => index);
    callback([{ top: 108 }, { top: 527 }]);
  };
  data.paperEnd = 374;
  fitPaperEnd(page, () => true);
  expect(data.paperEnd).toBe(374);
  fitPaperEnd(page, () => true);
  fitPaperEnd(page, () => true);
  expect(data.paperEnd).toBe(24);
});

it('Skyline 只返回视口矩形时使用滚动事件偏移', async () => {
  execResult = [{ top: 91, bottom: 810 }, [{ id: 'entry-hit', top: 120, bottom: 199 }]];
  const measured = await measureReader(430);
  expect(scrollTopForTarget(measured, { entryId: 'hit', offset: 0 })).toBe(459);
});

it('原生跳转后以同帧页头计算真实偏移，忽略延迟或被边界截断的指令', async () => {
  execResult = [
    { top: 100, bottom: 819 },
    [{ id: 'entry-hit', top: 150, bottom: 230 }],
    { top: -383 },
  ];
  for (const delayed of [300, 800]) {
    const frame = await measureReader(delayed);
    expect(frame.scrollTop).toBe(500);
    expect(scrollTopForTarget(frame, { entryId: 'hit', offset: 24 })).toBe(526);
  }
});

it('页尾测量晚于页面卸载时不回写，失效页面也不再发起测量', () => {
  let active = true;
  const query = {
    select: vi.fn<(selector: string) => typeof fields>(() => fields),
    exec(callback: (result: unknown) => void) {
      active = false;
      callback([{ top: 108 }, { top: 300 }]);
    },
  };
  const fields = { fields: vi.fn<() => void>() };
  const page = {
    data: { paperEnd: 24, readerHeight: 664, entryViews: [1] },
    createSelectorQuery: () => query,
    setData: vi.fn<(patch: { paperEnd: number }) => void>(),
  };
  fitPaperEnd(page, () => active);
  fitPaperEnd(page, () => active);
  expect(query.select).toHaveBeenCalledTimes(2);
  expect(page.setData).not.toHaveBeenCalled();
});
