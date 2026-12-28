import { expect, it } from 'vite-plus/test';
import fixtures from '../fixtures/p1.json' with { type: 'json' };
import { errorResponseSchema } from '../errors.js';
import {
  accountResponseSchema,
  permissionRequestSchema,
  permissionResponseSchema,
  sessionRequestSchema,
  sessionResponseSchema,
} from './identity.js';
import {
  appendEntryRequestSchema,
  appendEntryResponseSchema,
  entrySchema,
  searchQuerySchema,
} from './journal.js';
import {
  dayChangesRequestSchema,
  dayChangesResponseSchema,
  dayReadRequestSchema,
  dayReadResponseSchema,
  monthRequestSchema,
  monthResponseSchema,
  searchRequestSchema,
  searchResponseSchema,
} from './reading.js';

interface ParseLike {
  readonly success: boolean;
  readonly error?: { readonly issues: readonly { readonly message: string }[] };
}

function issueMessage(result: ParseLike): string | undefined {
  return result.success ? undefined : result.error?.issues[0]?.message;
}

it('validates every shared contract sample with its public schema', () => {
  const parsed = {
    sessionReaderRequest: sessionRequestSchema.parse(fixtures.sessionReaderRequest),
    sessionReaderResponse: sessionResponseSchema.parse(fixtures.sessionReaderResponse),
    sessionWriterRequest: sessionRequestSchema.parse(fixtures.sessionWriterRequest),
    sessionWriterResponse: sessionResponseSchema.parse(fixtures.sessionWriterResponse),
    accountResponse: accountResponseSchema.parse(fixtures.accountResponse),
    permissionRequest: permissionRequestSchema.parse(fixtures.permissionRequest),
    permissionResponse: permissionResponseSchema.parse(fixtures.permissionResponse),
    appendRequest: appendEntryRequestSchema.parse(fixtures.appendRequest),
    appendResponse: appendEntryResponseSchema.parse(fixtures.appendResponse),
    monthRequest: monthRequestSchema.parse(fixtures.monthRequest),
    monthResponse: monthResponseSchema.parse(fixtures.monthResponse),
    dayReadRequest: dayReadRequestSchema.parse(fixtures.dayReadRequest),
    dayReadResponse: dayReadResponseSchema.parse(fixtures.dayReadResponse),
    changesRequest: dayChangesRequestSchema.parse(fixtures.changesRequest),
    changesResponse: dayChangesResponseSchema.parse(fixtures.changesResponse),
    searchRequest: searchRequestSchema.parse(fixtures.searchRequest),
    searchResponse: searchResponseSchema.parse(fixtures.searchResponse),
    errors: Object.values(fixtures.errors).map((sample) => errorResponseSchema.parse(sample)),
  };
  expect(parsed.sessionReaderRequest.mode).toBe('reader');
  expect(parsed.sessionWriterRequest.mode).toBe('writer');
  expect(parsed.accountResponse.latestDay).toBe('2026-12-27');
  expect(parsed.permissionRequest).toStrictEqual(fixtures.permissionRequest);
  expect(parsed.permissionResponse).toStrictEqual(fixtures.permissionResponse);
  expect(parsed.appendRequest).toStrictEqual(fixtures.appendRequest);
  expect(parsed.appendResponse).toStrictEqual(fixtures.appendResponse);
  expect(parsed.monthResponse.days).toHaveLength(2);
  expect(parsed.dayReadResponse.items[0]).toStrictEqual(
    entrySchema.parse(fixtures.dayReadResponse.items[0]),
  );
  expect(parsed.dayReadResponse.before).toBeNull();
  expect(parsed.dayReadResponse.after).toBe('cursor-after');
  expect(parsed.changesResponse.firstAddedId).toBe(fixtures.changesResponse.firstAddedId);
  expect(parsed.searchResponse.next).toBeNull();
  expect(parsed.errors).toHaveLength(4);
});

