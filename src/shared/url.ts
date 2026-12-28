export function normalizeHttpsBase(value: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, '');
  return /^https:\/\/\S+$/.test(trimmed) ? trimmed : null;
}
