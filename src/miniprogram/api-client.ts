import './zod-config.js';
import type { z } from 'zod';
import type { AppendEntryRequest, AppendEntryResponse } from '../shared/contracts/journal.js';
import { appendEntryResponseSchema } from '../shared/contracts/journal.js';
import type {
  AccountResponse,
  SessionRequest,
  SessionResponse,
} from '../shared/contracts/identity.js';
import { accountResponseSchema, sessionResponseSchema } from '../shared/contracts/identity.js';
import type {
  DayChangesRequest,
  DayChangesResponse,
  DayReadRequest,
  DayReadResponse,
  MonthRequest,
  MonthResponse,
  SearchRequest,
  SearchResponse,
} from '../shared/contracts/reading.js';
import {
  dayChangesResponseSchema,
  dayReadResponseSchema,
  monthResponseSchema,
  searchResponseSchema,
} from '../shared/contracts/reading.js';
import { errorResponseSchema, isRetryableError, type ErrorCode } from '../shared/errors.js';
import { err, ok, type Result } from '../shared/result.js';
import { normalizeHttpsBase } from '../shared/url.js';

export interface ApiFailure {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly requestId: string | null;
}

export type ApiResult<T> = Result<T, ApiFailure> & { readonly requestId?: string };

export interface ApiRequestOptions {
  readonly baseUrl: string;
  readonly path: string;
  readonly method: 'GET' | 'POST';
  readonly body?: object;
  readonly token: string | null;
  readonly idempotencyKey?: string;
}

function unavailable(requestId: string | null): ApiFailure {
  return {
    code: 'UNAVAILABLE',
    retryable: isRetryableError('UNAVAILABLE'),
    requestId,
  };
}

function buildHeaders(
  token: string | null,
  idempotencyKey: string | undefined,
): Record<string, string> {
  const header: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (token !== null) {
    header.Authorization = `Bearer ${token}`;
  }
  if (idempotencyKey !== undefined) {
    header['Idempotency-Key'] = idempotencyKey;
  }
  return header;
}

export function requestApi<T>(
  schema: z.ZodType<T>,
  options: ApiRequestOptions,
): Promise<ApiResult<T>> {
  return new Promise((resolve) => {
    wx.request({
      url: `${options.baseUrl}${options.path}`,
      method: options.method,
      header: buildHeaders(options.token, options.idempotencyKey),
      ...(options.body !== undefined ? { data: JSON.stringify(options.body) } : {}),
      success(result) {
        const data: unknown = result.data;
        if (result.statusCode >= 200 && result.statusCode < 300) {
          const parsed = schema.safeParse(data);
          if (parsed.success) {
            const requestId: unknown = Object.entries(result.header ?? {}).find(
              ([key]) => key.toLowerCase() === 'x-request-id',
            )?.[1];
            resolve(
              typeof requestId === 'string' ? { ...ok(parsed.data), requestId } : ok(parsed.data),
            );
            return;
          }
          resolve(err(unavailable(null)));
          return;
        }
        const failure = errorResponseSchema.safeParse(data);
        if (!failure.success) {
          resolve(err(unavailable(null)));
          return;
        }
        resolve(
          err({
            code: failure.data.error.code,
            retryable: failure.data.error.retryable,
            requestId: failure.data.requestId,
          }),
        );
      },
      fail() {
        resolve(err(unavailable(null)));
      },
    });
  });
}

export interface ApiClient {
  setToken(token: string): void;
  createSession(input: SessionRequest): Promise<ApiResult<SessionResponse>>;
  readAccount(): Promise<ApiResult<AccountResponse>>;
  appendEntry(
    input: AppendEntryRequest,
    operationKey: string,
  ): Promise<ApiResult<AppendEntryResponse>>;
  readMonth(input: MonthRequest): Promise<ApiResult<MonthResponse>>;
  readDay(input: DayReadRequest): Promise<ApiResult<DayReadResponse>>;
  readDayChanges(input: DayChangesRequest): Promise<ApiResult<DayChangesResponse>>;
  searchEntries(input: SearchRequest): Promise<ApiResult<SearchResponse>>;
}

export function createApiClient(options: { readonly baseUrl: string }): ApiClient {
  const normalized = normalizeHttpsBase(options.baseUrl);
  if (normalized === null) {
    throw new Error('请输入 https:// 开头的服务地址');
  }
  const baseUrl = normalized;
  let token: string | null = null;
  function request<T>(
    schema: z.ZodType<T>,
    method: 'GET' | 'POST',
    path: string,
    body?: object,
    idempotencyKey?: string,
  ): Promise<ApiResult<T>> {
    return requestApi(schema, {
      baseUrl,
      path,
      method,
      token,
      ...(body !== undefined ? { body } : {}),
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    });
  }
  return {
    setToken(next) {
      token = next === '' ? null : next;
    },
    createSession: (input) => request(sessionResponseSchema, 'POST', '/api/v1/session', input),
    readAccount: () => request(accountResponseSchema, 'GET', '/api/v1/account'),
    appendEntry: (input, operationKey) =>
      request(appendEntryResponseSchema, 'POST', '/api/v1/entries/append', input, operationKey),
    readMonth: (input) => request(monthResponseSchema, 'POST', '/api/v1/days/month', input),
    readDay: (input) => request(dayReadResponseSchema, 'POST', '/api/v1/days/read', input),
    readDayChanges: (input) =>
      request(dayChangesResponseSchema, 'POST', '/api/v1/days/changes', input),
    searchEntries: (input) => request(searchResponseSchema, 'POST', '/api/v1/search', input),
  };
}
