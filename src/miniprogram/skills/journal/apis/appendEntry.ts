import '../../../zod-config.js';
import { z } from 'zod';
import { daySchema, timeSchema } from '../../../../shared/datetime.js';
import type { ErrorCode } from '../../../../shared/errors.js';
import { isRetryableError } from '../../../../shared/errors.js';
import { createApiClient, type ApiFailure } from '../../../api-client.js';
import { openSession } from '../../../auth.js';
import { SERVICE_API_BASE } from '../../../config.js';
import { textContent, type ToolResult } from '../../_shared/tool-result.js';
import { parseAppendRequest } from '../contract.js';
import {
  advanceUploadAttempt,
  getOperationKey,
  getUploadAttempt,
  mediaUploadKey,
  releaseOperationKey,
} from './operation-key.js';

const slotSchema = z.string().trim().min(1).max(1024).optional();

const appendToolInputSchema = z.strictObject({
  operation: z
    .string()
    .regex(/^(?:new|op_[0-9a-f]{32})$/)
    .optional(),
  day: daySchema.optional(),
  time: timeSchema.nullable().optional(),
  text: z.string(),
  image1: slotSchema,
  image2: slotSchema,
  image3: slotSchema,
  image4: slotSchema,
  image5: slotSchema,
  image6: slotSchema,
  image7: slotSchema,
  image8: slotSchema,
  image9: slotSchema,
  file1: slotSchema,
  file2: slotSchema,
  file3: slotSchema,
  file4: slotSchema,
  file5: slotSchema,
  file6: slotSchema,
  file7: slotSchema,
  file8: slotSchema,
  file9: slotSchema,
});

const imageFields = new Set([
  'image1',
  'image2',
  'image3',
  'image4',
  'image5',
  'image6',
  'image7',
  'image8',
  'image9',
]);
const fileFields = new Set([
  'file1',
  'file2',
  'file3',
  'file4',
  'file5',
  'file6',
  'file7',
  'file8',
  'file9',
]);
const mediaHint =
  '附件请只使用平台提供的 image1…image9 / file1…file9 本地路径，最多 9 个且不能重复';

const inputHints = new Map<string, string>([
  ['day', 'day 必须是真实日期 YYYY-MM-DD'],
  ['time', 'time 请使用 HH:mm，未指定时省略'],
  ['text', 'text 必须是去除首尾空白后 1–5000 个字符的正文'],
  ['operation', 'operation 首次请省略，重试用原 retryKey，明确另记才传 new'],
]);

const FAILURE_MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: '记录未提交：day、time 或正文不符合要求。请核对日期、时间和原文长度。',
  SESSION_EXPIRED: '记录未提交：登录会话已失效，请重新说一次，让我重新获取会话。',
  FORBIDDEN: '记录未提交：当前会话没有写入权限，请停止重试。',
  NOT_FOUND: '记录未提交：关联的资源不存在或已失效。',
  KEY_CONFLICT: '记录未提交：这次操作键与内容冲突。请先打开说一句日记「今天」核对，再重新记录。',
  CURSOR_STALE: '记录未提交：内容版本已变化，请重新尝试。',
  EXPIRED: '记录未提交：关联资源已过期，请重新提供后再记。',
  TOO_LARGE: '记录未提交：内容超过大小限制。',
  UNSUPPORTED_TYPE: '记录未提交：暂不支持这种文件类型。',
  RATE_LIMITED:
    '记录结果尚未确认：服务正在限流。请先打开说一句日记「今天」查看是否已出现，再决定是否重试。',
  UNAVAILABLE:
    '记录结果尚未确认：服务暂时不可用。请先打开说一句日记「今天」查看是否已出现，再决定是否重试。',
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

function collectPaths(input: z.infer<typeof appendToolInputSchema>): string[] {
  const paths: string[] = [];
  if (input.image1 !== undefined) paths.push(input.image1);
  if (input.image2 !== undefined) paths.push(input.image2);
  if (input.image3 !== undefined) paths.push(input.image3);
  if (input.image4 !== undefined) paths.push(input.image4);
  if (input.image5 !== undefined) paths.push(input.image5);
  if (input.image6 !== undefined) paths.push(input.image6);
  if (input.image7 !== undefined) paths.push(input.image7);
  if (input.image8 !== undefined) paths.push(input.image8);
  if (input.image9 !== undefined) paths.push(input.image9);
  if (input.file1 !== undefined) paths.push(input.file1);
  if (input.file2 !== undefined) paths.push(input.file2);
  if (input.file3 !== undefined) paths.push(input.file3);
  if (input.file4 !== undefined) paths.push(input.file4);
  if (input.file5 !== undefined) paths.push(input.file5);
  if (input.file6 !== undefined) paths.push(input.file6);
  if (input.file7 !== undefined) paths.push(input.file7);
  if (input.file8 !== undefined) paths.push(input.file8);
  if (input.file9 !== undefined) paths.push(input.file9);
  return paths;
}

