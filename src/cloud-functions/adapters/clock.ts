import type { Clock } from '../ports.js';

export const systemClock: Clock = {
  nowMs: () => Date.now(),
  toUtcIso: (ms) => new Date(ms).toISOString(),
};
