import { afterEach, expect, it, vi } from 'vite-plus/test';
import { readPageShellLayout } from './layout.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('reserves the capsule, status bar and bottom safe area for page shells', () => {
  vi.stubGlobal('wx', {
    getWindowInfo: () => ({
      windowHeight: 844,
      statusBarHeight: 47,
      windowWidth: 390,
      safeArea: { bottom: 810 },
    }),
    getMenuButtonBoundingClientRect: () => ({ left: 290, top: 51, height: 32 }),
  });
  expect(readPageShellLayout()).toStrictEqual({
    statusBarHeight: 47,
    navBarHeight: 44,
    menuRightInset: 108,
    safeAreaBottom: 34,
    contentHeight: 719,
    windowWidth: 390,
  });
});

it('clamps insets and content height on short or unusual viewports', () => {
  vi.stubGlobal('wx', {
    getWindowInfo: () => ({
      windowHeight: 300,
      statusBarHeight: 30,
      windowWidth: 300,
      safeArea: { bottom: 300 },
    }),
    getMenuButtonBoundingClientRect: () => ({ left: 350, top: 60, height: 40 }),
  });
  expect(readPageShellLayout()).toStrictEqual({
    statusBarHeight: 30,
    navBarHeight: 100,
    menuRightInset: 0,
    safeAreaBottom: 0,
    contentHeight: 200,
    windowWidth: 300,
  });
});
