import { z } from 'zod';
import { daySchema, monthSchema, versionSchema } from '../datetime.js';
import { MAX_PAGE_SIZE } from '../limits.js';
import { cursorSchema, entryIdSchema, entrySchema, searchQuerySchema } from './journal.js';

const limitSchema = z.number().int().min(1).max(MAX_PAGE_SIZE);

export const monthRequestSchema = z.strictObject({
  month: monthSchema,
});

export type MonthRequest = z.infer<typeof monthRequestSchema>;

export const monthDaySchema = z.strictObject({
  day: daySchema,
  count: z.number().int().positive(),
});

export const monthResponseSchema = z.strictObject({
  days: z.array(monthDaySchema),
});

export type MonthResponse = z.infer<typeof monthResponseSchema>;

export const dayReadRequestSchema = z
  .strictObject({
    day: daySchema,
    anchorId: entryIdSchema.optional(),
    cursor: cursorSchema.optional(),
    limit: limitSchema.optional(),
  })
  .refine((value) => value.anchorId === undefined || value.cursor === undefined, {
    message: 'anchorId and cursor are mutually exclusive',
  });

export type DayReadRequest = z.infer<typeof dayReadRequestSchema>;

export const dayReadResponseSchema = z.strictObject({
  items: z.array(entrySchema),
  total: z.number().int().nonnegative(),
  version: versionSchema,
  before: cursorSchema.nullable(),
  after: cursorSchema.nullable(),
});

export type DayReadResponse = z.infer<typeof dayReadResponseSchema>;

export const dayChangesRequestSchema = z.strictObject({
  day: daySchema,
  sinceVersion: versionSchema,
});

export type DayChangesRequest = z.infer<typeof dayChangesRequestSchema>;

export const dayChangesResponseSchema = z.strictObject({
  addedCount: z.number().int().nonnegative(),
  firstAddedId: entryIdSchema.nullable(),
  version: versionSchema,
});

export type DayChangesResponse = z.infer<typeof dayChangesResponseSchema>;

export const searchRequestSchema = z.strictObject({
  query: searchQuerySchema,
  cursor: cursorSchema.optional(),
  limit: limitSchema.optional(),
});

export type SearchRequest = z.infer<typeof searchRequestSchema>;

export const searchResponseSchema = z.strictObject({
  items: z.array(entrySchema),
  next: cursorSchema.nullable(),
});

export type SearchResponse = z.infer<typeof searchResponseSchema>;
