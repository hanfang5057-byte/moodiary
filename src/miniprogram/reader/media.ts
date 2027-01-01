import type { Entry } from '../../shared/contracts/journal.js';
import type { Media, MediaVariant } from '../../shared/contracts/media.js';
import type { ErrorCode } from '../../shared/errors.js';
import type { ApiResult, DownloadedMedia } from '../api-client.js';
import { entryTimeLabel } from './date.js';

export type MediaPhase = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';

export interface MediaRuntimeState {
  readonly phase: MediaPhase;
  readonly src: string;
  readonly error: string;
  readonly playing: boolean;
  readonly currentMs: number;
  readonly durationMs: number;
  readonly speed: number;
}

export const IDLE_MEDIA_STATE: MediaRuntimeState = {
  phase: 'idle',
  src: '',
  error: '',
  playing: false,
  currentMs: 0,
  durationMs: 0,
  speed: 1,
};

export interface MediaApi {
  downloadMedia(id: string, variant: MediaVariant): Promise<ApiResult<DownloadedMedia>>;
}

export type MediaRef = Pick<Media, 'id' | 'kind' | 'mime' | 'bytes'>;

export type MediaChangeListener = (mediaId: string, state: MediaRuntimeState) => void;

const MEDIA_FAILURE_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  INVALID_INPUT: '文件无效，请重试',
  SESSION_EXPIRED: '会话已过期，请重新进入',
  FORBIDDEN: '无权访问这个文件',
  NOT_FOUND: '内容已失效',
  KEY_CONFLICT: '文件状态冲突，请重试',
  CURSOR_STALE: '内容已变化，请重试',
  EXPIRED: '内容已失效',
  TOO_LARGE: '文件过大，无法打开',
  UNSUPPORTED_TYPE: '不支持这种文件类型',
  RATE_LIMITED: '服务繁忙，请稍后重试',
  UNAVAILABLE: '网络暂时不可用，请稍后重试',
  WECHAT_LOGIN_FAILED: '登录失败，请重新进入',
};

export function formatMediaSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatMediaTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function mediaContentWidth(windowWidth: number): number {
  return Math.max(120, windowWidth - 66);
}

export function mediaStatusText(state: MediaRuntimeState): string {
  if (state.phase === 'loading') return '加载中…';
  if (state.phase === 'error') return state.error === '' ? '加载失败，请重试' : state.error;
  if (state.phase === 'unavailable') return state.error === '' ? '内容已失效' : state.error;
  return '';
}

export function mediaSpeedAfter(speed: number): number {
  if (speed === 1) return 1.25;
  if (speed === 1.25) return 1.5;
  if (speed === 1.5) return 2;
  return 1;
}

export function formatMediaSpeed(speed: number): string {
  return (Number.isInteger(speed) ? speed.toFixed(1) : String(speed)) + '×';
}

const MAX_IMAGE_DISPLAY_HEIGHT = 1600;

export function imageDisplayHeight(width: number, height: number, contentWidth: number): number {
  const raw = Math.round((contentWidth * height) / width);
  return Math.max(80, Math.min(MAX_IMAGE_DISPLAY_HEIGHT, raw));
}

export function videoDisplayHeight(width: number, height: number, contentWidth: number): number {
  const raw = Math.round((contentWidth * height) / width);
  return Math.max(160, Math.min(300, raw));
}

export function mediaGridColumns(_count: number): number {
  return 2;
}

export function mediaGridTileHeight(_count: number, contentWidth: number): number {
  const width = Math.max(1, Math.floor((contentWidth - 8) / 2));
  return Math.max(80, Math.round((width * 122) / 158));
}

export interface MediaItemView {
  readonly id: string;
  readonly kind: Media['kind'];
  readonly name: string;
  readonly mime: string;
  readonly bytes: number;
  readonly phase: MediaPhase;
  readonly src: string;
  readonly error: string;
  readonly height: number;
  readonly durationSec: number;
  readonly currentSec: number;
  readonly durationText: string;
  readonly timeText: string;
  readonly sizeText: string;
  readonly playing: boolean;
  readonly speedLabel: string;
  readonly progressPercent: number;
  readonly waveformWidth: number;
  readonly statusText: string;
}

export interface ImageTileView extends MediaItemView {
  readonly overlay: string;
  readonly marginRight: number;
}

export interface EntryMediaView extends Omit<Entry, 'media'> {
  readonly timeLabel: string;
  readonly images: ImageTileView[];
  readonly others: MediaItemView[];
  readonly allMedia: MediaItemView[];
}

