import { afterEach, expect, it, vi } from 'vite-plus/test';
import fixtures from '../../../shared/fixtures/p1.json' with { type: 'json' };
import { accountResponseSchema } from '../../../shared/contracts/identity.js';
import { dayReadResponseSchema, searchResponseSchema } from '../../../shared/contracts/reading.js';
import { errorResponseSchema } from '../../../shared/errors.js';
import type { RequestContext } from '../../http.js';
import { onRequestGet as accountGet } from './account.js';
import { onRequestPost as sessionPost } from './session.js';
import { onRequestPost as permissionPost } from './permission.js';
import { onRequestPost as appendPost } from './entries/append.js';
import { onRequestPost as monthPost } from './days/month.js';
import { onRequestPost as readPost } from './days/read.js';
import { onRequestPost as changesPost } from './days/changes.js';
import { onRequestPost as searchPost } from './search.js';

const env = {
  WECHAT_APP_ID: 'wx_test_app',
  WECHAT_APP_SECRET: 'wechat-secret',
  MY_PG_URL: 'https://db.example.test/rest/v1/',
  MY_PG_SECRET_KEY: 'sk_test',
  P1_CURSOR_SECRET: 'cursor-secret-for-tests',
};

const readerSession = {
  accountKey: 'acc_sample',
  zone: 'Asia/Shanghai',
  writeEnabled: true,
  revision: 2,
  issuedRevision: 2,
  expiresAtMs: 9999999999999,
};

const writerSession = {
  ...readerSession,
};

type FetchLike = (input: URL | string | Request, init?: RequestInit) => Promise<Response>;

function inputUrl(input: URL | string | Request): string {
  if (input instanceof URL) return input.href;
  return typeof input === 'string' ? input : input.url;
}

function stubFetch(
  ...responses: Response[]
): Array<{ url: string; init: RequestInit | undefined }> {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>((input, init) => {
      calls.push({ url: inputUrl(input), init });
      const next = responses.shift();
      if (next === undefined) {
        throw new Error(`unexpected fetch to ${inputUrl(input)}`);
      }
      return Promise.resolve(next);
    }),
  );
  return calls;
}

function postContext(
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): RequestContext {
  return {
    request: new Request('https://api.example.test/api/v1/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
    env,
  };
}

function getContext(headers: Readonly<Record<string, string>> = {}): RequestContext {
  return {
    request: new Request('https://api.example.test/api/v1/account', {
      method: 'GET',
      headers,
    }),
    env,
  };
}

function rawContext(rawBody: string): RequestContext {
  return {
    request: new Request('https://api.example.test/api/v1/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawBody,
    }),
    env,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('rejects client roles and exchanges only the WeChat code', async () => {
  const calls = stubFetch(
    Response.json({ openid: 'test-user' }),
    Response.json({
      accountKey: 'acc_sample',
      zone: 'Asia/Shanghai',
      writeEnabled: false,
      revision: 0,
    }),
  );
  expect(
    (await sessionPost(postContext({ ...fixtures.sessionReaderRequest, mode: 'writer' }))).status,
  ).toBe(400);
  expect(
    (await sessionPost(postContext({ ...fixtures.sessionWriterRequest, proof: 'test' }))).status,
  ).toBe(400);
  expect(calls).toHaveLength(0);
  const response = await sessionPost(postContext(fixtures.sessionWriterRequest));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    accountKey: 'acc_sample',
    writeEnabled: false,
    revision: 0,
  });
  expect(calls).toHaveLength(2);
});
it('reads the account summary with a reader bearer token', async () => {
  const calls = stubFetch(
    Response.json(readerSession),
    Response.json({
      accountKey: 'acc_sample',
      zone: 'Asia/Shanghai',
      displayName: null,
      writeEnabled: true,
      revision: 2,
      dayCount: 2,
      latestDay: '2026-12-27',
    }),
  );
  const response = await accountGet(getContext({ authorization: 'Bearer reader-token' }));
  expect(response.status).toBe(200);
  const parsed = accountResponseSchema.parse(await response.json());
  expect(parsed).toMatchObject({
    zone: fixtures.accountResponse.zone,
    displayName: fixtures.accountResponse.displayName,
    dayCount: fixtures.accountResponse.dayCount,
    latestDay: fixtures.accountResponse.latestDay,
    writeEnabled: fixtures.accountResponse.writeEnabled,
    revision: fixtures.accountResponse.revision,
  });
  expect(calls.map((call) => call.url)).toStrictEqual([
    'https://db.example.test/rest/v1/rpc/p1_session_lookup',
    'https://db.example.test/rest/v1/rpc/p1_account_summary',
  ]);
});

