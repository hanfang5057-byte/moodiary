import { expect, it } from 'vite-plus/test';
import { resolveServiceApiBase } from './config.js';

it('normalizes the build-time service base and rejects missing or insecure URLs', () => {
  expect(resolveServiceApiBase('https://api.example.test/')).toBe('https://api.example.test');
  expect(resolveServiceApiBase('http://api.example.test')).toBeNull();
  expect(resolveServiceApiBase('   ')).toBeNull();
});
