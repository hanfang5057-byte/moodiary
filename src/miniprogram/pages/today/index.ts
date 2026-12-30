import { SERVICE_API_BASE } from '../../config.js';
import { openSession } from '../../auth.js';
import { createApiClient } from '../../api-client.js';
import { readPageShellLayout } from '../../layout.js';
import { buildReaderTextStyle, FONT_PRESETS } from '../../theme.js';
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
import { wxPermissionStore } from '../../reader/permission-store.js';
import { TodayController } from '../../reader/today-controller.js';

const PERMISSION_BAR_HEIGHT = 56;
const MIN_READER_HEIGHT = 160;
const DAY_HEADER_HEIGHT = 84;
const POLL_INTERVAL_MS = 15_000;

interface TodayPageData {
  view: TodayState;
  navTitle: string;
  dayHeading: string;
  textStyle: string;
  scrollHeight: number;
  scrollTop: number;
  scrollIntoView: string;
}

interface TodayPageInstance {
  data: TodayPageData;
  setData(patch: Partial<TodayPageData>, callback?: () => void): void;
}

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
let currentScrollTop = 0;
let pageEpoch = 0;

interface ControllerRequest {
  readonly controller: TodayController;
  readonly epoch: number;
}

function beginControllerRequest(): ControllerRequest | null {
  return controller === null ? null : { controller, epoch: pageEpoch };
}

function isCurrentRequest(request: ControllerRequest): boolean {
  return controller === request.controller && pageEpoch === request.epoch;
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

async function applyView(page: TodayPageInstance, state: TodayState): Promise<void> {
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
  };
  if (dayChanged) {
    patch.scrollTop = 0;
    pendingTarget = null;
  }
  page.setData(patch);
  if (state.authExpired) {
    stopPolling();
  }
  if (state.scrollTarget !== null && state.scrollNonce !== lastScrollNonce) {
    lastScrollNonce = state.scrollNonce;
    await scrollToTarget(page, state.scrollTarget);
  }
}

async function scrollToTarget(page: TodayPageInstance, target: ScrollTarget): Promise<void> {
  const epoch = pageEpoch;
  pendingTarget = target;
  await new Promise<void>((resolve) => {
    page.setData({ scrollIntoView: '' }, () => {
      page.setData({ scrollIntoView: target.entryId }, () => {
        resolve();
      });
    });
  });
  await nextTick();
  if (epoch !== pageEpoch) {
    return;
  }
  await correctScroll(page, epoch);
}

async function correctScroll(page: TodayPageInstance, epoch = pageEpoch): Promise<void> {
  if (epoch !== pageEpoch || pendingTarget === null || correctingScroll) {
    return;
  }
  const target = pendingTarget;
  correctingScroll = true;
  try {
    const measurement = await measureReader();
    if (epoch !== pageEpoch) {
      return;
    }
    const nextScrollTop = scrollTopForTarget(measurement, target);
    if (nextScrollTop !== null) {
      pendingTarget = null;
      currentScrollTop = nextScrollTop;
      page.setData({ scrollTop: nextScrollTop });
    }
  } catch {
    pendingTarget = null;
  } finally {
    correctingScroll = false;
  }
}

async function bootstrap(page: TodayPageInstance): Promise<void> {
  const epoch = ++pageEpoch;
  stopPolling();
  pendingTarget = null;
  if (SERVICE_API_BASE === null) {
    await applyView(page, blockedState('尚未配置服务地址，暂时无法读取日记。'));
    initialized = true;
    return;
  }
  const api = createApiClient({
    baseUrl: SERVICE_API_BASE,
  });
  const opened = await openSession(api);
  if (epoch !== pageEpoch) {
    return;
  }
  if (!opened.ok) {
    await applyView(page, blockedState(failureMessage(opened.error)));
    initialized = true;
    return;
  }
  const session = opened.value;
  const source = new TodayController({
    api,
    permissions: wxPermissionStore,
    positions: wxPositionStore,
  });
  controller = source;
  const state = await source.start(session);
  if (epoch !== pageEpoch) {
    source.forgetSession();
    return;
  }
  initialized = true;
  await applyView(page, state);
  startPolling(page);
}

