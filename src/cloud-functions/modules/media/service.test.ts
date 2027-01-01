import { expect, it, vi } from 'vite-plus/test';
import type { Media } from '../../../shared/contracts/media.js';
import { MAX_MEDIA_FILE_BYTES, MEDIA_UPLOAD_TTL_MS } from '../../../shared/limits.js';
import type { ErrorCode } from '../../../shared/errors.js';
import { err, ok, type Result } from '../../../shared/result.js';
import type { MediaStore, ObjectStore } from './ports.js';
import { normalizeMediaName, readMedia, uploadMedia } from './service.js';

const mediaId = '11111111-1111-4111-8111-111111111111';
const accountKey = '22222222-2222-4222-8222-222222222222';
const now = '2030-01-01T00:00:00.000Z';
const nowMs = 1_893_456_000_000;
const expires = '2030-01-02T00:00:00.000Z';
const objectId = '33333333-3333-4333-8333-333333333333';
function pngChunk(type: string, body: Uint8Array): Uint8Array {
  return concat(u32(body.length), new TextEncoder().encode(type), body, u32(0));
}

function completePng(width: number, height: number, pad = 0): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 6;
  const idat = new Uint8Array(1 + pad);
  idat[0] = 1;
  return concat(
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', idat),
    pngChunk('IEND', new Uint8Array()),
  );
}

const png = completePng(1, 2);
const pdf = new TextEncoder().encode('%PDF-1.7');

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function u32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

function box(type: string, ...payload: readonly Uint8Array[]): Uint8Array {
  const body = concat(...payload);
  return concat(u32(body.length + 8), new TextEncoder().encode(type), body);
}

function mp4(handlerKind: 'vide' | 'soun'): Uint8Array {
  const mvhd = new Uint8Array(20);
  new DataView(mvhd.buffer).setUint32(12, 1000);
  new DataView(mvhd.buffer).setUint32(16, 2500);
  const hdlr = new Uint8Array(12);
  hdlr.set(new TextEncoder().encode(handlerKind), 8);
  const tkhd = new Uint8Array(84);
  new DataView(tkhd.buffer).setUint32(76, 320 * 65536);
  new DataView(tkhd.buffer).setUint32(80, 180 * 65536);
  return concat(
    box('ftyp', new TextEncoder().encode('M4A '), u32(0)),
    box('moov', box('mvhd', mvhd), box('trak', box('tkhd', tkhd), box('mdia', box('hdlr', hdlr)))),
    box('mdat', new Uint8Array([1, 2, 3, 4])),
  );
}

