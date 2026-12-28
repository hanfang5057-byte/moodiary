import '../../../zod-config.js';
import { z } from 'zod';
import { daySchema, timeSchema } from '../../../../shared/datetime.js';
import type { ErrorCode } from '../../../../shared/errors.js';
import { isRetryableError } from '../../../../shared/errors.js';
import { createApiClient } from '../../../api-client.js';
import { openSession } from '../../../auth.js';
import { SERVICE_API_BASE } from '../../../config.js';
import { textContent, type ToolResult } from '../../_shared/tool-result.js';
import { parseAppendRequest } from '../contract.js';
import { getOperationKey, releaseOperationKey } from './operation-key.js';

const appendToolInputSchema = z.strictObject({
  operation: z
    .string()
    .regex(/^(?:new|op_[0-9a-f]{32})$/)
    .optional(),
  day: daySchema,
  time: timeSchema.nullable(),
  text: z.string(),
  resources: z.array(z.string().min(1)).max(9).optional(),
});

const FAILURE_MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: '记录未提交：day、time 或正文不符合要求。请核对日期、时间和原文长度。',
  SESSION_EXPIRED: '记录未提交：登录会话已失效，请重新说一次，让我重新获取会话。',
  FORBIDDEN: '记录未提交：当前会话没有写入权限。请重新进入小满日记完成授权。',
  WRITE_DISABLED: '记录未提交：小微代记开关目前关闭。请先在小满日记阅读端开启它，再重新记录。',
  NOT_FOUND: '记录未提交：关联的资源不存在或已失效。',
  REVISION_CONFLICT: '记录未提交：授权状态刚刚发生变化，请重新尝试。',
  KEY_CONFLICT: '记录未提交：这次操作键与内容冲突。请先打开小满日记「今天」核对，再重新记录。',
  CURSOR_STALE: '记录未提交：内容版本已变化，请重新尝试。',
  EXPIRED: '记录未提交：关联资源已过期，请重新提供后再记。',
  TOO_LARGE: '记录未提交：内容超过大小限制。',
  UNSUPPORTED_TYPE: '记录未提交：暂不支持这种文件类型。',
  RATE_LIMITED:
    '记录结果尚未确认：服务正在限流。请先打开小满日记「今天」查看是否已出现，再决定是否重试。',
  UNAVAILABLE:
    '记录结果尚未确认：服务暂时不可用。请先打开小满日记「今天」查看是否已出现，再决定是否重试。',
  WECHAT_LOGIN_FAILED: '记录未提交：微信登录没有成功，请重新说一次。',
};

function failure(
  code: ErrorCode,
  message: string = FAILURE_MESSAGES[code],
  retryKey?: string | null,
): ToolResult {
  return {
    isError: true,
    content: [textContent(message)],
    structuredContent: {
      code,
      ...(retryKey ? { retryKey } : {}),
      retryable: isRetryableError(code),
    },
  };
}

export async function appendEntry(input: unknown = {}): Promise<ToolResult> {
  const parsedInput = appendToolInputSchema.safeParse(input);
  if (!parsedInput.success) {
    return failure('INVALID_INPUT');
  }
  const resources = parsedInput.data.resources ?? [];
  if (resources.length > 0) {
    return failure(
      'INVALID_INPUT',
      '记录未提交：当前版本只支持文字，没有上传这些附件。请先询问用户是否只记录文字，再只传 day、time 和 text 重试。',
    );
  }
  const parsed = parseAppendRequest({
    day: parsedInput.data.day,
    time: parsedInput.data.time,
    text: parsedInput.data.text,
    mediaIds: [],
  });
  if (!parsed.ok) {
    return failure('INVALID_INPUT');
  }
  if (SERVICE_API_BASE === null) {
    return failure('UNAVAILABLE', '记录未提交：小满日记服务地址尚未配置，当前无法记录。');
  }
  const api = createApiClient({ baseUrl: SERVICE_API_BASE });
  const { operation: intent } = parsedInput.data;
  const retry = intent !== undefined && intent !== 'new';
  const session = await openSession(api);
  if (!session.ok) {
    return retry
      ? failure(session.error.code, '登录失败，原记录结果尚未确认，请保留原操作键。', intent)
      : failure(session.error.code);
  }
  const account = session.value.accountKey;
  const operation = await getOperationKey(account, parsed.value, intent);
  if (!operation.ok) {
    if (typeof operation.error === 'object') {
      return failure(
        'KEY_CONFLICT',
        '有同文记录尚未确认。请先问用户是另记一条还是重试原记录，无法确定原操作时停止。',
        operation.error.candidate,
      );
    }
    if (operation.error === 'NO_MATCH')
      return failure(
        'KEY_CONFLICT',
        '当前账户没有匹配的待确认操作。原结果尚未确认，请核对，不能换键重发。',
      );
    if (retry) return failure('UNAVAILABLE', '无法读取待确认操作，原结果尚未确认。', intent);
    return failure(
      'UNAVAILABLE',
      operation.error === 'PENDING_LIMIT'
        ? '记录未提交：本机待确认的操作过多，请用原操作键和原内容重试待确认的记录，取得回执后再提交新记录。'
        : '记录未提交：本机无法保存幂等操作键，请稍后重试，未向服务端发送记录。',
    );
  }
  api.setToken(session.value.token);
  const appended = await api.appendEntry(parsed.value, operation.value);
  if (!appended.ok) {
    if (retry || appended.error.retryable) {
      return failure(
        appended.error.code,
        '原记录结果尚未确认。' +
          (appended.error.code === 'WRITE_DISABLED'
            ? '代记已关闭，请勿自动重试。'
            : '请保留原操作键和原内容，勿换键重发。'),
        operation.value,
      );
    }
    await releaseOperationKey(account, operation.value);
    return failure(appended.error.code);
  }
  await releaseOperationKey(account, operation.value);
  const structuredContent: Record<string, unknown> = {
    entryId: appended.value.entryId,
    day: appended.value.day,
  };
  if (appended.value.day === session.value.today) {
    structuredContent.path = '/pages/today/index';
  }
  return {
    isError: false,
    content: [textContent(`已记下 ${appended.value.day} 的记录。`)],
    structuredContent,
  };
}