function mediaDurationMs(media: Media, state: MediaRuntimeState): number {
  if (state.durationMs > 0) return state.durationMs;
  if (media.kind === 'audio' || media.kind === 'video') return media.durationMs;
  return 0;
}

export function toMediaItemView(
  media: Media,
  state: MediaRuntimeState,
  contentWidth: number,
): MediaItemView {
  const durationMs = mediaDurationMs(media, state);
  const durationSec = Math.max(1, Math.ceil(durationMs / 1000));
  const currentSec = Math.max(0, Math.min(durationSec, Math.floor(state.currentMs / 1000)));
  const progressPercent = Math.max(0, Math.min(100, Math.round((currentSec / durationSec) * 100)));
  const height =
    media.kind === 'video'
      ? videoDisplayHeight(media.width, media.height, contentWidth)
      : media.kind === 'image'
        ? imageDisplayHeight(media.width, media.height, contentWidth)
        : 0;
  return {
    id: media.id,
    kind: media.kind,
    name: media.name,
    mime: media.mime,
    bytes: media.bytes,
    phase: state.phase,
    src: state.src,
    error: state.error,
    height,
    durationSec,
    currentSec,
    durationText: formatMediaTime(durationMs),
    timeText: formatMediaTime(state.currentMs),
    sizeText: formatMediaSize(media.bytes),
    playing: state.playing,
    speedLabel: formatMediaSpeed(state.speed),
    progressPercent,
    waveformWidth: Math.max(120, contentWidth - 112),
    statusText: mediaStatusText(state),
  };
}

export function toEntryMediaView(
  entry: Entry,
  controller: Pick<MediaController, 'stateOf'>,
  contentWidth: number,
): EntryMediaView {
  const items = entry.media.map((media) =>
    toMediaItemView(media, controller.stateOf(media.id), contentWidth),
  );
  const imageItems = items.filter((item) => item.kind === 'image');
  const [single] = imageItems;
  const tileHeight =
    single === undefined
      ? 0
      : imageItems.length === 1
        ? single.height
        : mediaGridTileHeight(imageItems.length, contentWidth);
  const images = imageItems.slice(0, 2).map((item, index) => ({
    ...item,
    height: tileHeight,
    overlay: index === 1 && imageItems.length > 2 ? `+ ${imageItems.length - 2}` : '',
    marginRight: index === 0 ? 8 : 0,
  }));
  return {
    ...entry,
    timeLabel: entryTimeLabel(entry.time),
    images,
    others: items.filter((item) => item.kind !== 'image'),
    allMedia: items,
  };
}

export function applyMediaState(view: MediaItemView, state: MediaRuntimeState): MediaItemView {
  const durationSec =
    state.durationMs > 0 ? Math.max(1, Math.ceil(state.durationMs / 1000)) : view.durationSec;
  const durationText = state.durationMs > 0 ? formatMediaTime(state.durationMs) : view.durationText;
  const currentSec = Math.max(0, Math.min(durationSec, Math.floor(state.currentMs / 1000)));
  const progressPercent = Math.max(0, Math.min(100, Math.round((currentSec / durationSec) * 100)));
  return {
    ...view,
    phase: state.phase,
    src: state.src,
    error: state.error,
    durationSec,
    durationText,
    currentSec,
    timeText: formatMediaTime(state.currentMs),
    playing: state.playing,
    speedLabel: formatMediaSpeed(state.speed),
    progressPercent,
    statusText: mediaStatusText(state),
  };
}

export function findEntryMedia(entry: EntryMediaView, mediaId: string): MediaItemView | null {
  const image = entry.images.find((item) => item.id === mediaId);
  if (image !== undefined) return image;
  return entry.others.find((item) => item.id === mediaId) ?? null;
}

export interface ResolvedEntryMedia {
  readonly entry: EntryMediaView;
  readonly media: MediaItemView;
}

export function resolveEntryMedia(
  entries: readonly EntryMediaView[],
  entryId: string,
  mediaId: string,
): ResolvedEntryMedia | null {
  const entry = entries.find((item) => item.entryId === entryId);
  if (entry === undefined) return null;
  const media = findEntryMedia(entry, mediaId);
  if (media === null) return null;
  return { entry, media };
}

export interface MediaViewLocation {
  readonly entryIndex: number;
  readonly bucket: 'images' | 'others';
  readonly index: number;
  readonly view: MediaItemView;
}

