import { normalizeHttpsBase } from '../shared/url.js';

declare const LITTLE_DAYS_BUILD_API_BASE: string;

export function resolveServiceApiBase(value: string): string | null {
  return normalizeHttpsBase(value);
}

export const SERVICE_API_BASE: string | null = resolveServiceApiBase(LITTLE_DAYS_BUILD_API_BASE);
