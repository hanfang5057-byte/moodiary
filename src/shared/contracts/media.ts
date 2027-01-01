import { z } from 'zod';
import { MAX_MEDIA_DIMENSION, MAX_MEDIA_DURATION_MS, MAX_MEDIA_PIXELS } from '../limits.js';

export const mediaIdSchema = z.string().min(1).max(128);

export const mediaVariantSchema = z.enum(['thumb', 'original']);
export type MediaVariant = z.infer<typeof mediaVariantSchema>;

export const mediaFileQuerySchema = z.strictObject({
  id: mediaIdSchema,
  variant: mediaVariantSchema,
});

export type MediaFileQuery = z.infer<typeof mediaFileQuerySchema>;

export const baseMediaShape = {
  id: mediaIdSchema,
  name: z.string().min(1).max(255),
  mime: z.string().min(1).max(255),
  bytes: z.number().int().positive(),
  hasThumb: z.boolean(),
};

const dimensionSchema = z.number().int().positive().max(MAX_MEDIA_DIMENSION);
const durationSchema = z.number().int().nonnegative().max(MAX_MEDIA_DURATION_MS);
const withinPixelBudget = (value: { readonly width: number; readonly height: number }) =>
  value.width * value.height <= MAX_MEDIA_PIXELS;

export const imageMediaSchema = z
  .strictObject({
    ...baseMediaShape,
    kind: z.literal('image'),
    width: dimensionSchema,
    height: dimensionSchema,
  })
  .refine(withinPixelBudget, { message: 'invalid pixel budget' });

export const videoMediaSchema = z
  .strictObject({
    ...baseMediaShape,
    kind: z.literal('video'),
    width: dimensionSchema,
    height: dimensionSchema,
    durationMs: durationSchema,
  })
  .refine(withinPixelBudget, { message: 'invalid pixel budget' });

export const audioMediaSchema = z.strictObject({
  ...baseMediaShape,
  kind: z.literal('audio'),
  durationMs: durationSchema,
});

export const fileMediaSchema = z.strictObject({
  ...baseMediaShape,
  kind: z.literal('file'),
});

export const mediaSchema = z.union([
  imageMediaSchema,
  videoMediaSchema,
  audioMediaSchema,
  fileMediaSchema,
]);

export type Media = z.infer<typeof mediaSchema>;
