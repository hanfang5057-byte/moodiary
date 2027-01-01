import { expect, it, vi } from 'vite-plus/test';

it('纸张组件接受最小高度和无侧边距布局', async () => {
  const register = vi.fn<(options: unknown) => void>();
  vi.stubGlobal('Component', register);
  try {
    await import('./index.js');
    expect(register).toHaveBeenCalledWith({
      properties: { minHeight: Number, flush: Boolean },
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
