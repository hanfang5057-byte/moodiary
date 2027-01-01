import { expect, it } from 'vite-plus/test';
import { inspectMedia } from './inspect.js';

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function ascii(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function u32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

function box(type: string, ...payload: readonly Uint8Array[]): Uint8Array {
  const body = concat(...payload);
  return concat(u32(body.length + 8), ascii(type), body);
}

function jpeg(width: number, height: number): Uint8Array {
  const sof = new Uint8Array(19);
  sof.set([0xff, 0xc0, 0x00, 0x11, 0x08]);
  const view = new DataView(sof.buffer);
  view.setUint16(5, height);
  view.setUint16(7, width);
  sof[9] = 3;
  const sos = Uint8Array.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0]);
  return concat(
    Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]),
    sof,
    sos,
    Uint8Array.from([0x12, 0x34]),
    Uint8Array.from([0xff, 0xd9]),
  );
}

function pngChunk(type: string, body: Uint8Array): Uint8Array {
  return concat(u32(body.length), ascii(type), body, u32(0));
}

function png(width: number, height: number): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 6;
  return concat(
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', Uint8Array.from([1])),
    pngChunk('IEND', new Uint8Array()),
  );
}

function handler(kind: string, payloadLength = 12): Uint8Array {
  const payload = new Uint8Array(payloadLength);
  if (payloadLength >= 12) payload.set(ascii(kind), 8);
  return box('hdlr', payload);
}

interface Mp4Options {
  readonly brand?: string;
  readonly version?: 0 | 1 | 2;
  readonly timescale?: number;
  readonly duration?: number;
  readonly durationHigh?: number;
  readonly mvhdLength?: number;
  readonly handlers?: readonly string[];
  readonly tkhdVersion?: 0 | 1 | 2;
  readonly width?: number;
  readonly height?: number;
  readonly tkhdLength?: number;
  readonly omitTkhd?: boolean;
  readonly omitMdia?: boolean;
  readonly omitHdlr?: boolean;
  readonly hdlrLength?: number;
}

function mvhd(options: Mp4Options): Uint8Array {
  const version = options.version ?? 0;
  const length = options.mvhdLength ?? (version === 1 ? 32 : 20);
  const payload = new Uint8Array(length);
  payload[0] = version;
  const view = new DataView(payload.buffer);
  const timescale = options.timescale ?? 1000;
  const duration = options.duration ?? 5000;
  if (version === 1 && length >= 32) {
    view.setUint32(20, timescale);
    view.setUint32(24, options.durationHigh ?? 0);
    view.setUint32(28, duration);
  } else if (version !== 1 && length >= 20) {
    view.setUint32(12, timescale);
    view.setUint32(16, duration);
  }
  return box('mvhd', payload);
}

function tkhd(options: Mp4Options): Uint8Array {
  const version = options.tkhdVersion ?? 0;
  const length = options.tkhdLength ?? (version === 1 ? 96 : 84);
  const payload = new Uint8Array(length);
  payload[0] = version;
  const view = new DataView(payload.buffer);
  const offset = version === 1 ? 88 : 76;
  if (offset + 8 <= length) {
    view.setUint32(offset, (options.width ?? 1920) * 65536);
    view.setUint32(offset + 4, (options.height ?? 1080) * 65536);
  }
  return box('tkhd', payload);
}

function mp4(options: Mp4Options = {}): Uint8Array {
  const handlers = options.handlers ?? ['vide'];
  const tracks = handlers.map((kind) => {
    const parts: Uint8Array[] = [];
    if (options.omitTkhd !== true) parts.push(tkhd(options));
    if (options.omitMdia !== true) {
      const mdiaParts: Uint8Array[] = [];
      if (options.omitHdlr !== true) {
        mdiaParts.push(handler(kind, options.hdlrLength));
      }
      parts.push(box('mdia', ...mdiaParts));
    }
    return box('trak', ...parts);
  });
  const moov = box('moov', mvhd(options), ...tracks);
  const ftyp = box('ftyp', ascii(options.brand ?? 'isom'), u32(0));
  return concat(ftyp, moov, box('mdat', Uint8Array.from([1, 2, 3, 4])));
}