function baseFakes(
  overrides: Partial<MediaStore> = {},
  objectOverrides: Partial<ObjectStore> = {},
) {
  const calls: string[] = [];
  let idCalls = 0;
  const cleanupExpired = vi.fn<MediaStore['cleanupExpired']>(() =>
    Promise.resolve(ok({ objectKeys: [] as string[] })),
  );
  const stageObject = vi.fn<MediaStore['stageObject']>(() => Promise.resolve(ok(undefined)));
  const markObjectDeleting = vi.fn<MediaStore['markObjectDeleting']>(() =>
    Promise.resolve(ok(undefined)),
  );
  const acknowledgeCleanup = vi.fn<MediaStore['acknowledgeCleanup']>(() =>
    Promise.resolve(ok(undefined)),
  );
  const lookupUpload = vi.fn<MediaStore['lookupUpload']>(() =>
    Promise.resolve(ok({ state: 'none' as const })),
  );
  const commitUpload = vi.fn<MediaStore['commitUpload']>((input) =>
    Promise.resolve(ok({ created: true, media: input.media })),
  );
  const readFile = vi.fn<MediaStore['readFile']>(() =>
    Promise.resolve(
      ok({ objectKey: 'media/x/original', mime: 'image/png', bytes: 24, hasThumb: false }),
    ),
  );
  const store: MediaStore = {
    cleanupExpired,
    stageObject,
    markObjectDeleting,
    acknowledgeCleanup,
    lookupUpload,
    commitUpload,
    readFile,
    ...overrides,
  };
  const put = vi.fn<ObjectStore['put']>((key: string) => {
    calls.push(`put:${key}`);
    return Promise.resolve(ok(undefined));
  });
  const get = vi.fn<ObjectStore['get']>(() => Promise.resolve(ok(png)));
  const remove = vi.fn<ObjectStore['delete']>((key: string) => {
    calls.push(`delete:${key}`);
    return Promise.resolve(ok(undefined));
  });
  const objects: ObjectStore = {
    put,
    get,
    delete: remove,
    ...objectOverrides,
  };
  return {
    calls,
    store,
    objects,
    spies: {
      cleanupExpired,
      stageObject,
      markObjectDeleting,
      acknowledgeCleanup,
      lookupUpload,
      commitUpload,
      readFile,
      put,
      get,
      remove,
    },
    deps: {
      store,
      objects,
      clock: {
        nowMs: () => nowMs,
        toUtcIso: (value: number) =>
          value === nowMs ? now : value === nowMs + MEDIA_UPLOAD_TTL_MS ? expires : 'invalid',
      },
      digest: {
        sha256: (value: string) => `sha:${value}`,
        sha256Bytes: (value: Uint8Array) => `bytes:${value.length}`,
      },
      ids: {
        newId: (): string => {
          idCalls += 1;
          return idCalls === 1 ? mediaId : objectId;
        },
      },
    },
  };
}

type Fakes = ReturnType<typeof baseFakes>;

async function upload(fakes: Fakes, bytes: Uint8Array, name = 'photo.png') {
  return uploadMedia(
    fakes.deps,
    { accountKey },
    { uploadKey: 'up_1', operationKey: 'op_1', name, bytes },
  );
}

it('normalizes display names and rejects empty or overlong names', () => {
  expect(normalizeMediaName('  相册/我的照片.png  ')).toBe('我的照片.png');
  expect(normalizeMediaName('  photo.png  ')).toBe('photo.png');
  expect(normalizeMediaName('a b.png')).toBe('a b.png');
  expect(normalizeMediaName('C:\\Users\\a\\报告.pdf')).toBe('报告.pdf');
  expect(normalizeMediaName('a\u0000b\u001fc.jpg')).toBe('abc.jpg');
  expect(normalizeMediaName('a\u007fb.jpg')).toBe('ab.jpg');
  expect(normalizeMediaName('   ')).toBeNull();
  expect(normalizeMediaName('a/')).toBeNull();
  expect(normalizeMediaName('x'.repeat(256))).toBeNull();
  expect(normalizeMediaName('x'.repeat(255))).toHaveLength(255);
});

it('replays an existing upload without writing another object', async () => {
  const media: Media = {
    id: mediaId,
    kind: 'image',
    name: 'photo.png',
    mime: 'image/png',
    bytes: png.length,
    hasThumb: false,
    width: 1,
    height: 2,
  };
  const fakes = baseFakes({
    lookupUpload: vi.fn<MediaStore['lookupUpload']>(() =>
      Promise.resolve(ok({ state: 'existing' as const, media })),
    ),
  });
  expect(await upload(fakes, png)).toStrictEqual(ok(media));
  expect(fakes.spies.put).not.toHaveBeenCalled();
  expect(fakes.spies.commitUpload).not.toHaveBeenCalled();
});

