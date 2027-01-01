import { beforeEach, expect, it, vi } from 'vite-plus/test';
import type { Entry } from '../../shared/contracts/journal.js';
import type { Media, MediaVariant } from '../../shared/contracts/media.js';
import type { ApiResult, DownloadedMedia } from '../api-client.js';
import {
  applyMediaState,
  formatMediaSize,
  formatMediaTime,
  IDLE_MEDIA_STATE,
  imageDisplayHeight,
  findEntryMedia,
  locateMediaView,
  mediaContentWidth,
  mediaGridColumns,
  mediaGridTileHeight,
  mediaSpeedAfter,
  MediaController,
  mediaStatusText,
  mediaViewPatch,
  NOOP_MEDIA_OBSERVER,
  observeNearbyMedia,
  observeEntryMedia,
  resolveEntryMedia,
  toEntryMediaView,
  toMediaItemView,
  videoDisplayHeight,
  type MediaRuntimeState,
} from './media.js';

interface MockAudio {
  autoplay: boolean;
  src: string;
  playbackRate: number;
  currentTime: number;
  duration: number;
  paused: boolean;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  seek: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  onTimeUpdate(callback: () => void): void;
  onCanplay(callback: () => void): void;
  onEnded(callback: () => void): void;
  onError(callback: () => void): void;
  onPlay(callback: () => void): void;
  onPause(callback: () => void): void;
  emit(event: 'time' | 'canplay' | 'ended' | 'error' | 'play' | 'pause'): void;
}

const contexts: MockAudio[] = [];
let unlinked: string[] = [];
let unlinkThrows = false;
let statSize = 100;
let statThrows = false;
let statArray = false;
let previews: unknown[] = [];
let openedFiles: string[] = [];
let openedOptions: Array<{ filePath: string; showMenu?: boolean; fileType?: string }> = [];
let openDocumentFails = false;
let lateOpenFailure = false;
let lateOpenSuccess = false;
let pendingOpenFailure: (() => void) | null = null;
let pendingOpenSuccess: (() => void) | null = null;

interface MockObserver {
  relativeToViewport(margins: unknown): MockObserver;
  observe(
    selector: string,
    callback: (result: { id: string; intersectionRatio?: number }) => void,
  ): void;
  disconnect(): void;
}
interface WxMock {
  getFileSystemManager(): {
    unlinkSync(path: string): void;
    statSync(path: string, recursive: boolean): unknown;
  };
  createInnerAudioContext(): MockAudio;
  previewMedia(options: unknown): void;
  openDocument(options: {
    filePath: string;
    showMenu?: boolean;
    fileType?: string;
    success?: () => void;
    fail?: () => void;
  }): void;
  createIntersectionObserver?: () => MockObserver;
}

function createMockAudio(): MockAudio {
  const callbacks: Record<string, () => void> = {};
  const context: MockAudio = {
    autoplay: false,
    src: '',
    playbackRate: 1,
    currentTime: 0,
    duration: 0,
    paused: true,
    play: vi.fn<() => void>(),
    pause: vi.fn<() => void>(),
    stop: vi.fn<() => void>(),
    seek: vi.fn<(position: number) => void>(),
    destroy: vi.fn<() => void>(),
    onTimeUpdate(callback) {
      callbacks.time = callback;
    },
    onCanplay(callback) {
      callbacks.canplay = callback;
    },
    onEnded(callback) {
      callbacks.ended = callback;
    },
    onError(callback) {
      callbacks.error = callback;
    },
    onPlay(callback) {
      callbacks.play = callback;
    },
    onPause(callback) {
      callbacks.pause = callback;
    },
    emit(event) {
      callbacks[event]?.();
    },
  };
  return context;
}

const wxMock: WxMock = {
  getFileSystemManager() {
    return {
      unlinkSync(path: string) {
        unlinked.push(path);
        if (unlinkThrows) throw new Error('unlink:fail');
      },
      statSync(_path: string, _recursive: boolean) {
        if (statThrows) throw new Error('stat:fail');
        if (statArray) return [{ path: _path, stats: { size: statSize } }];
        return { size: statSize };
      },
    };
  },
  createInnerAudioContext() {
    const context = createMockAudio();
    contexts.push(context);
    return context;
  },
  previewMedia(options: unknown) {
    previews.push(options);
  },
  openDocument(options: {
    filePath: string;
    showMenu?: boolean;
    fileType?: string;
    success?: () => void;
    fail?: () => void;
  }) {
    openedFiles.push(options.filePath);
    openedOptions.push(options);
    if (openDocumentFails) {
      if (lateOpenFailure) pendingOpenFailure = options.fail ?? null;
      else options.fail?.();
    } else if (lateOpenSuccess) {
      pendingOpenSuccess = options.success ?? null;
    } else {
      options.success?.();
    }
  },
};
vi.stubGlobal('wx', wxMock);

let downloadCalls: Array<{ id: string; variant: MediaVariant }> = [];
let downloadImpl: (id: string, variant: MediaVariant) => Promise<ApiResult<DownloadedMedia>> = (
  id,
) =>
  Promise.resolve({
    ok: true,
    value: { tempFilePath: `/tmp/${id}`, contentType: 'image/jpeg', contentLength: 100 },
  });
const api = {
  downloadMedia(id: string, variant: MediaVariant) {
    downloadCalls.push({ id, variant });
    return downloadImpl(id, variant);
  },
};

