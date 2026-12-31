import type { ErrorCode } from '../../../../shared/errors.js';
import {
  dayChangesRequestSchema,
  type DayChangesRequest,
  type DayChangesResponse,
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

export interface DayChangesRouteDeps {
  readonly readDayChanges: (
    authorization: string | null,
    input: DayChangesRequest,
  ) => Promise<Result<DayChangesResponse, ErrorCode>>;
}

export function handleDayChanges(
  context: RequestContext,
  deps: DayChangesRouteDeps,
): Promise<Response> {
  return handlePostJson(context, dayChangesRequestSchema, (input, current) =>
    deps.readDayChanges(readAuthorization(current.request), input),
  );
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handleDayChanges(context, runtime.value);
}
