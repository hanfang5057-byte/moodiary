import { registerPage, connect, pageState, type ReaderPageState } from '../../reader/history.js';
import { daySchema } from '../../../shared/datetime.js';
import { entryIdSchema } from '../../../shared/contracts/journal.js';
import { dateLabel } from '../../reader/date.js';
import { readPageShellLayout } from '../../layout.js';
import {
  DEFAULT_READER_PREFERENCES,
  readerTextStyle,
  wxPreferenceStore,
} from '../../reader/preferences.js';
import { fitPaperEnd, measureReader, scrollTopForTarget } from '../../reader/measure.js';
import { pickReadingPosition, type ReadingPosition } from '../../reader/position.js';
import {
  initialTodayState,
  loadedState,
  applyOlder,
  applyNewer,
  failureMessage,
} from '../../reader/model.js';
import {
  locateMediaView,
  mediaContentWidth,
  mediaViewPatch,
  MediaController,
  NOOP_MEDIA_OBSERVER,
  observeEntryMedia,
  resolveEntryMedia,
  toEntryMediaView,
  type EntryMediaView,
  type MediaVisibilityObserver,
} from '../../reader/media.js';

type Direction = 'initial' | 'before' | 'after';

interface PendingRestore {
  readonly position: ReadingPosition;
  readonly isCurrent: () => boolean;
}

interface DetailState extends ReaderPageState {
  pendingRestore: PendingRestore | null;
  scrollTop: number;
  scrollRevision: number;
  media: MediaController;
  mediaObserver: MediaVisibilityObserver;
  mediaWidth: number;
}

