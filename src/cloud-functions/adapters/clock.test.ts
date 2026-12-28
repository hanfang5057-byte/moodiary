import { expect, it } from 'vite-plus/test';
import { systemClock } from './clock.js';

it('formats the system clock as UTC timestamps', () => {
  expect(systemClock.toUtcIso(0)).toBe('1970-01-01T00:00:00.000Z');
  expect(systemClock.toUtcIso(1798389000000)).toBe('2026-12-27T16:30:00.000Z');
  expect(Number.isInteger(systemClock.nowMs())).toBe(true);
  expect(Number.isFinite(systemClock.nowMs())).toBe(true);
});
