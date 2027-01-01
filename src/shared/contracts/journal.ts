import { z } from 'zod';
import {
  APPEND_TEXT_MAX_CODE_POINTS,
  MAX_MEDIA_PER_ENTRY,
  SEARCH_QUERY_MAX_CODE_POINTS,
} from '../limits.js';
import { daySchema, timeSchema, timestampSchema, versionSchema } from '../datetime.js';
import { mediaIdSchema, mediaSchema, type Media } from './media.js';

export const entryIdSchema = z.string().min(1).max(128);
export const cursorSchema = z.string().min(1).max(2048);

export { mediaIdSchema, mediaSchema, type Media };

export const entrySchema = z.strictObject({
  entryId: entryIdSchema,
  day: daySchema,
  time: timeSchema.nullable(),
  text: z.string().min(1),
  recordedAt: timestampSchema,
  media: z.array(mediaSchema),
});

export type Entry = z.infer<typeof entrySchema>;

export const appendEntryRequestSchema = z.strictObject({
  day: daySchema.optional(),
  time: timeSchema.nullable().optional(),
  text: z
    .string()
    .trim()
    .refine(
      (value) => {
        const length = Array.from(value).length;
        return length >= 1 && length <= APPEND_TEXT_MAX_CODE_POINTS;
      },
      { message: 'invalid text length' },
    ),
  mediaIds: z
    .array(mediaIdSchema)
    .max(MAX_MEDIA_PER_ENTRY)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'duplicate media id' }),
});

export type AppendEntryRequest = z.infer<typeof appendEntryRequestSchema>;

export const appendEntryResponseSchema = z.strictObject({
  entryId: entryIdSchema,
  day: daySchema,
  recordedAt: timestampSchema,
  version: versionSchema,
});

export type AppendEntryResponse = z.infer<typeof appendEntryResponseSchema>;

export const searchQuerySchema = z
  .string()
  .trim()
  .refine(
    (value) => {
      const length = Array.from(value).length;
      return length >= 1 && length <= SEARCH_QUERY_MAX_CODE_POINTS;
    },
    { message: 'invalid query length' },
  );