beforeEach(() => {
  contexts.length = 0;
  unlinked = [];
  unlinkThrows = false;
  statSize = 100;
  statThrows = false;
  statArray = false;
  previews = [];
  openedFiles = [];
  openedOptions = [];
  openDocumentFails = false;
  lateOpenFailure = false;
  lateOpenSuccess = false;
  pendingOpenFailure = null;
  pendingOpenSuccess = null;
  downloadCalls = [];
  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'image/jpeg', contentLength: 100 },
    });
});

function makeImage(id: string, bytes = 100, width = 100, height = 200): Media {
  return {
    id,
    kind: 'image',
    name: `${id}.jpg`,
    mime: 'image/jpeg',
    bytes,
    hasThumb: false,
    width,
    height,
  };
}
function makeVideo(id: string, bytes = 200, width = 320, height = 180, durationMs = 5000): Media {
  return {
    id,
    kind: 'video',
    name: `${id}.mp4`,
    mime: 'video/mp4',
    bytes,
    hasThumb: false,
    width,
    height,
    durationMs,
  };
}
function makeAudio(id: string, bytes = 300, durationMs = 3000): Media {
  return {
    id,
    kind: 'audio',
    name: `${id}.m4a`,
    mime: 'audio/mp4',
    bytes,
    hasThumb: false,
    durationMs,
  };
}
function makeFile(id: string, bytes = 2048): Media {
  return { id, kind: 'file', name: `${id}.pdf`, mime: 'application/pdf', bytes, hasThumb: false };
}

