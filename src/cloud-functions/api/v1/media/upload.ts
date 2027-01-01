import type { ErrorCode } from '../../../../shared/errors.js';
import type { Media } from '../../../../shared/contracts/media.js';
import type { Result } from '../../../../shared/result.js';
import {
  createRequestId,
  errorResponse,
  jsonResponse,
  readAuthorization,
  readIdempotencyKey,
  readMediaUploadForm,
  type RequestContext,
} from '../../../http.js';
import { createP1Runtime } from '../../../runtime.js';

export interface UploadRouteDeps {
  readonly uploadMedia: (
    authorization: string | null,
    uploadKey: string,
    operationKey: string,
    input: { readonly name: string; readonly bytes: Uint8Array },
  ) => Promise<Result<Media, ErrorCode>>;
}

export async function handleUpload(
  context: RequestContext,
  deps: UploadRouteDeps,
): Promise<Response> {
  const requestId = createRequestId();
  const form = await readMediaUploadForm(context.request);
  if (!form.ok) return errorResponse(form.error, requestId);
  const uploadKey = readIdempotencyKey(context.request);
  if (uploadKey === null) return errorResponse('INVALID_INPUT', requestId);
  const bytes = new Uint8Array(await form.value.file.arrayBuffer());
  const result = await deps.uploadMedia(
    readAuthorization(context.request),
    uploadKey,
    form.value.operationId,
    { name: form.value.name, bytes },
  );
  if (!result.ok) return errorResponse(result.error, requestId);
  return jsonResponse(result.value, 201, requestId);
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handleUpload(context, runtime.value);
}
