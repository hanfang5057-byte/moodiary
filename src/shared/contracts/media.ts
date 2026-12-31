import { z } from 'zod';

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

export const imageMediaSchema = z.strictObject({
  ...baseMediaShape,
  kind: z.literal('image'),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export const videoMediaSchema = z.strictObject({
  ...baseMediaShape,
  kind: z.literal('video'),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  durationMs: z.number().int().nonnegative(),
});

export const audioMediaSchema = z.strictObject({
  ...baseMediaShape,
  kind: z.literal('audio'),
  durationMs: z.number().int().nonnegative(),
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
