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

it('only describes capabilities that the current app and journal skill support', () => {
  const privacy = INFO_CONTENT.privacy;
  expect(privacy.sections.map((section) => section.heading)).toContain('写入由你发起');
  expect(privacy.sections.find((section) => section.heading === '写入由你发起')?.body).toBe(
    '只有你明确要求记录时，小微才会写入新的记录；\n小程序内不提供编辑入口。',
  );
  expect(privacy.finalHeading).toBe('删除与导出');
  expect(privacy.finalBody).toBe('当前版本暂不支持删除或导出日记；\n后续如开放会在此说明。');
  expect(privacy.finalBody).not.toContain('小微');
  expect(INFO_CONTENT.guide.finalBody).toContain('等小微提示保存成功后');
  expect(INFO_CONTENT.help.finalBody).toBe(
    '当前版本暂未开放反馈入口；\n可以先查看使用指南，了解记录方式。',
  );
});