it('inspects JPEG and PNG dimensions from real headers', () => {
  expect(inspectMedia(jpeg(640, 480))).toStrictEqual({
    ok: true,
    value: { kind: 'image', mime: 'image/jpeg', width: 640, height: 480 },
  });
  expect(inspectMedia(png(390, 844))).toStrictEqual({
    ok: true,
    value: { kind: 'image', mime: 'image/png', width: 390, height: 844 },
  });
  expect(inspectMedia(ascii('%PDF-1.7'))).toStrictEqual({
    ok: true,
    value: { kind: 'file', mime: 'application/pdf' },
  });
});

it('rejects empty, short and unsupported inputs', () => {
  expect(inspectMedia(new Uint8Array())).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(ascii('gif89a'))).toStrictEqual({
    ok: false,
    error: 'UNSUPPORTED_TYPE',
  });
  expect(inspectMedia(ascii('%PDF'))).toStrictEqual({
    ok: false,
    error: 'UNSUPPORTED_TYPE',
  });
  const pngBytes = png(1, 1);
  expect(inspectMedia(pngBytes.subarray(0, 20))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  const badPng = png(1, 1);
  badPng.set(ascii('XXXX'), 12);
  expect(inspectMedia(badPng)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(png(0, 1))).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(png(1, 0))).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
});

it('walks JPEG segments and rejects malformed headers', () => {
  const valid = jpeg(10, 20);
  expect(
    inspectMedia(Uint8Array.from([...valid.subarray(0, 2), 0xff, 0xff, ...valid.subarray(2)])),
  ).toMatchObject({ ok: true });
  expect(
    inspectMedia(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00])),
  ).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(Uint8Array.from([0xff, 0xd8, 0xff]))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(Uint8Array.from([0xff, 0xd8, 0xff, 0xff]))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(
    inspectMedia(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0x00, 0x00])),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x0a, 0x00, 0x00])),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x04, 0x08, 0x00])),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00])),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(jpeg(0, 20))).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(jpeg(20, 0))).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
});

it('inspects MP4 video and M4A audio metadata', () => {
  expect(inspectMedia(mp4())).toStrictEqual({
    ok: true,
    value: {
      kind: 'video',
      mime: 'video/mp4',
      width: 1920,
      height: 1080,
      durationMs: 5000,
    },
  });
  expect(
    inspectMedia(
      mp4({
        brand: 'M4A ',
        version: 1,
        timescale: 100,
        duration: 250,
        handlers: ['soun'],
        tkhdVersion: 1,
      }),
    ),
  ).toStrictEqual({
    ok: true,
    value: { kind: 'audio', mime: 'audio/mp4', durationMs: 2500 },
  });
  expect(inspectMedia(mp4({ handlers: ['vide', 'soun'] }))).toMatchObject({
    ok: true,
    value: { kind: 'video' },
  });
  expect(
    inspectMedia(
      mp4({
        version: 1,
        tkhdVersion: 1,
        width: 640,
        height: 360,
        duration: 1000,
      }),
    ),
  ).toMatchObject({
    ok: true,
    value: { kind: 'video', width: 640, height: 360, durationMs: 1000 },
  });
});

