import type { Entry } from '../../shared/contracts/journal.js';
import type { DayChangesResponse, DayReadResponse } from '../../shared/contracts/reading.js';
import type { ApiFailure } from '../api-client.js';

export type TodayPhase = 'blocked' | 'loading' | 'ready' | 'empty' | 'error';

export interface ScrollTarget {
  readonly entryId: string;
  readonly offset: number;
}

export interface TodayState {
  readonly phase: TodayPhase;
  readonly message: string;
  readonly day: string;
  readonly entries: readonly Entry[];
  readonly total: number;
  readonly version: string | null;
  readonly before: string | null;
  readonly after: string | null;
  readonly loadingOlder: boolean;
  readonly loadingNewer: boolean;
  readonly pageError: string;
  readonly changeError: string;
  readonly pendingCount: number;
  readonly pendingFirstId: string | null;
  readonly refreshing: boolean;
  readonly scrollTarget: ScrollTarget | null;
  readonly scrollNonce: number;
  readonly authExpired: boolean;
}

export function initialTodayState(): TodayState {
  return {
    phase: 'loading',
    message: '',
    day: '',
    entries: [],
    total: 0,
    version: null,
    before: null,
    after: null,
    loadingOlder: false,
    loadingNewer: false,
    pageError: '',
    changeError: '',
    pendingCount: 0,
    pendingFirstId: null,
    refreshing: false,
    scrollTarget: null,
    scrollNonce: 0,
    authExpired: false,
  };
}

export function failureMessage(failure: ApiFailure): string {
  switch (failure.code) {
    case 'SESSION_EXPIRED':
      return '会话已过期，请重新进入并授权。';
    case 'FORBIDDEN':
      return '当前账户未获授权，暂时无法读取日记。';
    case 'UNAVAILABLE':
    case 'RATE_LIMITED':
      return '请检查网络连接后重试。';
    case 'CURSOR_STALE':
      return '内容已变化，请重新加载。';
    case 'NOT_FOUND':
      return '没有找到这一天的记录。';
    case 'INVALID_INPUT':
    case 'KEY_CONFLICT':
    case 'EXPIRED':
    case 'TOO_LARGE':
    case 'UNSUPPORTED_TYPE':
    case 'WECHAT_LOGIN_FAILED':
      return `暂不可用（${failure.code}），请稍后重试。`;
  }
}

export function blockedState(message: string): TodayState {
  return {
    ...initialTodayState(),
    phase: 'blocked',
    message,
  };
}

export function loadingState(state: TodayState, day: string): TodayState {
  return {
    ...state,
    phase: 'loading',
    message: '',
    day,
    entries: [],
    total: 0,
    version: null,
    before: null,
    after: null,
    loadingOlder: false,
    loadingNewer: false,
    pageError: '',
    changeError: '',
    pendingCount: 0,
    pendingFirstId: null,
    refreshing: false,
    scrollTarget: null,
    authExpired: false,
  };
}

export function loadedState(
  state: TodayState,
  response: DayReadResponse,
  target: ScrollTarget | null = null,
): TodayState {
  return {
    ...state,
    phase: response.items.length === 0 ? 'empty' : 'ready',
    message: '',
    entries: response.items,
    total: response.total,
    version: response.version,
    before: response.before,
    after: response.after,
    loadingOlder: false,
    loadingNewer: false,
    pageError: '',
    changeError: '',
    pendingCount: 0,
    pendingFirstId: null,
    refreshing: false,
    scrollTarget: target,
    scrollNonce: target === null ? state.scrollNonce : state.scrollNonce + 1,
  };
}

export function initialFailure(state: TodayState, message: string): TodayState {
  return {
    ...state,
    phase: 'error',
    message,
    entries: [],
    total: 0,
    version: null,
    before: null,
    after: null,
    loadingOlder: false,
    loadingNewer: false,
    pageError: '',
    changeError: '',
    pendingCount: 0,
    pendingFirstId: null,
    refreshing: false,
    scrollTarget: null,
  };
}

export function pageFailure(state: TodayState, message: string): TodayState {
  return {
    ...state,
    pageError: message,
  };
}

export function beginOlder(state: TodayState): TodayState {
  if (state.loadingOlder || state.before === null || state.entries.length === 0) {
    return state;
  }
  return { ...state, loadingOlder: true, pageError: '' };
}

export function beginNewer(state: TodayState): TodayState {
  if (state.loadingNewer || state.after === null || state.entries.length === 0) {
    return state;
  }
  return { ...state, loadingNewer: true, pageError: '' };
}

function mergeUnique(left: readonly Entry[], right: readonly Entry[]): Entry[] {
  const seen = new Set<string>();
  const merged: Entry[] = [];
  for (const entry of [...left, ...right]) {
    if (!seen.has(entry.entryId)) {
      seen.add(entry.entryId);
      merged.push(entry);
    }
  }
  return merged;
}

export function applyOlder(state: TodayState, response: DayReadResponse): TodayState {
  if (state.version !== response.version) {
    return pageFailure({ ...state, loadingOlder: false }, '内容已更新，请重新加载。');
  }
  return {
    ...state,
    entries: mergeUnique(response.items, state.entries),
    total: response.total,
    before: response.before,
    loadingOlder: false,
    pageError: '',
  };
}

export function applyNewer(state: TodayState, response: DayReadResponse): TodayState {
  if (state.version !== response.version) {
    return pageFailure({ ...state, loadingNewer: false }, '内容已更新，请重新加载。');
  }
  return {
    ...state,
    entries: mergeUnique(state.entries, response.items),
    total: response.total,
    after: response.after,
    loadingNewer: false,
    pageError: '',
  };
}

export function applyChanges(state: TodayState, changes: DayChangesResponse): TodayState {
  const same =
    state.pendingCount === changes.addedCount && state.pendingFirstId === changes.firstAddedId;
  if (same && state.changeError === '') return state;
  if (changes.addedCount === 0) {
    return { ...state, pendingCount: 0, pendingFirstId: null, changeError: '' };
  }
  return {
    ...state,
    pendingCount: changes.addedCount,
    pendingFirstId: changes.firstAddedId,
    changeError: '',
  };
}

export function beginRefresh(state: TodayState): TodayState {
  return { ...state, refreshing: true, pageError: '' };
}

export function sessionExpired(state: TodayState): TodayState {
  return {
    ...blockedState('会话已过期，请重新进入并授权。'),
    day: state.day,
    authExpired: true,
  };
}

export function formatDayHeading(day: string): string {
  const [, month = '', date = ''] = day.split('-');
  if (month === '' || date === '') {
    return day;
  }
  return `${Number(month)} 月 ${Number(date)} 日`;
}

export function todayNavigationTitle(day: string, scrolledPastHeader: boolean): string {
  return scrolledPastHeader ? formatDayHeading(day) : '今天';
}
