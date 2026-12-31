import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { createErrorResponse, httpStatusForError, type ErrorCode } from '../shared/errors.js';
import {
  MAX_IDEMPOTENCY_KEY_CODE_POINTS,
  MAX_MEDIA_FILE_BYTES,
  MAX_MEDIA_MULTIPART_OVERHEAD_BYTES,
} from '../shared/limits.js';
import { err, ok, type Result } from '../shared/result.js';
import { codePointLength } from '../shared/text.js';

export interface RequestContext {
  readonly request: Request;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export function createRequestId(): string {
  return `req_${randomUUID()}`;
}

export function jsonResponse(body: unknown, status: number, requestId: string): Response {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Request-Id': requestId,
    },
  });
}

export function errorResponse(code: ErrorCode, requestId: string): Response {
  return jsonResponse(createErrorResponse(code, requestId), httpStatusForError(code), requestId);
}

export function readAuthorization(request: Request): string | null {
  return request.headers.get('authorization');
}

export function readIdempotencyKey(request: Request): string | null {
  const value = request.headers.get('idempotency-key');
  if (value === null) {
    return null;
  }
  const length = codePointLength(value);
  if (length < 1 || length > MAX_IDEMPOTENCY_KEY_CODE_POINTS) {
    return null;
  }
  return value;
}

export async function readJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<Result<T, 'INVALID_INPUT'>> {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return err('INVALID_INPUT');
  }
  const parsed = schema.safeParse(input);
  return parsed.success ? ok(parsed.data) : err('INVALID_INPUT');
}

export interface MediaUploadForm {
  readonly file: File;
  readonly operationId: string;
  readonly name: string;
}

export async function readMediaUploadForm(
  request: Request,
): Promise<Result<MediaUploadForm, ErrorCode>> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    return err('INVALID_INPUT');
  }
  const lengthHeader = request.headers.get('content-length');
  if (lengthHeader !== null) {
    if (!/^\d+$/.test(lengthHeader)) return err('INVALID_INPUT');
    if (Number(lengthHeader) > MAX_MEDIA_FILE_BYTES + MAX_MEDIA_MULTIPART_OVERHEAD_BYTES) {
      return err('TOO_LARGE');
    }
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return err('INVALID_INPUT');
  }
  for (const key of form.keys()) {
    if (key !== 'file' && key !== 'operationId' && key !== 'name') {
      return err('INVALID_INPUT');
    }
  }
  const files = form.getAll('file');
  const operationIds = form.getAll('operationId');
  const names = form.getAll('name');
  const [file] = files;
  const [operationId] = operationIds;
  const [nameValue] = names;
  if (file === undefined || typeof file === 'string') return err('INVALID_INPUT');
  if (typeof operationId !== 'string') return err('INVALID_INPUT');
  if (names.length > 1) return err('INVALID_INPUT');
  if (nameValue !== undefined && typeof nameValue !== 'string') return err('INVALID_INPUT');
  if (operationId.length === 0 || codePointLength(operationId) > MAX_IDEMPOTENCY_KEY_CODE_POINTS) {
    return err('INVALID_INPUT');
  }
  if (files.length !== 1 || operationIds.length !== 1) return err('INVALID_INPUT');
  if (file.size > MAX_MEDIA_FILE_BYTES) return err('TOO_LARGE');
  return ok({ file, operationId, name: nameValue ?? file.name });
}

export async function handlePostJson<TInput, TOutput>(
  context: RequestContext,
  schema: z.ZodType<TInput>,
  action: (input: TInput, context: RequestContext) => Promise<Result<TOutput, ErrorCode>>,
  status = 200,
): Promise<Response> {
  const requestId = createRequestId();
  const input = await readJsonBody(context.request, schema);
  if (!input.ok) {
    return errorResponse(input.error, requestId);
  }
  const result = await action(input.value, context);
  if (!result.ok) {
    return errorResponse(result.error, requestId);
  }
  return jsonResponse(result.value, status, requestId);
}

export async function handleAuthorizedGet<TOutput>(
  context: RequestContext,
  action: (authorization: string | null) => Promise<Result<TOutput, ErrorCode>>,
): Promise<Response> {
  const requestId = createRequestId();
  const result = await action(readAuthorization(context.request));
  if (!result.ok) {
    return errorResponse(result.error, requestId);
  }
  return jsonResponse(result.value, 200, requestId);
}
