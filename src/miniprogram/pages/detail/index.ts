import { registerPage, connect } from '../../reader/history.js';
import { daySchema } from '../../../shared/datetime.js';
import { entryIdSchema } from '../../../shared/contracts/journal.js';
import { dateLabel } from '../../reader/date.js';
import { readPageShellLayout } from '../../layout.js';
import { buildReaderTextStyle, FONT_PRESETS } from '../../theme.js';
import { measureReader, scrollTopForTarget } from '../../reader/measure.js';
import { pickReadingPosition, type ReadingPosition } from '../../reader/position.js';
import {
  initialTodayState,
  loadedState,
  applyOlder,
  applyNewer,
  failureMessage,
} from '../../reader/model.js';

type Direction = 'initial' | 'before' | 'after';
const preset = FONT_PRESETS.standard;

function nextTick(): Promise<void> {
  return new Promise((resolve) => {
    wx.nextTick(() => {
      resolve();
    });
  });
}

export const page = registerPage({
  data: {
    height: 0,
    readerHeight: 0,
    retry: 'initial',
    day: '',
    anchor: '',
    target: '',
    scrollTop: 0,
    retryAnchor: '',
    retryOffset: 0,
    label: null as ReturnType<typeof dateLabel> | null,
    view: initialTodayState(),
    error: '',
    busy: false,
    textStyle: buildReaderTextStyle(preset.fontSize, preset.lineHeight, true),
  },
  onLoad(options: Record<string, string | undefined>) {
    const day = daySchema.safeParse(options.day);
    const anchor = entryIdSchema.optional().safeParse(options.anchor);
    const height = readPageShellLayout().contentHeight;
    this.setData({
      height,
      readerHeight: height - 53,
      scrollTop: 0,
      retryAnchor: '',
      retryOffset: 0,
    });
    if (!day.success || !anchor.success) {
      this.setData({ error: '这篇日记已不可用' });
      return;
    }
    this.setData({ day: day.data, label: dateLabel(day.data), anchor: anchor.data ?? '' });
    return this.onRetry();
  },
  onRetry() {
    return this.load(
      this.data.retry === 'before' || this.data.retry === 'after' ? this.data.retry : 'initial',
    );
  },
  older() {
    return this.load('before');
  },
  newer() {
    return this.load('after');
  },
  async load(direction: Direction) {
    const { day, anchor, busy, view } = this.data;
    const cursor = direction === 'initial' ? undefined : view[direction];
    if (busy || cursor === null || !day) return;
    this.setData({ busy: true, error: '', target: '' });
    let saved: ReadingPosition | null = null;
    if (direction !== 'initial') {
      try {
        const measurement = await measureReader();
        saved = pickReadingPosition(
          measurement.entries,
          measurement.viewportTop,
          measurement.viewportBottom,
        );
      } catch {
        saved = null;
      }
    }
    const retryAnchor = direction === 'initial' ? this.data.retryAnchor : '';
    const retryOffset = direction === 'initial' ? this.data.retryOffset : 0;
    const requestAnchor = retryAnchor || anchor;
    const retryPosition = retryAnchor === '' ? null : { entryId: retryAnchor, offset: retryOffset };
    const connection = await connect();
    const result = connection.ok
      ? await connection.value.readDay({
          day,
          cursor,
          anchorId: cursor ? undefined : requestAnchor || undefined,
        })
      : connection;
    if (!result.ok) {
      if (result.error.code === 'NOT_FOUND') {
        this.setData({
          day: '',
          busy: false,
          view: initialTodayState(),
          retryAnchor: '',
          retryOffset: 0,
        });
        return;
      }
      const stale = result.error.code === 'CURSOR_STALE';
      this.setData({
        busy: false,
        retry: stale ? 'initial' : direction,
        ...(stale && saved !== null
          ? { retryAnchor: saved.entryId, retryOffset: saved.offset }
          : {}),
        error: failureMessage(result.error),
      });
      return;
    }
    const batch = result.value;
    const next =
      direction === 'initial'
        ? loadedState(view, batch)
        : direction === 'before'
          ? applyOlder(view, batch)
          : applyNewer(view, batch);
    const target =
      direction === 'initial'
        ? requestAnchor
        : direction === 'before' && saved === null
          ? view.entries[0]?.entryId
          : '';
    await new Promise<void>((resolve) => {
      this.setData(
        {
          busy: false,
          view: next,
          error: next.pageError,
          retry: 'initial',
          target: target ? 'entry-' + target : '',
          ...(direction === 'initial' ? { retryAnchor: '', retryOffset: 0 } : {}),
        },
        () => resolve(),
      );
    });
    if (direction === 'before' && saved !== null) {
      await this.restoreAnchor(saved);
    }
    if (retryPosition !== null) {
      await nextTick();
      await this.restoreAnchor(retryPosition);
    }
  },
  async restoreAnchor(position: ReadingPosition) {
    try {
      const measurement = await measureReader();
      const next = scrollTopForTarget(measurement, position);
      if (next === null || next === measurement.scrollTop) {
        return;
      }
      if (this.data.scrollTop === next) {
        this.setData({ scrollTop: measurement.scrollTop }, () => {
          this.setData({ scrollTop: next });
        });
      } else {
        this.setData({ scrollTop: next });
      }
    } catch {
      // 读取位置失败时保留当前视口，不阻断已加载的日记。
    }
  },
});