function deferred<T>() {
  let resolve: ((value: T) => void) | null = null;
  let reject: ((error: Error) => void) | null = null;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return {
    promise,
    resolve(value: T) {
      if (resolve !== null) resolve(value);
    },
    reject(error: Error) {
      if (reject !== null) reject(error);
    },
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

it('formats sizes, times, widths and speed cycles', () => {
  expect(formatMediaSize(512)).toBe('512 B');
  expect(formatMediaSize(1536)).toBe('1.5 KB');
  expect(formatMediaSize(3 * 1024 * 1024)).toBe('3.0 MB');
  expect(formatMediaTime(-500)).toBe('00:00');
  expect(formatMediaTime(65_500)).toBe('01:05');
  expect(mediaSpeedAfter(1)).toBe(1.25);
  expect(mediaSpeedAfter(1.25)).toBe(1.5);
  expect(mediaSpeedAfter(1.5)).toBe(2);
  expect(mediaSpeedAfter(2)).toBe(1);
  expect(mediaSpeedAfter(9)).toBe(1);
  expect(imageDisplayHeight(100, 50, 300)).toBe(150);
  expect(imageDisplayHeight(100, 10, 300)).toBe(80);
  expect(imageDisplayHeight(1, 100_000, 300)).toBe(1600);
  expect(videoDisplayHeight(320, 180, 300)).toBe(169);
  expect(videoDisplayHeight(100, 400, 300)).toBe(300);
  expect(videoDisplayHeight(1000, 100, 300)).toBe(160);
  expect(mediaGridColumns(2)).toBe(2);
  expect(mediaGridColumns(3)).toBe(2);
  expect(mediaGridTileHeight(2, 302)).toBe(114);
  expect(mediaGridTileHeight(3, 324)).toBe(122);
  expect(mediaContentWidth(390)).toBe(324);
  expect(mediaContentWidth(100)).toBe(120);
  expect(mediaStatusText(IDLE_MEDIA_STATE)).toBe('');
  expect(mediaStatusText({ ...IDLE_MEDIA_STATE, phase: 'loading' })).toBe('加载中…');
  expect(mediaStatusText({ ...IDLE_MEDIA_STATE, phase: 'error', error: '' })).toBe(
    '加载失败，请重试',
  );
  expect(mediaStatusText({ ...IDLE_MEDIA_STATE, phase: 'error', error: '坏了' })).toBe('坏了');
  expect(mediaStatusText({ ...IDLE_MEDIA_STATE, phase: 'unavailable', error: '' })).toBe(
    '内容已失效',
  );
  expect(mediaStatusText({ ...IDLE_MEDIA_STATE, phase: 'unavailable', error: '已过期' })).toBe(
    '已过期',
  );
});

it('observes nearby entries when intersection observers are available', () => {
  const seen: string[] = [];
  delete wxMock.createIntersectionObserver;
  const fallback = observeNearbyMedia((entryId) => seen.push(entryId));
  fallback.disconnect();
  expect(seen).toStrictEqual([]);

  const holder: {
    callback: ((result: { id: string; intersectionRatio?: number }) => void) | null;
  } = { callback: null };
  let disconnected = false;
  let margins: unknown = null;
  let options: unknown = null;
  wxMock.createIntersectionObserver = (...args: unknown[]) => {
    options = args[0];
    return {
      relativeToViewport(value) {
        margins = value;
        return this;
      },
      observe(selector, listener) {
        expect(selector).toBe('.entry');
        holder.callback = listener;
      },
      disconnect() {
        disconnected = true;
      },
    };
  };
  const observer = observeNearbyMedia((entryId) => seen.push(entryId));
  expect(options).toStrictEqual({ observeAll: true });
  expect(margins).toStrictEqual({ top: 200, bottom: 200 });
  const callback = holder.callback;
  if (callback === null) throw new Error('observer callback was not registered');
  callback({ id: 'entry-e1' });
  callback({ id: 'entry-out', intersectionRatio: 0 });
  callback({ id: 'entry-e2', intersectionRatio: 0.5 });
  callback({ id: 'bad' });
  callback({ id: 'entry-' });
  expect(seen).toStrictEqual(['e1', 'e2']);
  observer.disconnect();
  expect(disconnected).toBe(true);
  delete wxMock.createIntersectionObserver;
});

it('routes nearby entries to the controller and builds media patches', () => {
  const image = makeImage('a');
  const audio = makeAudio('s');
  const entry: Entry = {
    entryId: 'e1',
    day: '2026-12-28',
    time: null,
    text: 'text',
    recordedAt: '2026-12-28T00:00:00.000Z',
    media: [image, audio],
  };
  const view = toEntryMediaView(entry, { stateOf: () => IDLE_MEDIA_STATE }, 300);
  const ensured: unknown[] = [];
  const holder: { callback: ((result: { id: string }) => void) | null } = { callback: null };
  wxMock.createIntersectionObserver = () => ({
    relativeToViewport() {
      return this;
    },
    observe(_selector, listener) {
      holder.callback = listener;
    },
    disconnect() {},
  });
  observeEntryMedia(() => [view], {
    ensureVisible(list) {
      ensured.push(...list);
    },
  });
  const callback = holder.callback;
  if (callback === null) throw new Error('observer callback was not registered');
  callback({ id: 'entry-e1' });
  callback({ id: 'entry-missing' });
  expect(ensured).toHaveLength(2);
  delete wxMock.createIntersectionObserver;

  const patch = mediaViewPatch([view], 's', { ...IDLE_MEDIA_STATE, phase: 'ready', playing: true });
  expect(patch['entryViews[0].others[0]']).toMatchObject({ id: 's', playing: true });
  expect(mediaViewPatch([view], 'missing', IDLE_MEDIA_STATE)).toStrictEqual({});
  NOOP_MEDIA_OBSERVER.disconnect();

  const changes: unknown[] = [];
  const controller = new MediaController();
  controller.setChangeListener((id, state) => changes.push({ id, state }));
  controller.ensureVisible([image]);
  expect(changes).toStrictEqual([]);
  controller.setChangeListener(undefined);
  controller.ensureVisible([makeImage('b')]);
  expect(changes).toStrictEqual([]);
});

it('builds media and entry views with placeholders, grids and overlays', () => {
  const image = makeImage('a');
  const video = makeVideo('v');
  const audio = makeAudio('s');
  const file = makeFile('f');
  const item = toMediaItemView(image, { ...IDLE_MEDIA_STATE, phase: 'ready', src: '/tmp/a' }, 300);
  expect(item).toMatchObject({
    id: 'a',
    kind: 'image',
    height: 600,
    src: '/tmp/a',
    sizeText: '100 B',
    durationSec: 1,
    speedLabel: '1.0×',
  });
  const videoView = toMediaItemView(
    video,
    { ...IDLE_MEDIA_STATE, durationMs: 7000, currentMs: 2500 },
    300,
  );
  expect(videoView).toMatchObject({
    height: videoDisplayHeight(320, 180, 300),
    durationSec: 7,
    currentSec: 2,
    durationText: '00:07',
    timeText: '00:02',
  });
  expect(toMediaItemView(audio, { ...IDLE_MEDIA_STATE, currentMs: 99_000 }, 300)).toMatchObject({
    height: 0,
    durationSec: 3,
    currentSec: 3,
  });
  expect(toMediaItemView(file, IDLE_MEDIA_STATE, 300)).toMatchObject({
    height: 0,
    durationSec: 1,
    durationText: '00:00',
  });

  const states = new Map<string, MediaRuntimeState>([
    ['a', { ...IDLE_MEDIA_STATE, phase: 'ready', src: '/tmp/a' }],
  ]);
  const controller = { stateOf: (id: string) => states.get(id) ?? IDLE_MEDIA_STATE };
  const emptyEntry: Entry = {
    entryId: 'e0',
    day: '2026-12-28',
    time: null,
    text: 'text',
    recordedAt: '2026-12-28T00:00:00.000Z',
    media: [],
  };
  expect(toEntryMediaView(emptyEntry, controller, 300)).toMatchObject({
    timeLabel: '时间未记',
    images: [],
    others: [],
  });
  expect(toEntryMediaView({ ...emptyEntry, time: '09:30' }, controller, 300).timeLabel).toBe(
    '记录于 09:30',
  );
  const one = toEntryMediaView(
    { ...emptyEntry, media: [image, video, audio, file] },
    controller,
    300,
  );
  expect(one.images).toHaveLength(1);
  expect(one.images[0]).toMatchObject({ height: 600, overlay: '', src: '/tmp/a' });
  expect(one.others.map((m) => m.kind)).toStrictEqual(['video', 'audio', 'file']);
  expect(one.allMedia.map((m) => m.kind)).toStrictEqual(['image', 'video', 'audio', 'file']);
  const two = toEntryMediaView(
    { ...emptyEntry, media: [makeImage('a'), makeImage('b')] },
    controller,
    300,
  );
  expect(two.images).toHaveLength(2);
  expect(two.images[0]?.height).toBe(mediaGridTileHeight(2, 300));
  const three = toEntryMediaView(
    { ...emptyEntry, media: [makeImage('a'), makeImage('b'), makeImage('c')] },
    controller,
    300,
  );
  expect(three.images.map((tile) => tile.overlay)).toStrictEqual(['', '+ 1']);
  const four = toEntryMediaView(
    { ...emptyEntry, media: [makeImage('a'), makeImage('b'), makeImage('c'), makeImage('d')] },
    controller,
    300,
  );
  expect(four.images.map((tile) => tile.overlay)).toStrictEqual(['', '+ 2']);
  expect(four.images).toHaveLength(2);
  expect(four.allMedia).toHaveLength(4);
});

it('updates one media view with runtime progress and derived duration', () => {
  const base = toMediaItemView(makeAudio('a', 300, 3000), IDLE_MEDIA_STATE, 300);
  const ready = applyMediaState(base, {
    ...IDLE_MEDIA_STATE,
    phase: 'ready',
    playing: true,
    currentMs: 1500,
    durationMs: 4000,
    speed: 1.25,
  });
  expect(ready).toMatchObject({
    phase: 'ready',
    playing: true,
    durationSec: 4,
    durationText: '00:04',
    currentSec: 1,
    timeText: '00:01',
    speedLabel: '1.25×',
  });
  const same = applyMediaState(base, { ...IDLE_MEDIA_STATE, phase: 'error', error: 'failed' });
  expect(same).toMatchObject({
    phase: 'error',
    error: 'failed',
    durationSec: 3,
    durationText: '00:03',
  });
});

it('finds media views for rendering updates and page actions', () => {
  const image = makeImage('a');
  const audio = makeAudio('s');
  const entry: Entry = {
    entryId: 'e1',
    day: '2026-12-28',
    time: null,
    text: 'text',
    recordedAt: '2026-12-28T00:00:00.000Z',
    media: [image, audio],
  };
  const view = toEntryMediaView(entry, { stateOf: () => IDLE_MEDIA_STATE }, 300);
  expect(findEntryMedia(view, 'a')).toMatchObject({ id: 'a', kind: 'image' });
  expect(findEntryMedia(view, 's')).toMatchObject({ id: 's', kind: 'audio' });
  expect(findEntryMedia(view, 'missing')).toBeNull();
  expect(resolveEntryMedia([view], 'e1', 's')).toMatchObject({
    entry: { entryId: 'e1' },
    media: { id: 's' },
  });
  expect(resolveEntryMedia([view], 'e1', 'missing')).toBeNull();
  expect(resolveEntryMedia([view], 'missing', 'a')).toBeNull();
  expect(locateMediaView([view], 'a')).toMatchObject({
    entryIndex: 0,
    bucket: 'images',
    index: 0,
  });
  expect(locateMediaView([view], 's')).toMatchObject({
    entryIndex: 0,
    bucket: 'others',
    index: 0,
  });
  expect(locateMediaView([view], 'missing')).toBeNull();
});

it('loads visible images once, validates downloads and cleans temporary files', async () => {
  const changes: Array<{ id: string; state: MediaRuntimeState }> = [];
  const controller = new MediaController({
    onChange: (id, state) => {
      changes.push({ id, state });
    },
  });
  const image = makeImage('a');
  const audio = makeAudio('s');
  controller.ensureVisible([audio, image]);
  await flush();
  expect(controller.stateOf('a')).toStrictEqual(IDLE_MEDIA_STATE);
  expect(downloadCalls).toStrictEqual([]);
  expect(changes).toStrictEqual([]);
  controller.setApi(api);
  controller.reset();
  statSize = 100;
  controller.ensureVisible([audio, image, image]);
  controller.ensureVisible([image]);
  await flush();
  expect(downloadCalls).toStrictEqual([{ id: 'a', variant: 'original' }]);
  expect(controller.stateOf('a')).toMatchObject({ phase: 'ready', src: '/tmp/a', error: '' });
  expect(controller.stateOf('s').phase).toBe('idle');
  expect(changes.at(-1)?.state.phase).toBe('ready');
  controller.ensureVisible([image]);
  await flush();
  expect(downloadCalls).toHaveLength(1);
  unlinkThrows = true;
  controller.reset();
  expect(unlinked).toStrictEqual(['/tmp/a']);
});

it('rejects downloads with mismatched type, length or file size', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const image = makeImage('a');

  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'text/html', contentLength: 100 },
    });
  controller.ensureVisible([image]);
  await flush();
  expect(controller.stateOf('a')).toMatchObject({ phase: 'error', error: '文件校验失败，请重试' });
  expect(unlinked).toContain('/tmp/a');

  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'IMAGE/JPEG', contentLength: 99 },
    });
  unlinked = [];
  const length = new MediaController();
  length.setApi(api);
  length.ensureVisible([image]);
  await flush();
  expect(length.stateOf('a').phase).toBe('error');
  expect(unlinked).toStrictEqual(['/tmp/a']);

  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: {
        tempFilePath: `/tmp/${id}`,
        contentType: 'image/jpeg; charset=binary',
        contentLength: 100,
      },
    });
  statSize = 99;
  unlinked = [];
  const stat = new MediaController();
  stat.setApi(api);
  stat.ensureVisible([image]);
  await flush();
  expect(stat.stateOf('a').phase).toBe('error');
  statThrows = true;
  const throws = new MediaController();
  throws.setApi(api);
  throws.ensureVisible([image]);
  await flush();
  expect(throws.stateOf('a').phase).toBe('error');
  statThrows = false;
  statArray = true;
  const array = new MediaController();
  array.setApi(api);
  array.ensureVisible([image]);
  await flush();
  expect(array.stateOf('a').phase).toBe('error');
  unlinked = [];
  controller.reset();
});

