import { expect, it } from 'vite-plus/test';
import {
  DEFAULT_TIME_ZONE,
  compareReadingOrder,
  compareSearchOrder,
  daySchema,
  formatVersion,
  isValidDay,
  monthSchema,
  timeSchema,
  timestampSchema,
  todayInZone,
  versionSchema,
  versionSequence,
} from './datetime.js';

function at<T>(values: readonly T[], index: number): T {
  const value = values[index];
  if (value === undefined) {
    throw new Error(`missing test value at ${index}`);
  }
  return value;
}

interface ParseLike {
  readonly success: boolean;
  readonly error?: { readonly issues: readonly { readonly message: string }[] };
}

function issueMessage(result: ParseLike): string | undefined {
  return result.success ? undefined : result.error?.issues[0]?.message;
}

it('accepts real calendar days and rejects malformed or impossible dates', () => {
  expect(isValidDay('2024-02-29')).toBe(true);
  expect(isValidDay('2000-02-29')).toBe(true);
  expect(isValidDay('2026-12-31')).toBe(true);
  expect(isValidDay('2026-04-30')).toBe(true);
  expect(isValidDay('2026-01-01')).toBe(true);
  expect(isValidDay('0001-01-01')).toBe(true);
  expect(isValidDay('2026-11-30')).toBe(true);
  expect(isValidDay('2026-11-31')).toBe(false);
  expect(isValidDay('2026-02-29')).toBe(false);
  expect(isValidDay('1900-02-29')).toBe(false);
  expect(isValidDay('2026-13-01')).toBe(false);
  expect(isValidDay('2026-00-01')).toBe(false);
  expect(isValidDay('2026-01-00')).toBe(false);
  expect(isValidDay('2026-01-32')).toBe(false);
  expect(isValidDay('0000-01-01')).toBe(false);
  expect(isValidDay('2026-1-01')).toBe(false);
  expect(isValidDay('2026-01-01T00:00:00Z')).toBe(false);
  expect(isValidDay('x2026-01-01')).toBe(false);
  expect(isValidDay('2026-01-01x')).toBe(false);
  expect(daySchema.safeParse('2026-12-31').success).toBe(true);
  const invalidDay = daySchema.safeParse('2026-02-30');
  expect(invalidDay.success).toBe(false);
  expect(issueMessage(invalidDay)).toBe('invalid calendar day');
});

it('validates times, months, versions and UTC timestamps', () => {
  expect(timeSchema.parse('00:00')).toBe('00:00');
  expect(timeSchema.parse('23:59')).toBe('23:59');
  for (const value of ['24:00', '12:60', '1:00', '12:0', '12:00:00']) {
    expect(timeSchema.safeParse(value).success).toBe(false);
  }
  const invalidTime = timeSchema.safeParse('24:00');
  expect(issueMessage(invalidTime)).toBe('invalid time');
  expect(monthSchema.parse('2026-12')).toBe('2026-12');
  for (const value of ['2026-13', '2026-00', '2026-1', '2026-12-01', '2026-12x', 'x2026-12']) {
    expect(monthSchema.safeParse(value).success).toBe(false);
  }
  const formatMonth = monthSchema.safeParse('2026-13');
  expect(issueMessage(formatMonth)).toBe('invalid month');
  const calendarMonth = monthSchema.safeParse('0000-01');
  expect(calendarMonth.success).toBe(false);
  expect(issueMessage(calendarMonth)).toBe('invalid calendar month');
  expect(versionSchema.parse('v_0')).toBe('v_0');
  expect(versionSchema.parse('v_12')).toBe('v_12');
  for (const value of ['v_', 'v_01', '7', 'V_7', 'v_-1', 'xv_7', 'v_7x']) {
    expect(versionSchema.safeParse(value).success).toBe(false);
  }
  const invalidVersion = versionSchema.safeParse('v_01');
  expect(issueMessage(invalidVersion)).toBe('invalid version');
  expect(formatVersion(7)).toBe('v_7');
  expect(versionSequence('v_7')).toBe(7);
  expect(timestampSchema.parse('2026-12-27T00:20:00Z')).toBe('2026-12-27T00:20:00Z');
  expect(timestampSchema.parse('2026-12-27T00:20:00.000Z')).toBe('2026-12-27T00:20:00.000Z');
  for (const value of [
    '2026-12-27T00:20:00+08:00',
    '2026-12-27 00:20:00Z',
    '2026-12-27T00:20:00',
    'x2026-12-27T00:20:00Z',
    '2026-12-27T00:20:00Zx',
  ]) {
    expect(timestampSchema.safeParse(value).success).toBe(false);
  }
  const invalidTimestamp = timestampSchema.safeParse('2026-12-27T00:20:00');
  expect(issueMessage(invalidTimestamp)).toBe('invalid UTC timestamp');
});

it('derives today from the account zone instead of the device', () => {
  expect(DEFAULT_TIME_ZONE).toBe('Asia/Shanghai');
  const instant = 1798389000000;
  expect(todayInZone(instant, 'Asia/Shanghai')).toBe('2026-12-28');
  expect(todayInZone(instant, 'America/New_York')).toBe('2026-12-27');
  expect(todayInZone(instant, 'UTC')).toBe('2026-12-27');
});

it('sorts reading order by known time, unknown time last, then submit sequence', () => {
  const ordered = [
    { time: '08:10', seq: 1 },
    { time: '08:10', seq: 3 },
    { time: '09:00', seq: 2 },
    { time: null, seq: 4 },
    { time: null, seq: 5 },
  ];
  expect(ordered.toReversed().toSorted(compareReadingOrder)).toStrictEqual(ordered);
  expect(compareReadingOrder(at(ordered, 0), at(ordered, 0))).toBe(0);
  expect(compareReadingOrder(at(ordered, 3), at(ordered, 4))).toBe(-1);
  expect(compareReadingOrder(at(ordered, 4), at(ordered, 3))).toBe(1);
  expect(compareReadingOrder(at(ordered, 0), at(ordered, 3))).toBe(-1);
  expect(compareReadingOrder(at(ordered, 3), at(ordered, 0))).toBe(1);
  expect(compareReadingOrder(at(ordered, 0), at(ordered, 2))).toBe(-1);
  expect(compareReadingOrder(at(ordered, 2), at(ordered, 0))).toBe(1);
});

it('sorts search results by date descending and reverse reading order within a day', () => {
  const ordered = [
    { day: '2026-12-27', time: null, seq: 3 },
    { day: '2026-12-27', time: '09:00', seq: 2 },
    { day: '2026-12-27', time: '08:10', seq: 4 },
    { day: '2026-12-27', time: '08:10', seq: 1 },
    { day: '2026-12-26', time: '23:00', seq: 5 },
  ];
  expect(ordered.toReversed().toSorted(compareSearchOrder)).toStrictEqual(ordered);
  expect(compareSearchOrder(at(ordered, 0), at(ordered, 0))).toBe(0);
  expect(compareSearchOrder(at(ordered, 0), at(ordered, 1))).toBe(-1);
  expect(compareSearchOrder(at(ordered, 1), at(ordered, 0))).toBe(1);
  expect(compareSearchOrder(at(ordered, 1), at(ordered, 2))).toBe(-1);
  expect(compareSearchOrder(at(ordered, 2), at(ordered, 1))).toBe(1);
  expect(compareSearchOrder(at(ordered, 2), at(ordered, 3))).toBeLessThan(0);
  expect(compareSearchOrder(at(ordered, 2), at(ordered, 4))).toBeLessThan(0);
  expect(compareSearchOrder(at(ordered, 4), at(ordered, 2))).toBeGreaterThan(0);
});
