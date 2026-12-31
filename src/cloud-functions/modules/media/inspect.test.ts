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
  return concat(
    Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]),
    sof,
    Uint8Array.from([0xff, 0xd9]),
  );
}

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set(ascii('IHDR'), 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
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
  return concat(ftyp, moov);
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
  const zeroSizeMoov = concat(ftyp, u32(0), mp4().subarray(ftyp.length + 4));
  expect(inspectMedia(zeroSizeMoov)).toMatchObject({ ok: true });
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
