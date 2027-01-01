import { createHash, randomBytes } from 'node:crypto';
import type { TokenCodec } from '../modules/identity/index.js';
import type { Digest } from '../ports.js';

export const sha256Digest: Digest = {
  sha256: (value) => createHash('sha256').update(value).digest('hex'),
  sha256Bytes: (value) => createHash('sha256').update(value).digest('hex'),
};

function tokenHash(token: string): string {
  return sha256Digest.sha256(token);
}

export function createTokenCodec(): TokenCodec {
  return {
    issue() {
      const token = randomBytes(32).toString('base64url');
      return { token, tokenHash: tokenHash(token) };
    },
    tokenHash,
    loginCodeHash: (appId, code) => sha256Digest.sha256(`${appId}\u0000${code}`),
  };
}