it('rejects unknown fields and malformed session, account and permission payloads', () => {
  expect(
    sessionRequestSchema.safeParse({ ...fixtures.sessionReaderRequest, extra: true }).success,
  ).toBe(false);
  expect(sessionRequestSchema.safeParse({ code: 'x', mode: 'admin', proof: 'p' }).success).toBe(
    false,
  );
  expect(sessionRequestSchema.safeParse({ code: '', mode: 'reader', proof: 'p' }).success).toBe(
    false,
  );
  expect(sessionRequestSchema.safeParse({ code: 'x', mode: 'reader', proof: '' }).success).toBe(
    false,
  );
  expect(
    sessionResponseSchema.safeParse({ ...fixtures.sessionReaderResponse, extra: 1 }).success,
  ).toBe(false);
  expect(
    sessionResponseSchema.safeParse({
      ...fixtures.sessionReaderResponse,
      expiresAt: '2026-12-28 02:00:00',
    }).success,
  ).toBe(false);
  expect(
    sessionResponseSchema.safeParse({ ...fixtures.sessionReaderResponse, today: '2026-02-30' })
      .success,
  ).toBe(false);
  expect(
    sessionResponseSchema.safeParse({ ...fixtures.sessionReaderResponse, revision: -1 }).success,
  ).toBe(false);
  expect(
    accountResponseSchema.safeParse({ ...fixtures.accountResponse, displayName: 'a'.repeat(129) })
      .success,
  ).toBe(false);
  expect(
    accountResponseSchema.safeParse({ ...fixtures.accountResponse, dayCount: 1.5 }).success,
  ).toBe(false);
  expect(
    accountResponseSchema.safeParse({ ...fixtures.accountResponse, latestDay: null }).success,
  ).toBe(true);
  expect(
    permissionRequestSchema.safeParse({ ...fixtures.permissionRequest, enabled: 'false' }).success,
  ).toBe(false);
  expect(
    permissionRequestSchema.safeParse({ ...fixtures.permissionRequest, expectedRevision: -1 })
      .success,
  ).toBe(false);
  expect(
    permissionRequestSchema.safeParse({ ...fixtures.permissionRequest, confirmation: '' }).success,
  ).toBe(false);
  expect(
    permissionResponseSchema.safeParse({ ...fixtures.permissionResponse, revision: 1.2 }).success,
  ).toBe(false);
});

it('trims and bounds append text and rejects duplicate or excessive media', () => {
  const base = { day: '2026-12-26', time: null, mediaIds: [] };
  expect(appendEntryRequestSchema.parse({ ...base, text: '  记录  ' })).toStrictEqual({
    ...base,
    text: '记录',
  });
  const emptyText = appendEntryRequestSchema.safeParse({ ...base, text: '   ' });
  expect(emptyText.success).toBe(false);
  expect(issueMessage(emptyText)).toBe('invalid text length');
  const maxText = '😀'.repeat(5000);
  expect(appendEntryRequestSchema.parse({ ...base, text: maxText }).text).toBe(maxText);
  expect(appendEntryRequestSchema.safeParse({ ...base, text: '😀'.repeat(5001) }).success).toBe(
    false,
  );
  const duplicateMedia = appendEntryRequestSchema.safeParse({
    ...base,
    text: 'x',
    mediaIds: ['m_1', 'm_1'],
  });
  expect(duplicateMedia.success).toBe(false);
  expect(issueMessage(duplicateMedia)).toBe('duplicate media id');
  expect(
    appendEntryRequestSchema.safeParse({
      ...base,
      text: 'x',
      mediaIds: Array.from({ length: 10 }, (_, index) => `m_${index}`),
    }).success,
  ).toBe(false);
  expect(
    appendEntryRequestSchema.safeParse({
      ...base,
      text: 'x',
      mediaIds: [''],
    }).success,
  ).toBe(false);
  const nineMedia = Array.from({ length: 9 }, (_, index) => `m_${index}`);
  expect(
    appendEntryRequestSchema.parse({ ...base, text: 'x', mediaIds: nineMedia }).mediaIds,
  ).toStrictEqual(nineMedia);
  expect(appendEntryRequestSchema.safeParse({ ...base, text: 'x', extra: 1 }).success).toBe(false);
  expect(appendEntryRequestSchema.safeParse({ ...base, text: 'x', time: '24:00' }).success).toBe(
    false,
  );
  expect(
    appendEntryRequestSchema.safeParse({ ...base, text: 'x', day: '2026-02-29' }).success,
  ).toBe(false);
});