it('requires a live session and applies the requested revision to its owner', async () => {
  const calls = stubFetch(Response.json(readerSession), Response.json(fixtures.permissionResponse));
  expect((await permissionPost(postContext(fixtures.permissionRequest))).status).toBe(401);
  const response = await permissionPost(
    postContext(fixtures.permissionRequest, { authorization: 'Bearer user-token' }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual(fixtures.permissionResponse);
  expect(calls[1]?.init?.body).toBe(
    JSON.stringify({ p_account_id: 'acc_sample', p_enabled: false, p_expected_revision: 2 }),
  );
});
it('appends an entry with a user session, idempotency key and the shared receipt', async () => {
  const calls = stubFetch(Response.json(writerSession), Response.json(fixtures.appendResponse));
  const response = await appendPost(
    postContext(fixtures.appendRequest, {
      authorization: 'Bearer writer-token',
      'idempotency-key': 'op-1',
    }),
  );
  expect(response.status).toBe(201);
  expect(await response.json()).toStrictEqual(fixtures.appendResponse);
  expect(calls.map((call) => call.url)).toStrictEqual([
    'https://db.example.test/rest/v1/rpc/p1_session_lookup',
    'https://db.example.test/rest/v1/rpc/p1_append',
  ]);
  const appendBody = calls[1]?.init?.body;
  expect(typeof appendBody).toBe('string');
  const parsedAppendBody: unknown = typeof appendBody === 'string' ? JSON.parse(appendBody) : null;
  expect(parsedAppendBody).toMatchObject({
    p_account_id: 'acc_sample',
    p_session_revision: 2,
    p_operation_key: 'op-1',
    p_day: '2026-12-26',
    p_local_time: '08:10',
    p_text: '在楼下吃了一碗面。',
    p_media_ids: fixtures.appendRequest.mediaIds,
  });

  const missingKey = await appendPost(
    postContext(fixtures.appendRequest, { authorization: 'Bearer writer-token' }),
  );
  expect(missingKey.status).toBe(400);
  const missingKeyBody = errorResponseSchema.parse(await missingKey.json());
  expect(missingKeyBody).toMatchObject({
    error: { code: 'INVALID_INPUT', retryable: false },
  });
});

it('reads month marks through the authenticated reading route', async () => {
  const calls = stubFetch(Response.json(readerSession), Response.json(fixtures.monthResponse.days));
  const response = await monthPost(
    postContext(fixtures.monthRequest, { authorization: 'Bearer reader-token' }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual(fixtures.monthResponse);
  expect(calls[1]?.url).toBe('https://db.example.test/rest/v1/rpc/p1_month_days');
  const body = calls[1]?.init?.body;
  expect(typeof body === 'string' ? JSON.parse(body) : null).toMatchObject({
    p_month: '2026-12-01',
  });
});

it('reads a day window through the shared reading contract', async () => {
  const storedItems = fixtures.dayReadResponse.items.map((item) => ({ ...item, seq: 7 }));
  const calls = stubFetch(
    Response.json(readerSession),
    Response.json(7),
    Response.json({ items: storedItems, total: 1, hasBefore: false, hasAfter: false }),
  );
  const response = await readPost(
    postContext(fixtures.dayReadRequest, { authorization: 'Bearer reader-token' }),
  );
  expect(response.status).toBe(200);
  const expected = { ...fixtures.dayReadResponse, after: null };
  expect(dayReadResponseSchema.parse(await response.json())).toStrictEqual(expected);
  expect(calls.map((call) => call.url)).toStrictEqual([
    'https://db.example.test/rest/v1/rpc/p1_session_lookup',
    'https://db.example.test/rest/v1/rpc/p1_committed_seq',
    'https://db.example.test/rest/v1/rpc/p1_day_window',
  ]);
});

it('reads day changes through the shared reading contract', async () => {
  const calls = stubFetch(
    Response.json(readerSession),
    Response.json({
      addedCount: 1,
      firstAddedId: fixtures.changesResponse.firstAddedId,
      committedSeq: 7,
    }),
  );
  const response = await changesPost(
    postContext(fixtures.changesRequest, { authorization: 'Bearer reader-token' }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual(fixtures.changesResponse);
  expect(calls[1]?.url).toBe('https://db.example.test/rest/v1/rpc/p1_day_changes');
});

it('searches through the shared reading contract', async () => {
  const storedItems = fixtures.searchResponse.items.map((item) => ({ ...item, seq: 7 }));
  const calls = stubFetch(
    Response.json(readerSession),
    Response.json(7),
    Response.json({ items: storedItems, hasMore: false }),
  );
  const response = await searchPost(
    postContext(fixtures.searchRequest, { authorization: 'Bearer reader-token' }),
  );
  expect(response.status).toBe(200);
  expect(searchResponseSchema.parse(await response.json())).toStrictEqual(fixtures.searchResponse);
  expect(calls[2]?.url).toBe('https://db.example.test/rest/v1/rpc/p1_search');
});

it('rejects malformed requests before calling the server', async () => {
  stubFetch();
  const invalidJson = await sessionPost(rawContext('not-json'));
  expect(invalidJson.status).toBe(400);
  expect(await invalidJson.json()).toMatchObject({
    error: { code: 'INVALID_INPUT', retryable: false },
  });
  const conflicting = await readPost(
    postContext(
      { day: '2026-12-26', anchorId: 'e_1', cursor: 'cursor' },
      { authorization: 'Bearer reader-token' },
    ),
  );
  expect(conflicting.status).toBe(400);
});

it('reports unavailable runtime configuration consistently on every route', async () => {
  const noEnv: RequestContext = {
    request: new Request('https://api.example.test/api/v1/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }),
    env: {},
  };
  const getNoEnv: RequestContext = {
    request: new Request('https://api.example.test/api/v1/account', { method: 'GET' }),
    env: {},
  };
  const invocations = [
    sessionPost(noEnv),
    accountGet(getNoEnv),
    permissionPost(noEnv),
    appendPost(noEnv),
    monthPost(noEnv),
    readPost(noEnv),
    changesPost(noEnv),
    searchPost(noEnv),
  ];
  for (const responsePromise of invocations) {
    const response = await responsePromise;
    expect(response.status).toBe(503);
    const body = errorResponseSchema.parse(await response.json());
    expect(body).toMatchObject({
      error: { code: 'UNAVAILABLE', retryable: true },
    });
    expect(response.headers.get('X-Request-Id')).toBe(body.requestId);
  }
});
