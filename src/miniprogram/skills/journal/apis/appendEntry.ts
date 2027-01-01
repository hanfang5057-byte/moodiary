import '../../../zod-config.js';
import { z } from 'zod';
import { daySchema, timeSchema } from '../../../../shared/datetime.js';
import type {
  AppendEntryRequest,
  AppendEntryResponse,
} from '../../../../shared/contracts/journal.js';
import type { SessionResponse } from '../../../../shared/contracts/identity.js';
import type { ErrorCode } from '../../../../shared/errors.js';
import { isRetryableError } from '../../../../shared/errors.js';
import { createApiClient, type ApiFailure, type ApiClient } from '../../../api-client.js';
import { openSession } from '../../../auth.js';
import { SERVICE_API_BASE } from '../../../config.js';
import { textContent, type ToolResult } from '../../_shared/tool-result.js';
import { parseAppendRequest } from '../contract.js';
import {
  advanceUploadAttempt,
  getOperationKey,
  getOperationState,
  markAppendRequested,
  mediaUploadKey,
  operationFingerprint,
  recordUploadedMedia,
  releaseOperationKey,
  type PendingAttachment,
} from './operation-key.js';

const slotSchema = z.string().trim().min(1).max(1024).optional();
const providedRetryKeySchema = z.object({
  operation: z.string().regex(/^op_[0-9a-f]{32}$/),
});

