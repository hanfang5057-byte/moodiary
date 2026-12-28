import { z } from 'zod';

export const errorCodeSchema = z.enum([
  'INVALID_INPUT',
  'SESSION_EXPIRED',
  'FORBIDDEN',
  'WRITE_DISABLED',
  'SOURCE_UNVERIFIED',
  'NOT_FOUND',
  'REVISION_CONFLICT',
  'KEY_CONFLICT',
  'CURSOR_STALE',
  'EXPIRED',
  'TOO_LARGE',
  'UNSUPPORTED_TYPE',
  'RATE_LIMITED',
  'UNAVAILABLE',
  'WECHAT_LOGIN_FAILED',
]);

export type ErrorCode = z.infer<typeof errorCodeSchema>;

const STATUS_BY_ERROR = {
  INVALID_INPUT: 400,
  SESSION_EXPIRED: 401,
  FORBIDDEN: 403,
  WRITE_DISABLED: 403,
  SOURCE_UNVERIFIED: 403,
  NOT_FOUND: 404,
  REVISION_CONFLICT: 409,
  KEY_CONFLICT: 409,
  CURSOR_STALE: 409,
  EXPIRED: 410,
  TOO_LARGE: 413,
  UNSUPPORTED_TYPE: 415,
  RATE_LIMITED: 429,
  UNAVAILABLE: 503,
  WECHAT_LOGIN_FAILED: 502,
} as const satisfies Record<ErrorCode, number>;

const RETRYABLE_ERRORS: ReadonlySet<ErrorCode> = new Set(['RATE_LIMITED', 'UNAVAILABLE']);

export function httpStatusForError(code: ErrorCode): number {
  return STATUS_BY_ERROR[code];
}

export function isRetryableError(code: ErrorCode): boolean {
  return RETRYABLE_ERRORS.has(code);
}

export const errorResponseSchema = z
  .strictObject({
    error: z.strictObject({
      code: errorCodeSchema,
      retryable: z.boolean(),
    }),
    requestId: z.string().min(1).max(128),
  })
  .superRefine((value, context) => {
    if (value.error.retryable !== isRetryableError(value.error.code)) {
      context.addIssue({
        code: 'custom',
        path: ['error', 'retryable'],
        message: 'retryable must match the error code',
      });
    }
  });

export type ErrorResponse = z.infer<typeof errorResponseSchema>;

export function createErrorResponse(code: ErrorCode, requestId: string): ErrorResponse {
  return {
    error: { code, retryable: isRetryableError(code) },
    requestId,
  };
}
