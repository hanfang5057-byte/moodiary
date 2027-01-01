import {
  readAccountOnce,
  rejectReaderToken,
  type ApiFailure,
  type ApiResult,
} from './api-state.js';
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
import type { Media, MediaVariant } from '../shared/contracts/media.js';
import { mediaSchema } from '../shared/contracts/media.js';
import {
  dayChangesResponseSchema,
  dayReadResponseSchema,
  monthResponseSchema,
  searchResponseSchema,
} from '../shared/contracts/reading.js';
import { errorResponseSchema, isRetryableError, type ErrorCode } from '../shared/errors.js';
import { err, ok } from '../shared/result.js';
import { normalizeHttpsBase } from '../shared/url.js';

export type { ApiFailure, ApiResult } from './api-state.js';

export interface ApiRequestOptions {
  readonly baseUrl: string;
  readonly path: string;
  readonly method: 'GET' | 'POST';
  readonly body?: object;
  readonly token: string | null;
  readonly idempotencyKey?: string;
}

export interface MediaUploadInput {
  readonly filePath: string;
  readonly operationId: string;
  readonly uploadKey: string;
  readonly name: string;
}

export interface DownloadedMedia {
  readonly tempFilePath: string;
  readonly contentType: string;
  readonly contentLength: number;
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

function copyHeaders(header: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(header).map(([key, value]) => [key.toLowerCase(), String(value)]),
  );
}

function headerValue(
  headers: Readonly<Record<string, string>> | null,
  name: string,
): string | null {
  if (headers === null) return null;
  return headers[name] ?? null;
}

const DOWNLOAD_FAILURE_CODES: Readonly<Record<number, ErrorCode>> = {
  401: 'SESSION_EXPIRED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  410: 'EXPIRED',
  413: 'TOO_LARGE',
  415: 'UNSUPPORTED_TYPE',
  429: 'RATE_LIMITED',
};

function failureFromDownloadStatus(
  statusCode: number,
  headers: Readonly<Record<string, string>> | null,
): ApiFailure {
  const code = DOWNLOAD_FAILURE_CODES[statusCode] ?? 'UNAVAILABLE';
  return {
    code,
    retryable: isRetryableError(code),
    requestId: headerValue(headers, 'x-request-id'),
  };
}

function discardDownloadedTemp(tempFilePath: string): void {
  if (tempFilePath === '') return;
  try {
    wx.getFileSystemManager().unlinkSync(tempFilePath);
  } catch {
    // The temporary file may already have been reclaimed by WeChat.
  }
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
        if (failure.data.error.code === 'SESSION_EXPIRED') rejectReaderToken(options.token);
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
  uploadMedia(input: MediaUploadInput): Promise<ApiResult<Media>>;
  downloadMedia(id: string, variant: MediaVariant): Promise<ApiResult<DownloadedMedia>>;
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
    readAccount: () =>
      readAccountOnce(baseUrl, token, () =>
        request(accountResponseSchema, 'GET', '/api/v1/account'),
      ),
    appendEntry: (input, operationKey) =>
      request(appendEntryResponseSchema, 'POST', '/api/v1/entries/append', input, operationKey),
    readMonth: (input) => request(monthResponseSchema, 'POST', '/api/v1/days/month', input),
    readDay: (input) => request(dayReadResponseSchema, 'POST', '/api/v1/days/read', input),
    readDayChanges: (input) =>
      request(dayChangesResponseSchema, 'POST', '/api/v1/days/changes', input),
    searchEntries: (input) => request(searchResponseSchema, 'POST', '/api/v1/search', input),
    uploadMedia(input) {
      const requestToken = token;
      return new Promise((resolve) => {
        const header: Record<string, string> = { 'Idempotency-Key': input.uploadKey };
        if (requestToken !== null) header.Authorization = `Bearer ${requestToken}`;
        try {
          wx.uploadFile({
            url: `${baseUrl}/api/v1/media/upload`,
            filePath: input.filePath,
            name: 'file',
            formData: { operationId: input.operationId, name: input.name },
            header,
            success(result) {
              let data: unknown = null;
              try {
                data = JSON.parse(result.data);
              } catch {
                data = null;
              }
              if (result.statusCode >= 200 && result.statusCode < 300) {
                const parsed = mediaSchema.safeParse(data);
                resolve(parsed.success ? ok(parsed.data) : err(unavailable(null)));
                return;
              }
              const failure = errorResponseSchema.safeParse(data);
              if (!failure.success) {
                resolve(err(unavailable(null)));
                return;
              }
              if (failure.data.error.code === 'SESSION_EXPIRED') {
                rejectReaderToken(requestToken);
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
        } catch {
          resolve(err(unavailable(null)));
        }
      });
    },
    downloadMedia(id, variant) {
      const requestToken = token;
      return new Promise((resolve) => {
        const header: Record<string, string> = {};
        if (requestToken !== null) header.Authorization = `Bearer ${requestToken}`;
        let headers: Readonly<Record<string, string>> | null = null;
        const task = wx.downloadFile({
          url: `${baseUrl}/api/v1/media/file?id=${encodeURIComponent(id)}&variant=${variant}`,
          header,
          success(result) {
            if (result.statusCode !== 200) {
              discardDownloadedTemp(result.tempFilePath);
              const failure = failureFromDownloadStatus(result.statusCode, headers);
              if (failure.code === 'SESSION_EXPIRED') rejectReaderToken(requestToken);
              resolve(err(failure));
              return;
            }
            const contentType = headerValue(headers, 'content-type');
            const lengthText = headerValue(headers, 'content-length');
            const contentLength = lengthText === null ? NaN : Number(lengthText);
            if (
              contentType === null ||
              !Number.isInteger(contentLength) ||
              contentLength <= 0 ||
              result.tempFilePath === ''
            ) {
              discardDownloadedTemp(result.tempFilePath);
              resolve(err(unavailable(null)));
              return;
            }
            resolve(ok({ tempFilePath: result.tempFilePath, contentType, contentLength }));
          },
          fail() {
            resolve(err(unavailable(null)));
          },
        });
        task.onHeadersReceived((result) => {
          headers = copyHeaders(result.header);
        });
      });
    },
  };
}
