import { err, ok, type Result } from '../../../shared/result.js';

export type InspectedMedia =
  | {
      readonly kind: 'image';
      readonly mime: 'image/jpeg' | 'image/png';
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly kind: 'video';
      readonly mime: 'video/mp4';
      readonly width: number;
      readonly height: number;
      readonly durationMs: number;
    }
  | {
      readonly kind: 'audio';
      readonly mime: 'audio/mp4';
      readonly durationMs: number;
    }
  | { readonly kind: 'file'; readonly mime: 'application/pdf' };

export type MediaInspectError = 'INVALID_INPUT' | 'UNSUPPORTED_TYPE';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
const MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4A ',
  'M4V ',
  'dash',
  'msnv',
]);

interface Box {
  readonly type: string;
  readonly payload: number;
  readonly end: number;
}

function matches(view: DataView, offset: number, expected: readonly number[]): boolean {
  if (offset + expected.length > view.byteLength) return false;
  return expected.every((value, index) => view.getUint8(offset + index) === value);
}

function ascii(view: DataView, offset: number, length: number): string {
  let value = '';
  for (let index = 0; index < length; index += 1) {
    value += String.fromCharCode(view.getUint8(offset + index));
  }
  return value;
}

function inspectJpeg(bytes: Uint8Array, view: DataView): Result<InspectedMedia, MediaInspectError> {
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (view.getUint8(offset) !== 0xff) return err('INVALID_INPUT');
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && view.getUint8(markerOffset) === 0xff) markerOffset += 1;
    if (markerOffset >= bytes.length) return err('INVALID_INPUT');
    const marker = view.getUint8(markerOffset);
    offset = markerOffset + 1;
    if (offset + 2 > bytes.length) return err('INVALID_INPUT');
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) return err('INVALID_INPUT');
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (length < 7) return err('INVALID_INPUT');
      const height = view.getUint16(offset + 3);
      const width = view.getUint16(offset + 5);
      if (width === 0 || height === 0) return err('INVALID_INPUT');
      return ok({ kind: 'image', mime: 'image/jpeg', width, height });
    }
    offset += length;
  }
  return err('INVALID_INPUT');
}

function inspectPng(bytes: Uint8Array, view: DataView): Result<InspectedMedia, MediaInspectError> {
  if (bytes.length < 24 || ascii(view, 12, 4) !== 'IHDR') return err('INVALID_INPUT');
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) return err('INVALID_INPUT');
  return ok({ kind: 'image', mime: 'image/png', width, height });
}

function readBox(view: DataView, offset: number, limit: number): Box | null {
  let size = view.getUint32(offset);
  let header = 8;
  if (size === 1) {
    if (offset + 16 > limit) return null;
    size = view.getUint32(offset + 8) * 2 ** 32 + view.getUint32(offset + 12);
    header = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < header || offset + size > limit) return null;
  const type = ascii(view, offset + 4, 4);
  return { type, payload: offset + header, end: offset + size };
}

function findBox(view: DataView, start: number, end: number, type: string): Box | null {
  let offset = start;
  while (offset + 8 <= end) {
    const box = readBox(view, offset, end);
    if (box === null) return null;
    if (box.type === type) return box;
    offset = box.end;
  }
  return null;
}

interface Mp4Track {
  readonly handler: string;
  readonly box: Box;
}

function readTracks(
  view: DataView,
  moov: Box,
): { readonly tracks: Mp4Track[]; readonly mvhd: Box | null } {
  const tracks: Mp4Track[] = [];
  let mvhd: Box | null = null;
  let offset = moov.payload;
  while (offset + 8 <= moov.end) {
    const box = readBox(view, offset, moov.end);
    if (box === null) return { tracks, mvhd: null };
    if (box.type === 'mvhd') mvhd = box;
    if (box.type === 'trak') {
      const mdia = findBox(view, box.payload, box.end, 'mdia');
      const hdlr = mdia === null ? null : findBox(view, mdia.payload, mdia.end, 'hdlr');
      if (mdia !== null && hdlr !== null && hdlr.payload + 12 <= hdlr.end) {
        tracks.push({
          handler: ascii(view, hdlr.payload + 8, 4),
          box,
        });
      }
    }
    offset = box.end;
  }
  return { tracks, mvhd };
}