export function locateMediaView(
  entries: readonly EntryMediaView[],
  mediaId: string,
): MediaViewLocation | null {
  for (const [entryIndex, entry] of entries.entries()) {
    const image = entry.images.find((item) => item.id === mediaId);
    if (image !== undefined) {
      return { entryIndex, bucket: 'images', index: entry.images.indexOf(image), view: image };
    }
    const other = entry.others.find((item) => item.id === mediaId);
    if (other !== undefined) {
      return { entryIndex, bucket: 'others', index: entry.others.indexOf(other), view: other };
    }
  }
  return null;
}

export function mediaViewPatch(
  entries: readonly EntryMediaView[],
  mediaId: string,
  state: MediaRuntimeState,
): Record<string, unknown> {
  const location = locateMediaView(entries, mediaId);
  if (location === null) return {};
  return {
    [`entryViews[${location.entryIndex}].${location.bucket}[${location.index}]`]: applyMediaState(
      location.view,
      state,
    ),
  };
}

export class MediaController {
  private api: MediaApi | null = null;
  private epoch = 0;
  private apiGeneration = 0;
  private readonly states = new Map<string, MediaRuntimeState>();
  private readonly files = new Set<string>();
  private readonly pending = new Map<string, Promise<string | null>>();
  private readonly tracked = new Set<Promise<void>>();
  private audio: WechatMiniprogram.InnerAudioContext | null = null;
  private audioId: string | null = null;
  private audioRequest = 0;
  private readonly openRequests = new Map<string, number>();
  private speed = 1;
  private onChange: MediaChangeListener | undefined;

  constructor(options: { readonly onChange?: MediaChangeListener } = {}) {
    this.onChange = options.onChange;
  }

  setApi(api: MediaApi | null): void {
    if (this.api === api) return;
    this.api = api;
    this.apiGeneration += 1;
    this.pending.clear();
    for (const [mediaId, state] of this.states) {
      if (state.phase !== 'loading') continue;
      this.update(mediaId, { phase: 'idle', error: '' });
    }
    this.suspendAudio();
  }

  renewSession(api: MediaApi): void {
    this.api = api;
    this.apiGeneration += 1;
    this.pending.clear();
    for (const [mediaId, state] of this.states) {
      if (state.phase === 'loading' || state.phase === 'error') {
        this.update(mediaId, { phase: 'idle', error: '' });
      }
    }
    this.suspendAudio();
  }

  setChangeListener(listener: MediaChangeListener | undefined): void {
    this.onChange = listener;
  }

  stateOf(mediaId: string): MediaRuntimeState {
    return this.states.get(mediaId) ?? IDLE_MEDIA_STATE;
  }

  private update(mediaId: string, patch: Partial<MediaRuntimeState>): void {
    const next = { ...this.stateOf(mediaId), ...patch };
    this.states.set(mediaId, next);
    this.onChange?.(mediaId, next);
  }

  private discardFile(path: string): void {
    try {
      wx.getFileSystemManager().unlinkSync(path);
    } catch {
      // A temporary file may have been removed by WeChat already.
    }
  }

  private actualFileSize(path: string): number {
    try {
      const stats = wx.getFileSystemManager().statSync(path, false);
      if (Array.isArray(stats)) return -1;
      return stats.size;
    } catch {
      return -1;
    }
  }

  private token(): { readonly epoch: number; readonly api: number } {
    return { epoch: this.epoch, api: this.apiGeneration };
  }

  private isCurrent(token: { readonly epoch: number; readonly api: number }): boolean {
    return token.epoch === this.epoch && token.api === this.apiGeneration;
  }

  private clearPending(mediaId: string, task: Promise<string | null> | undefined): void {
    if (task !== undefined && this.pending.get(mediaId) === task) this.pending.delete(mediaId);
  }

