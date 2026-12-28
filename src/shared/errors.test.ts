import { expect, it } from 'vite-plus/test';
import {
  createErrorResponse,
  errorCodeSchema,
  errorResponseSchema,
  httpStatusForError,
  isRetryableError,
} from './errors.js';

interface ParseLike {
  readonly success: boolean;
  readonly error?: { readonly issues: readonly unknown[] };
}

function issuesOf(result: ParseLike): readonly unknown[] {
  return result.success ? [] : (result.error?.issues ?? []);
}

it('maps every error code to its documented status and retry policy', () => {
  const expected: Record<string, readonly [number, boolean]> = {
    INVALID_INPUT: [400, false],
    SESSION_EXPIRED: [401, false],
    FORBIDDEN: [403, false],
    WRITE_DISABLED: [403, false],
    SOURCE_UNVERIFIED: [403, false],
    NOT_FOUND: [404, false],
    REVISION_CONFLICT: [409, false],
    KEY_CONFLICT: [409, false],
    CURSOR_STALE: [409, false],
    EXPIRED: [410, false],
    TOO_LARGE: [413, false],
    UNSUPPORTED_TYPE: [415, false],
    RATE_LIMITED: [429, true],
    UNAVAILABLE: [503, true],
    WECHAT_LOGIN_FAILED: [502, false],
  };
  for (const code of errorCodeSchema.options) {
    expect(httpStatusForError(code)).toBe(expected[code]?.[0]);
    expect(isRetryableError(code)).toBe(expected[code]?.[1]);
  }
  expect(Object.keys(expected)).toStrictEqual([...errorCodeSchema.options]);
});

it('builds and validates the shared error envelope', () => {
  const response = createErrorResponse('UNAVAILABLE', 'req_1');
  expect(response).toStrictEqual({
    error: { code: 'UNAVAILABLE', retryable: true },
    requestId: 'req_1',
  });
  expect(errorResponseSchema.parse(response)).toStrictEqual(response);
  const mismatch = errorResponseSchema.safeParse({
    error: { code: 'UNAVAILABLE', retryable: false },
    requestId: 'req_1',
  });
  expect(mismatch.success).toBe(false);
  expect(issuesOf(mismatch)).toContainEqual({
    code: 'custom',
    path: ['error', 'retryable'],
    message: 'retryable must match the error code',
  });
  expect(
    errorResponseSchema.safeParse({
      error: { code: 'WRITE_DISABLED', retryable: false },
      requestId: '',
    }).success,
  ).toBe(false);
  expect(
    errorResponseSchema.safeParse({
      error: { code: 'UNKNOWN', retryable: false },
      requestId: 'req_1',
    }).success,
  ).toBe(false);
  expect(
    errorResponseSchema.safeParse({
      error: { code: 'WRITE_DISABLED', retryable: false },
      requestId: 'req_1',
      extra: true,
    }).success,
  ).toBe(false);
});
