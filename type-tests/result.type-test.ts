import type { Result } from '../src/shared/result.js';

declare const result: Result<number, string>;
// @ts-expect-error: Reading a success value requires narrowing the result first.
export type Invalid = typeof result.value;
// @ts-expect-error: The result discriminant is immutable.
result.ok = true;