  private load(media: MediaRef, api: MediaApi): Promise<string | null> {
    const existing = this.pending.get(media.id);
    if (existing !== undefined) return existing;
    const current = this.stateOf(media.id);
    if (current.phase === 'ready' && current.src !== '') return Promise.resolve(current.src);
    const epoch = this.epoch;
    const apiGeneration = this.apiGeneration;
    const isCurrent = () => epoch === this.epoch && apiGeneration === this.apiGeneration;
    this.update(media.id, { phase: 'loading', error: '' });
    const ref: { task: Promise<string | null> | undefined } = { task: undefined };
    const task = (async (): Promise<string | null> => {
      let result: ApiResult<DownloadedMedia>;
      try {
        result = await api.downloadMedia(media.id, 'original');
      } catch {
        if (isCurrent()) {
          this.update(media.id, { phase: 'error', error: '网络暂时不可用，请稍后重试' });
        }
        this.clearPending(media.id, ref.task);
        return null;
      }
      if (!isCurrent()) {
        if (result.ok) this.discardFile(result.value.tempFilePath);
        this.clearPending(media.id, ref.task);
        return null;
      }
      if (!result.ok) {
        const unavailable = result.error.code === 'NOT_FOUND' || result.error.code === 'EXPIRED';
        this.update(media.id, {
          phase: unavailable ? 'unavailable' : 'error',
          error: MEDIA_FAILURE_MESSAGES[result.error.code],
        });
        this.clearPending(media.id, ref.task);
        return null;
      }
      const downloaded = result.value;
      const headerType = downloaded.contentType
        .split(';')
        .slice(0, 1)
        .join('')
        .trim()
        .toLowerCase();
      const typeMatches = headerType === media.mime.toLowerCase();
      let sizeMatches = downloaded.contentLength === media.bytes;
      if (sizeMatches) {
        sizeMatches = this.actualFileSize(downloaded.tempFilePath) === media.bytes;
      }
      if (!typeMatches || !sizeMatches) {
        this.discardFile(downloaded.tempFilePath);
        this.update(media.id, { phase: 'error', error: '文件校验失败，请重试' });
        this.clearPending(media.id, ref.task);
        return null;
      }
      this.files.add(downloaded.tempFilePath);
      this.update(media.id, {
        phase: 'ready',
        src: downloaded.tempFilePath,
        error: '',
      });
      this.clearPending(media.id, ref.task);
      return downloaded.tempFilePath;
    })();
    ref.task = task;
    this.pending.set(media.id, task);
    return task;
  }

  private track(promise: Promise<unknown>): void {
    const settled = promise.then(() => {
      this.tracked.delete(settled);
    });
    this.tracked.add(settled);
  }

  ensureVisible(mediaList: readonly MediaRef[]): void {
    const api = this.api;
    if (api === null) return;
    for (const media of mediaList) {
      if (media.kind !== 'image') continue;
      if (this.stateOf(media.id).phase !== 'idle') continue;
      this.track(this.load(media, api));
    }
  }

  async preview(mediaList: readonly MediaRef[], selectedId: string): Promise<void> {
    const api = this.api;
    if (api === null) return;
    const candidates = mediaList.filter(
      (media): media is MediaRef & { readonly kind: 'image' | 'video' } =>
        media.kind === 'image' || media.kind === 'video',
    );
    const token = this.token();
    const ready: Array<{
      readonly id: string;
      readonly url: string;
      readonly type: 'image' | 'video';
    }> = [];
    for (const media of candidates) {
      const url = await this.load(media, api);
      if (!this.isCurrent(token)) return;
      if (url !== null) {
        ready.push({ id: media.id, url, type: media.kind });
      }
    }
    const current = ready.findIndex((item) => item.id === selectedId);
    if (current < 0 || !this.isCurrent(token)) return;
    await wx.previewMedia({
      sources: ready.map((item) => ({ url: item.url, type: item.type })),
      current,
    });
  }

  async openFile(media: MediaRef): Promise<void> {
    const api = this.api;
    if (api === null) return;
    const token = this.token();
    const path = await this.load(media, api);
    if (path === null || !this.isCurrent(token)) return;
    const request = (this.openRequests.get(media.id) ?? 0) + 1;
    this.openRequests.set(media.id, request);
    this.update(media.id, { error: '' });
    wx.openDocument({
      filePath: path,
      fileType: 'pdf',
      showMenu: true,
      success: () => {
        if (!this.isCurrent(token) || this.openRequests.get(media.id) !== request) return;
        this.update(media.id, { error: '' });
      },
      fail: () => {
        if (!this.isCurrent(token) || this.openRequests.get(media.id) !== request) return;
        this.update(media.id, { error: '无法打开该文件' });
      },
    });
  }

