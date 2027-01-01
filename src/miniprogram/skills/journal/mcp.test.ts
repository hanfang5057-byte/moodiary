import { expect, it, vi } from 'vite-plus/test';
import mcp from './mcp.json' with { type: 'json' };
import { APPEND_TEXT_MAX_CODE_POINTS } from '../../../shared/limits.js';
import { appendToolInputSchema } from './apis/appendEntry.js';

vi.mock('../../config.js', () => ({ SERVICE_API_BASE: null }));

it('keeps the append_entry declaration aligned with the runtime schema and platform limits', () => {
  const api = mcp.apis[0];
  expect(api?.name).toBe('append_entry');
  expect(api?.inputSchema.required).toStrictEqual(['text']);
  expect(api?.inputSchema.additionalProperties).toBe(false);
  expect(new Set(Object.keys(api?.inputSchema.properties ?? {}))).toStrictEqual(
    new Set(Object.keys(appendToolInputSchema.shape)),
  );
  expect(api?.inputSchema.properties.text.minLength).toBe(1);
  expect(api?.inputSchema.properties.text.maxLength).toBe(APPEND_TEXT_MAX_CODE_POINTS);
  expect(api?.inputSchema.properties.text.pattern).toBe('\\S');
  expect(api?.inputSchema.properties.day.pattern).toBe('^\\d{4}-\\d{2}-\\d{2}$');
  expect(api?.inputSchema.properties.time.pattern).toBe('^([01][0-9]|2[0-3]):[0-5][0-9]$');
  expect(api?.inputSchema.properties.operation.pattern).toBe('^(?:new|op_[0-9a-f]{32})$');

  const properties = api?.inputSchema.properties ?? {};
  const imageSlots = Object.entries(properties).filter(([name]) => /^image[1-9]$/.test(name));
  const fileSlots = Object.entries(properties).filter(([name]) => /^file[1-9]$/.test(name));
  expect(imageSlots).toHaveLength(9);
  expect(fileSlots).toHaveLength(9);
  for (const [, schema] of imageSlots) {
    expect(schema).toMatchObject({ type: 'string', format: 'image' });
  }
  for (const [, schema] of fileSlots) {
    expect(schema).toMatchObject({ type: 'string', format: 'file' });
  }

  const path = api?.outputSchema.properties.path;
  expect(path?.format).toBe('page-link');
  expect(path?.['x-link-text-field']).toBe('linkText');
  expect(api?.outputSchema.properties.linkText?.type).toBe('string');
  expect(api?.outputSchema.oneOf).toStrictEqual([
    { required: ['entryId', 'day'] },
    { required: ['code', 'retryable'] },
  ]);
});
