import { afterAll, expect, it, vi } from 'vite-plus/test';
import { buildThemeVariables } from '../../theme.js';

interface ShellData {
  themeStyle: string;
  statusBarHeight: number;
  navBarHeight: number;
  menuRightInset: number;
  safeAreaBottom: number;
}

interface ShellContextData extends ShellData {
  backUrl: string;
}

interface ShellContext {
  data: ShellContextData;
  setData(patch: Partial<ShellContextData>): void;
}

interface ShellOptions {
  properties: {
    readonly title: { readonly type: unknown; readonly value: string };
    readonly showBack: { readonly type: unknown; readonly value: boolean };
    readonly backLabel: { readonly type: unknown; readonly value: string };
    readonly backUrl: { readonly type: unknown; readonly value: string };
  };
  data: ShellData;
  lifetimes: {
    attached(this: ShellContext): void;
  };
  methods: {
    goBack(this: ShellContext): Promise<void> | void;
  };
}

let component: ShellOptions | undefined;
let stackLength = 2;
const navigateBack = vi.fn<(options: { delta: number }) => void>();
const reLaunch = vi.fn<(options: { url: string }) => void>();

vi.stubGlobal('Component', (options: ShellOptions) => {
  component = options;
});
vi.stubGlobal('getCurrentPages', () => Array.from({ length: stackLength }, () => ({})));
vi.stubGlobal('wx', {
  getWindowInfo: () => ({
    windowHeight: 844,
    statusBarHeight: 47,
    windowWidth: 390,
    safeArea: { bottom: 810 },
  }),
  getMenuButtonBoundingClientRect: () => ({ left: 290, top: 51, height: 32 }),
  navigateBack,
  reLaunch,
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it('registers a Skyline shell with theme variables, safe areas and fallback navigation', async () => {
  await import('./index.js');
  if (component === undefined) {
    throw new Error('page shell component was not registered');
  }
  const registered = component;
  expect(registered.properties.title.value).toBe('');
  expect(registered.properties.showBack.value).toBe(false);
  expect(registered.properties.backLabel.value).toBe('返回');
  expect(registered.properties.backUrl.value).toBe('/pages/index/index');
  expect(registered.data.themeStyle).toBe(buildThemeVariables());

  const context: ShellContext = {
    data: {
      ...registered.data,
      backUrl: '/pages/index/index',
    },
    setData(patch) {
      Object.assign(context.data, patch);
    },
  };
  registered.lifetimes.attached.call(context);
  expect(context.data).toMatchObject({
    themeStyle: buildThemeVariables(),
    statusBarHeight: 47,
    navBarHeight: 44,
    menuRightInset: 108,
    safeAreaBottom: 34,
  });

  await registered.methods.goBack.call(context);
  expect(navigateBack).toHaveBeenCalledWith({ delta: 1 });
  expect(reLaunch).not.toHaveBeenCalled();

  stackLength = 1;
  await registered.methods.goBack.call(context);
  expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' });
});