it('maps download failures to unavailable and retryable states', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const image = makeImage('a');
  const codes = [
    ['NOT_FOUND', 'unavailable', '内容已失效'],
    ['EXPIRED', 'unavailable', '内容已失效'],
    ['UNAVAILABLE', 'error', '网络暂时不可用，请稍后重试'],
    ['FORBIDDEN', 'error', '无权访问这个文件'],
  ] as const;
  for (const [code, phase, error] of codes) {
    downloadImpl = () =>
      Promise.resolve({
        ok: false,
        error: { code, retryable: code === 'UNAVAILABLE', requestId: null },
      });
    const next = new MediaController();
    next.setApi(api);
    next.ensureVisible([image]);
    await flush();
    expect(next.stateOf('a')).toMatchObject({ phase, error });
    next.reset();
  }
  controller.reset();
});

it('deduplicates pending downloads and ignores stale results after reset', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const first = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = () => first.promise;
  const image = makeImage('a');
  controller.ensureVisible([image]);
  controller.ensureVisible([image]);
  const previewing = controller.preview([image], 'a');
  expect(downloadCalls).toHaveLength(1);
  controller.reset();
  first.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/stale', contentType: 'image/jpeg', contentLength: 100 },
  });
  await previewing;
  await flush();
  expect(unlinked).toContain('/tmp/stale');
  expect(controller.stateOf('a')).toStrictEqual(IDLE_MEDIA_STATE);

  const second = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = () => second.promise;
  controller.setApi(api);
  controller.ensureVisible([image]);
  controller.reset();
  second.resolve({ ok: false, error: { code: 'UNAVAILABLE', retryable: true, requestId: null } });
  await flush();
  expect(controller.stateOf('a')).toStrictEqual(IDLE_MEDIA_STATE);

  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'image/gif', contentLength: 100 },
    });
  controller.ensureVisible([image]);
  await flush();
  expect(controller.stateOf('a').phase).toBe('error');

  const rejected = new MediaController();
  rejected.setApi({
    downloadMedia: () => Promise.reject(new Error('transport failed')),
  });
  rejected.ensureVisible([image]);
  await flush();
  expect(rejected.stateOf('a')).toMatchObject({
    phase: 'error',
    error: '网络暂时不可用，请稍后重试',
  });

  const held = deferred<ApiResult<DownloadedMedia>>();
  const staleRejected = new MediaController();
  staleRejected.setApi({ downloadMedia: () => held.promise });
  staleRejected.ensureVisible([image]);
  staleRejected.reset();
  held.reject(new Error('late transport failure'));
  await flush();
  expect(staleRejected.stateOf('a')).toStrictEqual(IDLE_MEDIA_STATE);

  const reuse = new MediaController();
  const oldAttempt = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = () => oldAttempt.promise;
  reuse.setApi(api);
  reuse.ensureVisible([image]);
  reuse.reset();
  const newAttempt = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = () => newAttempt.promise;
  reuse.ensureVisible([image]);
  oldAttempt.reject(new Error('late failure'));
  await flush();
  newAttempt.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/a', contentType: 'image/jpeg', contentLength: 100 },
  });
  await flush();
  expect(reuse.stateOf('a').phase).toBe('ready');
});

