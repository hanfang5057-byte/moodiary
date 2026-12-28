import { afterAll, expect, it, vi } from 'vite-plus/test';
import { appendEntry } from './appendEntry.js';

vi.mock('../../../config.js', () => ({ SERVICE_API_BASE: null }));

afterAll(() => {
  vi.unstubAllGlobals();
});

it('refuses to submit when the service base is not configured', async () => {
  const result = await appendEntry({
    day: '2026-12-28',
    time: '08:00',
    text: '早上去公园跑了五公里。',
  });
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { code: 'UNAVAILABLE', retryable: true },
  });
  expect(result.content[0]?.text).toContain('服务地址尚未配置');
});
