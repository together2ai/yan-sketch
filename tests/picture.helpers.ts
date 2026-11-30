/**
 * Pictures for tests. Nothing here decodes or encodes one for real: the
 * bytes begin as files of their kind do and say a size, and the stand-ins
 * for the decoder and the codec read that size back. No DOM at import
 * time, so it serves node tests and happy-dom ones alike.
 */

import type { DecodedPicture, PictureCodec, PictureDecoder, Raster } from '../src/pictures';
import type { ImageElement } from '../src/types';

// ------------------------------------------------------------------- bytes

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Bytes of `pngBytes` before its filler: the signature and the IHDR chunk. */
export const PNG_HEAD_BYTES = 33;
/** Bytes of `jpegBytes` before its filler: the start marker and a frame header. */
export const JPEG_HEAD_BYTES = 21;

const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));
const be32 = (value: number): number[] => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const be16 = (value: number): number[] => [(value >>> 8) & 0xff, value & 0xff];
const le16 = (value: number): number[] => [value & 0xff, (value >>> 8) & 0xff];
const le24 = (value: number): number[] => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff];

/** `head` and then `filler` bytes that depend on `salt`, so that pictures of different sizes differ throughout. */
function withFiller(head: readonly number[], filler: number, salt: number): Uint8Array {
  const bytes = new Uint8Array(head.length + Math.max(0, filler));
  bytes.set(head);
  for (let i = head.length; i < bytes.length; i++) bytes[i] = (i * 31 + salt) & 0xff;
  return bytes;
}

/**
 * What begins as a PNG does: the real signature and an IHDR saying
 * `width` x `height`, then `filler` more bytes. `PNG_HEAD_BYTES + filler`
 * bytes in all. Not a picture a browser would decode.
 */
export function pngBytes(width: number, height: number, filler = 0): Uint8Array {
  const head = [...PNG_SIGNATURE, ...be32(13), ...ascii('IHDR'), ...be32(width), ...be32(height), 8, 6, 0, 0, 0, ...be32(0)];
  return withFiller(head, filler, width * 7 + height * 13);
}

/** A PNG by its signature that the fake decoder refuses: it has no IHDR to say a size. */
export function brokenBytes(filler = 0): Uint8Array {
  return withFiller([...PNG_SIGNATURE, ...be32(0), ...ascii('bROK'), ...be32(0)], filler, 1);
}

