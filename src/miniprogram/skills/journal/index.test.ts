import { afterEach, expect, it, vi } from 'vite-plus/test';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('registers the journal append atomic interface in the independent skill package', async () => {
  const registerAPI = vi.fn<(name: string, handler: (...args: never[]) => unknown) => void>();
  const createSkill = vi.fn<() => { registerAPI: typeof registerAPI }>(() => ({ registerAPI }));
  vi.stubGlobal('wx', { modelContext: { createSkill } });
  await import('./index.js');
  expect(createSkill).toHaveBeenCalledWith('skills/journal');
  expect(registerAPI.mock.calls.map((call) => call[0])).toStrictEqual(['append_entry']);
});
