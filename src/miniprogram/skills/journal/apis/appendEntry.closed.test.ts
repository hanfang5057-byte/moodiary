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

it('keeps a provided retry key when the service base is not configured', async () => {
  const retryKey = 'op_' + '01'.repeat(16);
  const result = await appendEntry({
    day: '2026-12-28',
    time: '08:00',
    text: '早上去公园跑了五公里。',
    operation: retryKey,
  });
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { code: 'UNAVAILABLE', retryKey },
  });
  expect(result.content[0]?.text).toContain('本次调用未发送');
  expect(result.content[0]?.text).toContain('原记录结果尚未确认');
  expect(result.content[0]?.text).toContain(`原操作键：${retryKey}`);

  const malformed = await appendEntry({
    day: '2026-12-28',
    text: '早上去公园跑了五公里。',
    operation: 'op_bad',
  });
  expect(malformed.structuredContent?.retryKey).toBeUndefined();
  expect(malformed.content[0]?.text).not.toContain('op_bad');
});
