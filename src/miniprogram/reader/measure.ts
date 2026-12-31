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
  scrollTop: z.number(),
});

const rectSchema = z.object({
  id: z.string(),
  top: z.number(),
  bottom: z.number(),
});

const measurementSchema = z.tuple([viewSchema, z.array(rectSchema)]);

export function measureReader(): Promise<ReaderMeasurement> {
  return new Promise((resolve, reject) => {
    try {
      const query = wx.createSelectorQuery();
      query.select('.reader').fields({ rect: true, scrollOffset: true });
      query.selectAll('.entry').boundingClientRect();
      query.exec((result: unknown) => {
        const parsed = measurementSchema.safeParse(result);
        if (!parsed.success) {
          reject(new Error('无法读取当前阅读位置'));
          return;
        }
        const [view, rects] = parsed.data;
        resolve({
          scrollTop: view.scrollTop,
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
