import { z } from 'zod';
import { daySchema, timeSchema } from '../../../shared/datetime.js';
import type { ErrorCode } from '../../../shared/errors.js';
import type { Result } from '../../../shared/result.js';

const payloadBase = {
  accountKey: z.string().min(1).max(128),
  snapshotSeq: z.number().int().nonnegative(),
  time: timeSchema.nullable(),
  seq: z.number().int().nonnegative(),
};

export const dayCursorPayloadSchema = z.strictObject({
  kind: z.literal('day'),
  day: daySchema,
  direction: z.enum(['before', 'after']),
  ...payloadBase,
});

export const searchCursorPayloadSchema = z.strictObject({
  kind: z.literal('search'),
  filterHash: z.string().regex(/^[0-9a-f]{64}$/),
  day: daySchema,
  ...payloadBase,
});

export const cursorPayloadSchema = z.discriminatedUnion('kind', [
  dayCursorPayloadSchema,
  searchCursorPayloadSchema,
]);

export type CursorPayload = z.infer<typeof cursorPayloadSchema>;
export type DayCursorPayload = z.infer<typeof dayCursorPayloadSchema>;
export type SearchCursorPayload = z.infer<typeof searchCursorPayloadSchema>;

export interface CursorCodec {
  sign(payload: CursorPayload): string;
  verify(token: string): Result<CursorPayload, ErrorCode>;
  filterHash(value: string): string;
}
