import './zod-config.js';
import {
  normalizeP0ApiBase,
  p0IdentityResponseSchema,
  p0TransactionResponseSchema,
  type P0IdentityResponse,
  type P0TransactionResponse,
} from '../shared/p0.js';

interface P0JsonResponse {
  readonly statusCode: number;
  readonly data: unknown;
}

function requireApiBase(value: string): string {
  const base = normalizeP0ApiBase(value);
  if (base === null) {
    throw new Error('请输入 https:// 开头的诊断服务地址');
  }
  return base;
}

export function readLoginCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.login({
      success(result) {
        if (result.code) {
          resolve(result.code);
          return;
        }
        reject(new Error('微信登录未返回 code'));
      },
      fail(error) {
        reject(new Error(error.errMsg));
      },
    });
  });
}

export function requestP0Json(
  url: string,
  data: Readonly<Record<string, unknown>>,
): Promise<P0JsonResponse> {
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method: 'POST',
      header: { 'content-type': 'application/json' },
      data,
      success(result) {
        resolve({ statusCode: result.statusCode, data: result.data });
      },
      fail(error) {
        reject(new Error(error.errMsg));
      },
    });
  });
}

export async function probeP0Account(apiBase: string): Promise<P0IdentityResponse> {
  const base = requireApiBase(apiBase);
  const code = await readLoginCode();
  const response = await requestP0Json(`${base}/api/p0/identity`, { code });
  if (response.statusCode !== 200) {
    throw new Error(`账户诊断接口返回 HTTP ${response.statusCode}`);
  }
  const parsed = p0IdentityResponseSchema.safeParse(response.data);
  if (!parsed.success) {
    throw new Error('账户诊断响应格式异常');
  }
  return parsed.data;
}

export async function probeP0Transaction(apiBase: string): Promise<P0TransactionResponse> {
  const base = requireApiBase(apiBase);
  const response = await requestP0Json(`${base}/api/p0/transaction`, {});
  if (response.statusCode !== 200) {
    throw new Error(`事务诊断接口返回 HTTP ${response.statusCode}`);
  }
  const parsed = p0TransactionResponseSchema.safeParse(response.data);
  if (!parsed.success) {
    throw new Error('事务诊断响应格式异常');
  }
  return parsed.data;
}