const stateOf = pageState<DetailState>(() => ({
  connection: null,
  accountKey: '',
  sessionEpoch: 0,
  taskEpoch: 0,
  loaded: false,
  pendingRestore: null,
  scrollTop: 0,
  scrollRevision: 0,
  media: new MediaController(),
  mediaObserver: NOOP_MEDIA_OBSERVER,
  mediaWidth: 324,
}));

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
    paperEnd: 24,
    retry: 'initial',
    day: '',
    anchor: '',
    target: '',
    targetOffset: 0,
    scrollTop: 0,
    retryAnchor: '',
    retryOffset: 0,
    label: null as ReturnType<typeof dateLabel> | null,
    view: initialTodayState(),
    error: '',
    busy: false,
    textStyle: readerTextStyle(DEFAULT_READER_PREFERENCES),
    entryViews: [] as EntryMediaView[],
  },
  onLoad(options: Record<string, string | undefined>) {
    const state = stateOf(this);
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
    state.loaded = false;
    state.scrollTop = 0;
    state.pendingRestore = null;
    state.media.setChangeListener((mediaId, mediaState) => {
      this.setData(mediaViewPatch(this.data.entryViews, mediaId, mediaState));
    });
    state.media.setApi(null);
    state.media.reset();
    state.mediaObserver.disconnect();
    state.mediaObserver = NOOP_MEDIA_OBSERVER;
    const day = daySchema.safeParse(options.day);
    const anchor = entryIdSchema.optional().safeParse(options.anchor);
    const height = readPageShellLayout().contentHeight;
    state.mediaWidth = mediaContentWidth(readPageShellLayout().windowWidth);
    this.setData({
      height,
      readerHeight: height - 53,
      scrollTop: 0,
      retry: 'initial',
      target: '',
      retryAnchor: '',
      retryOffset: 0,
      error: '',
      busy: false,
      view: initialTodayState(),
      entryViews: [],
    });
    if (!day.success || !anchor.success) {
      this.setData({ error: '这篇日记已不可用' });
      return;
    }
    this.setData({ day: day.data, label: dateLabel(day.data), anchor: anchor.data ?? '' });
  },
  clearView() {
    const state = stateOf(this);
    state.media.reset();
    state.mediaObserver.disconnect();
    state.mediaObserver = NOOP_MEDIA_OBSERVER;
    state.loaded = false;
    state.scrollTop = 0;
    state.pendingRestore = null;
    this.setData({
      target: '',
      scrollTop: 0,
      retry: 'initial',
      retryAnchor: '',
      retryOffset: 0,
      error: '',
      busy: false,
      view: initialTodayState(),
      entryViews: [],
    });
  },
  dropSession(message: string) {
    const state = stateOf(this);
    state.media.reset();
    state.media.setApi(null);
    state.mediaObserver.disconnect();
    state.mediaObserver = NOOP_MEDIA_OBSERVER;
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
    state.loaded = false;
    state.scrollTop = 0;
    state.pendingRestore = null;
    this.setData({
      busy: false,
      error: message,
      target: '',
      scrollTop: 0,
      retry: 'initial',
      retryAnchor: '',
      retryOffset: 0,
      view: initialTodayState(),
      entryViews: [],
    });
  },
  async onShow() {
    const state = stateOf(this);
    const id = ++state.sessionEpoch;
    state.taskEpoch++;
    state.connection = null;
    state.pendingRestore = null;
    if (this.data.day === '') return;
    state.media.setApi(null);
    state.mediaObserver.disconnect();
    state.mediaObserver = NOOP_MEDIA_OBSERVER;
    const opened = await connect();
    if (id !== state.sessionEpoch) return;
    if (!opened.ok) {
      this.dropSession(failureMessage(opened.error));
      return;
    }
    const connection = opened.value;
    const sameAccount = state.accountKey !== '' && state.accountKey === connection.accountKey;
    const changed = state.accountKey !== '' && !sameAccount;
    state.accountKey = connection.accountKey;
    if (changed) this.clearView();
    state.connection = connection;
    state.media.setApi(connection.api);
    const textStyle = readerTextStyle(wxPreferenceStore.read(connection.accountKey));
    if (textStyle !== this.data.textStyle) this.setData({ textStyle });
    if (!sameAccount || !state.loaded) {
      await this.load('initial');
    } else {
      this.bindMediaObserver();
      this.setData({ busy: false }, () => fitPaperEnd(this, () => id === state.sessionEpoch));
    }
  },
  onHide() {
    stateOf(this).media.suspendAudio();
  },
  bindMediaObserver() {
    const state = stateOf(this);
    state.mediaObserver.disconnect();
    state.mediaObserver = observeEntryMedia(() => this.data.entryViews, state.media, this);
  },
  onRetry() {
    const state = stateOf(this);
    if (state.connection === null) return this.onShow();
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
  async captureAnchor(): Promise<ReadingPosition | null> {
    try {
      const measurement = await measureReader(stateOf(this).scrollTop);
      return pickReadingPosition(
        measurement.entries,
        measurement.viewportTop,
        measurement.viewportBottom,
      );
    } catch {
      return null;
    }
  },
  async align(position: ReadingPosition, isCurrent: () => boolean) {
    const state = stateOf(this);
    const pending = { position, isCurrent };
    state.pendingRestore = pending;
    await nextTick();
    if (!isCurrent() || state.pendingRestore !== pending) return;
    if (await this.restoreAnchor(position, isCurrent)) {
      state.pendingRestore = null;
      return;
    }
    await nextTick();
    if (!isCurrent() || state.pendingRestore !== pending) return;
    if (await this.restoreAnchor(position, isCurrent)) {
      state.pendingRestore = null;
    }
  },
  async onReaderScroll(event?: { detail: { scrollTop: number } }) {
    const state = stateOf(this);
    if (event) {
      state.scrollRevision++;
      state.scrollTop = event.detail.scrollTop;
    }
    const pending = state.pendingRestore;
    if (pending === null) return;
    if (await this.restoreAnchor(pending.position, pending.isCurrent)) {
      state.pendingRestore = null;
    }
  },
  async restoreAnchor(position: ReadingPosition, isCurrent: () => boolean): Promise<boolean> {
    try {
      const state = stateOf(this);
      const revision = state.scrollRevision;
      const measurement = await measureReader(state.scrollTop);
      if (!isCurrent() || revision !== state.scrollRevision) return false;
      const next = scrollTopForTarget(measurement, position);
      if (next === null) return false;
      if (next === measurement.scrollTop) return true;
      if (this.data.scrollTop === next) {
        this.setData({ scrollTop: measurement.scrollTop }, () => {
          if (isCurrent()) this.setData({ scrollTop: next });
        });
      } else {
        this.setData({ scrollTop: next });
      }
      return true;
    } catch {
      return false;
    }
  },
  async load(direction: Direction) {
    const state = stateOf(this);
    const { day, anchor, busy, view } = this.data;
    const connection = state.connection;
    const cursor = direction === 'initial' ? undefined : view[direction];
    if (busy || cursor === null || !day || connection === null) return;
    const session = state.sessionEpoch;
    const task = ++state.taskEpoch;
    const isCurrent = () =>
      state.sessionEpoch === session && state.taskEpoch === task && state.connection === connection;
    state.pendingRestore = null;
    this.setData({ busy: true, error: '', target: '' });
    const retryAnchor = direction === 'initial' ? this.data.retryAnchor : '';
    const retryOffset = direction === 'initial' ? this.data.retryOffset : 0;
    const requestAnchor = retryAnchor || anchor;

    const result = await connection.api.readDay({
      day,
      cursor,
      anchorId: cursor ? undefined : requestAnchor || undefined,
    });
    if (!isCurrent()) return;
    if (!result.ok) {
      if (result.error.code === 'NOT_FOUND') {
        state.loaded = false;
        state.scrollTop = 0;
        this.setData({
          day: '',
          busy: false,
          error: '',
          retry: 'initial',
          target: '',
          scrollTop: 0,
          retryAnchor: '',
          retryOffset: 0,
          view: initialTodayState(),
          entryViews: [],
        });
        state.mediaObserver.disconnect();
        return;
      }
      if (result.error.code === 'SESSION_EXPIRED') {
        this.dropSession(failureMessage(result.error));
        return;
      }
      if (result.error.code === 'CURSOR_STALE') {
        const saved = await this.captureAnchor();
        if (!isCurrent()) return;
        this.setData({
          busy: false,
          retry: 'initial',
          ...(saved === null ? {} : { retryAnchor: saved.entryId, retryOffset: saved.offset }),
          error: failureMessage(result.error),
        });
        return;
      }
      this.setData({ busy: false, retry: direction, error: failureMessage(result.error) });
      return;
    }
    const batch = result.value;
    const next =
      direction === 'initial'
        ? loadedState(view, batch)
        : direction === 'before'
          ? applyOlder(view, batch)
          : applyNewer(view, batch);
    const entryViews = next.entries.map((entry) =>
      toEntryMediaView(entry, state.media, state.mediaWidth),
    );
    const failedSnapshot = direction !== 'initial' && next.pageError !== '';
    let saved: ReadingPosition | null = null;
    if (direction === 'before' || failedSnapshot) {
      saved = await this.captureAnchor();
      if (!isCurrent()) return;
    }
    let target = '';
    let restore: ReadingPosition | null = null;
    let retryPatch: Partial<{ retryAnchor: string; retryOffset: number }> = {};
    if (direction === 'initial') {
      target = requestAnchor;
      restore = target ? { entryId: target, offset: retryAnchor ? retryOffset : 0 } : null;
      retryPatch = { retryAnchor: '', retryOffset: 0 };
    } else if (failedSnapshot) {
      if (saved !== null) retryPatch = { retryAnchor: saved.entryId, retryOffset: saved.offset };
    } else if (direction === 'before') {
      target = saved?.entryId ?? view.entries[0]?.entryId ?? '';
      restore = saved;
    }
    await new Promise<void>((resolve) => {
      this.setData(
        {
          view: next,
          error: next.pageError,
          retry: 'initial',
          entryViews,
          ...retryPatch,
        },
        () => resolve(),
      );
    });
    if (!isCurrent()) return;
    this.bindMediaObserver();
    // Preserve the captured offset on prepend. A search jump waits for layout below.
    if ((direction !== 'initial' || retryAnchor) && target)
      this.setData({ target: 'entry-' + target, targetOffset: -(restore?.offset ?? 0) });
    if (restore !== null) {
      await this.align(restore, isCurrent);
    }
    if (!isCurrent()) return;
    if (direction === 'initial') {
      if (target && !retryAnchor) this.setData({ target: 'entry-' + target, targetOffset: 0 });
      state.loaded = true;
    }
    this.setData({ busy: false }, () => fitPaperEnd(this, isCurrent));
  },
  onUnload() {
    const state = stateOf(this);
    state.media.reset();
    state.media.setApi(null);
    state.mediaObserver.disconnect();
    state.mediaObserver = NOOP_MEDIA_OBSERVER;
    state.sessionEpoch++;
    state.taskEpoch++;
    state.connection = null;
    state.accountKey = '';
    state.loaded = false;
    state.scrollTop = 0;
    state.pendingRestore = null;
  },
  async onMediaOpen(event: {
    readonly currentTarget: {
      readonly dataset: { readonly entryId?: string; readonly mediaId?: string };
    };
  }) {
    const entryId = event.currentTarget.dataset.entryId ?? '';
    const mediaId = event.currentTarget.dataset.mediaId ?? '';
    if (entryId === '' || mediaId === '') return;
    const target = resolveEntryMedia(this.data.entryViews, entryId, mediaId);
    if (target === null) return;
    const state = stateOf(this);
    if (target.media.kind === 'file') {
      await state.media.openFile(target.media);
      return;
    }
    await state.media.preview(target.entry.allMedia, mediaId);
  },
  async onAudioToggle(event: {
    readonly currentTarget: { readonly dataset: { readonly mediaId?: string } };
  }) {
    const mediaId = event.currentTarget.dataset.mediaId ?? '';
    if (mediaId === '') return;
    const location = locateMediaView(this.data.entryViews, mediaId);
    if (location === null) return;
    await stateOf(this).media.toggleAudio(location.view);
  },
  onAudioSeek(event: {
    readonly currentTarget: { readonly dataset: { readonly mediaId?: string } };
    readonly detail: { readonly value: number };
  }) {
    const mediaId = event.currentTarget.dataset.mediaId ?? '';
    if (mediaId === '') return;
    stateOf(this).media.seekAudio(mediaId, event.detail.value);
  },
  onAudioSpeed(event: {
    readonly currentTarget: { readonly dataset: { readonly mediaId?: string } };
  }) {
    const mediaId = event.currentTarget.dataset.mediaId ?? '';
    if (mediaId === '') return;
    stateOf(this).media.cycleSpeed(mediaId);
  },
});
