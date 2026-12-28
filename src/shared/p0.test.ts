import { expect, it } from 'vite-plus/test';
import { normalizeP0ApiBase, p0IdentityResponseSchema, p0TransactionResponseSchema } from './p0.js';

const accountKey = 'a'.repeat(64);

it('normalizes an HTTPS diagnostic base and rejects unsafe values', () => {
  expect(normalizeP0ApiBase('  https://example.test///  ')).toBe('https://example.test');
  expect(normalizeP0ApiBase('http://example.test')).toBeNull();
  expect(normalizeP0ApiBase('https://example.test/path with space')).toBeNull();
  expect(normalizeP0ApiBase('prefixhttps://example.test')).toBeNull();
  expect(normalizeP0ApiBase('')).toBeNull();
});

it('accepts only the diagnostic identity response shape', () => {
  const valid = {
    accountKey,
    observedHeaderNames: ['content-type', 'referer'],
    sourceProof: 'unverified',
  };
  expect(p0IdentityResponseSchema.parse(valid)).toStrictEqual(valid);
  expect(p0IdentityResponseSchema.safeParse({ ...valid, accountKey: 'short' }).success).toBe(false);
  expect(
    p0IdentityResponseSchema.safeParse({ ...valid, accountKey: `z${accountKey}` }).success,
  ).toBe(false);
  expect(
    p0IdentityResponseSchema.safeParse({ ...valid, accountKey: `${accountKey}z` }).success,
  ).toBe(false);
  expect(p0IdentityResponseSchema.safeParse({ ...valid, sourceProof: 'verified' }).success).toBe(
    false,
  );
});

it('accepts only a committed, rolled-back and cleaned transaction probe', () => {
  expect(
    p0TransactionResponseSchema.parse({ committed: 2, rolledBack: 0, cleanedUp: 2 }),
  ).toStrictEqual({ committed: 2, rolledBack: 0, cleanedUp: 2 });
  expect(
    p0TransactionResponseSchema.safeParse({ committed: 2, rolledBack: 1, cleanedUp: 2 }).success,
  ).toBe(false);
});
