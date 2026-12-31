import type { ErrorCode } from '../../../shared/errors.js';
import {
  searchRequestSchema,
  type SearchRequest,
  type SearchResponse,
} from '../../../shared/contracts/reading.js';
import type { Result } from '../../../shared/result.js';
import {
  createRequestId,
  errorResponse,
  handlePostJson,
  readAuthorization,
  type RequestContext,
} from '../../http.js';
import { createP1Runtime } from '../../runtime.js';

export interface SearchRouteDeps {
  readonly searchEntries: (
    authorization: string | null,
    input: SearchRequest,
  ) => Promise<Result<SearchResponse, ErrorCode>>;
}

export function handleSearch(context: RequestContext, deps: SearchRouteDeps): Promise<Response> {
  return handlePostJson(context, searchRequestSchema, (input, current) =>
    deps.searchEntries(readAuthorization(current.request), input),
  );
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const runtime = createP1Runtime(context.env);
  if (!runtime.ok) {
    return errorResponse(runtime.error, createRequestId());
  }
  return handleSearch(context, runtime.value);
}
