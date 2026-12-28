import { z } from 'zod';
import { normalizeHttpsBase } from './url.js';

export const p0IdentityResponseSchema = z
  .object({
    accountKey: z.string().regex(/^[0-9a-f]{64}$/),
    observedHeaderNames: z.array(z.string().min(1)),
    sourceProof: z.literal('unverified'),
  })
  .strict();

export type P0IdentityResponse = z.infer<typeof p0IdentityResponseSchema>;

export const p0TransactionResponseSchema = z
  .object({
    committed: z.literal(2),
    rolledBack: z.literal(0),
    cleanedUp: z.literal(2),
  })
  .strict();

export type P0TransactionResponse = z.infer<typeof p0TransactionResponseSchema>;

export function normalizeP0ApiBase(value: string): string | null {
  return normalizeHttpsBase(value);
}