it('previews ready images and videos in native preview and opens documents natively', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const image = makeImage('a');
  const video = makeVideo('v', 100);
  downloadImpl = (id) => {
    if (id === 'v') {
      return Promise.resolve({
        ok: true,
        value: { tempFilePath: '/tmp/v', contentType: 'video/mp4', contentLength: 100 },
      });
    }
    return Promise.resolve({
      ok: true,
      value: { tempFilePath: '/tmp/a', contentType: 'image/jpeg', contentLength: 100 },
    });
  };
  await controller.preview([image, makeAudio('s'), video, makeFile('f')], 'v');
  expect(previews).toStrictEqual([
    {
      sources: [
        { url: '/tmp/a', type: 'image' },
        { url: '/tmp/v', type: 'video' },
      ],
      current: 1,
    },
  ]);
  await controller.preview([makeAudio('s'), makeFile('f')], 's');
  expect(previews).toHaveLength(1);
  await controller.preview([makeFile('f')], 'f');
  expect(previews).toHaveLength(1);

  const failed = new MediaController();
  failed.setApi(api);
  downloadImpl = () =>
    Promise.resolve({
      ok: false,
      error: { code: 'NOT_FOUND', retryable: false, requestId: null },
    });
  await failed.preview([image], 'a');
  expect(previews).toHaveLength(1);
  await failed.openFile(makeFile('f'));
  expect(openedFiles).toStrictEqual([]);

  openedFiles = [];
  downloadCalls = [];
  openDocumentFails = true;
  const file = makeFile('f', 2048);
  statSize = 2048;
  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'application/pdf', contentLength: 2048 },
    });
  await controller.openFile(file);
  expect(openedFiles).toStrictEqual(['/tmp/f']);
  expect(openedOptions[0]).toMatchObject({ fileType: 'pdf', showMenu: true });
  expect(controller.stateOf('f')).toMatchObject({ phase: 'ready', error: '无法打开该文件' });
  await controller.openFile(file);
  expect(openedFiles).toStrictEqual(['/tmp/f', '/tmp/f']);
  expect(downloadCalls.filter((call) => call.id === 'f')).toHaveLength(1);
});