it('rejects invalid size, names, cleanup, lookup and media types before storing', async () => {
  const fakes = baseFakes();
  const emptyFakes = baseFakes();
  expect(await upload(emptyFakes, new Uint8Array())).toStrictEqual(err('INVALID_INPUT'));
  expect(emptyFakes.spies.lookupUpload).not.toHaveBeenCalled();
  expect(await upload(fakes, new Uint8Array(MAX_MEDIA_FILE_BYTES + 1))).toStrictEqual(
    err('TOO_LARGE'),
  );
  const maxBytes = completePng(1, 2, MAX_MEDIA_FILE_BYTES - png.length);
  expect(await upload(baseFakes(), maxBytes, 'max.png')).toMatchObject({
    ok: true,
    value: { bytes: MAX_MEDIA_FILE_BYTES },
  });
  expect(await upload(fakes, png, ' ')).toStrictEqual(err('INVALID_INPUT'));

  const cleanupFails = baseFakes({
    cleanupExpired: vi.fn<MediaStore['cleanupExpired']>(() =>
      Promise.resolve(err<ErrorCode>('UNAVAILABLE')),
    ),
  });
  expect(await upload(cleanupFails, png)).toStrictEqual(err('UNAVAILABLE'));

  const lookupFails = baseFakes({
    lookupUpload: vi.fn<MediaStore['lookupUpload']>(() =>
      Promise.resolve(err<ErrorCode>('KEY_CONFLICT')),
    ),
  });
  expect(await upload(lookupFails, png)).toStrictEqual(err('KEY_CONFLICT'));

  const unsupported = baseFakes();
  expect(await upload(unsupported, new TextEncoder().encode('GIF89a'))).toStrictEqual(
    err('UNSUPPORTED_TYPE'),
  );

  const failedPut = baseFakes(
    {},
    { put: vi.fn<ObjectStore['put']>(() => Promise.resolve(err<ErrorCode>('UNAVAILABLE'))) },
  );
  expect(await upload(failedPut, png)).toStrictEqual(err('UNAVAILABLE'));
  expect(failedPut.spies.commitUpload).not.toHaveBeenCalled();
  expect(failedPut.spies.stageObject).toHaveBeenCalled();
  expect(failedPut.spies.markObjectDeleting).not.toHaveBeenCalled();
  expect(failedPut.spies.remove).not.toHaveBeenCalled();
  expect(failedPut.spies.acknowledgeCleanup).not.toHaveBeenCalled();
});

it('stores every media kind with its validated metadata and expires the upload', async () => {
  const inputs: Array<{ bytes: Uint8Array; name: string; media: Media }> = [
    {
      bytes: png,
      name: 'photo.png',
      media: {
        id: mediaId,
        kind: 'image',
        name: 'photo.png',
        mime: 'image/png',
        bytes: png.length,
        hasThumb: false,
        width: 1,
        height: 2,
      },
    },
    {
      bytes: pdf,
      name: 'report.pdf',
      media: {
        id: mediaId,
        kind: 'file',
        name: 'report.pdf',
        mime: 'application/pdf',
        bytes: 8,
        hasThumb: false,
      },
    },
    {
      bytes: mp4('vide'),
      name: 'clip.mp4',
      media: {
        id: mediaId,
        kind: 'video',
        name: 'clip.mp4',
        mime: 'video/mp4',
        bytes: mp4('vide').length,
        hasThumb: false,
        width: 320,
        height: 180,
        durationMs: 2500,
      },
    },
    {
      bytes: mp4('soun'),
      name: 'note.m4a',
      media: {
        id: mediaId,
        kind: 'audio',
        name: 'note.m4a',
        mime: 'audio/mp4',
        bytes: mp4('soun').length,
        hasThumb: false,
        durationMs: 2500,
      },
    },
  ];
  for (const input of inputs) {
    const fakes = baseFakes();
    expect(await upload(fakes, input.bytes, input.name)).toStrictEqual(ok(input.media));
    expect(fakes.calls).toStrictEqual([`put:media/${objectId}/original`]);
    expect(fakes.spies.cleanupExpired).toHaveBeenCalledWith({ accountKey, now });
    expect(fakes.spies.lookupUpload).toHaveBeenCalledWith({
      accountKey,
      uploadKey: 'up_1',
      requestDigest: `sha:${JSON.stringify(['op_1', input.name, `bytes:${input.bytes.length}`])}`,
      now,
    });
    expect(fakes.spies.stageObject).toHaveBeenCalledWith({
      accountKey,
      objectKey: `media/${objectId}/original`,
      expiresAt: expires,
    });
    expect(fakes.spies.markObjectDeleting).not.toHaveBeenCalled();
    expect(fakes.spies.acknowledgeCleanup).not.toHaveBeenCalled();
    const committed = fakes.spies.commitUpload.mock.calls[0]?.[0];
    expect(committed).toMatchObject({
      accountKey,
      uploadKey: 'up_1',
      operationKey: 'op_1',
      mediaId,
      objectKey: `media/${objectId}/original`,
      media: input.media,
      expiresAt: expires,
      now,
    });
    expect(committed?.requestDigest).toBe(
      `sha:${JSON.stringify(['op_1', input.name, `bytes:${input.bytes.length}`])}`,
    );
  }
});

