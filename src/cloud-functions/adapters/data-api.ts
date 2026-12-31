import { z } from 'zod';
import { errorCodeSchema, type ErrorCode } from '../../shared/errors.js';
import { err, ok, type Result } from '../../shared/result.js';

export interface DataApi {
  rpc(name: string, args: Readonly<Record<string, unknown>>): Promise<Result<unknown, ErrorCode>>;
}

export interface DataApiOptions {
  readonly baseUrl: string;
  readonly secretKey: string;
}

const remoteErrorSchema = z.object({ message: z.string() }).passthrough();

export function dataApiBase(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
}

async function readRemoteError(response: Response): Promise<ErrorCode | null> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  const parsed = remoteErrorSchema.safeParse(body);
  if (!parsed.success) {
    return null;
  }
  const code = errorCodeSchema.safeParse(parsed.data.message);
  return code.success ? code.data : null;
}

export function createDataApi(options: DataApiOptions): DataApi {
  const base = dataApiBase(options.baseUrl);
  return {
    async rpc(name, args) {
      let response: Response;
      try {
        response = await fetch(`${base}/rest/v1/rpc/${name}`, {
          method: 'POST',
          headers: {
            apikey: options.secretKey,
            Authorization: `Bearer ${options.secretKey}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(args),
        });
      } catch {
        return err('UNAVAILABLE');
      }
      if (!response.ok) {
        return err((await readRemoteError(response)) ?? 'UNAVAILABLE');
      }
      try {
        return ok(await response.json());
      } catch {
        return err('UNAVAILABLE');
      }
    },
  };
}

export function decodeRpc<T>(
  result: Result<unknown, ErrorCode>,
  schema: z.ZodType<T>,
): Result<T, ErrorCode> {
  if (!result.ok) {
    return err(result.error);
  }
  const parsed = schema.safeParse(result.value);
  return parsed.success ? ok(parsed.data) : err('UNAVAILABLE');
}
