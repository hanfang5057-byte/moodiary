import type { AppendEntryRequest } from '../../../shared/contracts/journal.js';
import { appendEntryRequestSchema } from '../../../shared/contracts/journal.js';
import { errorResponseSchema, isRetryableError, type ErrorCode } from '../../../shared/errors.js';
import { err, ok, type Result } from '../../../shared/result.js';

export interface AppendFailure {
  readonly code: ErrorCode;
  readonly retryable: boolean;
}

export function parseAppendRequest(input: unknown): Result<AppendEntryRequest, 'INVALID_INPUT'> {
  const parsed = appendEntryRequestSchema.safeParse(input);
  return parsed.success ? ok(parsed.data) : err('INVALID_INPUT');
}

export function appendFailureFromResponse(body: unknown): AppendFailure {
  const parsed = errorResponseSchema.safeParse(body);
  if (!parsed.success) {
    return { code: 'UNAVAILABLE', retryable: isRetryableError('UNAVAILABLE') };
  }
  return {
    code: parsed.data.error.code,
    retryable: parsed.data.error.retryable,
  };
}
