import { expect, it } from 'vite-plus/test';
import { createIdGenerator, isUuid } from './uuid.js';

it('recognizes canonical UUID strings with either case', () => {
  expect(isUuid('11111111-1111-4111-8111-111111111111')).toBe(true);
  expect(isUuid('AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE')).toBe(true);
  expect(isUuid('not-a-uuid')).toBe(false);
  expect(isUuid('11111111-1111-4111-8111-11111111111')).toBe(false);
  expect(isUuid('11111111-1111-4111-8111-111111111111x')).toBe(false);
});

it('generates canonical unique identifiers', () => {
  const generator = createIdGenerator();
  const first = generator.newId();
  const second = generator.newId();
  expect(isUuid(first)).toBe(true);
  expect(isUuid(second)).toBe(true);
  expect(first).not.toBe(second);
});
