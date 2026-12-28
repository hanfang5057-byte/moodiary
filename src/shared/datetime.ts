import { z } from 'zod';

export const DEFAULT_TIME_ZONE = 'Asia/Shanghai';

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function monthLength(month: number, year: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

export function isValidDay(value: string): boolean {
  const match = DAY_PATTERN.exec(value);
  if (match === null) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  return day <= monthLength(month, year);
}

export const daySchema = z.string().refine(isValidDay, { message: 'invalid calendar day' });

export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, {
  message: 'invalid time',
});

export const monthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'invalid month' })
  .refine((value) => isValidDay(`${value}-01`), { message: 'invalid calendar month' });

export const versionSchema = z.string().regex(/^v_(0|[1-9]\d*)$/, {
  message: 'invalid version',
});

export const timestampSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, {
  message: 'invalid UTC timestamp',
});

export function formatVersion(sequence: number): string {
  return `v_${sequence}`;
}

export function versionSequence(version: string): number {
  return Number(version.slice(2));
}

export function todayInZone(nowMs: number, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(nowMs);
}

export interface ReadingKey {
  readonly time: string | null;
  readonly seq: number;
}

export function compareReadingOrder(left: ReadingKey, right: ReadingKey): number {
  if (left.time === right.time) {
    return left.seq - right.seq;
  }
  if (left.time === null) {
    return 1;
  }
  if (right.time === null) {
    return -1;
  }
  return left.time < right.time ? -1 : 1;
}

export interface SearchKey extends ReadingKey {
  readonly day: string;
}

export function compareSearchOrder(left: SearchKey, right: SearchKey): number {
  if (left.day !== right.day) {
    return left.day > right.day ? -1 : 1;
  }
  if (left.time !== right.time) {
    if (left.time === null) {
      return -1;
    }
    if (right.time === null) {
      return 1;
    }
    return left.time > right.time ? -1 : 1;
  }
  return right.seq - left.seq;
}
