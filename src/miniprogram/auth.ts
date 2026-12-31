import './zod-config.js';
import type { SessionRequest, SessionResponse } from '../shared/contracts/identity.js';
import { isRetryableError, type ErrorCode } from '../shared/errors.js';
import { err } from '../shared/result.js';
import type { ApiFailure, ApiResult } from './api-client.js';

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

export async function openSession(api: SessionApi): Promise<ApiResult<SessionResponse>> {
  let code: string;
  try {
    code = await readLoginCode();
  } catch {
    return err(authFailure('WECHAT_LOGIN_FAILED'));
  }
  return api.createSession({ code });
}
