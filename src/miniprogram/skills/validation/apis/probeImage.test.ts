import { afterEach, expect, it, vi } from 'vite-plus/test';
import { probeImage } from './probeImage.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('rejects a missing or whitespace-only image path without touching the file system', async () => {
  const getImageInfo = vi.fn<() => void>();
  vi.stubGlobal('wx', { getImageInfo });
  expect(await probeImage()).toStrictEqual({
    isError: true,
    content: [{ type: 'text', text: '本轮没有可读取的图片路径，请附上图片后再检查。' }],
    structuredContent: { available: false },
  });
  expect(await probeImage({ imagePath: '   ' })).toMatchObject({ isError: true });
  expect(getImageInfo).not.toHaveBeenCalled();
});

it('reports a readable temporary image file', async () => {
  vi.stubGlobal('wx', {
    getImageInfo: (options: {
      src: string;
      success: (result: {
        width: number;
        height: number;
        type: string;
        orientation: string;
      }) => void;
    }) => {
      expect(options.src).toBe('wxfile://tmp/photo.jpg');
      options.success({
        width: 1080,
        height: 810,
        type: 'jpeg',
        orientation: 'up',
      });
    },
  });
  expect(await probeImage({ imagePath: ' wxfile://tmp/photo.jpg ' })).toStrictEqual({
    isError: false,
    content: [{ type: 'text', text: '图片临时文件可读取：jpeg，1080 × 810，方向 up。' }],
    structuredContent: {
      available: true,
      width: 1080,
      height: 810,
      type: 'jpeg',
      orientation: 'up',
    },
  });
});

it('turns a file read failure into a non-fatal media error', async () => {
  vi.stubGlobal('wx', {
    getImageInfo: (options: { fail: (result: { errMsg: string }) => void }) => {
      options.fail({ errMsg: 'getImageInfo:fail file not found' });
    },
  });
  expect(await probeImage({ imagePath: 'wxfile://tmp/missing.jpg' })).toStrictEqual({
    isError: true,
    content: [{ type: 'text', text: '图片临时文件不可读取：getImageInfo:fail file not found' }],
    structuredContent: { available: false },
  });
});
