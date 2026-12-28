import type { ErrorCode } from '../../../shared/errors.js';
import type { SessionRequest, SessionResponse } from '../../../shared/contracts/identity.js';
import type { Result } from '../../../shared/result.js';
import { sessionRequestSchema } from '../../../shared/contracts/identity.js';
import { createRequestId, errorResponse, handlePostJson, type RequestContext } from '../../http.js';
import { createP1Runtime } from '../../runtime.js';

export interface SessionRouteDeps {
  readonly createSession: (input: SessionRequest) => Promise<Result<SessionResponse, ErrorCode>>;
}

export function handleSession(context: RequestContext, deps: SessionRouteDeps): Promise<Response> {
  return handlePostJson(context, sessionRequestSchema, (input) => deps.createSession(input));
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handleSession(context, runtime.value);
}
