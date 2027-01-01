import { clearReaderSession } from './api-state.js';
import { afterAll, expect, it, vi } from 'vite-plus/test';
import './app.js';
import './pages/index/index.js';
import './pages/diag/index.js';

const registrations = vi.hoisted(() => {
  const calls: [string, unknown][] = [];
  vi.stubGlobal('App', (options: unknown) => calls.push(['app', options]));
  vi.stubGlobal('Page', (options: unknown) => calls.push(['page', options]));
  return calls;
});
afterAll(() => {
  vi.unstubAllGlobals();
});
it('registers the application, reader sample and diagnostics pages', () => {
  expect(registrations.map(([kind]) => kind)).toStrictEqual(['app', 'page', 'page']);
  expect(registrations[0]).toStrictEqual(['app', { onHide: clearReaderSession }]);
});