export const appendToolInputSchema = z.strictObject({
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
const orderedSlots = [
  'image1',
  'image2',
  'image3',
  'image4',
  'image5',
  'image6',
  'image7',
  'image8',
  'image9',
  'file1',
  'file2',
  'file3',
  'file4',
  'file5',
  'file6',
  'file7',
  'file8',
  'file9',
] as const;
const mediaHint =
  '附件请只使用平台提供的 image1…image9 / file1…file9 本地路径，最多 9 个且不能重复';
const textHint = 'text 必须是去除首尾空白后 1–5000 个字符的正文';

const inputHints = new Map<string, string>([
  ['day', 'day 必须是真实日期 YYYY-MM-DD'],
  ['time', 'time 请使用 HH:mm，未指定时省略'],
  ['text', textHint],
  ['operation', 'operation 首次请省略，重试用原 retryKey，明确另记才传 new'],
]);

const FAILURE_MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: '记录未提交：参数不符合要求。请按下面提示修正后重新调用。',
  SESSION_EXPIRED:
    '记录未提交：登录会话已失效。请直接再次调用 append_entry，保持原参数不变；不要要求用户重说内容。',
  FORBIDDEN: '记录未提交：当前会话没有写入权限。请停止重试并如实告知用户。',
  NOT_FOUND: '记录未提交：关联的资源不存在或已失效。如有附件，请询问用户是否更换附件或只记录文字。',
  KEY_CONFLICT:
    '记录未提交：操作键与内容冲突。请停止并询问用户是否先到「今天」核对，不要换键重发。',
  CURSOR_STALE: '记录未提交：内容版本已变化，请重新尝试。',
  EXPIRED: '记录未提交：附件或关联资源已过期。请询问用户是否重新提供附件或只记录文字。',
  TOO_LARGE: '记录未提交：内容超过大小限制。请询问用户是否更换附件或只记录文字。',
  UNSUPPORTED_TYPE: '记录未提交：暂不支持这种文件类型。请询问用户是否更换附件或只记录文字。',
  RATE_LIMITED:
    '记录结果尚未确认：服务正在限流。若用户确认重试，保持原参数和正文不变，用下面给出的原操作键重试（传给 operation）。',
  UNAVAILABLE:
    '记录结果尚未确认：服务暂时不可用。若用户确认重试，保持原参数和正文不变，用下面给出的原操作键重试（传给 operation）。',
  WECHAT_LOGIN_FAILED:
    '记录未提交：微信登录没有成功。请稍后直接再调用 append_entry，不要要求用户重说内容。',
};

function failure(
  code: ErrorCode,
  message: string = FAILURE_MESSAGES[code],
  retryKey?: string | null,
): ToolResult {
  const details = ['未取得成功回执，不要声称已记下', `错误码：${code}`];
  if (retryKey) details.push(`原操作键：${retryKey}`);
  return {
    isError: true,
    content: [textContent(`${message}（${details.join('；')}）`)],
    structuredContent: {
      code,
      ...(retryKey ? { retryKey } : {}),
      retryable: isRetryableError(code),
    },
  };
}

function unsentFailure(
  code: ErrorCode,
  detail: string,
  retryKey: string | null,
  guidance = '请按提示修正后重新调用',
): ToolResult {
  if (retryKey === null) {
    return failure(code, `本次调用未发送：${detail}。${guidance}；未向服务端发送本次记录。`);
  }
  return failure(
    code,
    `本次调用未发送：${detail}。原记录结果尚未确认，请保留原操作键，核对原参数后再重试；不要换键或另记。`,
    retryKey,
  );
}

function providedRetryKey(input: unknown): string | null {
  const parsed = providedRetryKeySchema.safeParse(input);
  return parsed.success ? parsed.data.operation : null;
}

function collectAttachments(input: z.infer<typeof appendToolInputSchema>): PendingAttachment[] {
  const attachments: PendingAttachment[] = [];
  for (const slot of orderedSlots) {
    const path = input[slot];
    if (path === undefined) continue;
    attachments.push({ slot, path, name: fileDisplayName(path) });
  }
  return attachments;
}

function fileDisplayName(path: string): string {
  const base = path.trim().split(/[\\/]/).slice(-1).join('').trim();
  return base.length === 0 ? '附件' : base;
}

function fileDigest(path: string): Promise<string | null> {
  if (typeof wx.getFileSystemManager !== 'function') return Promise.resolve(null);
  const manager = wx.getFileSystemManager();
  return new Promise((resolve) => {
    try {
      manager.getFileInfo({
        filePath: path,
        digestAlgorithm: 'sha256',
        success(result) {
          resolve(
            typeof result.digest === 'string' && result.digest.length > 0 ? result.digest : null,
          );
        },
        fail() {
          resolve(null);
        },
      });
    } catch {
      resolve(null);
    }
  });
}

async function withAttachmentDigests(
  attachments: readonly PendingAttachment[],
): Promise<PendingAttachment[]> {
  return Promise.all(
    attachments.map(async (attachment) => {
      const digest = await fileDigest(attachment.path);
      return digest === null ? attachment : { ...attachment, digest };
    }),
  );
}

function successResult(appended: AppendEntryResponse, today: string): ToolResult {
  const structuredContent: Record<string, unknown> = {
    entryId: appended.entryId,
    day: appended.day,
  };
  if (appended.day === today) {
    structuredContent.path = '/pages/today/index';
    structuredContent.linkText = '今天的日记';
  }
  return {
    isError: false,
    content: [textContent(`已记下 ${appended.day} 的记录。`)],
    structuredContent,
  };
}

interface InFlightAppend {
  readonly identity: string;
  readonly promise: Promise<ToolResult>;
}

const inFlightAppends = new Map<string, InFlightAppend>();

interface SubmitContext {
  readonly account: string;
  readonly api: ApiClient;
  readonly session: SessionResponse;
  readonly requestId: string | undefined;
  readonly request: AppendEntryRequest;
  readonly attachments: readonly PendingAttachment[];
  readonly intent: string | undefined;
  readonly retry: boolean;
}

async function submitAppend(context: SubmitContext): Promise<ToolResult> {
  const { account, api, session, requestId, request, attachments, intent, retry } = context;
  const operation = await getOperationKey(account, request, intent, requestId, attachments);
  if (!operation.ok) {
    if (typeof operation.error === 'object') {
      return failure(
        'KEY_CONFLICT',
        '本次未提交：有同文记录尚未确认。请先问用户是另记一条还是重试原记录；若用户确认重试原记录，把原操作键传给 operation；无法确定时停止。',
        operation.error.candidate,
      );
    }
    if (operation.error === 'NO_MATCH')
      return failure(
        'KEY_CONFLICT',
        '本次未提交：当前账户没有匹配的待确认操作。原结果尚未确认，请核对原记录，不能换键重发。',
        intent,
      );
    if (retry)
      return failure(
        'UNAVAILABLE',
        '无法读取待确认操作，原结果尚未确认。请保留原操作键和原内容后重试。',
        intent,
      );
    return failure(
      'UNAVAILABLE',
      operation.error === 'PENDING_LIMIT'
        ? '记录未提交：本机待确认的操作过多，请用原操作键和原内容重试待确认的记录，取得回执后再提交新记录。'
        : '记录未提交：本机无法生成或保存幂等操作键，请稍后重试，未向服务端发送记录。',
    );
  }
  const key = operation.value;
  api.setToken(session.token);
  let rotations = 0;

  function keep(code: ErrorCode, message: string, retryKey: string | null = key): ToolResult {
    return failure(code, message, retryKey);
  }

  appendLoop: while (true) {
    const loaded = await getOperationState(account, key);
    if (!loaded.ok) {
      return keep(
        'UNAVAILABLE',
        '无法读取待确认操作，原结果尚未确认。请保留原操作键和原内容后重试。',
      );
    }
    const state = loaded.value;
    if (state === null) {
      return keep(
        'KEY_CONFLICT',
        '当前账户没有匹配的待确认操作。原结果尚未确认，请核对原记录，不能换键重发。',
      );
    }

    if (state.stage === 'appending') {
      const finalRequest = state.appendRequest;
      if (finalRequest === null) {
        return keep(
          'UNAVAILABLE',
          '待确认操作的最终请求缺失，原结果尚未确认。请保留原操作键并核对。',
        );
      }
      const appended = await api.appendEntry(finalRequest, key);
      if (appended.ok) {
        await releaseOperationKey(account, key);
        return successResult(appended.value, session.today);
      }
      if (appended.error.code === 'EXPIRED' && attachments.length > 0) {
        if (rotations >= 1) {
          return keep(
            'EXPIRED',
            '记录未提交：附件已过期。请询问用户是否重新提供附件或只记录文字；更换附件时以新的操作重新记录，不要复用原操作键。',
          );
        }
        const advanced = await advanceUploadAttempt(account, key, state.uploadAttempt);
        if (!advanced.ok) {
          if (advanced.error === 'STALE') continue appendLoop;
          return keep(
            'UNAVAILABLE',
            '无法更新附件上传状态，记录尚未提交。请保留原操作键和原内容后重试。',
          );
        }
        rotations += 1;
        continue appendLoop;
      }
      if (retry || appended.error.retryable) {
        if (appended.error.retryable) {
          return keep(
            appended.error.code,
            '原记录结果尚未确认。若用户确认重试，保持原参数和正文不变，用下面给出的原操作键重试（传给 operation）；不要换键重发。',
          );
        }
        if (appended.error.code === 'SESSION_EXPIRED') {
          return keep(
            'SESSION_EXPIRED',
            '本次重试未提交：登录会话已失效。原记录结果尚未确认；请再次调用 append_entry，保持原参数并用原操作键重试。',
          );
        }
        if (appended.error.code === 'FORBIDDEN') {
          return keep(
            'FORBIDDEN',
            '本次重试未提交：当前会话没有写入权限。请停止重试并如实告知用户；原记录结果尚未确认，可提示用户到「今天」核对。',
          );
        }
        return keep(
          appended.error.code,
          '本次重试未提交：原记录结果尚未确认。请停止重试并提示用户到「今天」核对，不要换键重发。',
        );
      }
      await releaseOperationKey(account, key);
      return failure(appended.error.code);
    }

    const confirmed = [...state.mediaIds];
    if (retry || state.uploadAttempt > 0) {
      const digestMismatch = attachments.some((attachment, index) => {
        if (index < confirmed.length) return false;
        const stored = state.attachments.find(
          (item) =>
            item.slot === attachment.slot &&
            item.path === attachment.path &&
            item.name === attachment.name,
        );
        return (
          stored?.digest === undefined ||
          attachment.digest === undefined ||
          stored.digest !== attachment.digest
        );
      });
      if (digestMismatch) {
        return keep(
          'KEY_CONFLICT',
          '记录未提交：附件内容已变化或无法核对，不能复用原操作键。请询问用户确认后以新的操作重新记录。',
        );
      }
    }

    for (const [index, attachment] of attachments.entries()) {
      if (index < confirmed.length) continue;
      const uploaded = await api.uploadMedia({
        filePath: attachment.path,
        operationId: key,
        uploadKey: mediaUploadKey(key, state.uploadAttempt, index),
        name: attachment.name,
      });
      if (!uploaded.ok) {
        if (uploaded.error.code === 'EXPIRED') {
          if (rotations >= 1) {
            return keep(
              'EXPIRED',
              '记录未提交：附件已过期。请询问用户是否重新提供附件或只记录文字；更换附件时以新的操作重新记录，不要复用原操作键。',
            );
          }
          const advanced = await advanceUploadAttempt(account, key, state.uploadAttempt);
          if (!advanced.ok) {
            if (advanced.error === 'STALE') continue appendLoop;
            return keep(
              'UNAVAILABLE',
              '无法更新附件上传状态，记录尚未提交。请保留原操作键和原内容后重试。',
            );
          }
          rotations += 1;
          continue appendLoop;
        }
        if (retry || uploaded.error.retryable) {
          return keep(uploaded.error.code, uploadFailureMessage(uploaded.error, retry));
        }
        await releaseOperationKey(account, key);
        return failure(uploaded.error.code);
      }
      const recorded = await recordUploadedMedia(
        account,
        key,
        state.uploadAttempt,
        index,
        uploaded.value.id,
      );
      if (!recorded.ok) {
        if (recorded.error === 'STALE') continue appendLoop;
        return keep(
          'UNAVAILABLE',
          '无法保存已上传附件状态，记录尚未提交。请保留原操作键和原内容后重试。',
        );
      }
      confirmed.push(uploaded.value.id);
    }

    const finalRequest = { ...request, mediaIds: confirmed };
    const marked = await markAppendRequested(account, key, state.uploadAttempt, finalRequest);
    if (!marked.ok) {
      if (marked.error === 'STALE') continue appendLoop;
      return keep(
        'UNAVAILABLE',
        '无法保存最终追加请求，原结果尚未确认。请保留原操作键和原内容后重试。',
      );
    }
    continue appendLoop;
  }
}

function uploadFailureMessage(error: ApiFailure, retry: boolean): string {
  if (!error.retryable) return FAILURE_MESSAGES[error.code];
  return retry
    ? '记录结果尚未确认：上传附件时暂时失败。请保留原操作键和原内容后重试。'
    : '记录未提交：上传附件时暂时失败。请保留原操作键和原内容后重试。';
}

export async function appendEntry(input: unknown = {}): Promise<ToolResult> {
  const initialRetryKey = providedRetryKey(input);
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
    return unsentFailure('INVALID_INPUT', hints.join('；'), initialRetryKey);
  }
  const attachments = collectAttachments(parsedInput.data);
  const paths = attachments.map((item) => item.path);
  if (paths.length > 9 || new Set(paths).size !== paths.length) {
    return unsentFailure('INVALID_INPUT', mediaHint, initialRetryKey);
  }
  const parsed = parseAppendRequest({
    day: parsedInput.data.day,
    time: parsedInput.data.time,
    text: parsedInput.data.text,
    mediaIds: [],
  });
  if (!parsed.ok) {
    return unsentFailure('INVALID_INPUT', textHint, initialRetryKey);
  }
  if (SERVICE_API_BASE === null) {
    return unsentFailure(
      'UNAVAILABLE',
      '说一句日记服务地址尚未配置，当前无法记录',
      initialRetryKey,
      '请稍后再试',
    );
  }
  const api = createApiClient({ baseUrl: SERVICE_API_BASE });
  const digestedAttachments = await withAttachmentDigests(attachments);
  const { operation: intent } = parsedInput.data;
  const explicitKey = initialRetryKey;
  const retry = explicitKey !== null;
  const session = await openSession(api);
  if (!session.ok) {
    if (session.error.code === 'FORBIDDEN') {
      return retry
        ? failure(
            'FORBIDDEN',
            '本次重试未提交：登录失败，当前会话没有写入权限。原记录结果尚未确认，请停止重试并提示用户到「今天」核对。',
            explicitKey,
          )
        : failure('FORBIDDEN', '记录未提交：当前会话没有写入权限。请停止重试并如实告知用户。');
    }
    return retry
      ? failure(
          session.error.code,
          '登录失败，原记录结果尚未确认。若用户确认重试，保持原参数并用原操作键重试；不要换键重发。',
          intent,
        )
      : failure(
          session.error.code,
          '记录未提交：未能建立登录会话，未向服务端发送记录。请稍后直接再调用 append_entry，不要要求用户重说内容。',
        );
  }
  const context: SubmitContext = {
    account: session.value.accountKey,
    api,
    session: session.value,
    requestId: session.requestId,
    request: parsed.value,
    attachments: digestedAttachments,
    intent,
    retry,
  };
  if (explicitKey === null) {
    return submitAppend(context);
  }
  const coordinatorKey = context.account + '\u0000' + explicitKey;
  const identity = JSON.stringify([
    operationFingerprint(context.request, digestedAttachments),
    digestedAttachments.map((item) => [item.slot, item.path, item.name, item.digest ?? null]),
  ]);
  const existing = inFlightAppends.get(coordinatorKey);
  if (existing !== undefined) {
    return existing.identity === identity
      ? existing.promise
      : failure(
          'KEY_CONFLICT',
          '记录结果尚未确认：同一操作键必须使用原来的日期、时间、正文和附件，不能更换内容。',
          explicitKey,
        );
  }
  let settle!: (result: ToolResult) => void;
  const shared = new Promise<ToolResult>((resolve) => {
    settle = resolve;
  });
  const inFlight: InFlightAppend = { identity, promise: shared };
  inFlightAppends.set(coordinatorKey, inFlight);
  try {
    const result = await submitAppend(context);
    settle(result);
    return result;
  } catch (error) {
    settle(
      failure(
        'UNAVAILABLE',
        '记录结果尚未确认：操作中断。若用户确认重试，保持原参数和正文不变，用下面给出的原操作键重试（传给 operation）。',
        explicitKey,
      ),
    );
    throw error;
  } finally {
    inFlightAppends.delete(coordinatorKey);
  }
}
