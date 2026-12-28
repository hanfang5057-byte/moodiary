import { afterEach, expect, it, vi } from 'vite-plus/test';
import { onRequestPost } from './transaction.js';

const env = {
  P0_DIAGNOSTICS: 'true',
  MY_PG_URL: 'https://db.example.test/rest/v1/',
  MY_PG_SECRET_KEY: 'sk_test_secret',
};

interface FetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

type NextResponse = Response | Error;
type FetchLike = (input: URL | string | Request, init?: RequestInit) => Promise<Response>;

function inputUrl(input: URL | string | Request): string {
  if (input instanceof URL) return input.href;
  return typeof input === 'string' ? input : input.url;
}

function stringBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('expected a string request body');
  return body;
}

function stubFetch(...responses: NextResponse[]) {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn<FetchLike>((input, init) => {
    calls.push({ url: inputUrl(input), init });
    const next = responses.shift();
    if (next === undefined) {
      throw new Error('unexpected RPC call');
    }
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('stays disabled unless diagnostics are explicitly enabled', async () => {
  const calls = stubFetch();
  const response = await onRequestPost({ env: {} });
  expect(response.status).toBe(404);
  expect(await response.json()).toStrictEqual({
    error: { code: 'P0_DIAGNOSTICS_DISABLED', retryable: false },
  });
  expect(calls).toHaveLength(0);
});

it('fails closed when Makers database variables are missing', async () => {
  stubFetch();
  const response = await onRequestPost({ env: { P0_DIAGNOSTICS: 'true' } });
  expect(response.status).toBe(500);
  expect(await response.json()).toStrictEqual({
    error: { code: 'P0_CONFIG_MISSING', retryable: false },
  });
});

it('commits two rows, observes a forced rollback, then cleans the committed batch', async () => {
  const calls = stubFetch(
    Response.json(2),
    new Response('{"message":"forced"}', { status: 500 }),
    Response.json(2),
    Response.json(2),
  );
  const response = await onRequestPost({ env });
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({
    committed: 2,
    rolledBack: 0,
    cleanedUp: 2,
  });
  expect(calls).toHaveLength(4);
  expect(calls.map((call) => call.url)).toStrictEqual([
    'https://db.example.test/rest/v1/rpc/p0_tx_probe_run',
    'https://db.example.test/rest/v1/rpc/p0_tx_probe_run',
    'https://db.example.test/rest/v1/rpc/p0_tx_probe_count',
    'https://db.example.test/rest/v1/rpc/p0_tx_probe_cleanup',
  ]);
  const first = calls[0];
  expect(first?.init?.method).toBe('POST');
  expect(first?.init?.headers).toStrictEqual({
    apikey: 'sk_test_secret',
    Authorization: 'Bearer sk_test_secret',
    Accept: 'application/json',
    'Content-Type': 'application/json',
  });
  const firstBody: unknown = JSON.parse(stringBody(first?.init?.body));
  expect(firstBody).toMatchObject({ p_should_fail: false });
  const secondBody: unknown = JSON.parse(stringBody(calls[1]?.init?.body));
  expect(secondBody).toMatchObject({ p_should_fail: true });
});

it('reports commit failures from network, HTTP, malformed bodies and wrong counts', async () => {
  for (const response of [
    new Error('network down'),
    new Response('no', { status: 503 }),
    new Response('not-json'),
    Response.json(1),
  ]) {
    stubFetch(response);
    const result = await onRequestPost({ env });
    expect(result.status).toBe(502);
    expect(await result.json()).toStrictEqual({
      error: { code: 'P0_TX_COMMIT_FAILED', retryable: false },
    });
  }
});

it('reports a missing rollback and an incomplete rollback separately', async () => {
  stubFetch(Response.json(2), Response.json(2));
  const missing = await onRequestPost({ env });
  expect(missing.status).toBe(502);
  expect(await missing.json()).toStrictEqual({
    error: { code: 'P0_TX_ROLLBACK_MISSING', retryable: false },
  });

  stubFetch(
    Response.json(2),
    new Response('{"message":"forced"}', { status: 500 }),
    Response.json(1),
  );
  const failed = await onRequestPost({ env });
  expect(failed.status).toBe(502);
  expect(await failed.json()).toStrictEqual({
    error: { code: 'P0_TX_ROLLBACK_FAILED', retryable: false },
  });
});

it('requires the committed probe rows to be cleaned up', async () => {
  stubFetch(
    Response.json(2),
    new Response('{"message":"forced"}', { status: 500 }),
    Response.json(2),
    Response.json(1),
  );
  const response = await onRequestPost({ env });
  expect(response.status).toBe(502);
  expect(await response.json()).toStrictEqual({
    error: { code: 'P0_TX_CLEANUP_FAILED', retryable: false },
  });
});