function readDuration(view: DataView, mvhd: Box): number | null {
  if (mvhd.payload + 4 > mvhd.end) return null;
  const version = view.getUint8(mvhd.payload);
  if (version === 1) {
    if (mvhd.payload + 32 > mvhd.end) return null;
    const timescale = view.getUint32(mvhd.payload + 20);
    const duration = view.getUint32(mvhd.payload + 28);
    if (timescale === 0) return null;
    return Math.round((duration * 1000) / timescale);
  }
  if (version !== 0 || mvhd.payload + 20 > mvhd.end) return null;
  const timescale = view.getUint32(mvhd.payload + 12);
  const duration = view.getUint32(mvhd.payload + 16);
  if (timescale === 0) return null;
  return Math.round((duration * 1000) / timescale);
}

function readTrackSize(
  view: DataView,
  track: Box,
): { readonly width: number; readonly height: number } | null {
  const tkhd = findBox(view, track.payload, track.end, 'tkhd');
  if (tkhd === null || tkhd.payload + 4 > tkhd.end) return null;
  const version = view.getUint8(tkhd.payload);
  const widthOffset = tkhd.payload + (version === 1 ? 88 : 76);
  if (version !== 0 && version !== 1) return null;
  if (widthOffset + 8 > tkhd.end) return null;
  return {
    width: Math.round(view.getUint32(widthOffset) / 65536),
    height: Math.round(view.getUint32(widthOffset + 4) / 65536),
  };
}

function inspectMp4(bytes: Uint8Array, view: DataView): Result<InspectedMedia, MediaInspectError> {
  const first = readBox(view, 0, bytes.length);
  if (first === null || first.type !== 'ftyp' || first.payload + 4 > first.end) {
    return err('INVALID_INPUT');
  }
  if (!MP4_BRANDS.has(ascii(view, first.payload, 4))) return err('UNSUPPORTED_TYPE');
  const moov = findBox(view, first.end, bytes.length, 'moov');
  if (moov === null) return err('INVALID_INPUT');
  const { tracks, mvhd } = readTracks(view, moov);
  if (mvhd === null || tracks.length === 0) return err('INVALID_INPUT');
  const durationMs = readDuration(view, mvhd);
  if (durationMs === null) return err('INVALID_INPUT');
  const videoTrack = tracks.find((track) => track.handler === 'vide');
  if (videoTrack !== undefined) {
    const size = readTrackSize(view, videoTrack.box);
    if (size === null || size.width <= 0 || size.height <= 0) return err('INVALID_INPUT');
    return ok({
      kind: 'video',
      mime: 'video/mp4',
      width: size.width,
      height: size.height,
      durationMs,
    });
  }
  if (tracks.some((track) => track.handler === 'soun')) {
    return ok({ kind: 'audio', mime: 'audio/mp4', durationMs });
  }
  return err('INVALID_INPUT');
}

export function inspectMedia(bytes: Uint8Array): Result<InspectedMedia, MediaInspectError> {
  if (bytes.length === 0) return err('INVALID_INPUT');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (matches(view, 0, [0xff, 0xd8, 0xff])) return inspectJpeg(bytes, view);
  if (matches(view, 0, PNG_SIGNATURE)) return inspectPng(bytes, view);
  if (bytes.length >= 5 && ascii(view, 0, 5) === '%PDF-') {
    return ok({ kind: 'file', mime: 'application/pdf' });
  }
  if (bytes.length >= 12 && ascii(view, 4, 4) === 'ftyp') return inspectMp4(bytes, view);
  return err('UNSUPPORTED_TYPE');
}
