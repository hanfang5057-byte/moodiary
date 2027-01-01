import { beijingDay, dateLabel } from '../../reader/date.js';
import { SERVICE_API_BASE } from '../../config.js';
import { readerGeneration } from '../../api-state.js';
import { openSession } from '../../auth.js';
import { createApiClient } from '../../api-client.js';
import type { SessionResponse } from '../../../shared/contracts/identity.js';
import { readPageShellLayout } from '../../layout.js';
import { measureReader, scrollTopForTarget } from '../../reader/measure.js';
import {
  blockedState,
  failureMessage,
  formatDayHeading,
  initialTodayState,
  todayNavigationTitle,
  type ScrollTarget,
  type TodayState,
} from '../../reader/model.js';
import {
  pickReadingPosition,
  wxPositionStore,
  type ReadingPosition,
} from '../../reader/position.js';
import { TodayController } from '../../reader/today-controller.js';
import {
  locateMediaView,
  mediaContentWidth,
  mediaViewPatch,
  MediaController,
  observeEntryMedia,
  resolveEntryMedia,
  toEntryMediaView,
  type EntryMediaView,
  type MediaVisibilityObserver,
} from '../../reader/media.js';
import {
  DEFAULT_READER_PREFERENCES,
  readerTextStyle,
  wxPreferenceStore,
} from '../../reader/preferences.js';

const MIN_READER_HEIGHT = 160;
const NOTEBOOK_VERTICAL_INSET = 53;
const DAY_HEADER_HEIGHT = 108;
const POLL_INTERVAL_MS = 15_000;

interface TodayPageData {
  view: TodayState;
  navTitle: string;
  dayHeading: string;
  label: ReturnType<typeof dateLabel> | null;
  textStyle: string;
  scrollHeight: number;
  readerHeight: number;
  scrollTop: number;
  scrollIntoView: string;
  entryViews: EntryMediaView[];
}

interface TodayPageInstance {
  data: TodayPageData;
  setData(patch: Record<string, unknown>, callback?: () => void): void;
}

let generation = 0;
let controller: TodayController | null = null;
let initialized = false;
let visible = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let polling = false;
let currentDay = '';
let scrolledPastHeader = false;
let lastScrollNonce = 0;
let pendingTarget: ScrollTarget | null = null;
let correctingScroll = false;
let readingEpoch = 0;
let currentScrollTop = 0;
let pageEpoch = 0;
let sessionEpoch = 0;
let preferenceEpoch = 0;
let activePage: TodayPageInstance | null = null;
let readerAccountKey = '';
let mediaWidth = 324;
let mediaObserver: MediaVisibilityObserver | null = null;
const mediaController = new MediaController({
  onChange(mediaId, state) {
    if (activePage === null) return;
    applyMediaUpdate(activePage, mediaId, state);
  },
});

function applyMediaUpdate(
  page: TodayPageInstance,
  mediaId: string,
  state: Parameters<typeof mediaViewPatch>[2],
): void {
  page.setData(mediaViewPatch(page.data.entryViews, mediaId, state));
}

function rememberActivePage(page: TodayPageInstance): void {
  activePage = page;
}

function setupMediaObserver(page: TodayPageInstance): void {
  mediaObserver?.disconnect();
  if (page.data.view.phase !== 'ready') return;
  mediaObserver = observeEntryMedia(() => page.data.entryViews, mediaController);
}

interface ControllerRequest {
  readonly controller: TodayController;
  readonly epoch: number;
}

interface PageOwner {
  readonly page: TodayPageInstance;
  readonly epoch: number;
  readonly windowEpoch: number;
  readonly controller: TodayController | null;
}

function isCurrentOwner(owner: PageOwner): boolean {
  return (
    activePage === owner.page &&
    pageEpoch === owner.epoch &&
    readingEpoch === owner.windowEpoch &&
    controller === owner.controller
  );
}

function isCurrentPreference(owner: PageOwner, preference: number): boolean {
  return preference === preferenceEpoch && isCurrentOwner(owner);
}

function beginControllerRequest(): ControllerRequest | null {
  return controller === null ? null : { controller, epoch: pageEpoch };
}