/** What begins as a JPEG does (FF D8 FF), with a frame header saying `width` x `height`, then `n` more bytes. */
export function jpegBytes(n: number, width = 64, height = 48): Uint8Array {
  const head = [0xff, 0xd8, 0xff, 0xc0, ...be16(17), 8, ...be16(height), ...be16(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return withFiller(head, n, width * 5 + height * 11);
}

/** What begins as a GIF does: "GIF89a" and a screen of `width` x `height`. */
export function gifBytes(width: number, height: number, filler = 0): Uint8Array {
  return withFiller([...ascii('GIF89a'), ...le16(width), ...le16(height), 0, 0, 0], filler, width * 3 + height * 17);
}

/** What begins as a WebP does: "RIFF", a length, "WEBP", and a VP8X header saying `width` x `height`. */
export function webpBytes(width: number, height: number, filler = 0): Uint8Array {
  const head = [...ascii('RIFF'), ...le24(22 + Math.max(0, filler)), 0, ...ascii('WEBPVP8X'), 10, 0, 0, 0, 0, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)];
  return withFiller(head, filler, width * 19 + height * 23);
}

/**
 * What begins as a BMP does, with a header saying `width` x `height`: a kind the fake decoder reads
 * and no board stores, as a browser shows more kinds than are kept.
 */
export function bmpBytes(width: number, height: number, filler = 0): Uint8Array {
  const le32 = (value: number): number[] => [...le16(value & 0xffff), ...le16(value >>> 16)];
  const head = [...ascii('BM'), ...le32(26 + Math.max(0, filler)), 0, 0, 0, 0, ...le32(26), ...le32(40), ...le32(width), ...le32(height)];
  return withFiller(head, filler, width * 29 + height * 37);
}

/** A small SVG drawing of `w` x `h`. */
export function svgText(w: number, h: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#1971c2"/></svg>`;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The data URL of bytes (or of text, as UTF-8) said to be of type `mime`. */
export function urlOf(bytes: Uint8Array | string, mime: string): string {
  return `data:${mime};base64,${toBase64(typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes)}`;
}

/** The bytes of a base64 data URL; none for what is no such URL. */
export function bytesOf(dataURL: string): Uint8Array {
  const comma = dataURL.indexOf(';base64,');
  if (comma < 0) return new Uint8Array(0);
  let binary: string;
  try {
    binary = atob(dataURL.slice(comma + 8));
  } catch {
    return new Uint8Array(0);
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** A real picture: one transparent pixel, as a PNG. */
export const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/**
 * The size the bytes behind a data URL say they have, as the helpers
 * above write it (and as real PNG, GIF and BMP files do); `null` for what
 * says none: broken bytes, another kind of file, no data URL.
 */
export function sizeOf(dataURL: string): { width: number; height: number } | null {
  const bytes = bytesOf(dataURL);
  const at = (magic: readonly number[], offset = 0) => bytes.length >= offset + magic.length && magic.every((byte, i) => bytes[offset + i] === byte);
  const u32 = (offset: number) => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  if (at(PNG_SIGNATURE)) return at(ascii('IHDR'), 12) && bytes.length >= 24 ? { width: u32(16), height: u32(20) } : null;
  if (at([0xff, 0xd8, 0xff, 0xc0]) && bytes.length >= 11) return { width: (bytes[9] << 8) | bytes[10], height: (bytes[7] << 8) | bytes[8] };
  if (at(ascii('GIF8')) && bytes.length >= 10) return { width: bytes[6] | (bytes[7] << 8), height: bytes[8] | (bytes[9] << 8) };
  if (at(ascii('RIFF')) && at(ascii('WEBPVP8X'), 8) && bytes.length >= 30) {
    return { width: (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1, height: (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1 };
  }
  if (at(ascii('BM')) && bytes.length >= 26) {
    const le32 = (offset: number) => (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
    return { width: le32(18), height: le32(22) };
  }
  const text = new TextDecoder().decode(bytes.subarray(0, 400));
  const svg = /<svg[^>]*?\swidth="(\d+(?:\.\d+)?)"[^>]*?\sheight="(\d+(?:\.\d+)?)"/.exec(text);
  return svg ? { width: Number(svg[1]), height: Number(svg[2]) } : null;
}

// ----------------------------------------------------------------- decoding

/** What a fake decode hands out in place of an `<img>`: it says which picture it is of. */
export interface FakeImage {
  readonly fake: 'picture';
  readonly dataURL: string;
  readonly width: number;
  readonly height: number;
}

/** The fake image of a decoded picture (what `drawImage` is called with in a test). */
export function fakeImageOf(picture: DecodedPicture): FakeImage {
  return picture.image as unknown as FakeImage;
}

export interface FakeDecoder extends PictureDecoder {
  /** The data URLs asked for, in order. */
  readonly calls: string[];
  /** From now on a decode waits, neither resolved nor rejected, until `release`. */
  hold(): void;
  /** Lets through every decode that waits, and those that follow. */
  release(): void;
}

/**
 * A decoder that decodes nothing: it resolves with the size the bytes say
 * (`sizeOf`; an IHDR of 0 x 0 gives a picture of no size) and rejects
 * what says none (`brokenBytes`, any other bytes). Asynchronous like the
 * real one, without timers. It can be held open to see what happens
 * meanwhile.
 */
export function fakeDecoder(): FakeDecoder {
  const calls: string[] = [];
  let gate: Promise<void> | null = null;
  let open: (() => void) | null = null;
  const decode = async (dataURL: string): Promise<DecodedPicture> => {
    calls.push(dataURL);
    await gate;
    const size = sizeOf(dataURL);
    if (!size) throw new Error('not a picture');
    const image: FakeImage = { fake: 'picture', dataURL, ...size };
    return { image: image as unknown as CanvasImageSource, ...size };
  };
  return Object.assign(decode, {
    calls,
    hold(): void {
      gate ??= new Promise<void>((resolve) => (open = resolve));
    },
    release(): void {
      open?.();
      gate = null;
      open = null;
    },
  });
}

// ------------------------------------------------------------------- making

export interface RasterCall {
  source: DecodedPicture;
  width: number;
  height: number;
  from?: { x: number; y: number; width: number; height: number };
  flip?: readonly [boolean, boolean];
}

export interface EncodeCall {
  type: 'image/png' | 'image/jpeg';
  quality?: number;
  /** Size of the raster that was encoded. */
  width: number;
  height: number;
  /** Bytes of the blob that was given; `null` when none was. */
  size: number | null;
}

export interface CodecScript {
  /** Whether what is rasterised has no see-through pixel (default true). */
  opaque?: boolean;
  /** Whether `raster` gives anything; false: `null`, as without a canvas or with a tainted one (default true). */
  rasterable?: boolean;
  /**
   * Bytes of each encoded blob, in the order `encode` is called; the last
   * one goes on for every call after it (default: 1000 each). `null`: no
   * blob at all; 0: an empty one, as happy-dom's `toBlob` gives.
   */
  sizes?: readonly (number | null)[];
}

export interface FakeCodec extends PictureCodec {
  /** May be set at any time: what the next `raster` says. */
  opaque: boolean;
  rasterable: boolean;
  /** May be replaced at any time: the sizes of the blobs still to come. */
  sizes: (number | null)[];
  /** The decoder behind `decode`: its `calls`, `hold` and `release`. */
  readonly decoder: FakeDecoder;
  readonly rasters: RasterCall[];
  readonly encodes: EncodeCall[];
}

/** A number that differs for different texts: tells encoded pictures of different sources apart. */
function tagOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += Math.max(1, Math.floor(text.length / 512))) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash ^ text.length) >>> 0;
}

/**
 * A codec that makes nothing: `decode` is a `fakeDecoder`, `raster` only
 * notes what was asked, and `encode` gives blobs of the scripted sizes.
 * A blob begins as a file of its type does and says the raster's size, so
 * what is made of it passes for a picture (`usableKind`, `sizeOf`); from
 * its 33rd (PNG) or 21st (JPEG) byte on it differs with the source, the
 * part taken and the mirroring, so that different pictures get different ids.
 */
export function fakeCodec(script: CodecScript = {}): FakeCodec {
  const decoder = fakeDecoder();
  const codec: FakeCodec = {
    opaque: script.opaque ?? true,
    rasterable: script.rasterable ?? true,
    sizes: [...(script.sizes ?? [1000])],
    decoder,
    rasters: [],
    encodes: [],
    decode: (dataURL) => decoder(dataURL),
    raster(source, width, height, from, flip): Raster | null {
      codec.rasters.push({ source, width, height, from, flip });
      if (!codec.rasterable) return null;
      const tag = tagOf(`${fakeImageOf(source).dataURL ?? ''}|${JSON.stringify(from ?? null)}|${JSON.stringify(flip ?? null)}`);
      const [w, h] = [Math.max(1, Math.round(width)), Math.max(1, Math.round(height))];
      return {
        opaque: codec.opaque,
        async encode(type, quality): Promise<Blob | null> {
          const size = codec.sizes.length > 1 ? codec.sizes.shift()! : (codec.sizes[0] ?? 1000);
          codec.encodes.push({ type, quality, width: w, height: h, size });
          if (size === null) return null;
          const head = type === 'image/png' ? PNG_HEAD_BYTES : JPEG_HEAD_BYTES;
          const bytes = type === 'image/png' ? pngBytes(w, h, size - head) : jpegBytes(size - head, w, h);
          if (bytes.length >= head + 4) bytes.set(be32(tag), head);
          return new Blob([bytes.slice(0, size)], { type });
        },
      };
    },
  };
  return codec;
}

// ----------------------------------------------------------------- elements

let made = 0;

/** An image element showing the picture `fileId`: 100 x 80 at the origin, unless `box` says otherwise. */
export function imageEl(fileId: string, box: Partial<ImageElement> = {}): ImageElement {
  return {
    id: `image-${++made}`,
    x: 0,
    y: 0,
    width: 100,
    height: 80,
    angle: 0,
    strokeColor: 'transparent',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
    roundness: 'sharp',
    seed: 1,
    groupIds: [],
    type: 'image',
    fileId,
    ...box,
  };
}
