import {
  normalizeP0ApiBase,
  p0IdentityResponseSchema,
  type P0IdentityResponse,
} from '../../../../shared/p0.js';
import { textContent, type ToolResult } from './result.js';

interface P0RequestResult {
  readonly statusCode: number;
  readonly data: unknown;
}

function readLoginCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.login({
      success(result) {
        if (result.code) {
          resolve(result.code);
          return;
        }
        reject('微信登录未返回 code');
      },
      fail(error) {
        reject(error.errMsg);
      },
    });
  });
}

function requestIdentity(url: string, code: string): Promise<P0RequestResult> {
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method: 'POST',
      header: { 'content-type': 'application/json' },
      data: { code },
      success(result) {
        resolve({ statusCode: result.statusCode, data: result.data });
      },
      fail(error) {
        reject(error.errMsg);
      },
    });
  });
}

function failure(message: string): ToolResult {
  return {
    isError: true,
    content: [textContent(message)],
    structuredContent: {},
  };
}

export async function probeAccount(input: { readonly apiBase?: string }): Promise<ToolResult> {
  const base = normalizeP0ApiBase(input.apiBase ?? '');
  if (base === null) {
    return failure('需要用户提供 https:// 开头的测试部署地址。');
  }
  try {
    const code = await readLoginCode();
    const response = await requestIdentity(`${base}/api/p0/identity`, code);
    if (response.statusCode !== 200) {
      return failure(`账户诊断接口返回 HTTP ${response.statusCode}，未返回账户指纹。`);
    }
    const parsed = p0IdentityResponseSchema.safeParse(response.data);
    if (!parsed.success) {
      return failure('账户诊断响应格式异常，未返回账户指纹。');
    }
    const identity: P0IdentityResponse = parsed.data;
    return {
      isError: false,
      content: [
        textContent(
          `账户指纹：${identity.accountKey}。请与阅读端「技术诊断」页比较。来源证明：${identity.sourceProof}。`,
        ),
      ],
      structuredContent: {
        accountKey: identity.accountKey,
        observedHeaderNames: identity.observedHeaderNames,
        sourceProof: identity.sourceProof,
      },
    };
  } catch (error: unknown) {
    return failure(`账户探针失败：${String(error)}`);
  }
}
