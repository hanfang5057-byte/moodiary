import type {
  AccountResponse,
  SessionRequest,
  SessionResponse,
} from '../../shared/contracts/identity.js';
import type {
  DayChangesRequest,
  DayChangesResponse,
  DayReadRequest,
  DayReadResponse,
} from '../../shared/contracts/reading.js';
import type { ApiFailure, ApiResult } from '../api-client.js';
import { openSession } from '../auth.js';
import type { MediaApi } from './media.js';
import {
  applyChanges,
  applyNewer,
  applyOlder,
  beginNewer,
  beginOlder,
  beginRefresh,
  blockedState,
  failureMessage,
  initialFailure,
  initialTodayState,
  loadedState,
  loadingState,
  pageFailure,
  sessionExpired,
  type TodayState,
} from './model.js';
import type { PositionStore } from './position.js';

export const TODAY_PAGE_SIZE = 20;

export interface TodayApi extends MediaApi {
  setToken(token: string): void;
  createSession(input: SessionRequest): Promise<ApiResult<SessionResponse>>;
  readAccount(): Promise<ApiResult<AccountResponse>>;
  readDay(input: DayReadRequest): Promise<ApiResult<DayReadResponse>>;
  readDayChanges(input: DayChangesRequest): Promise<ApiResult<DayChangesResponse>>;
}

export interface TodayDeps {
  readonly api: TodayApi;
  readonly positions: PositionStore;
}

export class TodayController {
  private readonly deps: TodayDeps;
  private state: TodayState = initialTodayState();
  private session: SessionResponse | null = null;
  private accountKey: string | null = null;
  private epoch = 0;
  private changeRequest = 0;

  constructor(deps: TodayDeps) {
    this.deps = deps;
  }

  getState(): TodayState {
    return this.state;
  }

  refreshReaderSession(): Promise<ApiResult<SessionResponse>> {
    return openSession(this.deps.api, true);
  }

  mediaApi(): MediaApi {
    return this.deps.api;
  }

  private commit(next: TodayState): TodayState {
    this.state = next;
    return next;
  }

  private expireSession(): TodayState {
    this.forgetSession();
    return this.commit(sessionExpired(this.state));
  }

  private failInitial(failure: ApiFailure): TodayState {
    if (failure.code === 'SESSION_EXPIRED') {
      return this.expireSession();
    }
    return this.commit(initialFailure(this.state, failureMessage(failure)));
  }

  private failPage(failure: ApiFailure, patch: Partial<TodayState> = {}): TodayState {
    if (failure.code === 'SESSION_EXPIRED') {
      return this.expireSession();
    }
    return this.commit(pageFailure({ ...this.state, ...patch }, failureMessage(failure)));
  }

  syncSession(session: SessionResponse): 'same' | 'renewed' | 'account' {
    if (this.session?.token === session.token && this.session.accountKey === session.accountKey) {
      this.session = session;
      return 'same';
    }
    const changedAccount = this.accountKey !== null && this.accountKey !== session.accountKey;
    this.session = session;
    this.accountKey = session.accountKey;
    this.deps.api.setToken(session.token);
    this.epoch += 1;
    this.changeRequest += 1;
    if (changedAccount) return 'account';
    this.commit({
      ...this.state,
      loadingOlder: false,
      loadingNewer: false,
      refreshing: false,
    });
    return 'renewed';
  }

  failSession(message: string): TodayState {
    this.session = null;
    this.deps.api.setToken('');
    this.epoch += 1;
    this.changeRequest += 1;
    return this.commit({ ...blockedState(message), day: this.state.day, authExpired: true });
  }

  async start(session: SessionResponse, localDay = session.today): Promise<TodayState> {
    this.session = session;
    this.accountKey = session.accountKey;
    this.deps.api.setToken(session.token);
    this.state = {
      ...initialTodayState(),
      day: session.today,
    };
    return localDay === session.today
      ? this.loadDay(session, session.today)
      : this.loadInitial(session);
  }

  async retry(): Promise<TodayState> {
    const session = this.session;
    if (session === null) {
      return this.commit(blockedState('当前账户未获授权，暂时无法读取日记。'));
    }
    return this.loadInitial(session);
  }

  private async loadInitial(session: SessionResponse): Promise<TodayState> {
    const epoch = ++this.epoch;
    this.state = loadingState(this.state, session.today);
    const account = await this.deps.api.readAccount();
    if (epoch !== this.epoch) {
      return this.state;
    }
    if (!account.ok) {
      return this.failInitial(account.error);
    }
    return this.loadDay(session, account.value.today);
  }