it('cleans expired objects and compensates failed or raced commits', async () => {
  const cleanup = baseFakes({
    cleanupExpired: vi.fn<MediaStore['cleanupExpired']>(() =>
      Promise.resolve(ok({ objectKeys: ['old/1', 'old/2'] })),
    ),
  });
  await upload(cleanup, png);
  expect(cleanup.calls).toStrictEqual([
    'delete:old/1',
    'delete:old/2',
    `put:media/${objectId}/original`,
  ]);

  const commitFails = baseFakes({
    commitUpload: vi.fn<MediaStore['commitUpload']>(() =>
      Promise.resolve(err<ErrorCode>('KEY_CONFLICT')),
    ),
  });
  expect(await upload(commitFails, png)).toStrictEqual(err('KEY_CONFLICT'));
  expect(commitFails.calls).toStrictEqual([
    `put:media/${objectId}/original`,
    `delete:media/${objectId}/original`,
  ]);
  expect(commitFails.spies.markObjectDeleting).toHaveBeenCalledWith({
    accountKey,
    objectKey: `media/${objectId}/original`,
    now,
  });
  expect(commitFails.spies.acknowledgeCleanup).toHaveBeenCalledWith({
    accountKey,
    objectKey: `media/${objectId}/original`,
  });

  const existing: Media = {
    id: mediaId,
    kind: 'file',
    name: 'other.pdf',
    mime: 'application/pdf',
    bytes: 8,
    hasThumb: false,
  };
  const raced = baseFakes({
    commitUpload: vi.fn<MediaStore['commitUpload']>(() =>
      Promise.resolve(ok({ created: false, media: existing })),
    ),
  });
  expect(await upload(raced, png)).toStrictEqual(ok(existing));
  expect(raced.calls).toStrictEqual([
    `put:media/${objectId}/original`,
    `delete:media/${objectId}/original`,
  ]);
  expect(raced.spies.markObjectDeleting).toHaveBeenCalledWith({
    accountKey,
    objectKey: `media/${objectId}/original`,
    now,
  });
  expect(raced.spies.acknowledgeCleanup).toHaveBeenCalledWith({
    accountKey,
    objectKey: `media/${objectId}/original`,
  });
});

it('keeps objects when commit outcome is uncertain and deletes on definitive failure', async () => {
  const fakes = baseFakes(
    {
      cleanupExpired: vi.fn<MediaStore['cleanupExpired']>(() =>
        Promise.resolve(ok({ objectKeys: ['old/1'] })),
      ),
      commitUpload: vi.fn<MediaStore['commitUpload']>(() =>
        Promise.resolve(err<ErrorCode>('UNAVAILABLE')),
      ),
    },
    { delete: vi.fn<ObjectStore['delete']>(() => Promise.resolve(err<ErrorCode>('UNAVAILABLE'))) },
  );
  expect(await upload(fakes, png)).toStrictEqual(err('UNAVAILABLE'));
  expect(fakes.calls).toStrictEqual([`put:media/${objectId}/original`]);
  expect(fakes.spies.markObjectDeleting).not.toHaveBeenCalled();
  expect(fakes.spies.acknowledgeCleanup).not.toHaveBeenCalled();
  const rateLimited = baseFakes({
    commitUpload: vi.fn<MediaStore['commitUpload']>(() =>
      Promise.resolve(err<ErrorCode>('RATE_LIMITED')),
    ),
  });
  expect(await upload(rateLimited, png)).toStrictEqual(err('RATE_LIMITED'));
  expect(rateLimited.calls).toStrictEqual([`put:media/${objectId}/original`]);
  expect(rateLimited.spies.markObjectDeleting).not.toHaveBeenCalled();
  expect(rateLimited.spies.acknowledgeCleanup).not.toHaveBeenCalled();
});

