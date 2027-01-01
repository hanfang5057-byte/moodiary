import { mediaFileQuerySchema, type MediaVariant } from '../../../../shared/contracts/media.js';
import type { ErrorCode } from '../../../../shared/errors.js';
import type { Result } from '../../../../shared/result.js';
import {
  createRequestId,
  errorResponse,
  readAuthorization,
  type RequestContext,
} from '../../../http.js';
import { createP1Runtime } from '../../../runtime.js';

export interface MediaFile {
  readonly body: Uint8Array;
  readonly mime: string;
}

export interface FileRouteDeps {
  readonly readMedia: (
    authorization: string | null,
    input: { readonly id: string; readonly variant: MediaVariant },
  ) => Promise<Result<MediaFile, ErrorCode>>;
}

export async function handleMediaFile(
  context: RequestContext,
  deps: FileRouteDeps,
): Promise<Response> {
  const requestId = createRequestId();
  const params = new URL(context.request.url).searchParams;
  for (const key of params.keys()) {
    if (key !== 'id' && key !== 'variant') return errorResponse('INVALID_INPUT', requestId);
  }
  const ids = params.getAll('id');
  const variants = params.getAll('variant');
  if (ids.length !== 1 || variants.length !== 1) {
    return errorResponse('INVALID_INPUT', requestId);
  }
  const parsed = mediaFileQuerySchema.safeParse({ id: ids.at(0), variant: variants.at(0) });
  if (!parsed.success) return errorResponse('INVALID_INPUT', requestId);
  const result = await deps.readMedia(readAuthorization(context.request), parsed.data);
  if (!result.ok) return errorResponse(result.error, requestId);
  return new Response(result.value.body, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Length': String(result.value.body.byteLength),
      'Content-Type': result.value.mime,
      'X-Request-Id': requestId,
    },
  });
}

export async function onRequestGet(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handleMediaFile(context, runtime.value);
}