it('clears a native open failure after retrying the cached file', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const file = makeFile('f', 2048);
  statSize = 2048;
  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'application/pdf', contentLength: 2048 },
    });
  openDocumentFails = true;
  await controller.openFile(file);
  expect(controller.stateOf('f')).toMatchObject({ phase: 'ready', error: '无法打开该文件' });
  openDocumentFails = false;
  await controller.openFile(file);
  expect(controller.stateOf('f')).toMatchObject({ phase: 'ready', error: '' });
  expect(openedFiles).toStrictEqual(['/tmp/f', '/tmp/f']);
  expect(downloadCalls.filter((call) => call.id === 'f')).toHaveLength(1);
});

it('ignores native open callbacks from an earlier attempt', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const file = makeFile('f', 2048);
  statSize = 2048;
  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'application/pdf', contentLength: 2048 },
    });
  openDocumentFails = true;
  lateOpenFailure = true;
  await controller.openFile(file);
  const fail = pendingOpenFailure;
  if (fail === null) throw new Error('openDocument failure callback was not captured');
  openDocumentFails = false;
  lateOpenFailure = false;
  await controller.openFile(file);
  expect(controller.stateOf('f')).toMatchObject({ phase: 'ready', error: '' });
  fail();
  expect(controller.stateOf('f')).toMatchObject({ phase: 'ready', error: '' });

  lateOpenSuccess = true;
  await controller.openFile(file);
  const success = pendingOpenSuccess;
  if (success === null) throw new Error('openDocument success callback was not captured');
  openDocumentFails = true;
  lateOpenSuccess = false;
  await controller.openFile(file);
  expect(controller.stateOf('f')).toMatchObject({ phase: 'ready', error: '无法打开该文件' });
  success();
  expect(controller.stateOf('f')).toMatchObject({ phase: 'ready', error: '无法打开该文件' });
});

it('plays one audio source at a time with seek, speed and lifecycle events', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const first = makeAudio('one', 300, 3000);
  const second = makeAudio('two', 300, 4000);
  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: {
        tempFilePath: `/tmp/${id}`,
        contentType: 'audio/mp4',
        contentLength: 300,
      },
    });
  statSize = 300;
  await controller.toggleAudio(first);
  expect(contexts).toHaveLength(1);
  const context = contexts[0];
  if (context === undefined) throw new Error('audio context was not created');
  expect(context.src).toBe('/tmp/one');
  expect(context.play).toHaveBeenCalledTimes(1);
  expect(context.playbackRate).toBe(1);
  context.emit('play');
  expect(controller.stateOf('one').playing).toBe(true);
  context.currentTime = 1.5;
  context.paused = false;
  context.duration = 3.5;
  context.emit('time');
  context.emit('canplay');
  expect(controller.stateOf('one')).toMatchObject({
    playing: true,
    currentMs: 1500,
    durationMs: 3500,
  });
  controller.seekAudio('one', 2);
  expect(context.seek).toHaveBeenLastCalledWith(2);
  expect(controller.stateOf('one').currentMs).toBe(2000);
  controller.seekAudio('one', -3);
  expect(context.seek).toHaveBeenLastCalledWith(0);
  controller.seekAudio('other', 2);
  controller.cycleSpeed('other');
  controller.cycleSpeed('one');
  expect(context.playbackRate).toBe(1.25);
  expect(controller.stateOf('one').speed).toBe(1.25);
  controller.cycleSpeed('one');
  controller.cycleSpeed('one');
  controller.cycleSpeed('one');
  expect(context.playbackRate).toBe(1);
  await controller.toggleAudio(first);
  expect(context.pause).toHaveBeenCalledTimes(1);
  context.paused = true;
  context.emit('pause');
  expect(controller.stateOf('one').playing).toBe(false);
  await controller.toggleAudio(first);
  expect(context.play).toHaveBeenCalledTimes(2);

  await controller.toggleAudio(second);
  expect(contexts).toHaveLength(2);
  expect(context.stop).toHaveBeenCalledTimes(1);
  expect(context.destroy).toHaveBeenCalledTimes(1);
  const secondContext = contexts[1];
  if (secondContext === undefined) throw new Error('second audio context was not created');
  expect(secondContext.src).toBe('/tmp/two');
  expect(controller.stateOf('one')).toMatchObject({ playing: false, currentMs: 0 });
  expect(controller.stateOf('two').phase).toBe('ready');
  context.emit('play');
  context.emit('error');
  expect(controller.stateOf('one')).toMatchObject({ playing: false, currentMs: 0 });
  expect(controller.stateOf('two').phase).toBe('ready');
  secondContext.duration = 0;
  secondContext.emit('canplay');
  expect(controller.stateOf('two').durationMs).toBe(0);
  secondContext.emit('ended');
  expect(controller.stateOf('two')).toMatchObject({ playing: false, currentMs: 0 });
  secondContext.emit('error');
  expect(controller.stateOf('two')).toMatchObject({
    phase: 'error',
    error: '音频播放失败，请重试',
  });

  controller.suspendAudio();
  expect(secondContext.destroy).toHaveBeenCalledTimes(1);
  controller.suspendAudio();
  for (const event of ['time', 'canplay', 'ended', 'error', 'play', 'pause'] as const) {
    context.emit(event);
    secondContext.emit(event);
  }
  expect(controller.stateOf('one').playing).toBe(false);
  expect(controller.stateOf('two').playing).toBe(false);

  await controller.toggleAudio(second);
  expect(contexts).toHaveLength(3);
  controller.reset();
  expect(unlinked).toContain('/tmp/one');
  expect(unlinked).toContain('/tmp/two');
});

