import { z } from 'zod';
import { daySchema, timestampSchema } from '../datetime.js';

const opaqueIdSchema = z.string().min(1).max(128);

export const sessionRequestSchema = z.strictObject({
  code: z.string().min(1).max(512),
  mode: z.enum(['reader', 'writer']),
  proof: z.string().min(1).max(4096),
});

export type SessionRequest = z.infer<typeof sessionRequestSchema>;

export const sessionResponseSchema = z.strictObject({
  token: z.string().min(1).max(1024),
  expiresAt: timestampSchema,
  accountKey: opaqueIdSchema,
  zone: z.string().min(1).max(64),
  today: daySchema,
  writeEnabled: z.boolean(),
  revision: z.number().int().nonnegative(),
});

export type SessionResponse = z.infer<typeof sessionResponseSchema>;

export const accountResponseSchema = z.strictObject({
  today: daySchema,
  zone: z.string().min(1).max(64),
  displayName: z.string().max(128).nullable(),
  dayCount: z.number().int().nonnegative(),
  latestDay: daySchema.nullable(),
  writeEnabled: z.boolean(),
  revision: z.number().int().nonnegative(),
});

export type AccountResponse = z.infer<typeof accountResponseSchema>;

export const permissionRequestSchema = z.strictObject({
  enabled: z.boolean(),
  expectedRevision: z.number().int().nonnegative(),
  confirmation: z.string().min(1).max(4096),
});

export type PermissionRequest = z.infer<typeof permissionRequestSchema>;

export const permissionResponseSchema = z.strictObject({
  writeEnabled: z.boolean(),
  revision: z.number().int().nonnegative(),
});

export type PermissionResponse = z.infer<typeof permissionResponseSchema>;
