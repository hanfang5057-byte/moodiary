import type { ErrorCode } from '../../../shared/errors.js';
import type { AccountResponse } from '../../../shared/contracts/identity.js';
import type { Result } from '../../../shared/result.js';
import {
  createRequestId,
  errorResponse,
  handleAuthorizedGet,
  type RequestContext,
} from '../../http.js';
import { createP1Runtime } from '../../runtime.js';

export interface AccountRouteDeps {
  readonly readAccount: (
    authorization: string | null,
  ) => Promise<Result<AccountResponse, ErrorCode>>;
}

export function handleAccount(context: RequestContext, deps: AccountRouteDeps): Promise<Response> {
  return handleAuthorizedGet(context, (authorization) => deps.readAccount(authorization));
}

export async function onRequestGet(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handleAccount(context, runtime.value);
}
