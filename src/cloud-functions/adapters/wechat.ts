import { z } from 'zod';
import { err, ok } from '../../shared/result.js';
import type { WeChatIdentity } from '../modules/identity/index.js';

const loginReplySchema = z
  .object({
    openid: z.string().min(1).optional(),
    errcode: z.number().optional(),
  })
  .passthrough();

export interface WeChatIdentityOptions {
  readonly appId: string;
  readonly appSecret: string;
}

export function createWeChatIdentity(options: WeChatIdentityOptions): WeChatIdentity {
  return {
    async exchangeCode(code) {
      const loginUrl = new URL('https://api.weixin.qq.com/sns/jscode2session');
      loginUrl.searchParams.set('appid', options.appId);
      loginUrl.searchParams.set('secret', options.appSecret);
      loginUrl.searchParams.set('js_code', code);
      loginUrl.searchParams.set('grant_type', 'authorization_code');
      let upstream: Response;
      try {
        upstream = await fetch(loginUrl);
      } catch {
        return err('UNAVAILABLE');
      }
      if (!upstream.ok) {
        return err('UNAVAILABLE');
      }
      let reply: unknown;
      try {
        reply = await upstream.json();
      } catch {
        return err('WECHAT_LOGIN_FAILED');
      }
      const parsed = loginReplySchema.safeParse(reply);
      if (!parsed.success || parsed.data.openid === undefined) {
        return err('WECHAT_LOGIN_FAILED');
      }
      return ok(parsed.data.openid);
    },
  };
}
