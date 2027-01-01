import { afterEach, expect, it, vi } from 'vite-plus/test';
import fixtures from '../shared/fixtures/p1.json' with { type: 'json' };
import { sessionRequestSchema } from '../shared/contracts/identity.js';
import { createApiClient } from './api-client.js';

interface RequestOptions {
  url: string;
  method: string;
  header: Record<string, string>;
  data?: unknown;
  success(result: { statusCode: number; data: unknown; header?: Record<string, string> }): void;
  fail(result: { errMsg: string }): void;
}

type Respond = (options: RequestOptions) => void;

let lastRequest: RequestOptions | undefined;
let respond: Respond = () => {};

vi.stubGlobal('wx', {
  request: (options: RequestOptions) => {
    lastRequest = options;
    respond(options);
  },
});

afterEach(() => {
  lastRequest = undefined;
  respond = () => {};
});

function success(statusCode: number, data: unknown): void {
  respond = (options) => options.success({ statusCode, data });
}

function requestBody(): unknown {
  return typeof lastRequest?.data === 'string' ? JSON.parse(lastRequest.data) : null;
}

it('rejects non-HTTPS base URLs', () => {
  expect(() => createApiClient({ baseUrl: 'http://example.test' })).toThrow('https://');
  expect(() => createApiClient({ baseUrl: '' })).toThrow('https://');
});

it('covers every P1 endpoint with the shared contract fixtures', async () => {
  const client = createApiClient({ baseUrl: ' https://example.test/// ' });
  const sessionRequest = sessionRequestSchema.parse(fixtures.sessionReaderRequest);

  success(200, fixtures.sessionReaderResponse);
  expect(await client.createSession(sessionRequest)).toStrictEqual({
    ok: true,
    value: fixtures.sessionReaderResponse,
  });
  expect(lastRequest).toMatchObject({
    url: 'https://example.test/api/v1/session',
    method: 'POST',
    header: { 'content-type': 'application/json' },
  });
  expect(requestBody()).toStrictEqual(sessionRequest);

  client.setToken('reader-token');
  success(200, fixtures.accountResponse);
  expect(await client.readAccount()).toStrictEqual({ ok: true, value: fixtures.accountResponse });
  expect(lastRequest).toMatchObject({
    url: 'https://example.test/api/v1/account',
    method: 'GET',
    header: {
      'content-type': 'application/json',
      Authorization: 'Bearer reader-token',
    },
  });
  expect(lastRequest?.data).toBeUndefined();

  success(201, fixtures.appendResponse);
  expect(await client.appendEntry(fixtures.appendRequest, 'op-1')).toStrictEqual({
    ok: true,
    value: fixtures.appendResponse,
  });
  expect(lastRequest).toMatchObject({
    url: 'https://example.test/api/v1/entries/append',
    method: 'POST',
    header: {
      'content-type': 'application/json',
      Authorization: 'Bearer reader-token',
      'Idempotency-Key': 'op-1',
    },
  });
  expect(requestBody()).toStrictEqual(fixtures.appendRequest);

  success(200, fixtures.monthResponse);
  expect(await client.readMonth(fixtures.monthRequest)).toStrictEqual({
    ok: true,
    value: fixtures.monthResponse,
  });
  expect(lastRequest?.url).toBe('https://example.test/api/v1/days/month');

  success(200, fixtures.dayReadResponse);
  expect(await client.readDay(fixtures.dayReadRequest)).toStrictEqual({
    ok: true,
    value: fixtures.dayReadResponse,
  });
  expect(lastRequest?.url).toBe('https://example.test/api/v1/days/read');

  success(200, fixtures.changesResponse);
  expect(await client.readDayChanges(fixtures.changesRequest)).toStrictEqual({
    ok: true,
    value: fixtures.changesResponse,
  });
  expect(lastRequest?.url).toBe('https://example.test/api/v1/days/changes');

  success(200, fixtures.searchResponse);
  expect(await client.searchEntries(fixtures.searchRequest)).toStrictEqual({
    ok: true,
    value: fixtures.searchResponse,
  });
  expect(lastRequest?.url).toBe('https://example.test/api/v1/search');

  client.setToken('');
  success(200, fixtures.accountResponse);
  await client.readAccount();
  expect(lastRequest?.header).toStrictEqual({ 'content-type': 'application/json' });
});

it('maps error envelopes, malformed responses and network failures', async () => {
  const client = createApiClient({ baseUrl: 'https://example.test' });

  success(403, fixtures.errors.forbidden);
  expect(await client.readAccount()).toStrictEqual({
    ok: false,
    error: { code: 'FORBIDDEN', retryable: false, requestId: 'req_1' },
  });

  success(503, { unexpected: true });
  expect(await client.readAccount()).toStrictEqual({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });

  success(200, { unexpected: true });
  expect(await client.readAccount()).toStrictEqual({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });

  respond = (options) => options.fail({ errMsg: 'request:fail offline' });
  expect(await client.readAccount()).toStrictEqual({
    ok: false,
    error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
  });
});

it('sends only auth and content type', async () => {
  const client = createApiClient({
    baseUrl: 'https://example.test',
  });
  client.setToken('reader-token');
  success(200, fixtures.accountResponse);
  await client.readAccount();
  expect(lastRequest?.header).toStrictEqual({
    'content-type': 'application/json',
    Authorization: 'Bearer reader-token',
  });
});

it('propagates the request id only when the response header is present', async () => {
  const client = createApiClient({ baseUrl: 'https://example.test' });
  respond = (options) =>
    options.success({
      statusCode: 200,
      data: fixtures.accountResponse,
      header: { 'X-Request-Id': 'req_2' },
    });
  expect(await client.readAccount()).toStrictEqual({
    ok: true,
    value: fixtures.accountResponse,
    requestId: 'req_2',
  });
  respond = (options) =>
    options.success({
      statusCode: 200,
      data: fixtures.accountResponse,
      header: { 'X-Other': 'req_3' },
    });
  expect(await client.readAccount()).toStrictEqual({
    ok: true,
    value: fixtures.accountResponse,
  });
});

it('coalesces simultaneous account reads only for the same service and token', async () => {
  const first = createApiClient({ baseUrl: 'https://one.test' });
  const second = createApiClient({ baseUrl: 'https://one.test' });
  const third = createApiClient({ baseUrl: 'https://two.test' });
  first.setToken('same');
  second.setToken('same');
  third.setToken('same');
  let calls = 0;
  respond = (options) => {
    calls++;
    options.success({ statusCode: 200, data: fixtures.accountResponse });
  };
  const reads = [first.readAccount(), second.readAccount(), third.readAccount()];
  second.setToken('other');
  await Promise.all([...reads, second.readAccount()]);
  expect(calls).toBe(3);
  await first.readAccount();
  expect(calls).toBe(4);
});
