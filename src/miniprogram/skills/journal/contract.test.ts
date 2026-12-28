import { expect, it } from 'vite-plus/test';
import fixtures from '../../../shared/fixtures/p1.json' with { type: 'json' };
import { appendFailureFromResponse, parseAppendRequest } from './contract.js';

it('validates append payloads with the shared request schema', () => {
  expect(parseAppendRequest(fixtures.appendRequest)).toStrictEqual({
    ok: true,
    value: fixtures.appendRequest,
  });
  expect(parseAppendRequest({ ...fixtures.appendRequest, extra: true })).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(parseAppendRequest({ ...fixtures.appendRequest, text: '   ' })).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
});

it('maps shared error envelopes into retry-safe tool failures', () => {
  expect(appendFailureFromResponse(fixtures.errors.writeDisabled)).toStrictEqual({
    code: 'WRITE_DISABLED',
    retryable: false,
  });
  expect(appendFailureFromResponse(fixtures.errors.unavailable)).toStrictEqual({
    code: 'UNAVAILABLE',
    retryable: true,
  });
  expect(appendFailureFromResponse({ unexpected: true })).toStrictEqual({
    code: 'UNAVAILABLE',
    retryable: true,
  });
});