it('reads owner-scoped media and rejects missing, failed or unavailable thumbnails', async () => {
  const success = baseFakes();
  expect(
    await readMedia(success.deps, { accountKey }, { id: 'x', variant: 'original' }),
  ).toStrictEqual(ok({ body: png, mime: 'image/png' }));
  expect(success.spies.get).toHaveBeenCalledWith('media/x/original');
  expect(success.spies.readFile).toHaveBeenCalledWith({ accountKey, mediaId: 'x' });

  const thumbUnsupported = baseFakes();
  expect(
    await readMedia(thumbUnsupported.deps, { accountKey }, { id: 'x', variant: 'thumb' }),
  ).toStrictEqual(err('NOT_FOUND'));
  expect(thumbUnsupported.spies.get).not.toHaveBeenCalled();

  const thumb: Result<
    { objectKey: string; mime: string; bytes: number; hasThumb: boolean },
    ErrorCode
  > = ok({ objectKey: 'media/x/original', mime: 'image/png', bytes: 24, hasThumb: true });
  const thumbSupported = baseFakes({
    readFile: vi.fn<MediaStore['readFile']>(() => Promise.resolve(thumb)),
  });
  expect(
    await readMedia(thumbSupported.deps, { accountKey }, { id: 'x', variant: 'thumb' }),
  ).toStrictEqual(ok({ body: png, mime: 'image/png' }));
  expect(thumbSupported.spies.get).toHaveBeenCalledWith('media/x/original.thumb');

  const storeFails = baseFakes({
    readFile: vi.fn<MediaStore['readFile']>(() => Promise.resolve(err<ErrorCode>('NOT_FOUND'))),
  });
  expect(
    await readMedia(storeFails.deps, { accountKey }, { id: 'x', variant: 'original' }),
  ).toStrictEqual(err('NOT_FOUND'));

  const missing = baseFakes(
    {},
    { get: vi.fn<ObjectStore['get']>(() => Promise.resolve(ok(null))) },
  );
  expect(
    await readMedia(missing.deps, { accountKey }, { id: 'x', variant: 'original' }),
  ).toStrictEqual(err('NOT_FOUND'));

  const getFails = baseFakes(
    {},
    { get: vi.fn<ObjectStore['get']>(() => Promise.resolve(err<ErrorCode>('UNAVAILABLE'))) },
  );
  expect(
    await readMedia(getFails.deps, { accountKey }, { id: 'x', variant: 'original' }),
  ).toStrictEqual(err('UNAVAILABLE'));
});

it('retries tracked cleanup deletions and only acknowledges confirmed deletes', async () => {
  let deleteCount = 0;
  const fakes = baseFakes(
    {
      cleanupExpired: vi.fn<MediaStore['cleanupExpired']>(() =>
        Promise.resolve(ok({ objectKeys: ['old/1'] })),
      ),
    },
    {
      delete: vi.fn<ObjectStore['delete']>(() => {
        deleteCount += 1;
        return Promise.resolve(deleteCount === 1 ? err<ErrorCode>('UNAVAILABLE') : ok(undefined));
      }),
    },
  );
  expect(await upload(fakes, png)).toMatchObject({ ok: true });
  expect(fakes.spies.acknowledgeCleanup).not.toHaveBeenCalled();
  expect(await upload(fakes, png)).toMatchObject({ ok: true });
  expect(fakes.spies.acknowledgeCleanup).toHaveBeenCalledWith({
    accountKey,
    objectKey: 'old/1',
  });
});

