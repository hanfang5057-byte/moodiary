import type {
  AccountResponse,
  PermissionRequest,
  PermissionResponse,
  SessionResponse,
} from '../../shared/contracts/identity.js';
import type {
  DayChangesRequest,
  DayChangesResponse,
  DayReadRequest,
  DayReadResponse,
} from '../../shared/contracts/reading.js';
import type { ApiFailure, ApiResult } from '../api-client.js';
import {
  applyAccount,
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
  permissionBegin,
  permissionFailure,
  permissionSucceeded,
  sessionExpired,
  type TodayState,
} from './model.js';
import { matchesPermission, type PermissionStore } from './permission-store.js';
import type { PositionStore } from './position.js';

export const TODAY_PAGE_SIZE = 20;

export interface TodayApi {
  setToken(token: string): void;
  readAccount(): Promise<ApiResult<AccountResponse>>;
  readDay(input: DayReadRequest): Promise<ApiResult<DayReadResponse>>;
  readDayChanges(input: DayChangesRequest): Promise<ApiResult<DayChangesResponse>>;
  setPermission(input: PermissionRequest): Promise<ApiResult<PermissionResponse>>;
}

export interface TodayDeps {
  readonly api: TodayApi;
  readonly permissions: PermissionStore;
  readonly positions: PositionStore;
}

export class TodayController {
  private readonly deps: TodayDeps;
  private state: TodayState = initialTodayState();
  private session: SessionResponse | null = null;
  private accountKey: string | null = null;
  private epoch = 0;
  private permissionGeneration = 0;

  constructor(deps: TodayDeps) {
    this.deps = deps;
  }

  getState(): TodayState {
    return this.state;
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

  private failPage(failure: ApiFailure): TodayState {
    if (failure.code === 'SESSION_EXPIRED') {
      return this.expireSession();
    }
    return this.commit(pageFailure(this.state, failureMessage(failure)));
  }

  async start(session: SessionResponse): Promise<TodayState> {
    this.session = session;
    this.accountKey = session.accountKey;
    this.deps.api.setToken(session.token);
    this.state = {
      ...initialTodayState(),
      day: session.today,
      writeEnabled: session.writeEnabled,
      revision: session.revision,
    };
    this.restorePermission(session.accountKey);
    return this.loadInitial(session);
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
    const generation = this.permissionGeneration;
    this.state = loadingState(this.state, session.today);
    const account = await this.deps.api.readAccount();
    if (epoch !== this.epoch) {
      return this.state;
    }
    if (!account.ok) {
      return this.failInitial(account.error);
    }
    if (generation === this.permissionGeneration && account.value.revision >= this.state.revision)
      this.observeAccount(session.accountKey, account.value);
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

  async onForeground(): Promise<TodayState> {
    const session = this.session;
    if (session === null) {
      return this.state;
    }
    const generation = this.permissionGeneration;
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
    if (generation !== this.permissionGeneration || account.value.revision < this.state.revision) {
      return this.checkChanges();
    }
    this.observeAccount(session.accountKey, account.value);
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
      return this.failPage(result.error);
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
      return this.failPage(result.error);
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
    const result = await this.deps.api.readDayChanges({ day, sinceVersion });
    if (epoch !== this.epoch || day !== this.state.day || sinceVersion !== this.state.version) {
      return this.state;
    }
    if (!result.ok) {
      if (result.error.code === 'SESSION_EXPIRED') {
        return this.expireSession();
      }
      return this.state;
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
      return this.failPage(result.error);
    }
    return this.commit(
      loadedState(
        this.state,
        result.value,
        firstAddedId === null ? null : { entryId: firstAddedId, offset: 0 },
      ),
    );
  }

  private restorePermission(account: string, stored = this.deps.permissions.read(account)): void {
    if (!stored.ok) {
      this.state = {
        ...this.state,
        permissionStorageError: true,
        permissionMessage: '无法读取本机授权记录，请重新核对。',
      };
      return;
    }
    let pending = stored.value;
    if (pending && this.state.revision > pending.expectedRevision) {
      this.deps.permissions.clear(account, pending);
      pending = null;
    }
    this.state = {
      ...this.state,
      permissionStorageError: false,
      pendingPermission: pending,
      permissionMessage: pending ? '授权状态未确认。' : '',
    };
  }

  private observeAccount(account: string, value: AccountResponse): void {
    if (this.state.permissionStorageError) this.restorePermission(account);
    const pending = this.state.pendingPermission;
    this.state = applyAccount(this.state, value);
    if (pending && !this.state.pendingPermission) this.deps.permissions.clear(account, pending);
  }

  async setPermission(enabled: boolean): Promise<TodayState> {
    if (this.state.pendingPermission) return this.state;
    return this.sendPermission({ enabled, expectedRevision: this.state.revision });
  }

  async retryPermission(): Promise<TodayState> {
    return this.sendPermission(this.state.pendingPermission);
  }

  private async sendPermission(request: PermissionRequest | null): Promise<TodayState> {
    const session = this.session;
    if (!session || !request || this.state.switching) return this.state;
    const { accountKey } = session;
    const { permissions } = this.deps;
    const retry = this.state.pendingPermission !== null;
    const stored = permissions.read(accountKey);
    if (
      !stored.ok ||
      (retry
        ? !matchesPermission(stored.value, request)
        : stored.value !== null && stored.value.expectedRevision >= request.expectedRevision)
    ) {
      this.restorePermission(accountKey, stored);
      return this.state;
    }
    if (!retry && !permissions.save(accountKey, request)) {
      return this.commit(permissionFailure(this.state, '本机无法保存授权操作，未发送请求。'));
    }
    this.permissionGeneration++;
    this.commit(permissionBegin(this.state));
    const result = await this.deps.api.setPermission(request);
    if (session !== this.session) {
      return this.state;
    }
    if (!result.ok) {
      if (result.error.code === 'SESSION_EXPIRED') {
        return this.expireSession();
      }
      if (result.error.code === 'REVISION_CONFLICT' || result.error.retryable) {
        const account = await this.deps.api.readAccount();
        this.permissionGeneration++;
        if (session !== this.session) {
          return this.state;
        }
        if (!account.ok && account.error.code === 'SESSION_EXPIRED') return this.expireSession();
        if (account.ok && account.value.revision > this.state.revision) {
          this.observeAccount(session.accountKey, account.value);
        }
        // Only a newer revision rules out a delayed write using the original CAS.
        if (this.state.revision > request.expectedRevision) {
          permissions.clear(accountKey, request);
          return this.commit(permissionFailure(this.state, '授权状态已重新读取。'));
        }
        return this.commit(
          permissionFailure(
            { ...this.state, pendingPermission: request },
            account.ok ? '授权状态未确认。' : '授权状态未确认，重新读取失败。',
          ),
        );
      }
      if (retry && this.state.pendingPermission)
        return this.commit(permissionFailure(this.state, '重试被拒，原授权状态未确认。'));
      permissions.clear(accountKey, request);
      return this.commit(permissionFailure(this.state, failureMessage(result.error)));
    }
    permissions.clear(accountKey, request);
    if (result.value.revision < this.state.revision) {
      return this.commit(permissionFailure(this.state, ''));
    }
    return this.commit(
      permissionSucceeded(this.state, result.value.writeEnabled, result.value.revision),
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
