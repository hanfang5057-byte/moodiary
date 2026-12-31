import { afterEach, expect, it, vi } from 'vite-plus/test';
import { readP0DeviceLabel, readP0PageLayout } from './runtime.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('formats the recorded device and WeChat versions', () => {
  vi.stubGlobal('wx', {
    getAppBaseInfo: () => ({ version: '8.0.60', SDKVersion: '3.16.2' }),
    getDeviceInfo: () => ({
      platform: 'ios',
      system: 'iOS 19.0',
      model: 'iPhone 16 Pro',
    }),
  });
  expect(readP0DeviceLabel()).toBe('ios iOS 19.0 · iPhone 16 Pro · 微信 8.0.60 · 基础库 3.16.2');
});

it('reserves the header and keeps a usable minimum scroll height', () => {
  vi.stubGlobal('wx', {
    getWindowInfo: () => ({
      windowHeight: 844,
      statusBarHeight: 47,
      windowWidth: 390,
    }),
    getMenuButtonBoundingClientRect: () => ({ left: 290 }),
  });
  expect(readP0PageLayout()).toStrictEqual({
    statusBarHeight: 47,
    scrollHeight: 641,
    menuRightInset: 84,
  });

  vi.stubGlobal('wx', {
    getWindowInfo: () => ({
      windowHeight: 300,
      statusBarHeight: 30,
      windowWidth: 300,
    }),
    getMenuButtonBoundingClientRect: () => ({ left: 350 }),
  });
  expect(readP0PageLayout()).toStrictEqual({
    statusBarHeight: 30,
    scrollHeight: 200,
    menuRightInset: 0,
  });
});