function isCurrentRequest(request: ControllerRequest): boolean {
  return controller === request.controller && pageEpoch === request.epoch;
}

function prepareReadingWindow(): void {
  readingEpoch += 1;
  lastScrollNonce = 0;
  pendingTarget = null;
  correctingScroll = false;
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function nextTick(): Promise<void> {
  return new Promise((resolve) => {
    wx.nextTick(() => {
      resolve();
    });
  });
}

function renderView(page: TodayPageInstance, state: TodayState): void {
  const dayChanged = state.day !== currentDay;
  if (dayChanged) {
    currentDay = state.day;
    scrolledPastHeader = false;
  }
  const title = state.day === '' ? '今天' : todayNavigationTitle(state.day, scrolledPastHeader);
  const patch: Partial<TodayPageData> = {
    view: state,
    navTitle: title,
    dayHeading: state.day === '' ? '' : formatDayHeading(state.day),
    label: state.day === '' ? page.data.label : dateLabel(state.day),
    entryViews: state.entries.map((entry) => toEntryMediaView(entry, mediaController, mediaWidth)),
  };
  if (dayChanged) {
    patch.scrollTop = 0;
    pendingTarget = null;
  }
  page.setData(patch, () => {
    if (activePage === page) setupMediaObserver(page);
  });
  if (state.authExpired) {
    stopPolling();
    mediaObserver?.disconnect();
    mediaObserver = null;
    mediaController.setApi(null);
    mediaController.reset();
  }
}

async function applyView(page: TodayPageInstance, state: TodayState): Promise<void> {
  renderView(page, state);
  if (state.scrollTarget !== null && state.scrollNonce !== lastScrollNonce) {
    lastScrollNonce = state.scrollNonce;
    await scrollToTarget(page, state.scrollTarget);
  }
}

async function scrollToTarget(page: TodayPageInstance, target: ScrollTarget): Promise<void> {
  const epoch = pageEpoch;
  const windowEpoch = readingEpoch;
  pendingTarget = target;
  await new Promise<void>((resolve) => {
    page.setData({ scrollIntoView: '' }, () => {
      page.setData({ scrollIntoView: 'entry-' + target.entryId }, () => {
        resolve();
      });
    });
  });
  await nextTick();
  if (epoch !== pageEpoch || windowEpoch !== readingEpoch) {
    return;
  }
  await correctScroll(page, epoch, windowEpoch);
}

async function correctScroll(
  page: TodayPageInstance,
  epoch = pageEpoch,
  windowEpoch = readingEpoch,
): Promise<void> {
  if (
    epoch !== pageEpoch ||
    windowEpoch !== readingEpoch ||
    pendingTarget === null ||
    correctingScroll
  ) {
    return;
  }
  const target = pendingTarget;
  correctingScroll = true;
  try {
    const measurement = await measureReader();
    if (epoch !== pageEpoch || windowEpoch !== readingEpoch) {
      return;
    }
    const nextScrollTop = scrollTopForTarget(measurement, target);
    if (nextScrollTop !== null) {
      pendingTarget = null;
      currentScrollTop = nextScrollTop;
      page.setData({ scrollTop: nextScrollTop });
    }
  } catch {
    if (epoch === pageEpoch && windowEpoch === readingEpoch) {
      pendingTarget = null;
    }
  } finally {
    if (windowEpoch === readingEpoch) {
      correctingScroll = false;
    }
  }
}

function applyStoredStyle(page: TodayPageInstance, accountKey: string): void {
  const textStyle = readerTextStyle(wxPreferenceStore.read(accountKey));
  if (textStyle !== page.data.textStyle) page.setData({ textStyle });
}

async function applyStoredPreferences(
  page: TodayPageInstance,
  accountKey: string,
  owner: PageOwner,
): Promise<boolean> {
  const preference = ++preferenceEpoch;
  const textStyle = readerTextStyle(wxPreferenceStore.read(accountKey));
  if (textStyle === page.data.textStyle) return true;
  let position: ReadingPosition | null = null;
  if (page.data.view.phase === 'ready') {
    position = await capturePosition();
    if (!isCurrentPreference(owner, preference)) return false;
  }
  page.setData({ textStyle });
  if (position !== null) {
    await nextTick();
    if (!isCurrentPreference(owner, preference)) return false;
    await scrollToTarget(page, { entryId: position.entryId, offset: position.offset });
  }
  return isCurrentPreference(owner, preference);
}

async function bootstrap(page: TodayPageInstance): Promise<void> {
  const epoch = ++pageEpoch;
  sessionEpoch += 1;
  stopPolling();
  initialized = false;
  prepareReadingWindow();
  const previous = controller;
  controller = null;
  previous?.forgetSession();
  mediaObserver?.disconnect();
  mediaObserver = null;
  mediaController.setApi(null);
  mediaController.reset();
  const owner: PageOwner = {
    page,
    epoch,
    windowEpoch: readingEpoch,
    controller: null,
  };
  if (SERVICE_API_BASE === null) {
    renderView(page, blockedState('尚未配置服务地址，暂时无法读取日记。'));
    readerAccountKey = '';
    initialized = true;
    return;
  }
  const api = createApiClient({
    baseUrl: SERVICE_API_BASE,
  });
  generation = readerGeneration();
  const opened = await openSession(api, true);
  if (!isCurrentOwner(owner)) return;
  if (!opened.ok) {
    renderView(page, blockedState(failureMessage(opened.error)));
    readerAccountKey = '';
    initialized = true;
    return;
  }
  const openedSession = opened.value;
  if (readerAccountKey === openedSession.accountKey && page.data.view.phase === 'ready') {
    if (!(await applyStoredPreferences(page, openedSession.accountKey, owner))) return;
  }
  const source = new TodayController({
    api,
    positions: wxPositionStore,
  });
  controller = source;
  const currentOwner: PageOwner = { ...owner, controller: source };
  const loading = source.start(openedSession, beijingDay());
  renderView(page, source.getState());
  mediaController.setApi(api);
  readerAccountKey = openedSession.accountKey;
  applyStoredStyle(page, openedSession.accountKey);
  const state = await loading;
  if (!isCurrentOwner(currentOwner)) {
    return;
  }
  await applyView(page, state);
  if (!isCurrentOwner(currentOwner)) return;
  initialized = true;
  startPolling(page);
}

async function applyRequestResult(page: TodayPageInstance, state: TodayState): Promise<boolean> {
  await applyView(page, state);
  return true;
}

async function restartWithSession(
  page: TodayPageInstance,
  source: TodayController,
  epoch: number,
  session: SessionResponse,
): Promise<void> {
  prepareReadingWindow();
  const owner: PageOwner = {
    page,
    epoch,
    windowEpoch: readingEpoch,
    controller: source,
  };
  const loading = source.start(session, beijingDay());
  renderView(page, source.getState());
  mediaController.setApi(source.mediaApi());
  readerAccountKey = session.accountKey;
  applyStoredStyle(page, session.accountKey);
  const state = await loading;
  if (!isCurrentOwner(owner)) {
    return;
  }
  await applyRequestResult(page, state);
}

async function syncReaderSession(
  page: TodayPageInstance,
  source: TodayController,
  epoch: number,
): Promise<boolean> {
  const sync = ++sessionEpoch;
  const owner: PageOwner = {
    page,
    epoch,
    windowEpoch: readingEpoch,
    controller: source,
  };
  const opened = await source.refreshReaderSession();
  if (!isCurrentOwner(owner) || sync !== sessionEpoch) return false;
  if (!opened.ok) {
    const failed = source.failSession(failureMessage(opened.error));
    renderView(page, failed);
    readerAccountKey = '';
    return false;
  }
  const session = opened.value;
  const action = source.syncSession(session);
  if (action === 'renewed') mediaController.renewSession(source.mediaApi());
  const current = source.getState();
  if (action === 'account') {
    currentDay = '';
    scrolledPastHeader = false;
    lastScrollNonce = 0;
    mediaObserver?.disconnect();
    mediaObserver = null;
    mediaController.reset();
  }
  if (
    action === 'account' ||
    current.authExpired ||
    (action === 'renewed' && current.phase === 'loading')
  ) {
    await restartWithSession(page, source, epoch, session);
    return false;
  }
  const applied = await applyStoredPreferences(page, session.accountKey, owner);
  if (!applied) return false;
  if (action === 'renewed') {
    const renewed = source.getState();
    await applyRequestResult(page, renewed);
    return isCurrentOwner(owner);
  }
  return isCurrentOwner(owner);
}

async function applyControllerResult(
  page: TodayPageInstance,
  request: ControllerRequest,
  state: TodayState,
): Promise<boolean> {
  if (!isCurrentRequest(request)) return false;
  if (!state.authExpired) return applyRequestResult(page, state);
  await syncReaderSession(page, request.controller, request.epoch);
  return false;
}

function restartPolling(page: TodayPageInstance, epoch: number): void {
  if (epoch === pageEpoch) startPolling(page);
}

function startPolling(page: TodayPageInstance): void {
  stopPolling();
  if (!visible || controller === null || controller.getState().authExpired) {
    return;
  }
  pollTimer = setInterval(() => {
    const source = controller;
    if (polling || !visible || source === null || source.getState().authExpired) {
      return;
    }
    const epoch = pageEpoch;
    polling = true;
    const stateBefore = source.getState();
    const check = source.onForeground(beijingDay());
    check
      .then(async (state) => {
        if (state === stateBefore) return;
        await applyControllerResult(page, { controller: source, epoch }, state);
      })
      .catch(() => undefined)
      .finally(() => {
        polling = false;
      });
  }, POLL_INTERVAL_MS);
}

async function capturePosition(): Promise<ReadingPosition | null> {
  try {
    const measurement = await measureReader();
    return pickReadingPosition(
      measurement.entries,
      measurement.viewportTop,
      measurement.viewportBottom,
    );
  } catch {
    return null;
  }
}

async function persistPosition(
  source: TodayController | null = controller,
  epoch = pageEpoch,
  session = sessionEpoch,
): Promise<void> {
  if (source === null) {
    return;
  }
  const position = await capturePosition();
  if (position !== null && epoch === pageEpoch && session === sessionEpoch) {
    source.rememberPosition(position.entryId, position.offset);
  }
}

function resetPageState(): void {
  controller = null;
  initialized = false;
  visible = false;
  polling = false;
  currentDay = '';
  scrolledPastHeader = false;
  currentScrollTop = 0;
  pageEpoch += 1;
  sessionEpoch += 1;
  readerAccountKey = '';
  prepareReadingWindow();
  stopPolling();
}

Page({
  data: {
    view: initialTodayState(),
    navTitle: '今天',
    dayHeading: '',
    label: null as ReturnType<typeof dateLabel> | null,
    textStyle: readerTextStyle(DEFAULT_READER_PREFERENCES),
    scrollHeight: 0,
    readerHeight: 0,
    scrollTop: 0,
    scrollIntoView: '',
    entryViews: [],
  },
  async onLoad() {
    activePage = null;
    readerAccountKey = '';
    mediaObserver?.disconnect();
    mediaObserver = null;
    mediaController.setApi(null);
    mediaController.reset();
    rememberActivePage(this);
    const layout = readPageShellLayout();
    mediaWidth = mediaContentWidth(layout.windowWidth);
    const scrollHeight = Math.max(MIN_READER_HEIGHT, layout.contentHeight);
    this.setData({
      // The session supplies the authoritative date. Show Beijing time while it opens.
      label: dateLabel(beijingDay()),
      scrollHeight,
      readerHeight: scrollHeight - NOTEBOOK_VERTICAL_INSET,
    });
    await bootstrap(this);
  },
  async onShow() {
    visible = true;
    if (generation !== readerGeneration()) {
      controller?.forgetSession();
      lastScrollNonce = 0;
      controller = null;
      await bootstrap(this);
      return;
    }
    if (!initialized) return;
    const epoch = pageEpoch;
    const request = beginControllerRequest();
    if (request !== null) {
      if (!(await syncReaderSession(this, request.controller, epoch))) {
        restartPolling(this, epoch);
        return;
      }
      const session = sessionEpoch;
      const previous = request.controller.getState();
      const state = await request.controller.onForeground(beijingDay());
      if (
        session !== sessionEpoch ||
        pageEpoch !== epoch ||
        controller !== request.controller ||
        activePage !== this
      ) {
        return;
      }
      if (state !== previous) await applyControllerResult(this, request, state);
    }
    startPolling(this);
  },
  async onHide() {
    visible = false;
    stopPolling();
    mediaController.suspendAudio();
    await persistPosition(controller);
  },
  async onUnload() {
    if (activePage !== this) return;
    visible = false;
    stopPolling();
    activePage = null;
    mediaObserver?.disconnect();
    mediaObserver = null;
    mediaController.setApi(null);
    mediaController.reset();
    const epoch = ++pageEpoch;
    const session = ++sessionEpoch;
    const source = controller;
    controller = null;
    if (source !== null) {
      source.forgetSession();
    }
    await persistPosition(source, epoch, session);
    if (epoch !== pageEpoch) {
      return;
    }
    resetPageState();
  },
  async onRetry() {
    if (controller === null) {
      await bootstrap(this);
      return;
    }
    if (controller.getState().authExpired) {
      controller = null;
      await bootstrap(this);
      return;
    }
    const epoch = pageEpoch;
    const request: ControllerRequest = { controller, epoch };
    if (!(await syncReaderSession(this, request.controller, epoch))) {
      restartPolling(this, epoch);
      return;
    }
    const session = sessionEpoch;
    const state = await request.controller.retry();
    if (
      session !== sessionEpoch ||
      pageEpoch !== epoch ||
      controller !== request.controller ||
      activePage !== this
    ) {
      return;
    }
    await applyControllerResult(this, request, state);
    startPolling(this);
  },
  async onReaderScroll(event: { readonly detail: { readonly scrollTop: number } }) {
    currentScrollTop = event.detail.scrollTop;
    const pastHeader = currentScrollTop >= DAY_HEADER_HEIGHT;
    if (pastHeader !== scrolledPastHeader) {
      scrolledPastHeader = pastHeader;
      if (controller !== null) {
        this.setData({ navTitle: todayNavigationTitle(currentDay, scrolledPastHeader) });
      }
    }
    await correctScroll(this);
  },
  async onScrollToLower() {
    const request = beginControllerRequest();
    if (request === null) {
      return;
    }
    const state = await request.controller.loadNewer();
    await applyControllerResult(this, request, state);
  },
  async onScrollToUpper() {
    const request = beginControllerRequest();
    if (request === null) {
      return;
    }
    const session = sessionEpoch;
    const before = request.controller.getState();
    const anchor = await capturePosition();
    if (
      session !== sessionEpoch ||
      controller !== request.controller ||
      pageEpoch !== request.epoch ||
      activePage !== this
    ) {
      return;
    }
    const state = await request.controller.loadOlder();
    const applied = await applyControllerResult(this, request, state);
    if (applied && anchor !== null && state.entries.length > before.entries.length) {
      await scrollToTarget(this, anchor);
    }
  },
  async onRefreshNew() {
    const request = beginControllerRequest();
    if (request === null) {
      return;
    }
    const state = await request.controller.refreshNew();
    await applyControllerResult(this, request, state);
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
    if (target.media.kind === 'file') {
      await mediaController.openFile(target.media);
      return;
    }
    await mediaController.preview(target.entry.allMedia, mediaId);
  },
  async onAudioToggle(event: {
    readonly currentTarget: { readonly dataset: { readonly mediaId?: string } };
  }) {
    const mediaId = event.currentTarget.dataset.mediaId ?? '';
    if (mediaId === '') return;
    const location = locateMediaView(this.data.entryViews, mediaId);
    if (location === null) return;
    await mediaController.toggleAudio(location.view);
  },
  onAudioSeek(event: {
    readonly currentTarget: { readonly dataset: { readonly mediaId?: string } };
    readonly detail: { readonly value: number };
  }) {
    const mediaId = event.currentTarget.dataset.mediaId ?? '';
    if (mediaId === '') return;
    mediaController.seekAudio(mediaId, event.detail.value);
  },
  onAudioSpeed(event: {
    readonly currentTarget: { readonly dataset: { readonly mediaId?: string } };
  }) {
    const mediaId = event.currentTarget.dataset.mediaId ?? '';
    if (mediaId === '') return;
    mediaController.cycleSpeed(mediaId);
  },
});
