import { afterEach, expect, it, vi } from 'vite-plus/test';
import { probeRuntime } from './probeRuntime.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('returns the runtime details without requiring a visible page', () => {
  vi.stubGlobal('wx', {
    getAppBaseInfo: () => ({
      version: '8.0.60',
      SDKVersion: '3.16.2',
      language: 'zh_CN',
    }),
    getDeviceInfo: () => ({
      platform: 'android',
      system: 'Android 16',
      model: 'Pixel 9',
    }),
    getWindowInfo: () => ({
      windowWidth: 412,
      windowHeight: 915,
    }),
  });
  expect(probeRuntime()).toStrictEqual({
    isError: false,
    content: [
      {
        type: 'text',
        text: '运行环境：android Android 16，Pixel 9，微信 8.0.60，基础库 3.16.2。',
      },
    ],
    structuredContent: {
      platform: 'android',
      system: 'Android 16',
      model: 'Pixel 9',
      wechatVersion: '8.0.60',
      sdkVersion: '3.16.2',
      language: 'zh_CN',
      windowWidth: 412,
      windowHeight: 915,
    },
  });
});
