export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;
export const APPEND_TEXT_MAX_CODE_POINTS = 5000;
export const SEARCH_QUERY_MAX_CODE_POINTS = 100;
export const MAX_MEDIA_PER_ENTRY = 9;
export const MAX_MEDIA_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_MEDIA_MULTIPART_OVERHEAD_BYTES = 64 * 1024;
export const MAX_MEDIA_NAME_CODE_POINTS = 255;
export const MAX_MEDIA_DIMENSION = 16_384;
export const MAX_MEDIA_PIXELS = 100_000_000;
export const MAX_MEDIA_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
export const MEDIA_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const ALLOWED_MEDIA_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'video/mp4',
  'audio/mp4',
  'application/pdf',
] as const;
export const MAX_IDEMPOTENCY_KEY_CODE_POINTS = 128;
export const MAX_TOKEN_CODE_POINTS = 512;