it('validates media variants and entry envelopes', () => {
  const common = {
    id: 'm_1',
    name: 'file',
    mime: 'application/octet-stream',
    bytes: 1,
    hasThumb: false,
  };
  const media = [
    { ...common, kind: 'image', width: 1, height: 2 },
    { ...common, kind: 'video', width: 1, height: 2, durationMs: 0 },
    { ...common, kind: 'audio', durationMs: 10 },
    { ...common, kind: 'file' },
  ];
  for (const item of media) {
    const entry = {
      entryId: 'e_1',
      day: '2026-12-26',
      time: null,
      text: 'x',
      recordedAt: '2026-12-27T00:20:00Z',
      media: [item],
    };
    expect(entrySchema.parse(entry)).toStrictEqual(entry);
  }
  expect(
    entrySchema.safeParse({
      entryId: 'e_1',
      day: '2026-12-26',
      time: null,
      text: 'x',
      recordedAt: '2026-12-27T00:20:00Z',
      media: [{ ...common, kind: 'image', height: 2 }],
    }).success,
  ).toBe(false);
  expect(
    entrySchema.safeParse({
      entryId: 'e_1',
      day: '2026-12-26',
      time: null,
      text: 'x',
      recordedAt: '2026-12-27T00:20:00Z',
      media: [{ ...common, kind: 'video', width: 1, height: 2 }],
    }).success,
  ).toBe(false);
  expect(
    appendEntryResponseSchema.safeParse({ ...fixtures.appendResponse, version: 'v_07' }).success,
  ).toBe(false);
});

it('trims and bounds search queries and enforces read request constraints', () => {
  expect(searchQuerySchema.parse('  面  ')).toBe('面');
  const emptyQuery = searchQuerySchema.safeParse('   ');
  expect(emptyQuery.success).toBe(false);
  expect(issueMessage(emptyQuery)).toBe('invalid query length');
  expect(searchQuerySchema.parse('字'.repeat(100))).toBe('字'.repeat(100));
  expect(searchQuerySchema.safeParse('字'.repeat(101)).success).toBe(false);
  expect(searchRequestSchema.safeParse({ query: ' 面 ', extra: false }).success).toBe(false);
  expect(searchRequestSchema.safeParse({ query: '面', limit: 0 }).success).toBe(false);
  expect(searchRequestSchema.safeParse({ query: '面', limit: 51 }).success).toBe(false);
  expect(searchRequestSchema.parse({ query: '面', limit: 50 }).limit).toBe(50);
  const conflict = dayReadRequestSchema.safeParse({
    day: '2026-12-26',
    anchorId: 'e_1',
    cursor: 'c',
  });
  expect(conflict.success).toBe(false);
  expect(issueMessage(conflict)).toBe('anchorId and cursor are mutually exclusive');
  expect(dayReadRequestSchema.safeParse({ day: '2026-12-26', anchorId: 'e_1' }).success).toBe(true);
  expect(dayReadRequestSchema.safeParse({ day: '2026-12-26', cursor: 'c' }).success).toBe(true);
  expect(dayReadRequestSchema.parse({ day: '2026-12-26' })).toStrictEqual({
    day: '2026-12-26',
  });
  const badWindow = { ...fixtures.dayReadResponse, items: [] };
  expect(dayReadResponseSchema.safeParse({ ...badWindow, total: -1 }).success).toBe(false);
  expect(dayReadResponseSchema.safeParse({ ...badWindow, version: '7' }).success).toBe(false);
  expect(searchResponseSchema.safeParse({ items: [], next: null }).success).toBe(true);
  expect(searchResponseSchema.safeParse({ items: [], next: null, extra: 1 }).success).toBe(false);
  expect(
    dayChangesResponseSchema.safeParse({ ...fixtures.changesResponse, addedCount: 1.5 }).success,
  ).toBe(false);
  expect(monthResponseSchema.safeParse({ days: [{ day: '2026-12-26', count: 0 }] }).success).toBe(
    false,
  );
});
