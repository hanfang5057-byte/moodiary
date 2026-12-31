import { expect, it } from 'vite-plus/test';
import { z } from 'zod';
import {
  createRequestId,
  errorResponse,
  handleAuthorizedGet,
  handlePostJson,
  jsonResponse,
  readAuthorization,
  readIdempotencyKey,
  readJsonBody,
  readMediaUploadForm,
  type RequestContext,
} from './http.js';
import { err, ok } from '../shared/result.js';
import { errorResponseSchema } from '../shared/errors.js';
import { MAX_MEDIA_FILE_BYTES } from '../shared/limits.js';

function context(
  options: {
    readonly body?: unknown;
    readonly rawBody?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly method?: string;
  } = {},
): RequestContext {
  const body = options.body !== undefined ? JSON.stringify(options.body) : options.rawBody;
  const request = new Request('https://api.example.test/api/v1/test', {
    method: options.method ?? 'POST',
    headers: {
      'content-type': 'application/json',
      ...options.headers,
    },
    ...(body !== undefined ? { body } : {}),
  });
  return { request, env: {} };
}

it('creates unique request identifiers and consistent JSON responses', async () => {
  const first = createRequestId();
  const second = createRequestId();
  expect(first).toMatch(/^req_[0-9a-f-]{36}$/);
  expect(second).not.toBe(first);

  const response = jsonResponse({ value: 1 }, 201, 'req_1');
  expect(response.status).toBe(201);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('X-Request-Id')).toBe('req_1');
  expect(await response.json()).toStrictEqual({ value: 1 });
});

it('maps shared error codes to their HTTP status and envelope', async () => {
  const response = errorResponse('UNAVAILABLE', 'req_1');
  expect(response.status).toBe(503);
  expect(response.headers.get('X-Request-Id')).toBe('req_1');
  expect(await response.json()).toStrictEqual({
    error: { code: 'UNAVAILABLE', retryable: true },
    requestId: 'req_1',
  });
  expect(errorResponse('FORBIDDEN', 'req_2').status).toBe(403);
});

it('reads authorization and validates the optional idempotency key', () => {
  expect(readAuthorization(context().request)).toBeNull();
  expect(readAuthorization(context({ headers: { authorization: 'Bearer abc' } }).request)).toBe(
    'Bearer abc',
  );
  expect(readIdempotencyKey(context().request)).toBeNull();
  expect(readIdempotencyKey(context({ headers: { 'idempotency-key': '' } }).request)).toBeNull();
  expect(
    readIdempotencyKey(context({ headers: { 'idempotency-key': 'x'.repeat(129) } }).request),
  ).toBeNull();
  expect(
    readIdempotencyKey(context({ headers: { 'idempotency-key': 'x'.repeat(128) } }).request),
  ).toBe('x'.repeat(128));
  expect(readIdempotencyKey(context({ headers: { 'idempotency-key': 'op-1' } }).request)).toBe(
    'op-1',
  );
});

it('parses strict JSON request bodies', async () => {
  const schema = z.strictObject({ value: z.string() });
  expect(await readJsonBody(context({ rawBody: 'not-json' }).request, schema)).toStrictEqual(
    err('INVALID_INPUT'),
  );
  expect(await readJsonBody(context({ body: { value: 1 } }).request, schema)).toStrictEqual(
    err('INVALID_INPUT'),
  );
  expect(
    await readJsonBody(context({ body: { value: 'ok', extra: 1 } }).request, schema),
  ).toStrictEqual(err('INVALID_INPUT'));
  expect(await readJsonBody(context({ body: { value: 'ok' } }).request, schema)).toStrictEqual(
    ok({ value: 'ok' }),
  );
});

it('handles POST JSON success, validation and mapped domain failures', async () => {
  const schema = z.strictObject({ value: z.string() });
  const invalid = await handlePostJson(context({ body: { value: 1 } }), schema, () =>
    Promise.resolve(ok({ ignored: true })),
  );
  expect(invalid.status).toBe(400);
  const invalidBody = errorResponseSchema.parse(await invalid.json());
  expect(invalidBody).toMatchObject({
    error: { code: 'INVALID_INPUT', retryable: false },
  });
  expect(invalid.headers.get('X-Request-Id')).toBe(invalidBody.requestId);

  const failure = await handlePostJson(context({ body: { value: 'ok' } }), schema, () =>
    Promise.resolve(err('KEY_CONFLICT')),
  );
  expect(failure.status).toBe(409);
  expect(await failure.json()).toMatchObject({
    error: { code: 'KEY_CONFLICT', retryable: false },
  });

  const success = await handlePostJson(
    context({ body: { value: 'ok' } }),
    schema,
    (input) => Promise.resolve(ok({ echoed: input.value })),
    201,
  );
  expect(success.status).toBe(201);
  expect(await success.json()).toStrictEqual({ echoed: 'ok' });

  const defaultStatus = await handlePostJson(context({ body: { value: 'ok' } }), schema, () =>
    Promise.resolve(ok({ done: true })),
  );
  expect(defaultStatus.status).toBe(200);
});

