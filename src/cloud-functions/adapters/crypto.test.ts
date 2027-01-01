import { createHash } from 'node:crypto';
import { expect, it } from 'vite-plus/test';
import { createTokenCodec, sha256Digest } from './crypto.js';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

it('hashes arbitrary values with SHA-256 hex', () => {
  expect(sha256Digest.sha256('')).toBe(sha256(''));
  expect(sha256Digest.sha256('说一句日记')).toBe(sha256('说一句日记'));
  expect(sha256Digest.sha256Bytes(new Uint8Array())).toBe(sha256(''));
});

it('issues opaque session tokens and derives token and login-code hashes', () => {
  const codec = createTokenCodec();
  const first = codec.issue();
  const second = codec.issue();
  expect(first.token).not.toBe(second.token);
  expect(first.tokenHash).toBe(sha256(first.token));
  expect(codec.tokenHash('token')).toBe(sha256('token'));
  expect(codec.loginCodeHash('wx_a', 'code')).toBe(sha256('wx_a\u0000code'));
  expect(codec.loginCodeHash('wx_a', 'code')).not.toBe(codec.loginCodeHash('wx_b', 'code'));
  expect(codec.loginCodeHash('wx_a', 'code')).not.toBe(codec.loginCodeHash('wx_a', 'other'));
});
