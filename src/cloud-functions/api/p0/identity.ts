import { createHmac } from 'node:crypto';
import { z } from 'zod';

const requestSchema = z
  .object({
    code: z.string().min(1).max(512),
  })
  .strict();

const configSchema = z.object({
  WECHAT_APP_ID: z.string().min(1),
  WECHAT_APP_SECRET: z.string().min(1),
  P0_ACCOUNT_KEY_SECRET: z.string().min(1),
});

const wechatReplySchema = z
  .object({
    openid: z.string().min(1).optional(),
    errcode: z.number().optional(),
  })
  .passthrough();

interface IdentityContext {
  readonly request: Request;
  readonly env: Readonly<Record<string, string | undefined>>;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function failure(code: string, status: number): Response {
  return json({ error: { code, retryable: false } }, status);
}

export async function onRequestPost(context: IdentityContext): Promise<Response> {
  const { request, env } = context;
  if (env['P0_DIAGNOSTICS'] !== 'true') {
    return failure('P0_DIAGNOSTICS_DISABLED', 404);
  }
  const config = configSchema.safeParse(env);
  if (!config.success) {
    return failure('P0_CONFIG_MISSING', 500);
  }

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return failure('INVALID_INPUT', 400);
  }
  const parsedInput = requestSchema.safeParse(input);
  if (!parsedInput.success) {
    return failure('INVALID_INPUT', 400);
  }

  const loginUrl = new URL('https://api.weixin.qq.com/sns/jscode2session');
  loginUrl.searchParams.set('appid', config.data.WECHAT_APP_ID);
  loginUrl.searchParams.set('secret', config.data.WECHAT_APP_SECRET);
  loginUrl.searchParams.set('js_code', parsedInput.data.code);
  loginUrl.searchParams.set('grant_type', 'authorization_code');

  let upstream: Response;
  try {
    upstream = await fetch(loginUrl);
  } catch {
    return failure('UNAVAILABLE', 502);
  }
  if (!upstream.ok) {
    return failure('UNAVAILABLE', 502);
  }
  let reply: unknown;
  try {
    reply = await upstream.json();
  } catch {
    return failure('WECHAT_LOGIN_FAILED', 502);
  }
  const parsedReply = wechatReplySchema.safeParse(reply);
  if (!parsedReply.success || parsedReply.data.openid === undefined) {
    return failure('WECHAT_LOGIN_FAILED', 502);
  }

  const accountKey = createHmac('sha256', config.data.P0_ACCOUNT_KEY_SECRET)
    .update(`${config.data.WECHAT_APP_ID}:${parsedReply.data.openid}`)
    .digest('hex');
  const observedHeaderNames = [...new Set(request.headers.keys())]
    .map((name) => name.toLowerCase())
    .toSorted();
  return json({
    accountKey,
    observedHeaderNames,
    sourceProof: 'unverified',
  });
}
