import { afterEach, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';
import { err, ok } from '../../shared/result.js';
import { createDataApi, dataApiBase, decodeRpc } from './data-api.js';

type FetchLike = (input: URL | string | Request, init?: RequestInit) => Promise<Response>;

function inputUrl(input: URL | string | Request): string {
  if (input instanceof URL) return input.href;
  return typeof input === 'string' ? input : input.url;
}

function stringBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('expected string body');
  return body;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('normalizes the Data API base URL', () => {
  expect(dataApiBase('  https://db.example.test/rest/v1///  ')).toBe('https://db.example.test');
  expect(dataApiBase('https://db.example.test/')).toBe('https://db.example.test');
});

it('calls a named RPC with service credentials and returns its JSON body', async () => {
  let requested = '';
  let init: RequestInit | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>((input, options) => {
      requested = inputUrl(input);
      init = options;
      return Promise.resolve(Response.json({ done: true }));
    }),
  );
  const api = createDataApi({
    baseUrl: 'https://db.example.test/rest/v1/',
    secretKey: 'sk_test_secret',
  });
  expect(await api.rpc('p1_demo', { p_value: 1 })).toStrictEqual(ok({ done: true }));
  expect(requested).toBe('https://db.example.test/rest/v1/rpc/p1_demo');
  expect(init?.method).toBe('POST');
  expect(init?.headers).toStrictEqual({
    apikey: 'sk_test_secret',
    Authorization: 'Bearer sk_test_secret',
    Accept: 'application/json',
    'Content-Type': 'application/json',
  });
  expect(JSON.parse(stringBody(init?.body))).toStrictEqual({ p_value: 1 });
});

it('maps network, HTTP, malformed and unknown errors to shared codes', async () => {
  const api = createDataApi({ baseUrl: 'https://db.example.test', secretKey: 'sk' });
  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>(() => Promise.reject(new Error('offline'))),
  );
  expect(await api.rpc('rpc', {})).toStrictEqual(err('UNAVAILABLE'));

  const failures: Array<readonly [Response, string]> = [
    [Response.json({ message: 'REVISION_CONFLICT' }, { status: 409 }), 'REVISION_CONFLICT'],
    [Response.json({ message: 'SOMETHING_ELSE' }, { status: 500 }), 'UNAVAILABLE'],
    [Response.json({ message: 123 }, { status: 500 }), 'UNAVAILABLE'],
    [Response.json([], { status: 500 }), 'UNAVAILABLE'],
    [new Response('not-json', { status: 500 }), 'UNAVAILABLE'],
  ];
  for (const [response, code] of failures) {
    vi.stubGlobal(
      'fetch',
      vi.fn<FetchLike>(() => Promise.resolve(response)),
    );
    expect(await api.rpc('rpc', {})).toStrictEqual(err(code));
  }

  vi.stubGlobal(
    'fetch',
    vi.fn<FetchLike>(() => Promise.resolve(new Response('not-json', { status: 200 }))),
  );
  expect(await api.rpc('rpc', {})).toStrictEqual(err('UNAVAILABLE'));
});

it('decodes RPC results with a schema and preserves failures', () => {
  const schema = z.object({ value: z.number() });
  expect(decodeRpc(err('FORBIDDEN'), schema)).toStrictEqual(err('FORBIDDEN'));
  expect(decodeRpc(ok({ value: 1 }), schema)).toStrictEqual(ok({ value: 1 }));
  expect(decodeRpc(ok({ value: 'one' }), schema)).toStrictEqual(err('UNAVAILABLE'));
});