function fileDisplayName(path: string): string {
  const base = path.trim().split(/[\\/]/).slice(-1).join('').trim();
  return base.length === 0 ? '附件' : base;
}

export async function appendEntry(input: unknown = {}): Promise<ToolResult> {
  const parsedInput = appendToolInputSchema.safeParse(input);
  if (!parsedInput.success) {
    const hints = parsedInput.error.issues.map((issue) => {
      const field = String(issue.path[0]);
      return (
        inputHints.get(field) ??
        (imageFields.has(field) || fileFields.has(field)
          ? mediaHint
          : '请传入参数对象并去掉额外字段')
      );
    });
    return failure('INVALID_INPUT', `记录未提交：${hints.join('；')}。`);
  }
  const paths = collectPaths(parsedInput.data);
  if (paths.length > 9 || new Set(paths).size !== paths.length) {
    return failure('INVALID_INPUT', `记录未提交：${mediaHint}。`);
  }
  const parsed = parseAppendRequest({
    day: parsedInput.data.day,
    time: parsedInput.data.time,
    text: parsedInput.data.text,
    mediaIds: [],
  });
  if (!parsed.ok) {
    return failure('INVALID_INPUT', `记录未提交：${inputHints.get('text')}。`);
  }
  if (SERVICE_API_BASE === null) {
    return failure('UNAVAILABLE', '记录未提交：说一句日记服务地址尚未配置，当前无法记录。');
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
  const operation = await getOperationKey(account, parsed.value, intent, session.requestId);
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
        : '记录未提交：本机无法生成或保存幂等操作键，请稍后重试，未向服务端发送记录。',
    );
  }
  api.setToken(session.value.token);
  const initialAttempt = await getUploadAttempt(account, operation.value);
  if (!initialAttempt.ok) {
    return failure(
      'UNAVAILABLE',
      '无法读取附件上传状态，记录尚未提交。请保留原操作键和原内容后重试。',
      operation.value,
    );
  }
  let attempt = initialAttempt.value;
  const uploadFailure = async (error: ApiFailure): Promise<ToolResult> => {
    if (retry || error.retryable) {
      return failure(
        error.code,
        '记录未提交：上传附件时暂时失败。请保留原操作键和原内容后重试。',
        operation.value,
      );
    }
    await releaseOperationKey(account, operation.value);
    return failure(error.code);
  };
  for (let cycle = 0; cycle < 2; cycle += 1) {
    const mediaIds: string[] = [];
    let refreshed = false;
    for (const [index, path] of paths.entries()) {
      const uploaded = await api.uploadMedia({
        filePath: path,
        operationId: operation.value,
        uploadKey: mediaUploadKey(operation.value, attempt, index),
        name: fileDisplayName(path),
      });
      if (!uploaded.ok) {
        if (uploaded.error.code === 'EXPIRED') {
          if (cycle === 0) {
            const advanced = await advanceUploadAttempt(account, operation.value);
            if (!advanced.ok) {
              return failure(
                'UNAVAILABLE',
                '无法更新附件上传状态，记录尚未提交。请保留原操作键和原内容后重试。',
                operation.value,
              );
            }
            attempt = advanced.value;
          }
          refreshed = true;
          break;
        }
        return uploadFailure(uploaded.error);
      }
      mediaIds.push(uploaded.value.id);
    }
    if (refreshed) continue;
    const appended = await api.appendEntry({ ...parsed.value, mediaIds }, operation.value);
    if (!appended.ok) {
      if (appended.error.code === 'EXPIRED' && cycle === 0 && paths.length > 0) {
        const advanced = await advanceUploadAttempt(account, operation.value);
        if (advanced.ok) {
          attempt = advanced.value;
          continue;
        }
      }
      if (retry || appended.error.retryable) {
        return failure(
          appended.error.code,
          '原记录结果尚未确认。请保留原操作键和原内容，勿换键重发。',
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
  if (retry) {
    return failure(
      'EXPIRED',
      '记录未提交：附件上传已过期，请重新提供附件后再记录。',
      operation.value,
    );
  }
  await releaseOperationKey(account, operation.value);
  return failure('EXPIRED', '记录未提交：附件上传已过期，请重新提供附件后再记录。');
}
