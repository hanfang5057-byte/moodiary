import { expect, it, vi } from 'vite-plus/test';

vi.mock('../../reader/history.js', () => ({
  registerPage: (options: unknown) => options,
}));
vi.mock('../../layout.js', () => ({
  readPageShellLayout: () => ({ contentHeight: 667, windowWidth: 390 }),
}));

import { INFO_CONTENT, page, type InfoType } from './index.js';

function mount() {
  const data = structuredClone(page.data);
  return {
    ...page,
    data,
    setData(patch: Partial<typeof page.data>) {
      Object.assign(data, patch);
    },
  };
}

it('renders every information page and falls back to the guide', () => {
  const types: readonly InfoType[] = ['guide', 'privacy', 'help', 'about'];
  for (const type of types) {
    const context = mount();
    context.onLoad({ type });
    expect(context.data).toMatchObject(INFO_CONTENT[type]);
    expect(context.data.height).toBe(667);
  }
  const fallback = mount();
  fallback.onLoad({ type: 'unknown' });
  expect(fallback.data).toMatchObject(INFO_CONTENT.guide);
  const empty = mount();
  empty.onLoad({});
  expect(empty.data).toMatchObject(INFO_CONTENT.guide);
});