it('handles authorized GET responses and auth failures', async () => {
  const success = await handleAuthorizedGet(
    context({ method: 'GET', headers: { authorization: 'Bearer abc' } }),
    (authorization) => Promise.resolve(ok({ authorization })),
  );
  expect(success.status).toBe(200);
  expect(await success.json()).toStrictEqual({ authorization: 'Bearer abc' });

  const failure = await handleAuthorizedGet(context({ method: 'GET' }), () =>
    Promise.resolve(err('SESSION_EXPIRED')),
  );
  expect(failure.status).toBe(401);
  expect(await failure.json()).toMatchObject({
    error: { code: 'SESSION_EXPIRED', retryable: false },
  });
});

function multipartRequest(
  build: (form: FormData) => void,
  options: { readonly headers?: Readonly<Record<string, string>>; readonly raw?: string } = {},
): Request {
  if (options.raw !== undefined) {
    return new Request('https://api.example.test/api/v1/media/upload', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data', ...options.headers },
      body: options.raw,
    });
  }
  const form = new FormData();
  build(form);
  const init: RequestInit = {
    method: 'POST',
    body: form,
    ...(options.headers === undefined ? {} : { headers: options.headers }),
  };
  return new Request('https://api.example.test/api/v1/media/upload', init);
}

it('parses a single multipart file and required operation id', async () => {
  const bytes = Uint8Array.from([1, 2, 3]);
  const request = multipartRequest((form) => {
    form.append('operationId', 'op_1');
    form.append('name', '显示名.png');
    form.append('file', new File([bytes], 'photo.png', { type: 'image/png' }));
  });
  const parsed = await readMediaUploadForm(request);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(parsed.value.operationId).toBe('op_1');
  expect(parsed.value.name).toBe('显示名.png');
  expect(parsed.value.file.name).toBe('photo.png');
  expect(new Uint8Array(await parsed.value.file.arrayBuffer())).toStrictEqual(bytes);

  const fallback = await readMediaUploadForm(
    multipartRequest((form) => {
      form.append('operationId', 'op_2');
      form.append('file', new File([bytes], 'fallback.png'));
    }),
  );
  expect(fallback).toMatchObject({ ok: true, value: { name: 'fallback.png' } });
  const withLength = await readMediaUploadForm(
    multipartRequest(
      (form) => {
        form.append('operationId', 'op_3');
        form.append('file', new File([bytes], 'length.png'));
      },
      { headers: { 'content-length': '10' } },
    ),
  );
  expect(withLength).toMatchObject({ ok: true });
});

it('rejects malformed, oversized and ambiguous multipart uploads', async () => {
  expect(
    await readMediaUploadForm(
      new Request('https://api.example.test/api/v1/media/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    ),
  ).toStrictEqual(err('INVALID_INPUT'));
  expect(
    await readMediaUploadForm(
      new Request('https://api.example.test/api/v1/media/upload', { method: 'POST' }),
    ),
  ).toStrictEqual(err('INVALID_INPUT'));
  expect(
    await readMediaUploadForm(multipartRequest(() => {}, { headers: { 'content-length': 'abc' } })),
  ).toStrictEqual(err('INVALID_INPUT'));
  expect(
    await readMediaUploadForm(
      multipartRequest(() => {}, {
        headers: { 'content-length': String(MAX_MEDIA_FILE_BYTES + 64 * 1024 + 1) },
      }),
    ),
  ).toStrictEqual(err('TOO_LARGE'));
  expect(await readMediaUploadForm(multipartRequest(() => {}, { raw: 'broken' }))).toStrictEqual(
    err('INVALID_INPUT'),
  );

  const validFile = new File([Uint8Array.from([1])], 'photo.png');
  const cases: Array<(form: FormData) => void> = [
    (form) => {
      form.append('operationId', 'op');
      form.append('file', validFile);
      form.append('extra', 'x');
    },
    (form) => {
      form.append('operationId', 'op');
    },
    (form) => {
      form.append('operationId', 'op');
      form.append('file', 'not-a-file');
    },
    (form) => {
      form.append('file', validFile);
    },
    (form) => {
      form.append('operationId', 'op');
      form.append('operationId', 'op2');
      form.append('file', validFile);
    },
    (form) => {
      form.append('operationId', '   ');
      form.append('name', 'a');
      form.append('name', 'b');
      form.append('file', validFile);
    },
    (form) => {
      form.append('operationId', 'x'.repeat(129));
      form.append('file', validFile);
    },
    (form) => {
      form.append('operationId', 'op');
      form.append('name', 'a');
      form.append('name', 'b');
      form.append('file', validFile);
    },
    (form) => {
      form.append('operationId', 'op');
      form.append('file', validFile);
      form.append('file', validFile);
    },
    (form) => {
      form.append('operationId', 'op');
      form.append('name', new File([Uint8Array.from([1])], 'name.txt'));
      form.append('file', validFile);
    },
    (form) => {
      form.append('operationId', 'op');
      form.append('file', new File([new Uint8Array(MAX_MEDIA_FILE_BYTES + 1)], 'big.bin'));
    },
  ];
  for (const build of cases) {
    const result = await readMediaUploadForm(multipartRequest(build));
    expect(result.ok).toBe(false);
  }
});
