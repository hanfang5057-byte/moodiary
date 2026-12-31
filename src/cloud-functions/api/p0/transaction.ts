import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const configSchema = z.object({
  MY_PG_URL: z.string().min(1),
  MY_PG_SECRET_KEY: z.string().min(1),
});

interface TransactionContext {
  readonly env: Readonly<Record<string, string | undefined>>;
}

interface RpcSuccess {
  readonly ok: true;
  readonly data: unknown;
}

interface RpcFailure {
  readonly ok: false;
  readonly code: string;
}

type RpcResult = RpcSuccess | RpcFailure;

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function failure(code: string, status: number): Response {
  return json({ error: { code, retryable: false } }, status);
}

function dataApiBase(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
}

async function rpc(
  base: string,
  secretKey: string,
  name: string,
  args: Readonly<Record<string, unknown>>,
): Promise<RpcResult> {
  let response: Response;
  try {
    response = await fetch(`${base}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: secretKey,
        Authorization: `Bearer ${secretKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
  } catch {
    return { ok: false, code: 'DATABASE_UNAVAILABLE' };
  }
  if (!response.ok) {
    return { ok: false, code: 'DATABASE_REQUEST_FAILED' };
  }
  try {
    return { ok: true, data: await response.json() };
  } catch {
    return { ok: false, code: 'DATABASE_RESPONSE_INVALID' };
  }
}

function isExpected(result: RpcResult, expected: number): boolean {
  return result.ok && result.data === expected;
}

export async function onRequestPost(context: TransactionContext): Promise<Response> {
  const { env } = context;
  if (env['P0_DIAGNOSTICS'] !== 'true') {
    return failure('P0_DIAGNOSTICS_DISABLED', 404);
  }
  const config = configSchema.safeParse(env);
  if (!config.success) {
    return failure('P0_CONFIG_MISSING', 500);
  }
  const base = dataApiBase(config.data.MY_PG_URL);
  const secretKey = config.data.MY_PG_SECRET_KEY;
  const batch = randomUUID();

  const committed = await rpc(base, secretKey, 'p0_tx_probe_run', {
    p_batch: batch,
    p_should_fail: false,
  });
  if (!isExpected(committed, 2)) {
    return failure('P0_TX_COMMIT_FAILED', 502);
  }

  const forcedFailure = await rpc(base, secretKey, 'p0_tx_probe_run', {
    p_batch: batch,
    p_should_fail: true,
  });
  if (forcedFailure.ok) {
    return failure('P0_TX_ROLLBACK_MISSING', 502);
  }

  const count = await rpc(base, secretKey, 'p0_tx_probe_count', { p_batch: batch });
  if (!isExpected(count, 2)) {
    return failure('P0_TX_ROLLBACK_FAILED', 502);
  }

  const cleanedUp = await rpc(base, secretKey, 'p0_tx_probe_cleanup', { p_batch: batch });
  if (!isExpected(cleanedUp, 2)) {
    return failure('P0_TX_CLEANUP_FAILED', 502);
  }

  return json({ committed: 2, rolledBack: 0, cleanedUp: 2 });
}
