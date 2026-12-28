import type { ErrorCode } from '../../../../shared/errors.js';
import {
  dayReadRequestSchema,
  type DayReadRequest,
  type DayReadResponse,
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

export interface DayReadRouteDeps {
  readonly readDay: (
    authorization: string | null,
    input: DayReadRequest,
  ) => Promise<Result<DayReadResponse, ErrorCode>>;
}

export function handleDayRead(context: RequestContext, deps: DayReadRouteDeps): Promise<Response> {
  return handlePostJson(context, dayReadRequestSchema, (input, current) =>
    deps.readDay(readAuthorization(current.request), input),
  );
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handleDayRead(context, runtime.value);
}
