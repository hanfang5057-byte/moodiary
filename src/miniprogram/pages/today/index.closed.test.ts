import { afterAll, expect, it, vi } from 'vite-plus/test';

vi.mock('../../config.js', () => ({
  SERVICE_API_BASE: null,
}));

interface TodayContext {
  data: { view: { phase: string; message: string } };
  setData(patch: { view: { phase: string; message: string } }): void;
}

let page:
  | {
      onLoad(this: TodayContext): Promise<void>;
    }
  | undefined;

vi.stubGlobal('Page', (options: { onLoad(this: TodayContext): Promise<void> }) => {
  page = options;
});
vi.stubGlobal('wx', {
  getWindowInfo: () => ({
    windowHeight: 844,
    statusBarHeight: 47,
    windowWidth: 390,
    safeArea: { bottom: 810 },
  }),
  getMenuButtonBoundingClientRect: () => ({ left: 290, top: 51, height: 32 }),
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it('explains that the service base is not configured', async () => {
  await import('./index.js');
  if (page === undefined) {
    throw new Error('today page was not registered');
  }
  const context: TodayContext = {
    data: {
      view: {
        phase: 'loading',
        message: '',
      },
    },
    setData(patch) {
      Object.assign(context.data, patch);
    },
  };
  await page.onLoad.call(context);
  expect(context.data.view.phase).toBe('blocked');
  expect(context.data.view.message).toContain('尚未配置服务地址');
});
