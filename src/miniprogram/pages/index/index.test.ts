import { afterAll, expect, it, vi } from 'vite-plus/test';
import type { FontPresetId } from '../../theme.js';
import type { P0Entry } from './sample.js';

interface IndexPageData {
  entries: readonly P0Entry[];
  presetId: FontPresetId;
  fontSize: number;
  lineHeight: number;
  textStyle: string;
  showLines: boolean;
  deviceLabel: string;
  statusBarHeight: number;
  scrollHeight: number;
  menuRightInset: number;
}

interface IndexContext {
  data: IndexPageData;
  setData(patch: Partial<IndexPageData>): void;
  applyPreset(id: FontPresetId): void;
}

interface IndexPageOptions {
  data: IndexPageData;
  onLoad(this: IndexContext): void;
  useSmall(this: IndexContext): void;
  useStandard(this: IndexContext): void;
  useLarge(this: IndexContext): void;
  useXLarge(this: IndexContext): void;
  toggleLines(this: IndexContext): void;
  applyPreset(this: IndexContext, id: FontPresetId): void;
}

afterAll(() => {
  vi.unstubAllGlobals();
});

it('applies each reader preference and populates the P0 runtime line', async () => {
  let page: IndexPageOptions | undefined;
  vi.stubGlobal('Page', (options: IndexPageOptions) => {
    page = options;
  });
  vi.stubGlobal('wx', {
    getWindowInfo: () => ({ windowHeight: 844, statusBarHeight: 47, windowWidth: 390 }),
    getMenuButtonBoundingClientRect: () => ({ left: 290 }),
    getAppBaseInfo: () => ({ version: '8.0.60', SDKVersion: '3.16.2' }),
    getDeviceInfo: () => ({
      platform: 'ios',
      system: 'iOS 19.0',
      model: 'iPhone 16 Pro',
    }),
  });
  await import('./index.js');
  if (page === undefined) {
    throw new Error('index page was not registered');
  }
  const registered = page;
  const context: IndexContext = {
    data: { ...registered.data },
    setData(patch) {
      Object.assign(context.data, patch);
    },
    applyPreset(id) {
      registered.applyPreset.call(context, id);
    },
  };

  expect(context.data.entries).toHaveLength(200);
  registered.onLoad.call(context);
  expect(context.data).toMatchObject({
    deviceLabel: 'ios iOS 19.0 · iPhone 16 Pro · 微信 8.0.60 · 基础库 3.16.2',
    statusBarHeight: 47,
    scrollHeight: 641,
    menuRightInset: 84,
  });

  registered.useSmall.call(context);
  expect(context.data).toMatchObject({ presetId: 'small', fontSize: 15, lineHeight: 25 });
  expect(context.data.textStyle).toContain('transparent 24px');
  registered.useStandard.call(context);
  expect(context.data).toMatchObject({
    presetId: 'standard',
    fontSize: 17,
    lineHeight: 29,
  });
  registered.useLarge.call(context);
  expect(context.data).toMatchObject({ presetId: 'large', fontSize: 20, lineHeight: 34 });
  registered.useXLarge.call(context);
  expect(context.data).toMatchObject({
    presetId: 'xlarge',
    fontSize: 23,
    lineHeight: 39,
  });
  registered.toggleLines.call(context);
  expect(context.data.showLines).toBe(false);
  expect(context.data.textStyle).not.toContain('background-image');
  registered.toggleLines.call(context);
  expect(context.data.showLines).toBe(true);
  expect(context.data.textStyle).toContain('background-image');
});
