import type { ErrorCode } from '../../../shared/errors.js';
import {
  permissionRequestSchema,
  type PermissionRequest,
  type PermissionResponse,
} from '../../../shared/contracts/identity.js';
import type { Result } from '../../../shared/result.js';
import {
  createRequestId,
  errorResponse,
  handlePostJson,
  readAuthorization,
  type RequestContext,
} from '../../http.js';
import { createP1Runtime } from '../../runtime.js';

export interface PermissionRouteDeps {
  readonly setPermission: (
    authorization: string | null,
    input: PermissionRequest,
  ) => Promise<Result<PermissionResponse, ErrorCode>>;
}

export function handlePermission(
  context: RequestContext,
  deps: PermissionRouteDeps,
): Promise<Response> {
  return handlePostJson(context, permissionRequestSchema, (input, current) =>
    deps.setPermission(readAuthorization(current.request), input),
  );
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handlePermission(context, runtime.value);
}
