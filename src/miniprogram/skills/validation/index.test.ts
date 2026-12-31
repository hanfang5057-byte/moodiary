import { afterEach, expect, it, vi } from 'vite-plus/test';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('registers every P0 atomic interface in the independent skill package', async () => {
  const registerAPI = vi.fn<(name: string, handler: (...args: never[]) => unknown) => void>();
  const createSkill = vi.fn<() => { registerAPI: typeof registerAPI }>(() => ({ registerAPI }));
  vi.stubGlobal('wx', { modelContext: { createSkill } });
  await import('./index.js');
  expect(createSkill).toHaveBeenCalledWith('skills/validation');
  expect(registerAPI.mock.calls.map((call) => call[0])).toStrictEqual([
    'probeRuntime',
    'probeImage',
    'probeAccount',
  ]);
});