it('leaves staging tracked until an abandoned object delete is confirmed', async () => {
  const failedDeleteSpy = vi.fn<ObjectStore['delete']>(() =>
    Promise.resolve(err<ErrorCode>('UNAVAILABLE')),
  );
  const failedDelete = baseFakes(
    {
      commitUpload: vi.fn<MediaStore['commitUpload']>(() =>
        Promise.resolve(err<ErrorCode>('KEY_CONFLICT')),
      ),
    },
    { delete: failedDeleteSpy },
  );
  expect(await upload(failedDelete, png)).toStrictEqual(err('KEY_CONFLICT'));
  expect(failedDelete.spies.markObjectDeleting).toHaveBeenCalledWith({
    accountKey,
    objectKey: `media/${objectId}/original`,
    now,
  });
  expect(failedDeleteSpy).toHaveBeenCalledWith(`media/${objectId}/original`);
  expect(failedDelete.spies.acknowledgeCleanup).not.toHaveBeenCalled();

  const markFails = baseFakes({
    commitUpload: vi.fn<MediaStore['commitUpload']>(() =>
      Promise.resolve(err<ErrorCode>('KEY_CONFLICT')),
    ),
    markObjectDeleting: vi.fn<MediaStore['markObjectDeleting']>(() =>
      Promise.resolve(err<ErrorCode>('UNAVAILABLE')),
    ),
  });
  expect(await upload(markFails, png)).toStrictEqual(err('KEY_CONFLICT'));
  expect(markFails.spies.remove).not.toHaveBeenCalled();
  expect(markFails.spies.acknowledgeCleanup).not.toHaveBeenCalled();
});

it('does not write an object when staging or inspection fails', async () => {
  const stageFails = baseFakes({
    stageObject: vi.fn<MediaStore['stageObject']>(() =>
      Promise.resolve(err<ErrorCode>('SESSION_EXPIRED')),
    ),
  });
  expect(await upload(stageFails, png)).toStrictEqual(err('SESSION_EXPIRED'));
  expect(stageFails.spies.put).not.toHaveBeenCalled();
  expect(stageFails.spies.commitUpload).not.toHaveBeenCalled();
});

it('keeps staging after an uncertain put and reclaims the late object later', async () => {
  let cleanupCalls = 0;
  let putCalls = 0;
  let idCalls = 0;
  const lateObjectKey = 'media/id-2/original';
  const fakes = baseFakes(
    {
      cleanupExpired: vi.fn<MediaStore['cleanupExpired']>(() => {
        cleanupCalls += 1;
        return Promise.resolve(ok({ objectKeys: cleanupCalls === 1 ? [] : [lateObjectKey] }));
      }),
    },
    {
      put: vi.fn<ObjectStore['put']>(() => {
        putCalls += 1;
        return Promise.resolve(putCalls === 1 ? err<ErrorCode>('UNAVAILABLE') : ok(undefined));
      }),
    },
  );
  fakes.deps.ids = {
    newId: () => {
      idCalls += 1;
      return `id-${idCalls}`;
    },
  };
  expect(await upload(fakes, png)).toStrictEqual(err('UNAVAILABLE'));
  expect(fakes.spies.markObjectDeleting).not.toHaveBeenCalled();
  expect(fakes.spies.remove).not.toHaveBeenCalled();
  expect(fakes.spies.acknowledgeCleanup).not.toHaveBeenCalled();

  expect(await upload(fakes, png)).toMatchObject({ ok: true });
  expect(fakes.calls).toContain(`delete:${lateObjectKey}`);
  expect(fakes.spies.acknowledgeCleanup).toHaveBeenCalledWith({
    accountKey,
    objectKey: lateObjectKey,
  });
});
