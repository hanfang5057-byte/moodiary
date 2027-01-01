import type { AccountResponse, SessionResponse } from '../shared/contracts/identity.js';
import type { ErrorCode } from '../shared/errors.js';
import type { Result } from '../shared/result.js';

export interface ApiFailure {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly requestId: string | null;
}

export type ApiResult<T> = Result<T, ApiFailure> & { readonly requestId?: string };

interface ReaderState {
  cached?: SessionResponse;
  pending?: Promise<ApiResult<SessionResponse>>;
  generation: number;
  account?: {
    baseUrl: string;
    token: string | null;
    request: Promise<ApiResult<AccountResponse>>;
  };
}

// Native pages share this module. Independent skills have their own runtime.
export const readerState: ReaderState = { generation: 0 };

export function readerGeneration(): number {
  return readerState.generation;
}

export function clearReaderSession(): void {
  delete readerState.cached;
  delete readerState.account;
  delete readerState.pending;
  readerState.generation++;
}

export function rejectReaderToken(token: string | null): void {
  if (readerState.cached?.token === token) delete readerState.cached;
}

// Share only in-flight reads. A later visit must see new entries and date changes.
export function readAccountOnce(
  baseUrl: string,
  token: string | null,
  load: () => Promise<ApiResult<AccountResponse>>,
): Promise<ApiResult<AccountResponse>> {
  const current = readerState.account;
  if (current?.baseUrl === baseUrl && current.token === token) return current.request;
  const request = load().finally(() => {
    if (readerState.account?.request === request) delete readerState.account;
  });
  readerState.account = { baseUrl, token, request };
  return request;
}