async function applyRequestResult(
  page: TodayPageInstance,
  request: ControllerRequest,
  state: TodayState,
): Promise<boolean> {
  if (!isCurrentRequest(request)) {
    return false;
  }
  await applyView(page, state);
  return true;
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
    source
      .onForeground()
      .then(async (state) => {
        await applyRequestResult(page, { controller: source, epoch }, state);
      })
      .catch(() => undefined)
      .finally(() => {
        polling = false;
      });
  }, POLL_INTERVAL_MS);
}

async function capturePosition(page: TodayPageInstance): Promise<ReadingPosition | null> {
  try {
    const measurement = await measureReader();
    return pickReadingPosition(
      measurement.entries,
      measurement.viewportTop,
      measurement.viewportTop + page.data.scrollHeight,
    );
  } catch {
    return null;
  }
}

async function persistPosition(
  page: TodayPageInstance,
  source: TodayController | null = controller,
): Promise<void> {
  if (source === null) {
    return;
  }
  const position = await capturePosition(page);
  if (position !== null) {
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
  lastScrollNonce = 0;
  pendingTarget = null;
  correctingScroll = false;
  currentScrollTop = 0;
  pageEpoch += 1;
  stopPolling();
}

async function changePermission(page: TodayPageInstance, enabled?: boolean) {
  const request = beginControllerRequest();
  if (request === null) {
    return;
  }
  const state = request.controller.getState();
  if (state.switching) {
    page.setData({ view: { ...state } });
    return;
  }
  const pending =
    enabled === undefined
      ? request.controller.retryPermission()
      : request.controller.setPermission(enabled);
  page.setData({ view: request.controller.getState() });
  const next = await pending;
  await applyRequestResult(page, request, next);
}

Page({
  data: {
    view: initialTodayState(),
    navTitle: '今天',
    dayHeading: '',
    textStyle: buildReaderTextStyle(
      FONT_PRESETS.standard.fontSize,
      FONT_PRESETS.standard.lineHeight,
      true,
    ),
    scrollHeight: 0,
    scrollTop: 0,
    scrollIntoView: '',
  },
  async onLoad() {
    const layout = readPageShellLayout();
    this.setData({
      scrollHeight: Math.max(MIN_READER_HEIGHT, layout.contentHeight - PERMISSION_BAR_HEIGHT),
    });
    await bootstrap(this);
  },
  async onShow() {
    visible = true;
    if (!initialized) {
      return;
    }
    const epoch = pageEpoch;
    const request = beginControllerRequest();
    if (request !== null) {
      const state = await request.controller.onForeground();
      await applyRequestResult(this, request, state);
    }
    if (epoch === pageEpoch) {
      startPolling(this);
    }
  },
  async onHide() {
    visible = false;
    stopPolling();
    await persistPosition(this, controller);
  },
  async onUnload() {
    visible = false;
    stopPolling();
    const epoch = ++pageEpoch;
    const source = controller;
    controller = null;
    if (source !== null) {
      source.forgetSession();
    }
    await persistPosition(this, source);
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
    const state = await request.controller.retry();
    await applyRequestResult(this, request, state);
    if (epoch === pageEpoch) {
      startPolling(this);
    }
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
    await applyRequestResult(this, request, state);
  },
  async onScrollToUpper() {
    const request = beginControllerRequest();
    if (request === null) {
      return;
    }
    const before = request.controller.getState();
    const anchor = await capturePosition(this);
    const state = await request.controller.loadOlder();
    const applied = await applyRequestResult(this, request, state);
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
    await applyRequestResult(this, request, state);
  },
  async onPermissionChange(event: { readonly detail: { readonly value: boolean } }) {
    await changePermission(this, event.detail.value);
  },
  async onPermissionRetry() {
    await changePermission(this);
  },
});