it('keeps audio idle when the download cannot be completed', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  downloadImpl = () =>
    Promise.resolve({
      ok: false,
      error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
    });
  await controller.toggleAudio(makeAudio('a'));
  expect(contexts).toStrictEqual([]);
  expect(controller.stateOf('a').phase).toBe('error');
});

it('stops the previous audio before a slow or failing source switch completes', async () => {
  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'audio/mp4', contentLength: 300 },
    });
  statSize = 300;
  const controller = new MediaController();
  controller.setApi(api);
  const one = makeAudio('one');
  const two = makeAudio('two');
  await controller.toggleAudio(one);
  const firstContext = contexts[0];
  if (firstContext === undefined) throw new Error('audio context was not created');
  firstContext.emit('play');
  expect(controller.stateOf('one').playing).toBe(true);

  const slow = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = () => slow.promise;
  const switching = controller.toggleAudio(two);
  await flush();
  expect(firstContext.stop).toHaveBeenCalledTimes(1);
  expect(controller.stateOf('one')).toMatchObject({ playing: false, currentMs: 0 });
  expect(controller.stateOf('two').phase).toBe('loading');
  controller.suspendAudio();
  slow.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/two', contentType: 'audio/mp4', contentLength: 300 },
  });
  await switching;
  expect(contexts).toHaveLength(1);
  expect(firstContext.play).toHaveBeenCalledTimes(1);
  expect(controller.stateOf('two').phase).toBe('ready');

  const failing = new MediaController();
  failing.setApi(api);
  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'audio/mp4', contentLength: 300 },
    });
  await failing.toggleAudio(one);
  const failingContext = contexts[1];
  if (failingContext === undefined) throw new Error('audio context was not created');
  downloadImpl = () =>
    Promise.resolve({
      ok: false,
      error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
    });
  await failing.toggleAudio(two);
  expect(failingContext.stop).toHaveBeenCalledTimes(1);
  expect(contexts).toHaveLength(2);
  expect(failing.stateOf('one')).toMatchObject({ playing: false, currentMs: 0 });
  expect(failing.stateOf('two').phase).toBe('error');
});

it('cancels a multi-item preview and native open when the session changes', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const first = deferred<ApiResult<DownloadedMedia>>();
  const second = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = (id) => (id === 'a' ? first.promise : second.promise);
  const previewing = controller.preview([makeImage('a'), makeImage('b')], 'a');
  await flush();
  first.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/a', contentType: 'image/jpeg', contentLength: 100 },
  });
  await flush();
  controller.setApi({ downloadMedia: () => Promise.reject(new Error('new session')) });
  second.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/b', contentType: 'image/jpeg', contentLength: 100 },
  });
  await previewing;
  await flush();
  expect(previews).toStrictEqual([]);
  expect(unlinked).toContain('/tmp/b');

  const document = deferred<ApiResult<DownloadedMedia>>();
  controller.setApi(api);
  statSize = 2048;
  downloadImpl = () => document.promise;
  const opening = controller.openFile(makeFile('f'));
  await flush();
  controller.reset();
  document.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/f', contentType: 'application/pdf', contentLength: 2048 },
  });
  await opening;
  await flush();
  expect(openedFiles).toStrictEqual([]);
  expect(unlinked).toContain('/tmp/f');
});

it('ignores a late native open failure after the session changes', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  statSize = 2048;
  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'application/pdf', contentLength: 2048 },
    });
  openDocumentFails = true;
  lateOpenFailure = true;
  await controller.openFile(makeFile('f', 2048));
  controller.reset();
  const fail = pendingOpenFailure;
  if (fail === null) throw new Error('openDocument failure callback was not captured');
  fail();
  expect(controller.stateOf('f')).toStrictEqual(IDLE_MEDIA_STATE);
  lateOpenFailure = false;
  openDocumentFails = false;
});

it('ignores a late native open success after the session changes', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const file = makeFile('f', 2048);
  statSize = 2048;
  downloadImpl = (id) =>
    Promise.resolve({
      ok: true,
      value: { tempFilePath: `/tmp/${id}`, contentType: 'application/pdf', contentLength: 2048 },
    });
  lateOpenSuccess = true;
  await controller.openFile(file);
  const success = pendingOpenSuccess;
  if (success === null) throw new Error('openDocument success callback was not captured');
  controller.reset();
  downloadImpl = () =>
    Promise.resolve({
      ok: false,
      error: { code: 'UNAVAILABLE', retryable: true, requestId: null },
    });
  await controller.openFile(file);
  expect(controller.stateOf('f')).toMatchObject({
    phase: 'error',
    error: '网络暂时不可用，请稍后重试',
  });
  success();
  expect(controller.stateOf('f')).toMatchObject({
    phase: 'error',
    error: '网络暂时不可用，请稍后重试',
  });
  lateOpenSuccess = false;
});

