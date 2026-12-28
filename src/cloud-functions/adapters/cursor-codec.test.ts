import { createHmac } from 'node:crypto';
import { expect, it } from 'vite-plus/test';
import { err, ok } from '../../shared/result.js';
import type { CursorPayload } from '../modules/reading/index.js';
import { createCursorCodec } from './cursor-codec.js';

const secret = 'cursor-secret-for-tests-only';
const dayPayload: CursorPayload = {
  kind: 'day',
  day: '2026-12-26',
  direction: 'after',
  accountKey: 'acc_sample',
  snapshotSeq: 7,
  time: '08:10',
  seq: 3,
};
const searchPayload: CursorPayload = {
  kind: 'search',
  filterHash: 'a'.repeat(64),
  accountKey: 'acc_sample',
  snapshotSeq: 7,
  day: '2026-12-26',
  time: null,
  seq: 9,
};

function signRaw(encoded: string): string {
  const signature = createHmac('sha256', secret).update(encoded).digest('hex');
  return `${encoded}.${signature}`;
}

it('signs and verifies day and search cursors without exposing their payload', () => {
  const codec = createCursorCodec(secret);
  const dayToken = codec.sign(dayPayload);
  const searchToken = codec.sign(searchPayload);
  expect(dayToken).not.toContain('2026-12-26');
  expect(searchToken).not.toContain('acc_sample');
  expect(codec.verify(dayToken)).toStrictEqual(ok(dayPayload));
  expect(codec.verify(searchToken)).toStrictEqual(ok(searchPayload));
  expect(codec.sign(dayPayload)).toBe(dayToken);
});

it('derives stable secret-bound filter hashes', () => {
  const codec = createCursorCodec(secret);
  const hash = codec.filterHash('面');
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(codec.filterHash('面')).toBe(hash);
  expect(codec.filterHash('饭')).not.toBe(hash);
  expect(createCursorCodec('another-secret-value').filterHash('面')).not.toBe(hash);
});

it('rejects malformed, tampered and schema-invalid cursors as stale', () => {
  const codec = createCursorCodec(secret);
  const valid = codec.sign(dayPayload);
  const tampered = `${valid.slice(0, -1)}${valid.endsWith('0') ? '1' : '0'}`;
  const validPayload = Buffer.from(JSON.stringify(dayPayload), 'utf8').toString('base64url');
  const notJson = Buffer.from('not-json', 'utf8').toString('base64url');
  const wrongShape = Buffer.from(JSON.stringify({ kind: 'day' }), 'utf8').toString('base64url');
  const tokens = [
    'short',
    'x'.repeat(70),
    `abc.${'g'.repeat(64)}`,
    `abc.${'0'.repeat(64)}`,
    tampered,
    signRaw(notJson),
    signRaw(wrongShape),
  ];
  for (const token of tokens) {
    expect(codec.verify(token)).toStrictEqual(err('CURSOR_STALE'));
  }
  expect(codec.verify(signRaw(validPayload))).toStrictEqual(ok(dayPayload));
});
