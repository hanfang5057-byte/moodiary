import './zod-config.js';
import type { SessionRequest, SessionResponse } from '../shared/contracts/identity.js';
import { isRetryableError, type ErrorCode } from '../shared/errors.js';
import { err } from '../shared/result.js';
import { readerState, type ApiFailure, type ApiResult } from './api-state.js';

export interface SessionApi {
  createSession(input: SessionRequest): Promise<ApiResult<SessionResponse>>;
}

export function authFailure(code: ErrorCode): ApiFailure {
  return { code, retryable: isRetryableError(code), requestId: null };
}

export function readLoginCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.login({
      success(result) {
        if (result.code) {
          resolve(result.code);
          return;
        }
        reject(new Error('微信登录未返回 code'));
      },
      fail(error) {
        reject(new Error(error.errMsg));
      },
    });
  });
}

async function exchange(api: SessionApi): Promise<ApiResult<SessionResponse>> {
  let code: string;
  try {
    code = await readLoginCode();
  } catch {
    return err(authFailure('WECHAT_LOGIN_FAILED'));
  }
  return api.createSession({ code });
}

export function openSession(api: SessionApi, reader = false): Promise<ApiResult<SessionResponse>> {
  if (!reader) return exchange(api);
  const { cached, generation } = readerState;
  if (cached && Date.parse(cached.expiresAt) > Date.now() + 30_000) {
    return Promise.resolve({ ok: true, value: cached });
  }
  if (readerState.pending) return readerState.pending;
  readerState.pending = exchange(api)
    .then((result) => {
      if (generation !== readerState.generation) return err(authFailure('SESSION_EXPIRED'));
      if (result.ok) readerState.cached = result.value;
      return result;
    })
    .finally(() => {
      if (generation === readerState.generation) delete readerState.pending;
    });
  return readerState.pending;
}
