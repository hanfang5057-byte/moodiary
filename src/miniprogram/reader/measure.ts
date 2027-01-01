import '../zod-config.js';
import { z } from 'zod';
import { restoreScrollTop, type EntryRect, type ReadingPosition } from './position.js';

export interface ReaderMeasurement {
  readonly scrollTop: number;
  readonly viewportTop: number;
  readonly viewportBottom: number;
  readonly entries: readonly EntryRect[];
}

const viewSchema = z.object({
  top: z.number(),
  bottom: z.number(),
  scrollTop: z.number().optional(),
});

const rectSchema = z.object({
  id: z.string(),
  top: z.number(),
  bottom: z.number(),
});

const edge = z.object({ top: z.number() });
const measurementSchema = z.tuple([viewSchema, z.array(rectSchema), edge.nullish()]);

export function measureReader(scrollTop = 0): Promise<ReaderMeasurement> {
  return new Promise((resolve, reject) => {
    try {
      const query = wx.createSelectorQuery();
      query.select('.reader').fields({ rect: true });
      query.selectAll('.entry').boundingClientRect();
      // Skyline's scrollOffset query may stall. Measure the first list item in
      // the same batch as the rows, including its 17px paper margin.
      query.select('.page-top').fields({ rect: true });
      query.exec((result: unknown) => {
        const parsed = measurementSchema.safeParse(result);
        if (!parsed.success) {
          reject(new Error('无法读取当前阅读位置'));
          return;
        }
        const [view, rects, header] = parsed.data;
        resolve({
          scrollTop:
            view.scrollTop ?? (header ? Math.max(0, view.top + 17 - header.top) : scrollTop),
          viewportTop: view.top,
          viewportBottom: view.bottom,
          entries: rects
            .filter((rect) => rect.id.length > 0)
            .map((rect) => ({
              id: rect.id.replace(/^entry-/, ''),
              top: rect.top,
              bottom: rect.bottom,
            })),
        });
      });
    } catch (error: unknown) {
      reject(new Error(`无法读取当前阅读位置：${String(error)}`));
    }
  });
}

export function scrollTopForTarget(
  measurement: ReaderMeasurement,
  target: ReadingPosition,
): number | null {
  const anchor = measurement.entries.find((entry) => entry.id === target.entryId);
  if (anchor === undefined) {
    return null;
  }
  return restoreScrollTop(
    measurement.scrollTop,
    anchor.top - measurement.viewportTop,
    target.offset,
  );
}

const paperBounds = z.tuple([edge, edge]);

// Only the trailing list item stretches. A virtualized footer outside the window needs no fill.
export function fitPaperEnd(
  page: {
    createSelectorQuery?: () => {
      select(selector: string): {
        fields(options: WechatMiniprogram.Fields): void;
      };
      exec(callback: (result: unknown) => void): void;
    };
    data: { paperEnd: number; readerHeight: number; entryViews: readonly unknown[] };
    setData(patch: { paperEnd: number }): void;
  },
  isCurrent: () => boolean,
) {
  // Skyline can estimate offscreen positions before layout. Even without a body,
  // each row has a 21px time label, 5px gap and 24px bottom padding.
  if (!isCurrent()) return;
  const { entryViews, readerHeight } = page.data;
  if (entryViews.length * 50 >= readerHeight) {
    if (page.data.paperEnd !== 24) page.setData({ paperEnd: 24 });
    return;
  }
  const query = page.createSelectorQuery?.();
  if (!query) return;
  query.select('.page-top').fields({ rect: true });
  query.select('.paper-end').fields({ rect: true });
  query.exec((result: unknown) => {
    if (!isCurrent() || page.data.entryViews !== entryViews) return;
    const bounds = paperBounds.safeParse(result);
    let paperEnd = 24;
    if (bounds.success) {
      const [start, end] = bounds.data;
      paperEnd = Math.max(24, page.data.readerHeight - (end.top - start.top));
    }
    if (page.data.paperEnd !== paperEnd) page.setData({ paperEnd });
  });
}