  private createAudio(mediaId: string): WechatMiniprogram.InnerAudioContext {
    const context = wx.createInnerAudioContext();
    context.autoplay = false;
    const current = () => this.audio === context && this.audioId === mediaId;
    context.onTimeUpdate(() => {
      if (!current()) return;
      this.update(mediaId, {
        currentMs: Math.round(context.currentTime * 1000),
        playing: !context.paused,
      });
    });
    context.onCanplay(() => {
      if (!current()) return;
      const durationMs = Math.round(context.duration * 1000);
      if (durationMs > 0) this.update(mediaId, { durationMs });
    });
    context.onEnded(() => {
      if (!current()) return;
      this.update(mediaId, { playing: false, currentMs: 0 });
    });
    context.onError(() => {
      if (!current()) return;
      this.update(mediaId, {
        playing: false,
        phase: 'error',
        error: '音频播放失败，请重试',
      });
    });
    context.onPlay(() => {
      if (!current()) return;
      this.update(mediaId, { playing: true });
    });
    context.onPause(() => {
      if (!current()) return;
      this.update(mediaId, { playing: false });
    });
    this.audio = context;
    this.audioId = mediaId;
    return context;
  }

  private stopCurrentAudio(): void {
    const context = this.audio;
    const id = this.audioId;
    this.audio = null;
    this.audioId = null;
    if (context !== null) {
      context.stop();
      context.destroy();
    }
    if (id !== null) this.update(id, { playing: false, currentMs: 0 });
  }

  suspendAudio(): void {
    this.audioRequest += 1;
    this.stopCurrentAudio();
  }

  async toggleAudio(media: MediaRef): Promise<void> {
    const api = this.api;
    if (api === null) return;
    if (this.audioId === media.id && this.audio !== null) {
      if (this.stateOf(media.id).playing) this.audio.pause();
      else this.audio.play();
      return;
    }
    this.audioRequest += 1;
    const request = this.audioRequest;
    const token = this.token();
    this.stopCurrentAudio();
    const path = await this.load(media, api);
    if (path === null || request !== this.audioRequest || !this.isCurrent(token)) return;
    const context = this.createAudio(media.id);
    this.speed = 1;
    context.playbackRate = 1;
    context.src = path;
    this.update(media.id, { speed: 1, currentMs: 0, playing: false, error: '' });
    context.play();
  }

  seekAudio(mediaId: string, seconds: number): void {
    if (this.audioId !== mediaId || this.audio === null) return;
    const context = this.audio;
    const target = Math.max(0, seconds);
    context.seek(target);
    this.update(mediaId, { currentMs: Math.round(target * 1000) });
  }

  cycleSpeed(mediaId: string): void {
    if (this.audioId !== mediaId || this.audio === null) return;
    const context = this.audio;
    const next = mediaSpeedAfter(this.speed);
    this.speed = next;
    context.playbackRate = next;
    this.update(mediaId, { speed: next });
  }

  reset(): void {
    this.suspendAudio();
    this.epoch += 1;
    this.states.clear();
    this.pending.clear();
    this.openRequests.clear();
    for (const file of this.files) {
      this.files.delete(file);
      this.discardFile(file);
    }
  }
}

export interface MediaVisibilityObserver {
  disconnect(): void;
}

export const NOOP_MEDIA_OBSERVER: MediaVisibilityObserver = {
  disconnect() {},
};

export interface MediaObserverScope {
  createIntersectionObserver?(options: {
    observeAll: boolean;
  }): WechatMiniprogram.IntersectionObserver;
}

export function observeNearbyMedia(
  onVisible: (entryId: string) => void,
  page?: MediaObserverScope,
): MediaVisibilityObserver {
  const scope = page?.createIntersectionObserver
    ? page
    : typeof wx === 'undefined'
      ? undefined
      : wx;
  if (typeof scope?.createIntersectionObserver !== 'function') {
    return NOOP_MEDIA_OBSERVER;
  }
  const observer = scope.createIntersectionObserver({ observeAll: true });
  observer.relativeToViewport({ top: 200, bottom: 200 });
  observer.observe('.entry', (result) => {
    if (typeof result.intersectionRatio === 'number' && result.intersectionRatio <= 0) return;
    if (!result.id.startsWith('entry-')) return;
    const entryId = result.id.slice(6);
    if (entryId.length === 0) return;
    onVisible(entryId);
  });
  return {
    disconnect() {
      observer.disconnect();
    },
  };
}

export function observeEntryMedia(
  getEntries: () => readonly EntryMediaView[],
  controller: Pick<MediaController, 'ensureVisible'>,
  page?: MediaObserverScope,
): MediaVisibilityObserver {
  return observeNearbyMedia((entryId) => {
    const entry = getEntries().find((item) => item.entryId === entryId);
    if (entry === undefined) return;
    controller.ensureVisible([...entry.images, ...entry.others]);
  }, page);
}