  private async loadDay(session: SessionResponse, day: string): Promise<TodayState> {
    const epoch = ++this.epoch;
    this.state = loadingState(this.state, day);
    const saved = this.deps.positions.read(session.accountKey, day);
    if (saved !== null) {
      const anchored = await this.deps.api.readDay({
        day,
        anchorId: saved.entryId,
        limit: TODAY_PAGE_SIZE,
      });
      if (epoch !== this.epoch) {
        return this.state;
      }
      if (anchored.ok) {
        return this.commit(loadedState(this.state, anchored.value, saved));
      }
      if (anchored.error.code !== 'NOT_FOUND') {
        return this.failInitial(anchored.error);
      }
      this.deps.positions.clear(session.accountKey, day);
    }
    const result = await this.deps.api.readDay({ day, limit: TODAY_PAGE_SIZE });
    if (epoch !== this.epoch) {
      return this.state;
    }
    if (!result.ok) {
      return this.failInitial(result.error);
    }
    return this.commit(loadedState(this.state, result.value));
  }

  async onForeground(localDay?: string): Promise<TodayState> {
    const session = this.session;
    if (session === null) {
      return this.state;
    }
    if (localDay === this.state.day && this.state.version !== null) return this.checkChanges();
    const epoch = this.epoch;
    const account = await this.deps.api.readAccount();
    if (epoch !== this.epoch) {
      return this.state;
    }
    if (!account.ok) {
      if (this.state.entries.length > 0) {
        return this.failPage(account.error);
      }
      return this.failInitial(account.error);
    }
    if (account.value.today !== this.state.day) {
      return this.loadDay(session, account.value.today);
    }
    return this.checkChanges();
  }

  async loadOlder(): Promise<TodayState> {
    if (this.session === null || this.state.before === null) {
      return this.state;
    }
    const cursor = this.state.before;
    const next = beginOlder(this.state);
    if (next === this.state) {
      return this.state;
    }
    this.state = next;
    const day = this.state.day;
    const epoch = this.epoch;
    const version = this.state.version;
    const result = await this.deps.api.readDay({ day, cursor, limit: TODAY_PAGE_SIZE });
    if (epoch !== this.epoch || day !== this.state.day || version !== this.state.version) {
      return this.state;
    }
    if (!result.ok) {
      return this.failPage(result.error, { loadingOlder: false });
    }
    return this.commit(applyOlder(this.state, result.value));
  }

  async loadNewer(): Promise<TodayState> {
    if (this.session === null || this.state.after === null) {
      return this.state;
    }
    const cursor = this.state.after;
    const next = beginNewer(this.state);
    if (next === this.state) {
      return this.state;
    }
    this.state = next;
    const day = this.state.day;
    const epoch = this.epoch;
    const version = this.state.version;
    const result = await this.deps.api.readDay({ day, cursor, limit: TODAY_PAGE_SIZE });
    if (epoch !== this.epoch || day !== this.state.day || version !== this.state.version) {
      return this.state;
    }
    if (!result.ok) {
      return this.failPage(result.error, { loadingNewer: false });
    }
    return this.commit(applyNewer(this.state, result.value));
  }

  async checkChanges(): Promise<TodayState> {
    if (this.session === null || this.state.version === null) {
      return this.state;
    }
    const day = this.state.day;
    const sinceVersion = this.state.version;
    const epoch = this.epoch;
    const request = ++this.changeRequest;
    const result = await this.deps.api.readDayChanges({ day, sinceVersion });
    if (
      request !== this.changeRequest ||
      epoch !== this.epoch ||
      day !== this.state.day ||
      sinceVersion !== this.state.version
    ) {
      return this.state;
    }
    if (!result.ok) {
      if (result.error.code === 'SESSION_EXPIRED') {
        return this.expireSession();
      }
      const message = failureMessage(result.error);
      if (this.state.changeError === message) return this.state;
      return this.commit({ ...this.state, changeError: message });
    }
    return this.commit(applyChanges(this.state, result.value));
  }

  async refreshNew(): Promise<TodayState> {
    if (this.session === null || this.state.pendingCount === 0 || this.state.refreshing) {
      return this.state;
    }
    const epoch = this.epoch;
    this.state = this.commit(beginRefresh(this.state));
    const day = this.state.day;
    const firstAddedId = this.state.pendingFirstId;
    const result = await this.deps.api.readDay({
      day,
      limit: TODAY_PAGE_SIZE,
      ...(firstAddedId === null ? {} : { anchorId: firstAddedId }),
    });
    if (epoch !== this.epoch || day !== this.state.day) {
      return this.state;
    }
    if (!result.ok) {
      return this.failPage(result.error, { refreshing: false });
    }
    return this.commit(
      loadedState(
        this.state,
        result.value,
        firstAddedId === null ? null : { entryId: firstAddedId, offset: 0 },
      ),
    );
  }

  rememberPosition(entryId: string, offset: number): void {
    if (this.accountKey === null) {
      return;
    }
    if (!this.state.entries.some((entry) => entry.entryId === entryId)) {
      return;
    }
    this.deps.positions.write(this.accountKey, this.state.day, {
      entryId,
      offset: Math.max(-100_000, Math.min(100_000, Math.round(offset))),
    });
  }

  forgetSession(): void {
    this.session = null;
    this.deps.api.setToken('');
    this.epoch += 1;
  }
}
