import type { ErrorCode } from '../../../../shared/errors.js';
import {
  monthRequestSchema,
  type MonthRequest,
  type MonthResponse,
} from '../../../../shared/contracts/reading.js';
import type { Result } from '../../../../shared/result.js';
import {
  createRequestId,
  errorResponse,
  handlePostJson,
  readAuthorization,
  type RequestContext,
} from '../../../http.js';
import { createP1Runtime } from '../../../runtime.js';

export interface MonthRouteDeps {
  readonly readMonth: (
    authorization: string | null,
    input: MonthRequest,
  ) => Promise<Result<MonthResponse, ErrorCode>>;
}

export function handleMonth(context: RequestContext, deps: MonthRouteDeps): Promise<Response> {
  return handlePostJson(context, monthRequestSchema, (input, current) =>
    deps.readMonth(readAuthorization(current.request), input),
  );
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handleMonth(context, runtime.value);
}