it('rejects malformed MP4 boxes, missing tracks and unsupported brands', () => {
  const ftyp = box('ftyp', ascii('isom'), u32(0));
  expect(inspectMedia(mp4({ brand: 'qt  ' }))).toStrictEqual({
    ok: false,
    error: 'UNSUPPORTED_TYPE',
  });
  expect(inspectMedia(ftyp.subarray(0, 12))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  const shortFtyp = concat(u32(8), ascii('ftyp'), u32(0));
  expect(inspectMedia(shortFtyp)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(concat(u32(4), ascii('ftyp'), u32(0)))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  const truncated = concat(u32(100), ascii('ftyp'), u32(0));
  expect(inspectMedia(truncated)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  // 64-bit box sizes: one valid free box, then a truncated 64-bit header.
  const largeFree = concat(u32(1), ascii('free'), u32(0), u32(20), u32(0));
  expect(inspectMedia(concat(ftyp, largeFree, mp4().subarray(ftyp.length)))).toMatchObject({
    ok: true,
  });
  const truncatedLarge = concat(u32(1), ascii('free'), u32(0));
  expect(inspectMedia(concat(ftyp, truncatedLarge))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  const zeroSizeMdat = concat(
    ftyp,
    box('moov', mvhd({}), box('trak', tkhd({}), box('mdia', handler('vide')))),
    u32(0),
    ascii('mdat'),
    u32(0),
  );
  expect(inspectMedia(zeroSizeMdat)).toMatchObject({ ok: true });
  expect(inspectMedia(concat(ftyp, box('free')))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  const noMvhd = concat(ftyp, box('moov', box('trak', handler('vide'))));
  expect(inspectMedia(noMvhd)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  const noTrack = concat(ftyp, box('moov', mvhd({})));
  expect(inspectMedia(noTrack)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(
      concat(ftyp, box('moov', mvhd({ version: 2 }), box('trak', box('mdia', handler('vide'))))),
    ),
  ).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(
    inspectMedia(concat(ftyp, box('moov', box('mvhd'), box('trak', box('mdia', handler('vide')))))),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(
      concat(
        ftyp,
        box('moov', mvhd({ mvhdLength: 16 }), box('trak', box('mdia', handler('vide')))),
      ),
    ),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(
      concat(
        ftyp,
        box(
          'moov',
          mvhd({ version: 1, mvhdLength: 28 }),
          box('trak', box('mdia', handler('vide'))),
        ),
      ),
    ),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(mp4({ timescale: 0 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ version: 1, timescale: 0 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  const malformedMoov = concat(ftyp, box('moov', mvhd({}), u32(1), ascii('free')));
  expect(inspectMedia(malformedMoov)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(mp4({ omitMdia: true }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ omitHdlr: true }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ hdlrLength: 8 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ handlers: ['meta'] }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ omitTkhd: true }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ tkhdLength: 8 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ tkhdVersion: 2 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ tkhdVersion: 1, tkhdLength: 90 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ width: 0 }))).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(mp4({ height: 0 }))).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
});

it('rejects truncated containers and extreme metadata before any write', () => {
  const ftyp = box('ftyp', ascii('isom'), u32(0));
  const validJpeg = jpeg(10, 20);
  expect(inspectMedia(validJpeg.subarray(0, validJpeg.length - 1))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  const validPng = png(10, 20);
  expect(inspectMedia(validPng.subarray(0, validPng.length - 1))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  const validMp4 = mp4();
  expect(inspectMedia(validMp4.subarray(0, validMp4.length - 1))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(
    inspectMedia(
      concat(ftyp, box('moov', mvhd({}), box('trak', tkhd({}), box('mdia', handler('vide'))))),
    ),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(png(20_000, 1))).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(png(12_000, 12_000))).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(jpeg(20_000, 1))).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(jpeg(16_000, 10_000))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ width: 20_000, height: 1 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ width: 16_000, height: 10_000 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(
    inspectMedia(mp4({ version: 1, timescale: 1000, duration: 0, durationHigh: 1 })),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(mp4({ version: 1, timescale: 1000, duration: 2500, durationHigh: 0 })),
  ).toMatchObject({ ok: true, value: { durationMs: 2500 } });
});

it('walks standalone markers, stuffed scans and multiple JPEG scans', () => {
  const valid = jpeg(10, 20);
  const withStandalone = concat(
    valid.subarray(0, 2),
    Uint8Array.from([0xff, 0x01]),
    valid.subarray(2),
  );
  expect(inspectMedia(withStandalone)).toMatchObject({ ok: true });
  const duplicateSof = concat(valid.subarray(0, 27), valid.subarray(8, 27), valid.subarray(27));
  expect(inspectMedia(duplicateSof)).toMatchObject({ ok: true });
  const sosBeforeSof = concat(
    Uint8Array.from([0xff, 0xd8]),
    valid.subarray(27, 37),
    Uint8Array.from([0x12, 0x34, 0xff, 0xd9]),
  );
  expect(inspectMedia(sosBeforeSof)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  const eoiBeforeSof = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  expect(inspectMedia(eoiBeforeSof)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  const stuffed = concat(
    valid.subarray(0, 37),
    Uint8Array.from([0x12, 0xff, 0x00, 0xff, 0xd0, 0x34]),
    valid.subarray(39),
  );
  expect(inspectMedia(stuffed)).toMatchObject({ ok: true });
  const filled = concat(
    valid.subarray(0, 37),
    Uint8Array.from([0x12, 0xff, 0xff]),
    valid.subarray(39),
  );
  expect(inspectMedia(filled)).toMatchObject({ ok: true });
  const multiScan = concat(
    valid.subarray(0, 37),
    Uint8Array.from([0x12]),
    valid.subarray(27, 37),
    Uint8Array.from([0x34]),
    valid.subarray(39),
  );
  expect(inspectMedia(multiScan)).toMatchObject({ ok: true });
  const emptyScan = concat(valid.subarray(0, 37), Uint8Array.from([0xff, 0xd9]));
  expect(inspectMedia(emptyScan)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  const noMarkerAfterScan = concat(valid.subarray(0, 37), Uint8Array.from([0x12, 0x34]));
  expect(inspectMedia(noMarkerAfterScan)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
});

it('validates PNG chunk order, header fields and trailing bytes', () => {
  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const valid = png(1, 1);
  const ihdr = valid.subarray(8, 33);
  const idat = valid.subarray(33, 46);
  const iend = valid.subarray(46);
  const invalidColor = valid.slice();
  invalidColor[25] = 1;
  expect(inspectMedia(invalidColor)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  const invalidCompression = valid.slice();
  invalidCompression[26] = 1;
  expect(inspectMedia(invalidCompression)).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(signature)).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(concat(signature, u32(12), ascii('IHDR'), new Uint8Array(12), u32(0))),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(concat(signature, ihdr, ihdr, idat, iend))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(
    inspectMedia(
      concat(
        signature,
        ihdr,
        pngChunk('IDAT', new Uint8Array()),
        pngChunk('IEND', new Uint8Array()),
      ),
    ),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(concat(signature, ihdr, idat, pngChunk('IEND', Uint8Array.from([1])))),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(concat(valid, Uint8Array.from([0])))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  const ancillary = concat(signature, ihdr, pngChunk('tEXt', Uint8Array.from([1])), idat, iend);
  expect(inspectMedia(ancillary)).toMatchObject({ ok: true });
});

it('rejects malformed MP4 box structures and incomplete metadata', () => {
  const ftyp = box('ftyp', ascii('isom'), u32(0));
  const mdat = box('mdat', Uint8Array.from([1, 2, 3, 4]));
  const validMoov = box('moov', mvhd({}), box('trak', tkhd({}), box('mdia', handler('vide'))));
  expect(inspectMedia(concat(ftyp, u32(1), ascii('mdat'), u32(0x20_0000), u32(0)))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(
    inspectMedia(
      concat(
        ftyp,
        box('moov', mvhd({}), box('trak', tkhd({}), box('mdia', u32(4), ascii('xxxx')))),
        mdat,
      ),
    ),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(
    inspectMedia(concat(ftyp, box('moov', mvhd({}), u32(1), ascii('free')), mdat)),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(concat(ftyp, box('moov', mvhd({}), u32(0)), mdat))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(
    inspectMedia(
      concat(
        ftyp,
        box('moov', box('mvhd'), box('trak', tkhd({}), box('mdia', handler('vide')))),
        mdat,
      ),
    ),
  ).toStrictEqual({ ok: false, error: 'INVALID_INPUT' });
  expect(inspectMedia(mp4({ version: 1, mvhdLength: 28 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ version: 2 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(mp4({ mvhdLength: 16 }))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(concat(box('ftyp', ascii('isom')), validMoov, mdat))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
  expect(inspectMedia(concat(mp4(), Uint8Array.from([0, 0, 0, 0])))).toStrictEqual({
    ok: false,
    error: 'INVALID_INPUT',
  });
});
