import type { ErrorCode } from '../../../../shared/errors.js';
import {
  appendEntryRequestSchema,
  type AppendEntryRequest,
  type AppendEntryResponse,
} from '../../../../shared/contracts/journal.js';
import { err, type Result } from '../../../../shared/result.js';
import {
  createRequestId,
  errorResponse,
  handlePostJson,
  readAuthorization,
  readIdempotencyKey,
  type RequestContext,
} from '../../../http.js';
import { createP1Runtime } from '../../../runtime.js';

export interface AppendRouteDeps {
  readonly appendEntry: (
    authorization: string | null,
    operationKey: string,
    input: AppendEntryRequest,
  ) => Promise<Result<AppendEntryResponse, ErrorCode>>;
}

export function handleAppend(context: RequestContext, deps: AppendRouteDeps): Promise<Response> {
  return handlePostJson(
    context,
    appendEntryRequestSchema,
    (input, current) => {
      const operationKey = readIdempotencyKey(current.request);
      if (operationKey === null) {
        return Promise.resolve(err('INVALID_INPUT'));
      }
      return deps.appendEntry(readAuthorization(current.request), operationKey, input);
    },
    201,
  );
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handleAppend(context, runtime.value);
}
