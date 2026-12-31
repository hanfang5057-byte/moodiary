import { expect, it } from 'vite-plus/test';
import { onRequestGet } from './health.js';

it('responds to a health check without content', () => {
  const response = onRequestGet();
  expect(response.status).toBe(204);
  expect(response.body).toBeNull();
});