it('pauses native media actions while the session is unavailable', async () => {
  const controller = new MediaController();
  await controller.preview([makeImage('a')], 'a');
  await controller.openFile(makeFile('f'));
  await controller.toggleAudio(makeAudio('s'));
  expect(downloadCalls).toStrictEqual([]);
  expect(previews).toStrictEqual([]);
  expect(openedFiles).toStrictEqual([]);
  expect(contexts).toStrictEqual([]);
});

it('restarts canceled image loading after same-account API replacement', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const image = makeImage('a');
  const first = deferred<ApiResult<DownloadedMedia>>();
  const second = deferred<ApiResult<DownloadedMedia>>();
  let call = 0;
  downloadImpl = () => {
    call += 1;
    return call === 1 ? first.promise : second.promise;
  };
  controller.ensureVisible([image]);
  await flush();
  expect(controller.stateOf('a').phase).toBe('loading');

  controller.setApi(null);
  expect(controller.stateOf('a')).toMatchObject({ phase: 'idle', error: '' });
  controller.ensureVisible([image]);
  await flush();
  expect(downloadCalls).toHaveLength(1);

  controller.setApi(api);
  controller.ensureVisible([image]);
  await flush();
  expect(downloadCalls).toHaveLength(2);
  expect(controller.stateOf('a').phase).toBe('loading');
  second.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/new-a', contentType: 'image/jpeg', contentLength: 100 },
  });
  await flush();
  expect(controller.stateOf('a')).toMatchObject({ phase: 'ready', src: '/tmp/new-a' });

  first.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/old-a', contentType: 'image/jpeg', contentLength: 100 },
  });
  await flush();
  expect(controller.stateOf('a')).toMatchObject({ phase: 'ready', src: '/tmp/new-a' });
  expect(unlinked).toContain('/tmp/old-a');
  expect(unlinked).not.toContain('/tmp/new-a');
  controller.reset();
});

it('renews same-account media tasks without polluting ready resources', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  const image = makeImage('a');
  downloadImpl = () =>
    Promise.resolve({
      ok: false,
      error: { code: 'SESSION_EXPIRED', retryable: false, requestId: null },
    });
  controller.ensureVisible([image]);
  await flush();
  expect(controller.stateOf('a')).toMatchObject({
    phase: 'error',
    error: '会话已过期，请重新进入',
  });

  const oldTask = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = () => oldTask.promise;
  controller.renewSession(api);
  expect(controller.stateOf('a')).toMatchObject({ phase: 'idle', error: '' });
  controller.ensureVisible([image]);
  await flush();
  expect(downloadCalls).toHaveLength(2);
  const newTask = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = () => newTask.promise;
  controller.renewSession(api);
  controller.ensureVisible([image]);
  await flush();
  expect(downloadCalls).toHaveLength(3);
  oldTask.resolve({
    ok: false,
    error: { code: 'SESSION_EXPIRED', retryable: false, requestId: null },
  });
  await flush();
  expect(controller.stateOf('a')).toMatchObject({ phase: 'loading', error: '' });
  newTask.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/new-a', contentType: 'image/jpeg', contentLength: 100 },
  });
  await flush();
  expect(controller.stateOf('a')).toMatchObject({ phase: 'ready', src: '/tmp/new-a' });

  controller.renewSession(api);
  expect(controller.stateOf('a')).toMatchObject({ phase: 'ready', src: '/tmp/new-a' });
  expect(unlinked).not.toContain('/tmp/new-a');
  controller.ensureVisible([image]);
  await flush();
  expect(downloadCalls).toHaveLength(3);

  const stale = deferred<ApiResult<DownloadedMedia>>();
  const imageB = makeImage('b');
  downloadImpl = () => stale.promise;
  controller.ensureVisible([imageB]);
  await flush();
  const fresh = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = () => fresh.promise;
  controller.renewSession(api);
  controller.ensureVisible([imageB]);
  await flush();
  stale.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/stale-b', contentType: 'image/jpeg', contentLength: 100 },
  });
  await flush();
  expect(unlinked).toContain('/tmp/stale-b');
  fresh.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/fresh-b', contentType: 'image/jpeg', contentLength: 100 },
  });
  await flush();
  expect(controller.stateOf('b')).toMatchObject({ phase: 'ready', src: '/tmp/fresh-b' });
  controller.reset();
});

it('cancels pending native opens when the media session renews', async () => {
  const controller = new MediaController();
  controller.setApi(api);
  statSize = 2048;
  const pending = deferred<ApiResult<DownloadedMedia>>();
  downloadImpl = () => pending.promise;
  const opening = controller.openFile(makeFile('f', 2048));
  await flush();
  controller.renewSession(api);
  pending.resolve({
    ok: true,
    value: { tempFilePath: '/tmp/f', contentType: 'application/pdf', contentLength: 2048 },
  });
  await opening;
  await flush();
  expect(openedFiles).toStrictEqual([]);
  expect(unlinked).toContain('/tmp/f');
  controller.reset();
});
