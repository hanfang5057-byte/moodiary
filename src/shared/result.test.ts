import { expect, it } from 'vite-plus/test';
import { ok, err } from './result.js';

it('keeps falsy successes distinct from failures', () => {
  expect(ok(false)).toStrictEqual({ ok: true, value: false });
  expect(err('invalid')).toStrictEqual({ ok: false, error: 'invalid' });
});
