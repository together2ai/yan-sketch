/**
 * The pictures of a board, without a browser: how a board's `files` is
 * read, the table that holds the bytes beside the drawing, what a file and
 * a journal are given of it, the spool that lets a journal name pictures
 * instead of holding them, and the image element itself.
 *
 * Nothing here decodes a picture. The bytes only begin as files of their
 * kind do (picture.helpers.ts).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Editor } from '../src/editor';
import type { PictureSpool, SceneFiles } from '../src/pictures';
import { History, Store } from '../src/store';
import { SCENE_VERSION, type ImageElement, type SceneElement, type SceneFile, type SceneFileRecord } from '../src/types';
import type { SceneHost } from '../src/workspace';
import {
  JPEG_HEAD_BYTES,
  PNG_1X1,
  PNG_HEAD_BYTES,
  bmpBytes,
  brokenBytes,
  bytesOf,
  fakeCodec,
  fakeDecoder,
  fakeImageOf,
  gifBytes,
  imageEl,
  jpegBytes,
  pngBytes,
  sizeOf,
  svgText,
  urlOf,
  webpBytes,
} from './picture.helpers';

type Pictures = typeof import('../src/pictures');
type Elements = typeof import('../src/elements');
type Interop = typeof import('../src/interop');
type Util = typeof import('../src/util');
type PictureStore = InstanceType<Pictures['PictureStore']>;
type MemorySpool = InstanceType<Pictures['MemorySpool']>;

let pic: Pictures;
let els: Elements;
let interop: Interop;
let util: Util;
let sceneHost: (editor: Editor) => SceneHost;

beforeAll(async () => {
  if (typeof navigator === 'undefined') vi.stubGlobal('navigator', { platform: '' });
  // Before there is anything like a document: the table of pictures must not need one.
  pic = await import('../src/pictures');
  util = await import('../src/util');
  // text.ts makes a canvas to measure with as it is imported; node has no document.
  const context = { font: '', measureText: (text: string) => ({ width: text.length * 10 }) };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
  els = await import('../src/elements');
  interop = await import('../src/interop');
  ({ sceneHost } = await import('../src/sceneHost'));
});

afterAll(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------- pictures

const png = (width: number, height: number, filler = 0) => urlOf(pngBytes(width, height, filler), 'image/png');
const jpeg = (n: number) => urlOf(jpegBytes(n), 'image/jpeg');
const record = (dataURL: string, mimeType = 'image/png'): SceneFileRecord => ({ mimeType, dataURL });

/** Three pictures that differ, and the ids they go by here. */
const RED = png(40, 30, 200);
const GREEN = png(30, 40, 200);
const BLUE = jpeg(300);

/** A board's `files` as a file would hold it, read the way a file is. */
function filesOf(records: Record<string, unknown>): SceneFiles {
  return pic.readSceneFiles(JSON.parse(JSON.stringify(records)));
}

/** A name-only record, as a journal writes it for the picture `dataURL`. */
const named = (dataURL: string, mimeType = 'image/png') => ({ mimeType, absent: pic.pictureMark(dataURL) });

/** A store holding `records`, all of them referenced. */
function storeOf(records: Record<string, unknown>, spool: PictureSpool | null = null): PictureStore {
  const store = new pic.PictureStore();
  store.spool = spool;
  store.replace(filesOf(records), Object.keys(records));
  return store;
}

const refs = (...ids: string[]): SceneElement[] => ids.map((id) => imageEl(id));

/** A spool that notes each sweep it is asked for. */
function sweptSpool(): MemorySpool & { sweeps: { keep: string[]; maxAgeMs: number }[] } {
  class Swept extends pic.MemorySpool {
    sweeps: { keep: string[]; maxAgeMs: number }[] = [];
    override async sweep(keep: ReadonlySet<string>, maxAgeMs: number): Promise<void> {
      this.sweeps.push({ keep: [...keep].sort(), maxAgeMs });
      await super.sweep(keep, maxAgeMs);
    }
  }
  return new Swept();
}

/** The fake clock for the tests of the calling `describe`: what waits on time there is turned with `pass`. */
function useFakeClock(): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

/** Moves the fake clock, running every timer that comes due and the work it starts; 0: only what waits on no timer. */
const pass = (ms: number): Promise<void> => vi.advanceTimersByTimeAsync(ms).then(() => undefined);

/** A call that is never answered. */
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** How a promise ended, looked at without waiting for it: 'waiting' until it has. */
function outcomeOf(promise: Promise<unknown>): { now: unknown } {
  const outcome: { now: unknown } = { now: 'waiting' };
  promise.then(
    (value) => (outcome.now = value),
    (error: unknown) => (outcome.now = error instanceof Error ? error.message : error),
  );
  return outcome;
}

describe('picture ids', () => {
  test('letters, digits, dash and underscore, 1 to 64 of them', () => {
    for (const id of ['a', 'A-b_9', '0', 'a'.repeat(40), 'x'.repeat(64), 'constructor']) expect(pic.validPictureId(id), id).toBe(true);
  });

  test('anything else is no id', () => {
    for (const id of ['', 'x'.repeat(65), 'a/b', 'a.b', 'a b', '../a', 'ä', '__proto__', 5, null, undefined, {}, ['a']]) {
      expect(pic.validPictureId(id), String(id)).toBe(false);
    }
  });

  test('the ids a drawing names: each once, sorted', () => {
    const rectangle = { ...imageEl('zz'), type: 'rectangle', text: '', fontSize: 20, fontFamily: 'hand', textAlign: 'center' } as unknown as SceneElement;
    expect(pic.pictureIds([imageEl('b2'), rectangle, imageEl('a1'), imageEl('b2'), imageEl('C3')])).toEqual(['C3', 'a1', 'b2']);
    expect(pic.pictureIds([])).toEqual([]);
    expect(pic.pictureIds([rectangle])).toEqual([]);
  });
});

describe('reading a board’s files', () => {
  test('what is no plain object holds nothing', () => {
    for (const value of [undefined, null, 5, 'files', true, [], [{ dataURL: RED }]]) {
      const files = pic.readSceneFiles(value);
      expect([files.held.size, files.absent.size], JSON.stringify(value)).toEqual([0, 0]);
    }
    expect(pic.NO_FILES.held.size + pic.NO_FILES.absent.size).toBe(0);
  });

  test('a record with a string data URL is held, to the letter; its type is a string or nothing', () => {
    const files = filesOf({
      a1: { mimeType: 'image/png', dataURL: RED, id: 'a1', created: 5 },
      b2: { dataURL: 'not even a data URL' },
      c3: { mimeType: 7, dataURL: '' },
    });
    expect([...files.held]).toEqual([
      ['a1', { mimeType: 'image/png', dataURL: RED }],
      ['b2', { mimeType: '', dataURL: 'not even a data URL' }],
      ['c3', { mimeType: '', dataURL: '' }],
    ]);
    expect(files.absent.size).toBe(0);
  });

  test('records under what is no id are left out', () => {
    const files = pic.readSceneFiles(
      JSON.parse(`{"a/b":{"dataURL":"x"},"":{"dataURL":"x"},"${'x'.repeat(65)}":{"dataURL":"x"},"__proto__":{"dataURL":"x"},"ok":{"dataURL":"x"}}`),
    );
    expect([...files.held.keys()]).toEqual(['ok']);
  });

  test('a record that is no object, or whose data URL is no string, is left out', () => {
    const files = filesOf({ a: 'text', b: null, c: 7, d: [RED], e: { dataURL: 5 }, f: { dataURL: null }, g: { dataURL: { text: RED } }, h: {} });
    expect([files.held.size, files.absent.size]).toEqual([0, 0]);
    // A data URL that is there but no string does not make the record a name: it is neither.
    expect(filesOf({ a: { dataURL: 5, absent: pic.pictureMark(RED) } }).absent.size).toBe(0);
  });

  test('a record without a data URL but with a mark names a picture', () => {
    const mark = pic.pictureMark(RED);
    const files = filesOf({ a1: { mimeType: 'image/png', absent: mark }, b2: { absent: mark }, c3: { mimeType: 'image/png', dataURL: GREEN } });
    expect([...files.absent]).toEqual([
      ['a1', { mimeType: 'image/png', mark }],
      ['b2', { mimeType: '', mark }],
    ]);
    expect([...files.held.keys()]).toEqual(['c3']);
  });

  test('a name whose mark is not one is left out', () => {
    const bad = ['ab', 'X.y.z', '12 34', 'a'.repeat(81), '', true, 5, null, { length: 5, mark: '5.a.b' }];
    const files = filesOf(Object.fromEntries(bad.map((absent, i) => [`id${i}`, { mimeType: 'image/png', absent }])));
    expect(files.absent.size).toBe(0);
    expect(filesOf({ a: { absent: 'abc' }, b: { absent: 'a'.repeat(80) } }).absent.size).toBe(2);
  });

  test('no more than the first 10 000 records are read', () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 10_050; i++) many[`p${i}`] = { mimeType: 'image/png', dataURL: 'x' };
    const files = pic.readSceneFiles(many);
    expect(files.held.size).toBe(10_000);
    expect([files.held.has('p0'), files.held.has('p9999'), files.held.has('p10000')]).toEqual([true, true, false]);
  });

  test('it never throws', () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('no keys for you');
        },
      },
    );
    expect(pic.readSceneFiles(hostile).held.size).toBe(0);
    const thrower = Object.defineProperty({}, 'a1', {
      enumerable: true,
      get() {
        throw new Error('no value either');
      },
    });
    expect(pic.readSceneFiles(thrower).held.size).toBe(0);
  });
});

describe('what kind of picture bytes are', () => {
  test('the four kinds that are stored, by how their bytes begin', () => {
    expect(pic.usableKind(png(3, 4))).toBe('image/png');
    expect(pic.usableKind(PNG_1X1)).toBe('image/png');
    expect(pic.usableKind(jpeg(10))).toBe('image/jpeg');
    expect(pic.usableKind(urlOf(gifBytes(3, 4), 'image/gif'))).toBe('image/gif');
    expect(pic.usableKind(urlOf(new TextEncoder().encode('GIF87a\u0003\u0000\u0004\u0000\u0000\u0000\u0000'), 'image/gif'))).toBe('image/gif');
    expect(pic.usableKind(urlOf(webpBytes(3, 4), 'image/webp'))).toBe('image/webp');
  });

  test('the kind is what the bytes are, not what the URL says', () => {
    expect(pic.usableKind(urlOf(pngBytes(3, 4), 'image/jpeg'))).toBe('image/png');
    expect(pic.usableKind(urlOf(jpegBytes(10), 'image/webp'))).toBe('image/jpeg');
  });

  test('a URL that does not begin as a stored picture’s does is not usable', () => {
    const body = png(3, 4).slice('data:image/png;base64,'.length);
    for (const url of [
      `data:image/svg+xml;base64,${body}`,
      `data:image/bmp;base64,${body}`,
      `data:text/plain;base64,${body}`,
      `data:image/png,${body}`,
      `data:image/png;charset=utf-8;base64,${body}`,
      `DATA:IMAGE/PNG;BASE64,${body}`,
      ` data:image/png;base64,${body}`,
      `https://example.com/a.png`,
      body,
      '',
    ]) {
      expect(pic.usableKind(url), url.slice(0, 40)).toBeNull();
    }
  });

  test('bytes that are no stored picture are not usable under any name', () => {
    expect(pic.usableKind(urlOf(svgText(10, 10), 'image/png'))).toBeNull();
    expect(pic.usableKind(urlOf(svgText(10, 10), 'image/svg+xml'))).toBeNull();
    expect(pic.usableKind(urlOf('just some text, long enough', 'image/png'))).toBeNull();
    expect(pic.usableKind('data:image/png;base64,')).toBeNull();
    expect(pic.usableKind('data:image/png;base64,!!!!!!!!!!!!!!!!')).toBeNull();
    // The beginning of a PNG, cut short of what tells one.
    expect(pic.usableKind(urlOf(pngBytes(3, 4).subarray(0, 6), 'image/png'))).toBeNull();
  });

  test('a record longer than may be shown is not usable, one just as long is', () => {
    const start = png(3, 4);
    const longest = start + 'A'.repeat(pic.MAX_PICTURE_URL_CHARS - start.length);
    expect(longest.length).toBe(pic.MAX_PICTURE_URL_CHARS);
    expect(pic.usableKind(longest)).toBe('image/png');
    expect(pic.usableKind(`${longest}A`)).toBeNull();
  });

  test('sniffing bytes: the four kinds, a drawing in SVG, or nothing known', () => {
    const text = (value: string) => new TextEncoder().encode(value);
    expect(pic.sniffKind(pngBytes(1, 1))).toBe('image/png');
    expect(pic.sniffKind(bytesOf(PNG_1X1))).toBe('image/png');
    expect(pic.sniffKind(jpegBytes(0))).toBe('image/jpeg');
    expect(pic.sniffKind(gifBytes(1, 1))).toBe('image/gif');
    expect(pic.sniffKind(webpBytes(1, 1))).toBe('image/webp');
    expect(pic.sniffKind(text(svgText(5, 5)))).toBe('image/svg+xml');
    expect(pic.sniffKind(text('<?xml version="1.0"?>\n<svg/>'))).toBe('image/svg+xml');
    expect(pic.sniffKind(text('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x"><svg/>'))).toBe('image/svg+xml');
    expect(pic.sniffKind(text('﻿ \n\t<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('image/svg+xml');
    for (const other of ['hello', '', 'RIFF1234WAVE', 'GIF90a', '<html><svg/></html>', 'BM123456']) expect(pic.sniffKind(text(other)), other).toBeNull();
    expect(pic.sniffKind(new Uint8Array([0x89, 0x50, 0x4e]))).toBeNull();
  });
});

describe('marks, bytes and keys', () => {
  test('a mark tells two pictures of one length apart, and is the same for the same picture', () => {
    expect(RED.length).toBe(GREEN.length);
    expect(pic.pictureMark(RED)).not.toBe(pic.pictureMark(GREEN));
    expect(pic.pictureMark(RED)).toBe(pic.pictureMark(`${RED}`.slice(0)));
    expect(pic.pictureMark(RED).startsWith(`${RED.length}.`)).toBe(true);
  });

  test('a mark is one a name-only record may carry', () => {
    for (const url of [RED, BLUE, '', 'x', 'A'.repeat(100_000)]) expect(pic.pictureMark(url)).toMatch(/^[0-9a-z.]{3,80}$/);
  });

  test('a long picture is told by its ends, in no more time than a short one', () => {
    const head = png(5, 5);
    const long = head + 'A'.repeat(50_000);
    expect(pic.pictureMark(`${long}B`)).not.toBe(pic.pictureMark(`${long}C`));
    expect(pic.pictureMark(long)).not.toBe(pic.pictureMark(urlOf(pngBytes(5, 6), 'image/png') + 'A'.repeat(50_000)));
  });

  test('the bytes of a data URL', () => {
    expect(pic.pictureBytes(png(7, 9, 20))).toEqual(pngBytes(7, 9, 20));
    expect(pic.pictureBytes('data:image/png;base64,')).toEqual(new Uint8Array(0));
    for (const url of ['data:image/png;base64,@@@', 'data:image/png,abcd', 'image/png;base64,abcd', 'abcd', '']) expect(pic.pictureBytes(url), url).toBeNull();
  });

  test('base64 text to bytes, or null for what is none', () => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 7) & 0xff);
    expect(util.base64ToBytes(util.bytesToBase64(bytes))).toEqual(bytes);
    expect(util.base64ToBytes('')).toEqual(new Uint8Array(0));
    expect(util.base64ToBytes('AQID')).toEqual(new Uint8Array([1, 2, 3]));
    expect(util.base64ToBytes('not base64 at all!')).toBeNull();
    expect(util.base64ToBytes('A')).toBeNull();
  });

  test('a spool key is the id and the mark', () => {
    expect(pic.spoolKey('a1', '12.x.y')).toBe('a1.12.x.y');
  });

  test('how much a board may hold, said in round numbers', () => {
    expect(pic.budgetText(pic.DESKTOP_LIMITS)).toBe('18 MB');
    expect(pic.budgetText(pic.SMALL_LIMITS)).toBe('750 KB');
    expect(pic.budgetText({ ...pic.SMALL_LIMITS, boardChars: 2_000_000 })).toBe('1.5 MB');
  });

  test('the limits are the ones the plan gives', () => {
    expect(pic.DESKTOP_LIMITS).toEqual({ fileBytes: 33_554_432, storedBytes: 4_194_304, storedSide: 4096, boardChars: 24_000_000 });
    expect(pic.SMALL_LIMITS).toEqual({ fileBytes: 33_554_432, storedBytes: 524_288, storedSide: 1600, boardChars: 1_000_000 });
    expect([pic.MAX_PICTURE_URL_CHARS, pic.MAX_PICTURE_PIXELS, pic.MAX_SOURCE_PIXELS, pic.MAX_CLIPBOARD_PICTURE_CHARS, pic.SPOOL_MAX_AGE_MS]).toEqual([
      12_000_000, 50_000_000, 100_000_000, 16_000_000, 2_592_000_000,
    ]);
  });
});

// --------------------------------------------------------------- the table

describe('the table of a board’s pictures', () => {
  test('a drawing put on screen keeps of its files only what its elements name', () => {
    const store = new pic.PictureStore();
    store.replace(filesOf({ a1: record(RED), b2: record(GREEN), c3: record(BLUE, 'image/jpeg') }), ['c3', 'a1', 'a1', 'zz']);
    expect([store.has('a1'), store.has('b2'), store.has('c3'), store.has('zz')]).toEqual([true, false, true, false]);
    expect(store.entry('a1')).toEqual({ mimeType: 'image/png', dataURL: RED, kind: 'image/png', mark: pic.pictureMark(RED), spooled: false });
    expect(store.entry('b2')).toBeUndefined();
    expect(store.totalChars()).toBe(RED.length + BLUE.length);
  });

  test('the next drawing takes the place of the one before, pictures and all', () => {
    const store = storeOf({ a1: record(RED), b2: named(GREEN) });
    expect([store.has('a1'), store.lacking()]).toEqual([true, 1]);
    store.replace(filesOf({ c3: record(BLUE, 'image/jpeg') }), ['c3']);
    expect([store.has('a1'), store.has('c3'), store.lacking(), store.isLacking('b2')]).toEqual([false, true, 0, false]);
    store.replace(pic.NO_FILES, []);
    expect([store.has('c3'), store.totalChars()]).toEqual([false, 0]);
  });

  test('a picture named without bytes is lacking, if an element names it', () => {
    const store = new pic.PictureStore();
    store.replace(filesOf({ a1: named(RED), b2: named(GREEN) }), ['a1']);
    expect([store.lacking(), store.isLacking('a1'), store.isLacking('b2'), store.has('a1')]).toEqual([1, true, false, false]);
  });

  test('an entry is the same object for as long as the picture is held', () => {
    const store = storeOf({ a1: record(RED) });
    const entry = store.entry('a1');
    expect(store.entry('a1')).toBe(entry);
    store.add('a1', { mimeType: 'image/png', dataURL: GREEN });
    store.prune(new Set(['a1']));
    expect(store.entry('a1')).toBe(entry);
    store.replace(filesOf({ a1: record(RED) }), ['a1']);
    expect(store.entry('a1')).not.toBe(entry);
    expect(store.entry('a1')).toEqual(entry);
  });

  test('a record is given only of a picture this build shows, by the kind its bytes are', () => {
    const svg = urlOf(svgText(10, 10), 'image/svg+xml');
    const store = storeOf({ a1: record(RED), b2: record(svg, 'image/svg+xml'), c3: record(png(2, 2), 'image/jpeg'), d4: record('garbage', '') });
    expect(store.record('a1')).toEqual({ mimeType: 'image/png', dataURL: RED });
    expect(store.record('c3')).toEqual({ mimeType: 'image/png', dataURL: png(2, 2) });
    expect([store.has('b2'), store.entry('b2')?.kind, store.record('b2')]).toEqual([true, null, undefined]);
    expect([store.has('d4'), store.entry('d4')?.kind, store.record('d4')]).toEqual([true, null, undefined]);
    expect(store.record('nowhere')).toBeUndefined();
  });

  test('adding under an id that is held changes nothing: an id never changes meaning', () => {
    const store = storeOf({ a1: record(RED) });
    const changes = vi.fn();
    store.onChange = changes;
    const entry = store.entry('a1');
    store.add('a1', { mimeType: 'image/png', dataURL: GREEN }, true);
    expect(store.entry('a1')).toBe(entry);
    expect(store.entry('a1')).toMatchObject({ dataURL: RED, spooled: false });
    expect(changes).not.toHaveBeenCalled();
  });

  test('adding fills an id that was missing, and one that was lacking', () => {
    const store = storeOf({ a1: named(RED) });
    const changes = vi.fn();
    store.onChange = changes;
    store.add('b2', { mimeType: 'image/jpeg', dataURL: BLUE });
    expect(store.entry('b2')).toEqual({ mimeType: 'image/jpeg', dataURL: BLUE, kind: 'image/jpeg', mark: pic.pictureMark(BLUE), spooled: false });
    expect([store.lacking(), store.isLacking('a1')]).toEqual([1, true]);
    store.add('a1', { mimeType: 'image/png', dataURL: RED }, true);
    expect([store.lacking(), store.isLacking('a1'), store.has('a1'), store.entry('a1')?.spooled]).toEqual([0, false, true, true]);
    // Elements that named them show them now, though the drawing did not change.
    expect(changes).toHaveBeenCalledTimes(2);
  });

  test('chars of some pictures, each once, and of all', () => {
    const store = storeOf({ a1: record(RED), b2: record(BLUE, 'image/jpeg'), c3: named(GREEN) });
    expect(store.chars(['a1'])).toBe(RED.length);
    expect(store.chars(['a1', 'a1', 'b2', 'c3', 'nowhere'])).toBe(RED.length + BLUE.length);
    expect(store.chars([])).toBe(0);
    expect(store.totalChars()).toBe(RED.length + BLUE.length);
  });

  test('pruning drops what is at hand of ids not kept, never a lacking one', () => {
    const store = storeOf({ a1: record(RED), b2: record(GREEN), c3: named(BLUE), d4: record(BLUE, 'image/jpeg') });
    store.prune(new Set(['a1', 'zz']));
    expect([store.has('a1'), store.has('b2'), store.has('d4')]).toEqual([true, false, false]);
    expect([store.lacking(), store.isLacking('c3')]).toEqual([1, true]);
    store.prune(new Set());
    expect([store.totalChars(), store.lacking()]).toEqual([0, 1]);
  });

  test('deleting an element drops nothing: the table does not follow the drawing', () => {
    const store = storeOf({ a1: record(RED), b2: record(GREEN) });
    expect(store.filesFor(refs('a1'))).toEqual({ a1: record(RED) });
    // Undo brings the element back, and its picture is still there to be written.
    expect(store.filesFor(refs('a1', 'b2'))).toEqual({ a1: record(RED), b2: record(GREEN) });
  });

  test('the spool keys of everything at hand or lacking', () => {
    const store = storeOf({ a1: record(RED), b2: named(GREEN) });
    expect(store.spoolKeys().sort()).toEqual([`a1.${pic.pictureMark(RED)}`, `b2.${pic.pictureMark(GREEN)}`].sort());
    expect(new pic.PictureStore().spoolKeys()).toEqual([]);
  });
});

describe('the files of a scene', () => {
  test('the pictures the elements name that are at hand, sorted by id', () => {
    const store = new pic.PictureStore();
    for (const [id, url] of [
      ['cc', BLUE],
      ['aa', RED],
      ['bb', GREEN],
      ['dd', RED],
    ]) {
      store.add(id, { mimeType: url === BLUE ? 'image/jpeg' : 'image/png', dataURL: url });
    }
    const files = store.filesFor(refs('cc', 'bb', 'aa', 'cc', 'nowhere'));
    expect(Object.keys(files!)).toEqual(['aa', 'bb', 'cc']);
    expect(files).toEqual({ aa: record(RED), bb: record(GREEN), cc: record(BLUE, 'image/jpeg') });
    // The same drawing is the same text, whatever order its pictures arrived in.
    const other = new pic.PictureStore();
    for (const id of ['aa', 'bb', 'cc']) other.add(id, files![id] as never);
    expect(JSON.stringify(other.filesFor(refs('aa', 'bb', 'cc')))).toBe(JSON.stringify(files));
  });

  test('nothing at all when no picture is named, or none of those named is at hand', () => {
    const store = storeOf({ a1: record(RED), b2: named(GREEN) });
    expect(store.filesFor([])).toBeUndefined();
    expect(store.filesFor(refs('nowhere'))).toBeUndefined();
    // A name is never written into a file: a lacking picture is left out of it.
    expect(store.filesFor(refs('b2'))).toBeUndefined();
    expect(store.filesFor(refs('a1', 'b2'))).toEqual({ a1: record(RED) });
  });

  test('a record this build cannot show is written back to the letter', () => {
    const svg = urlOf(svgText(10, 10), 'image/svg+xml');
    const odd = { a1: record(svg, 'image/svg+xml'), b2: record('garbage', ''), c3: record(png(2, 2), 'image/x-odd') };
    const store = storeOf(odd);
    expect(store.filesFor(refs('a1', 'b2', 'c3'))).toEqual(odd);
    expect(store.filesFor(refs('a1'))!.a1).toEqual({ mimeType: 'image/svg+xml', dataURL: svg });
    expect(Object.keys(store.filesFor(refs('c3'))!.c3)).toEqual(['mimeType', 'dataURL']);
  });
});

// ---------------------------------------------------------------- the spool

describe('the spool in memory', () => {
  test('what is put is there to get; what was never put is left out', async () => {
    const spool = new pic.MemorySpool();
    await spool.put('a', record(RED));
    await spool.put('b', record(GREEN));
    expect([...(await spool.get(['b', 'zz', 'a']))]).toEqual([
      ['b', record(GREEN)],
      ['a', record(RED)],
    ]);
    expect(spool.puts).toEqual(['a', 'b']);
    expect((await spool.get([])).size).toBe(0);
  });

  test('a picture already there is not written again: only when it was last put is', async () => {
    const spool = new pic.MemorySpool();
    await spool.put('a', record(RED));
    spool.items.get('a')!.at = 5;
    await spool.put('a', record(GREEN));
    expect(spool.items.get('a')!.record).toEqual(record(RED));
    expect(spool.items.get('a')!.at).toBeGreaterThan(5);
    expect(spool.puts).toEqual(['a', 'a']);
  });

  test('while failing every put is refused, and still noted', async () => {
    const spool = new pic.MemorySpool();
    spool.failing = new Error('full');
    await expect(spool.put('a', record(RED))).rejects.toBe(spool.failing);
    expect([spool.items.size, spool.puts]).toEqual([0, ['a']]);
    spool.failing = null;
    await spool.put('a', record(RED));
    expect(spool.items.size).toBe(1);
  });

  test('a sweep forgets what was put too long ago, except what is to be kept', async () => {
    const spool = new pic.MemorySpool();
    for (const key of ['old', 'kept', 'new', 'edge']) await spool.put(key, record(RED));
    const now = Date.now();
    spool.items.get('old')!.at = now - 10_000;
    spool.items.get('kept')!.at = now - 10_000;
    spool.items.get('edge')!.at = now + 60_000;
    await spool.sweep(new Set(['kept', 'nowhere']), 5000);
    expect([...spool.items.keys()].sort()).toEqual(['edge', 'kept', 'new']);
  });
});

describe('securing a picture before anything names it', () => {
  test('it is put in the spool under its id and mark, and the table is left alone', async () => {
    const spool = new pic.MemorySpool();
    const store = new pic.PictureStore();
    store.spool = spool;
    await expect(store.secure('a1', { mimeType: 'image/png', dataURL: RED })).resolves.toBe(true);
    const key = pic.spoolKey('a1', pic.pictureMark(RED));
    expect(spool.puts).toEqual([key]);
    expect(spool.items.get(key)!.record).toEqual({ mimeType: 'image/png', dataURL: RED });
    expect([store.has('a1'), store.totalChars()]).toEqual([false, 0]);
  });

  test('without a spool it is nowhere but the table it will be added to: false', async () => {
    const store = new pic.PictureStore();
    await expect(store.secure('a1', { mimeType: 'image/png', dataURL: RED })).resolves.toBe(false);
  });

  test('a refused put is tried once more after room was made of what a day has not touched', async () => {
    const spool = sweptSpool();
    const store = storeOf({ held: record(GREEN), lacking: named(BLUE) }, spool);
    const mine = pic.spoolKey('held', pic.pictureMark(GREEN));
    await spool.put('stale', record(BLUE));
    await spool.put(mine, record(GREEN));
    await spool.put('recent', record(BLUE));
    spool.items.get('stale')!.at -= 25 * 3600 * 1000;
    spool.items.get(mine)!.at -= 25 * 3600 * 1000;
    spool.puts.length = 0;
    // Refused once, as a spool that is full would.
    const put = spool.put.bind(spool);
    let refusals = 1;
    spool.put = (key, kept) => (refusals-- > 0 ? (spool.puts.push(key), Promise.reject(new Error('full'))) : put(key, kept));

    await expect(store.secure('a1', { mimeType: 'image/png', dataURL: RED })).resolves.toBe(true);
    const key = pic.spoolKey('a1', pic.pictureMark(RED));
    expect(spool.puts).toEqual([key, key]);
    expect(spool.sweeps).toEqual([{ keep: store.spoolKeys().sort(), maxAgeMs: 24 * 3600 * 1000 }]);
    // What this board holds stays however old; what it does not hold goes only when it is old.
    expect([...spool.items.keys()].sort()).toEqual([key, mine, 'recent'].sort());
  });

  test('refused a second time, it is refused: with the spool’s reason, after one sweep', async () => {
    const spool = sweptSpool();
    const store = new pic.PictureStore();
    store.spool = spool;
    spool.failing = new Error('QuotaExceededError');
    await expect(store.secure('a1', { mimeType: 'image/png', dataURL: RED })).rejects.toBe(spool.failing);
    expect(spool.puts.length).toBe(2);
    expect(spool.sweeps.length).toBe(1);
    expect(store.has('a1')).toBe(false);
  });
});

describe('mirroring the pictures at hand into the spool', () => {
  test('each unspooled picture is put there to the letter and marked as it is confirmed', async () => {
    const spool = new pic.MemorySpool();
    const odd = record('garbage', 'image/x-odd');
    const store = storeOf({ a1: record(RED), b2: odd, c3: named(GREEN) }, spool);
    store.add('d4', { mimeType: 'image/jpeg', dataURL: BLUE }, true);
    await store.mirror();
    expect(spool.puts).toEqual([pic.spoolKey('a1', pic.pictureMark(RED)), pic.spoolKey('b2', pic.pictureMark('garbage'))]);
    expect(spool.items.get(spool.puts[1])!.record).toEqual(odd);
    expect([store.entry('a1')!.spooled, store.entry('b2')!.spooled, store.entry('d4')!.spooled]).toEqual([true, true, true]);
    // Nothing is left to put.
    await store.mirror();
    expect(spool.puts.length).toBe(2);
  });

  test('without a spool nothing is marked', async () => {
    const store = storeOf({ a1: record(RED) });
    await expect(store.mirror()).resolves.toBeUndefined();
    expect(store.entry('a1')!.spooled).toBe(false);
  });

  test('a refused put is passed over quietly; the next round takes it up', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: record(GREEN) }, spool);
    spool.failing = new Error('full');
    await expect(store.mirror()).resolves.toBeUndefined();
    // Each was offered: one refused says nothing of the next.
    expect(spool.puts.length).toBe(2);
    expect([store.entry('a1')!.spooled, store.entry('b2')!.spooled]).toEqual([false, false]);
    spool.failing = null;
    await store.mirror();
    expect([store.entry('a1')!.spooled, store.entry('b2')!.spooled]).toEqual([true, true]);
  });

  test('another drawing put on screen meanwhile ends the round', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: record(GREEN), c3: record(BLUE, 'image/jpeg') }, spool);
    const put = spool.put.bind(spool);
    spool.put = async (key, kept) => {
      await put(key, kept);
      // The board is switched while the first picture is on its way.
      if (spool.puts.length === 1) store.replace(filesOf({ z9: record(GREEN) }), ['z9']);
    };
    await store.mirror();
    expect(spool.puts).toEqual([pic.spoolKey('a1', pic.pictureMark(RED))]);
    // The new board's pictures are not marked by the old one's round: they have a round of their own.
    expect(store.entry('z9')!.spooled).toBe(false);
    spool.put = put;
    await store.mirror();
    expect(store.entry('z9')!.spooled).toBe(true);
  });

  test('rounds asked for together run one after another: nothing is put twice', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: record(GREEN) }, spool);
    await Promise.all([store.mirror(), store.mirror(), store.mirror()]);
    expect(spool.puts.length).toBe(2);
  });
});

describe('pictures a round could not put in the spool', () => {
  useFakeClock();

  const spooled = (store: PictureStore, ...ids: string[]) => ids.map((id) => store.entry(id)!.spooled);

  test('a picture the spool refuses does not keep those behind it out', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: record(GREEN), c3: record(BLUE, 'image/jpeg') }, spool);
    // No room for the first; the others would fit.
    const large = pic.spoolKey('a1', pic.pictureMark(RED));
    const put = spool.put.bind(spool);
    spool.put = (key, kept) => (key === large ? (spool.puts.push(key), Promise.reject(new Error('full'))) : put(key, kept));
    await store.mirror();
    expect(spool.puts.length).toBe(3);
    expect(spooled(store, 'a1', 'b2', 'c3')).toEqual([false, true, true]);
  });

  test('once the spool takes a picture again, they are offered again', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: record(GREEN) }, spool);
    spool.failing = new Error('full');
    await store.mirror();
    expect(spooled(store, 'a1', 'b2')).toEqual([false, false]);
    spool.failing = null;
    await expect(store.secure('c3', { mimeType: 'image/jpeg', dataURL: BLUE })).resolves.toBe(true);
    // No time has passed: the round was started by the picture that went in.
    await pass(0);
    expect(spooled(store, 'a1', 'b2')).toEqual([true, true]);
    expect(spool.items.has(pic.spoolKey('a1', pic.pictureMark(RED)))).toBe(true);
    // And nothing is left to come.
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a picture secured while nothing was left behind starts no round', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED) }, spool);
    await store.secure('c3', { mimeType: 'image/jpeg', dataURL: BLUE });
    await pass(0);
    expect(spool.puts).toEqual([pic.spoolKey('c3', pic.pictureMark(BLUE))]);
  });

  test('they are tried again by themselves a while later', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: record(GREEN) }, spool);
    spool.failing = new Error('full');
    await store.mirror();
    spool.failing = null;
    await pass(60_000);
    expect(spooled(store, 'a1', 'b2')).toEqual([true, true]);
    expect(spool.puts.length).toBe(4);
    // Once they are in, nothing more is tried.
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a few times and then no more, for as long as the spool refuses them', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: record(GREEN) }, spool);
    spool.failing = new Error('full');
    await store.mirror();
    expect(spool.puts.length).toBe(2);
    await pass(24 * 3600 * 1000);
    // Three more rounds, and no timer left to run.
    expect(spool.puts.length).toBe(8);
    expect(vi.getTimerCount()).toBe(0);
    expect(spooled(store, 'a1', 'b2')).toEqual([false, false]);
    // A round asked for still takes them.
    spool.failing = null;
    await store.mirror();
    expect(spooled(store, 'a1', 'b2')).toEqual([true, true]);
  });

  test('another drawing put on screen drops the round still to come, and has tries of its own', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: record(GREEN) }, spool);
    spool.failing = new Error('full');
    await store.mirror();
    expect(vi.getTimerCount()).toBe(1);
    store.replace(filesOf({ z9: record(GREEN) }), ['z9']);
    expect(vi.getTimerCount()).toBe(0);
    await pass(24 * 3600 * 1000);
    expect(spool.puts.length).toBe(2);
    // The new drawing's round is refused as well: it is tried again as often as the first was.
    await store.mirror();
    await pass(24 * 3600 * 1000);
    expect(spool.puts.length).toBe(2 + 4);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a spool that does not answer', () => {
  useFakeClock();

  test('a put is waited for a few seconds; then the picture is refused, with a reason to say', async () => {
    const spool = sweptSpool();
    const store = new pic.PictureStore();
    store.spool = spool;
    spool.put = (key) => (spool.puts.push(key), never());
    const outcome = outcomeOf(store.secure('a1', { mimeType: 'image/png', dataURL: RED }));
    await pass(1000);
    expect(outcome.now).toBe('waiting');
    await pass(60_000);
    expect(outcome.now).toBe('没有回应');
    // Not asked a second time, and no room made: it has been waited for long enough.
    expect([spool.puts.length, spool.sweeps.length]).toEqual([1, 0]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('nor is a sweep to make room waited for longer', async () => {
    const spool = new pic.MemorySpool();
    const store = new pic.PictureStore();
    store.spool = spool;
    spool.failing = new Error('full');
    spool.sweep = () => never();
    const outcome = outcomeOf(store.secure('a1', { mimeType: 'image/png', dataURL: RED }));
    await pass(60_000);
    expect(outcome.now).toBe('没有回应');
    expect(spool.puts.length).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('in a round, a put that is not answered ends it: the pictures behind it do not each wait as long', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: record(GREEN), c3: record(BLUE, 'image/jpeg') }, spool);
    spool.put = (key) => (spool.puts.push(key), never());
    const outcome = outcomeOf(store.mirror());
    await pass(1000);
    expect(outcome.now).toBe('waiting');
    await pass(24 * 3600 * 1000);
    // Never rejects; one put in the round and one in each it tried again by itself.
    expect(outcome.now).toBeUndefined();
    expect(spool.puts.length).toBe(4);
    expect(store.entry('a1')!.spooled).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a get is waited for as long, and then counts as one that failed: nothing is given up for it', async () => {
    const spool = new pic.MemorySpool();
    spool.get = () => never();
    const store = storeOf({ a1: named(RED), b2: named(GREEN, 'image/x-odd'), c3: record(BLUE, 'image/jpeg') }, spool);
    // The file has one of the two.
    const read = vi.fn(async () => filesOf({ b2: record(GREEN, 'image/x-odd') }));
    const outcome = outcomeOf(store.supply(read));
    await pass(1000);
    expect([outcome.now, read.mock.calls.length]).toEqual(['waiting', 0]);
    await pass(60_000);
    expect(outcome.now).toBe('暂时无法读取本机的临时存储');
    expect([read.mock.calls.length, store.has('b2'), store.lacking(), store.isLacking('a1')]).toEqual([1, true, 1, true]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('one that answers leaves no timer running, whatever it answers', async () => {
    const spool = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED), b2: named(GREEN) }, spool);
    await store.secure('c3', { mimeType: 'image/jpeg', dataURL: BLUE });
    expect(vi.getTimerCount()).toBe(0);
    await store.mirror();
    expect(vi.getTimerCount()).toBe(0);
    await store.supply(async () => null);
    expect(vi.getTimerCount()).toBe(0);
    spool.failing = new Error('full');
    await expect(store.secure('d4', { mimeType: 'image/png', dataURL: GREEN })).rejects.toBe(spool.failing);
    expect(vi.getTimerCount()).toBe(0);
  });
});

// -------------------------------------------------------------- the journal

describe('the files of a journal', () => {
  /** a1 is in the spool, b2 is not, c3 is lacking, d4 is nowhere. */
  function mixed(): PictureStore {
    const store = storeOf({ a1: record(RED), b2: record(GREEN, 'image/x-odd'), c3: named(BLUE, 'image/jpeg') });
    store.entry('a1')!.spooled = true;
    return store;
  }
  const all = () => refs('d4', 'c3', 'b2', 'a1', 'a1');

  test('“unspooled”: the bytes of what the spool is not known to hold, the rest named', () => {
    const made = mixed().journalFiles(all(), 'unspooled');
    expect(made).toEqual({
      files: {
        a1: { mimeType: 'image/png', absent: pic.pictureMark(RED) },
        b2: { mimeType: 'image/x-odd', dataURL: GREEN },
        c3: { mimeType: 'image/jpeg', absent: pic.pictureMark(BLUE) },
      },
      unsafe: 0,
    });
    expect(Object.keys(made!.files!)).toEqual(['a1', 'b2', 'c3']);
  });

  test('“none”: every picture named; those the spool is not known to hold are counted', () => {
    expect(mixed().journalFiles(all(), 'none')).toEqual({
      files: {
        a1: { mimeType: 'image/png', absent: pic.pictureMark(RED) },
        b2: { mimeType: 'image/x-odd', absent: pic.pictureMark(GREEN) },
        c3: { mimeType: 'image/jpeg', absent: pic.pictureMark(BLUE) },
      },
      unsafe: 1,
    });
    const store = storeOf({ a1: record(RED), b2: record(GREEN) });
    expect(store.journalFiles(refs('a1', 'b2'), 'none')!.unsafe).toBe(2);
  });

  test('what a journal names is read back as held and absent, and a drawing loaded from it lacks the named', () => {
    const made = mixed().journalFiles(all(), 'unspooled')!;
    const read = pic.readSceneFiles(JSON.parse(JSON.stringify(made.files)));
    expect([...read.held.keys()]).toEqual(['b2']);
    expect([...read.absent]).toEqual([
      ['a1', { mimeType: 'image/png', mark: pic.pictureMark(RED) }],
      ['c3', { mimeType: 'image/jpeg', mark: pic.pictureMark(BLUE) }],
    ]);
    const resumed = new pic.PictureStore();
    resumed.replace(read, pic.pictureIds(all()));
    expect([resumed.lacking(), resumed.has('b2')]).toEqual([2, true]);
    // Lacking pictures are named again, in either form, as they were.
    expect(resumed.journalFiles(all(), 'unspooled')).toEqual({ files: JSON.parse(JSON.stringify(made.files)), unsafe: 0 });
    expect(resumed.journalFiles(all(), 'none')!.files).toMatchObject({ a1: named(RED), c3: named(BLUE, 'image/jpeg') });
  });

  test('“unspooled” is no form of its own when nothing is lacking and nothing named is in the spool', () => {
    expect(storeOf({ a1: record(RED), b2: record(GREEN) }).journalFiles(refs('a1', 'b2'), 'unspooled')).toBeNull();
    expect(new pic.PictureStore().journalFiles([], 'unspooled')).toBeNull();
    expect(new pic.PictureStore().journalFiles(refs('nowhere'), 'unspooled')).toBeNull();
    // A picture in the spool that the drawing no longer names changes nothing.
    const store = storeOf({ a1: record(RED), b2: record(GREEN) });
    store.entry('b2')!.spooled = true;
    expect(store.journalFiles(refs('a1'), 'unspooled')).toBeNull();
    expect(store.journalFiles(refs('a1', 'b2'), 'unspooled')).not.toBeNull();
  });

  test('“unspooled” is a form whenever a picture is lacking: the whole drawing would not even name it', () => {
    const store = storeOf({ a1: record(RED), c3: named(BLUE) });
    expect(store.journalFiles(refs('a1', 'c3'), 'unspooled')).toEqual({ files: { a1: record(RED), c3: named(BLUE) }, unsafe: 0 });
    // Also while the element that names it is deleted: nothing of it is written, and undo names it again.
    expect(store.journalFiles(refs('a1'), 'unspooled')).toEqual({ files: { a1: record(RED) }, unsafe: 0 });
    expect(store.journalFiles([], 'unspooled')).toEqual({ files: undefined, unsafe: 0 });
  });

  test('“none” is no form of its own when nothing named and at hand is outside the spool', () => {
    const store = mixed();
    store.entry('b2')!.spooled = true;
    expect(store.journalFiles(all(), 'none')).toBeNull();
    expect(store.journalFiles(all(), 'unspooled')!.unsafe).toBe(0);
    expect(new pic.PictureStore().journalFiles([], 'none')).toBeNull();
    expect(storeOf({ c3: named(BLUE) }).journalFiles(refs('c3'), 'none')).toBeNull();
    // An unspooled picture that the drawing no longer names changes nothing.
    const other = mixed();
    expect(other.journalFiles(refs('a1', 'c3'), 'none')).toBeNull();
    expect(other.journalFiles(refs('a1', 'b2'), 'none')).not.toBeNull();
  });

  test('a journal never holds the bytes of a spooled picture, a file never a name', () => {
    const store = mixed();
    const journal = JSON.stringify(store.journalFiles(all(), 'unspooled'));
    expect(journal.includes(RED)).toBe(false);
    expect(journal.includes(GREEN)).toBe(true);
    expect(JSON.stringify(store.journalFiles(all(), 'none')).includes('base64,')).toBe(false);
    expect(JSON.stringify(store.filesFor(all())).includes('absent')).toBe(false);
  });
});

describe('supplying the pictures a resumed drawing lacks', () => {
  /** A drawing resumed from a journal that names RED and GREEN, and holds BLUE. */
  function resumed(spool: PictureSpool | null): PictureStore {
    return storeOf({ a1: named(RED), b2: named(GREEN, 'image/x-odd'), c3: record(BLUE, 'image/jpeg') }, spool);
  }
  /** The file as it was: it holds all three. */
  const theFile = () => filesOf({ a1: record(RED), b2: record(GREEN, 'image/x-odd'), c3: record(BLUE, 'image/jpeg') });
  /** A reader of the file that counts how often it is asked. */
  function reader(files: SceneFiles | null) {
    const read = vi.fn(async () => files);
    return read;
  }
  async function spoolWith(records: Record<string, SceneFileRecord>): Promise<MemorySpool> {
    const spool = new pic.MemorySpool();
    for (const [id, kept] of Object.entries(records)) await spool.put(pic.spoolKey(id, pic.pictureMark(kept.dataURL)), kept);
    spool.puts.length = 0;
    return spool;
  }

  test('the spool is asked first, and the file not at all when the spool has them', async () => {
    const spool = await spoolWith({ a1: record(RED), b2: record(GREEN) });
    const store = resumed(spool);
    const changes = vi.fn();
    store.onChange = changes;
    const read = reader(theFile());
    await expect(store.supply(read)).resolves.toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect([store.lacking(), store.has('a1'), store.has('b2')]).toEqual([0, true, true]);
    // In the spool already, and of the type this board's file had for it.
    expect(store.entry('a1')).toEqual({ mimeType: 'image/png', dataURL: RED, kind: 'image/png', mark: pic.pictureMark(RED), spooled: true });
    expect(store.entry('b2')).toMatchObject({ mimeType: 'image/x-odd', dataURL: GREEN, spooled: true });
    expect(changes).toHaveBeenCalled();
  });

  test('the file is read, once, only for what the spool does not have', async () => {
    const spool = await spoolWith({ a1: record(RED) });
    const store = resumed(spool);
    const read = reader(theFile());
    await expect(store.supply(read)).resolves.toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect([store.lacking(), store.entry('a1')!.spooled, store.entry('b2')!.dataURL]).toEqual([0, true, GREEN]);
    expect(store.entry('b2')!.mimeType).toBe('image/x-odd');
    // What the file gave goes into the spool next, with what was at hand all along.
    await store.mirror();
    expect([store.entry('b2')!.spooled, store.entry('c3')!.spooled]).toEqual([true, true]);
    expect(spool.items.has(pic.spoolKey('b2', pic.pictureMark(GREEN)))).toBe(true);
  });

  test('without a spool everything comes from the file', async () => {
    const store = resumed(null);
    const read = reader(theFile());
    await expect(store.supply(read)).resolves.toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect([store.lacking(), store.has('a1'), store.has('b2'), store.entry('a1')!.spooled]).toEqual([0, true, true, false]);
    expect(store.filesFor(refs('a1', 'b2', 'c3'))).toEqual({ a1: record(RED), b2: record(GREEN, 'image/x-odd'), c3: record(BLUE, 'image/jpeg') });
  });

  test('a picture of another mark is not taken, from the spool or from the file', async () => {
    const spool = new pic.MemorySpool();
    // The right key, the wrong bytes: whatever put them there, they are not the picture that was named.
    await spool.put(pic.spoolKey('a1', pic.pictureMark(RED)), record(GREEN));
    const store = resumed(spool);
    // The file was changed elsewhere: the same ids, other pictures.
    const read = reader(filesOf({ a1: record(GREEN), b2: record(RED) }));
    await expect(store.supply(read)).resolves.toBe(2);
    expect(read).toHaveBeenCalledTimes(1);
    expect([store.has('a1'), store.has('b2'), store.lacking(), store.isLacking('a1'), store.isLacking('b2')]).toEqual([false, false, 0, false, false]);
    // Given up, they are named no more: the elements stay, and show as missing.
    expect(store.filesFor(refs('a1', 'b2', 'c3'))).toEqual({ c3: record(BLUE, 'image/jpeg') });
    await store.mirror();
    expect(store.journalFiles(refs('a1', 'b2', 'c3'), 'unspooled')).toEqual({ files: { c3: named(BLUE, 'image/jpeg') }, unsafe: 0 });
  });

  test('a file that is no more gives nothing: what the spool lacks is given up, and counted', async () => {
    const spool = await spoolWith({ b2: record(GREEN) });
    const store = resumed(spool);
    await expect(store.supply(reader(null))).resolves.toBe(1);
    expect([store.has('a1'), store.has('b2'), store.lacking()]).toEqual([false, true, 0]);
    // A file that holds some of them gives those.
    const other = resumed(null);
    await expect(other.supply(reader(filesOf({ b2: record(GREEN) })))).resolves.toBe(1);
    expect([other.has('a1'), other.has('b2'), other.lacking()]).toEqual([false, true, 0]);
  });

  test('a file that cannot be read: the rejection is passed on, nothing is given up, what the spool gave stays', async () => {
    const spool = await spoolWith({ a1: record(RED) });
    const store = resumed(spool);
    const changes = vi.fn();
    store.onChange = changes;
    const failure = new Error('the folder is gone');
    await expect(store.supply(() => Promise.reject(failure))).rejects.toBe(failure);
    expect([store.has('a1'), store.entry('a1')!.spooled, store.lacking(), store.isLacking('b2')]).toEqual([true, true, 1, true]);
    expect(changes).toHaveBeenCalled();
    // Still named in a journal written meanwhile.
    expect(store.journalFiles(refs('a1', 'b2', 'c3'), 'unspooled')!.files).toMatchObject({ b2: named(GREEN, 'image/x-odd') });
    // Once the file can be read again, the rest arrives: the spool is not needed for what is here.
    const read = reader(theFile());
    await expect(store.supply(read)).resolves.toBe(0);
    expect([read.mock.calls.length, store.lacking(), store.has('b2')]).toEqual([1, 0, true]);
  });

  test('with nothing lacking there is nothing to look for', async () => {
    const store = storeOf({ a1: record(RED) }, new pic.MemorySpool());
    const read = reader(theFile());
    await expect(store.supply(read)).resolves.toBe(0);
    expect(read).not.toHaveBeenCalled();
  });

  test('another drawing put on screen meanwhile is left alone', async () => {
    const store = resumed(null);
    const read = async () => {
      store.replace(filesOf({ a1: named(GREEN) }), ['a1']);
      return theFile();
    };
    await expect(store.supply(read)).resolves.toBe(0);
    // The new drawing's own lacking picture was not filled with the old drawing's, nor given up.
    expect([store.has('a1'), store.lacking(), store.isLacking('a1')]).toEqual([false, 1, true]);
  });

  test('a spool that cannot be read is done without when the file has everything', async () => {
    const spool = new pic.MemorySpool();
    spool.get = () => Promise.reject(new Error('broken'));
    const store = resumed(spool);
    await expect(store.supply(reader(theFile()))).resolves.toBe(0);
    expect([store.lacking(), store.has('a1'), store.has('b2')]).toEqual([0, true, true]);
  });

  test('a spool that could not be read was not asked: what the file does not give either is not given up', async () => {
    const spool = await spoolWith({ a1: record(RED), b2: record(GREEN) });
    const get = spool.get.bind(spool);
    let failures = 1;
    spool.get = (keys) => (failures-- > 0 ? Promise.reject(new Error('aborted')) : get(keys));
    const store = resumed(spool);
    const changes = vi.fn();
    store.onChange = changes;
    // The file has one of the two.
    const read = reader(filesOf({ b2: record(GREEN, 'image/x-odd') }));
    await expect(store.supply(read)).rejects.toThrow('暂时无法读取本机的临时存储');
    // What the file gave is taken; the other is still lacking, and named again in a journal written meanwhile.
    expect([store.has('b2'), store.lacking(), store.isLacking('a1'), store.has('a1')]).toEqual([true, 1, true, false]);
    expect(changes).toHaveBeenCalled();
    expect(store.journalFiles(refs('a1', 'b2', 'c3'), 'unspooled')!.files).toMatchObject({ a1: named(RED) });
    // Asked again, the spool answers.
    await expect(store.supply(read)).resolves.toBe(0);
    expect([store.lacking(), store.entry('a1')!.dataURL, store.entry('a1')!.spooled]).toEqual([0, RED, true]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('a spool that keeps failing is asked three times in a row; then its pictures are given up, so that saving goes on', async () => {
    const spool = new pic.MemorySpool();
    const get = vi.fn(() => Promise.reject(new Error('broken')));
    spool.get = get;
    const store = resumed(spool);
    const read = reader(null);
    for (let i = 0; i < 3; i++) {
      await expect(store.supply(read), String(i)).rejects.toThrow('暂时无法读取本机的临时存储');
      expect(store.lacking(), String(i)).toBe(2);
    }
    await expect(store.supply(read)).resolves.toBe(2);
    expect([store.lacking(), store.has('a1'), store.has('b2')]).toEqual([0, false, false]);
    expect(get).toHaveBeenCalledTimes(4);
  });

  test('those three are of one drawing: the next one has its own', async () => {
    const spool = new pic.MemorySpool();
    spool.get = () => Promise.reject(new Error('broken'));
    const store = resumed(spool);
    const read = reader(null);
    for (let i = 0; i < 3; i++) await expect(store.supply(read)).rejects.toThrow();
    store.replace(filesOf({ a1: named(GREEN) }), ['a1']);
    await expect(store.supply(read)).rejects.toThrow('暂时无法读取本机的临时存储');
    expect(store.isLacking('a1')).toBe(true);
  });
});

describe('a spool that is still being opened', () => {
  useFakeClock();

  /** A drawing resumed, without a spool so far, from a journal that names RED and GREEN, and holds BLUE. */
  const resumed = () => storeOf({ a1: named(RED), b2: named(GREEN, 'image/x-odd'), c3: record(BLUE, 'image/jpeg') });
  /** An opening that is answered when the test says so. */
  function opening() {
    let answer!: (spool: PictureSpool | null) => void;
    const promise = new Promise<PictureSpool | null>((resolve) => (answer = resolve));
    return { promise, answer };
  }
  async function spoolWith(id: string, kept: SceneFileRecord): Promise<MemorySpool> {
    const spool = new pic.MemorySpool();
    await spool.put(pic.spoolKey(id, pic.pictureMark(kept.dataURL)), kept);
    spool.puts.length = 0;
    return spool;
  }

  test('until it has answered, what the file does not give is not given up; once it is there, it is asked', async () => {
    const spool = await spoolWith('a1', record(RED));
    const store = resumed();
    const { promise, answer } = opening();
    const attached = vi.fn();
    store.expectSpool(promise, attached);
    // The file has one of the two.
    const read = vi.fn(async () => filesOf({ b2: record(GREEN, 'image/x-odd') }));
    // As often as it is tried: these are not the failures of a spool that was asked.
    for (let i = 0; i < 6; i++) {
      await expect(store.supply(read), String(i)).rejects.toThrow('暂时无法读取本机的临时存储');
      expect([store.has('b2'), store.lacking(), store.isLacking('a1')], String(i)).toEqual([true, 1, true]);
    }
    expect([store.spool, attached.mock.calls.length]).toEqual([null, 0]);

    answer(spool);
    await pass(0);
    expect(store.spool).toBe(spool);
    expect(attached).toHaveBeenCalledTimes(1);
    // What was at hand meanwhile is put in it.
    expect([store.entry('b2')!.spooled, store.entry('c3')!.spooled]).toEqual([true, true]);
    await expect(store.supply(read)).resolves.toBe(0);
    expect([store.lacking(), store.entry('a1')!.dataURL, store.entry('a1')!.spooled]).toEqual([0, RED, true]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('an opening that ends without a spool: there is none, and what the file does not give is given up as ever', async () => {
    for (const ending of [() => Promise.resolve(null), () => Promise.reject(new Error('no storage here'))]) {
      const store = resumed();
      const attached = vi.fn();
      store.expectSpool(ending(), attached);
      await pass(0);
      await expect(store.supply(async () => null)).resolves.toBe(2);
      expect([store.spool, store.lacking(), attached.mock.calls.length]).toEqual([null, 0, 0]);
    }
  });

  test('one that has not answered in half a minute is waited for no longer; a spool that still comes is attached', async () => {
    const spool = await spoolWith('a1', record(RED));
    const store = resumed();
    const { promise, answer } = opening();
    const attached = vi.fn();
    store.expectSpool(promise, attached);
    await pass(29_000);
    await expect(store.supply(async () => null)).rejects.toThrow('暂时无法读取本机的临时存储');
    expect(store.lacking()).toBe(2);
    await pass(1000);
    await expect(store.supply(async () => null)).resolves.toBe(2);
    expect([store.lacking(), store.has('a1')]).toEqual([0, false]);
    // Waiting for it is nothing that runs on a timer.
    expect(vi.getTimerCount()).toBe(0);

    answer(spool);
    await pass(0);
    expect(store.spool).toBe(spool);
    expect(attached).toHaveBeenCalledTimes(1);
    expect(store.entry('c3')!.spooled).toBe(true);
  });

  test('a spool that is there already is not replaced by one that opens', async () => {
    const mine = new pic.MemorySpool();
    const store = storeOf({ a1: record(RED) }, mine);
    const attached = vi.fn();
    store.expectSpool(Promise.resolve(new pic.MemorySpool()), attached);
    await pass(0);
    expect(store.spool).toBe(mine);
    expect(attached).not.toHaveBeenCalled();
  });
});

// ----------------------------------------------------------------- decoding

describe('decoding with an <img>', () => {
  /** Stands in for the browser's `Image`: it notes what was set when `src` was, and then answers. */
  function stubImage(answer: 'load' | 'error', naturalWidth = 0, naturalHeight = 0) {
    const seen: { src: string; handlers: boolean }[] = [];
    class FakeImg {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = naturalWidth;
      naturalHeight = naturalHeight;
      set src(value: string) {
        seen.push({ src: value, handlers: this.onload !== null && this.onerror !== null });
        // At once, as for a picture the browser already has: handlers set later would never hear of it.
        if (answer === 'load') this.onload?.();
        else this.onerror?.();
      }
    }
    vi.stubGlobal('Image', FakeImg);
    return seen;
  }

  test('the handlers are set before the source, and the picture comes with its natural size', async () => {
    const seen = stubImage('load', 640, 480);
    try {
      const decoded = await pic.decodePicture(PNG_1X1);
      expect([decoded.width, decoded.height]).toEqual([640, 480]);
      expect(decoded.image).toBeInstanceOf(globalThis.Image);
      expect(seen).toEqual([{ src: PNG_1X1, handlers: true }]);
    } finally {
      vi.stubGlobal('Image', undefined);
    }
  });

  test('what loads without a size, or does not load, is no picture', async () => {
    try {
      stubImage('load', 0, 480);
      await expect(pic.decodePicture(PNG_1X1)).rejects.toBeInstanceOf(Error);
      stubImage('load', 640, 0);
      await expect(pic.decodePicture(PNG_1X1)).rejects.toBeInstanceOf(Error);
      stubImage('error', 640, 480);
      await expect(pic.decodePicture(PNG_1X1)).rejects.toBeInstanceOf(Error);
    } finally {
      vi.stubGlobal('Image', undefined);
    }
  });

  test('where there is no <img> at all it rejects rather than throws', async () => {
    let result: Promise<unknown> | undefined;
    expect(() => (result = pic.decodePicture(PNG_1X1))).not.toThrow();
    await expect(result).rejects.toBeDefined();
  });
});

// ------------------------------------------------------------------- layout

describe('laying out pictures put on the drawing together', () => {
  const round = (boxes: { x: number; y: number; width: number; height: number }[]) =>
    boxes.map((box) => [box.x, box.y, box.width, box.height].map((value) => Math.round(value * 1000) / 1000));

  test('no pictures, no boxes', () => {
    expect(pic.layoutPictures([], 1000, 800)).toEqual([]);
  });

  test('one picture that fits is shown at its natural size, centred on the point', () => {
    expect(pic.layoutPictures([{ width: 400, height: 300 }], 1000, 800)).toEqual([{ x: -200, y: -150, width: 400, height: 300 }]);
    // Never enlarged, however large the view.
    expect(pic.layoutPictures([{ width: 20, height: 10 }], 5000, 4000)).toEqual([{ x: -10, y: -5, width: 20, height: 10 }]);
  });

  test('one picture too large for it is scaled down to fit 60 % of the view, keeping its shape', () => {
    expect(round(pic.layoutPictures([{ width: 2000, height: 1000 }], 1000, 800))).toEqual([[-300, -150, 600, 300]]);
    expect(round(pic.layoutPictures([{ width: 1000, height: 4800 }], 1000, 800))).toEqual([[-50, -240, 100, 480]]);
    // The view is given in scene pixels: zoomed in, there is less of it.
    expect(round(pic.layoutPictures([{ width: 400, height: 300 }], 500, 400))).toEqual([[-150, -112.5, 300, 225]]);
  });

  test('no side comes out under the smallest a picture may have', () => {
    expect(pic.layoutPictures([{ width: 2, height: 4 }], 1000, 800)).toEqual([{ x: -4, y: -8, width: 8, height: 16 }]);
    expect(pic.layoutPictures([{ width: 1, height: 1 }], 0, 0)).toEqual([{ x: -4, y: -4, width: 8, height: 8 }]);
    // A sliver fitted to the view would be thinner still: it keeps its shape at the smallest height.
    expect(round(pic.layoutPictures([{ width: 4000, height: 10 }], 1000, 800))).toEqual([[-1600, -4, 3200, 8]]);
    for (const box of pic.layoutPictures([{ width: 3, height: 900 }, { width: 5000, height: 2 }, { width: 1, height: 1 }], 300, 200)) {
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(8);
    }
  });

  test('a view without a size fits nothing: natural sizes', () => {
    expect(pic.layoutPictures([{ width: 5000, height: 4000 }], 0, 0)).toEqual([{ x: -2500, y: -2000, width: 5000, height: 4000 }]);
    expect(pic.layoutPictures([{ width: 5000, height: 4000 }], 1000, 0)).toEqual([{ x: -2500, y: -2000, width: 5000, height: 4000 }]);
    expect(pic.layoutPictures([{ width: 5000, height: 4000 }], -5, 800)).toEqual([{ x: -2500, y: -2000, width: 5000, height: 4000 }]);
  });

  test('several are set in a grid in the order given, 24 apart, centred on the point', () => {
    const square = { width: 100, height: 100 };
    // Three: two columns, two rows, the last cell empty.
    expect(pic.layoutPictures([square, square, square], 1000, 800)).toEqual([
      { x: -112, y: -112, width: 100, height: 100 },
      { x: 12, y: -112, width: 100, height: 100 },
      { x: -112, y: 12, width: 100, height: 100 },
    ]);
    // Two: side by side. Five: three columns.
    expect(pic.layoutPictures([square, square], 1000, 800).map((box) => [box.x, box.y])).toEqual([
      [-112, -50],
      [12, -50],
    ]);
    expect(pic.layoutPictures(Array(5).fill(square), 1000, 800).map((box) => [box.x, box.y])).toEqual([
      [-174, -112],
      [-50, -112],
      [74, -112],
      [-174, 12],
      [-50, 12],
    ]);
  });

  test('each is fitted to its cell, never enlarged, and centred in it; the grid fits 80 % of the view', () => {
    const boxes = pic.layoutPictures(
      [
        { width: 1000, height: 1000 },
        { width: 2000, height: 500 },
        { width: 50, height: 50 },
        { width: 300, height: 3000 },
      ],
      1000,
      800,
    );
    // Cells of at most (800 - 24) / 2 by (640 - 24) / 2.
    expect(round(boxes).map(([, , width, height]) => [width, height])).toEqual([
      [308, 308],
      [388, 97],
      [50, 50],
      [30.8, 308],
    ]);
    const left = Math.min(...boxes.map((box) => box.x));
    const right = Math.max(...boxes.map((box) => box.x + box.width));
    const top = Math.min(...boxes.map((box) => box.y));
    const bottom = Math.max(...boxes.map((box) => box.y + box.height));
    expect(right - left).toBeLessThanOrEqual(800 + 1e-9);
    expect(bottom - top).toBeLessThanOrEqual(640 + 1e-9);
    // Cells are as large as their largest picture, and each picture is in the middle of its own.
    const centre = (box: { x: number; y: number; width: number; height: number }) => [box.x + box.width / 2, box.y + box.height / 2].map((value) => Math.round(value * 1000) / 1000);
    expect(boxes.map(centre)).toEqual([
      [-206, -166],
      [206, -166],
      [-206, 166],
      [206, 166],
    ]);
  });

  test('a grid without a view is of natural sizes', () => {
    expect(pic.layoutPictures([{ width: 3000, height: 2000 }, { width: 1000, height: 2000 }], 0, 0)).toEqual([
      { x: -3012, y: -1000, width: 3000, height: 2000 },
      { x: 1012, y: -1000, width: 1000, height: 2000 },
    ]);
  });
});

// -------------------------------------------------------- the image element

describe('the image element', () => {
  test('a new one is opaque and without a stroke, whatever the current style', () => {
    const el = els.newImage('a1', 10, 20, 300, 200);
    expect(el).toEqual({
      id: el.id,
      type: 'image',
      fileId: 'a1',
      x: 10,
      y: 20,
      width: 300,
      height: 200,
      angle: 0,
      strokeColor: 'transparent',
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth: 1,
      strokeStyle: 'solid',
      roughness: 0,
      opacity: 100,
      roundness: 'sharp',
      seed: el.seed,
      groupIds: [],
    });
    expect(el.id).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(els.newImage('a1', 0, 0, 1, 1).id).not.toBe(el.id);
  });

  test('a box that is fine is left as it is: the very same element', () => {
    for (const box of [{ width: 100, height: 80 }, { width: 8, height: 8 }, { width: 8, height: 1e9 }, { width: 1e9, height: 1e9, angle: 1 }]) {
      const el = imageEl('a1', box);
      expect(els.settlePictureBox(el)).toBe(el);
    }
  });

  test('a side under the smallest is raised: both sides by one factor, about the centre', () => {
    const settled = els.settlePictureBox(imageEl('a1', { x: 100, y: 200, width: 2, height: 6 }));
    expect(settled).toMatchObject({ x: 97, y: 191, width: 8, height: 24, fileId: 'a1' });
    expect([settled.x + settled.width / 2, settled.y + settled.height / 2]).toEqual([101, 203]);
    expect(els.settlePictureBox(imageEl('a1', { x: 0, y: 0, width: 400, height: 4 }))).toMatchObject({ x: -200, y: -2, width: 800, height: 8 });
    expect(els.settlePictureBox(imageEl('a1', { x: 0, y: 0, width: 3, height: 3 }))).toMatchObject({ x: -2.5, y: -2.5, width: 8, height: 8 });
    // Turned, it turns about its centre: that is what stays.
    const turned = els.settlePictureBox(imageEl('a1', { x: 10, y: 10, width: 4, height: 2, angle: 1 }));
    expect(turned).toMatchObject({ x: 4, y: 7, width: 16, height: 8, angle: 1 });
  });

  test('a side of nothing becomes the smallest there is', () => {
    expect(els.settlePictureBox(imageEl('a1', { x: 50, y: 50, width: 0, height: 0 }))).toMatchObject({ x: 46, y: 46, width: 8, height: 8 });
    expect(els.settlePictureBox(imageEl('a1', { x: 0, y: 0, width: 0, height: 100 }))).toMatchObject({ x: -4, y: 0, width: 8, height: 100 });
    expect(els.settlePictureBox(imageEl('a1', { x: 0, y: 0, width: 0, height: 2 }))).toMatchObject({ x: -4, y: -3, width: 8, height: 8 });
    expect(els.settlePictureBox(imageEl('a1', { x: 0, y: 0, width: NaN, height: 20 }))).toMatchObject({ x: -4, y: 0, width: 8, height: 20 });
  });

  test('no side over a thousand million', () => {
    expect(els.settlePictureBox(imageEl('a1', { x: 0, y: 0, width: 4e9, height: 100 }))).toMatchObject({ x: 1.5e9, width: 1e9, height: 100 });
    // Grown for its small side, its long one stops where a length stops.
    expect(els.settlePictureBox(imageEl('a1', { x: 0, y: 0, width: 1, height: 1e9 }))).toMatchObject({ width: 8, height: 1e9 });
  });

  test('settled once, it is settled: a fixed point', () => {
    const boxes = [
      { width: 3, height: 7 },
      { width: 0.1, height: 0.3 },
      { width: 7.4, height: 2.2 },
      { width: 1 / 3, height: 5e8 },
      { width: 0, height: 0 },
      { width: 0, height: 3 },
      { width: 1e-7, height: 1e-7 },
      { width: 2.9999999, height: 3 },
    ];
    for (const box of boxes) {
      const once = els.settlePictureBox(imageEl('a1', { x: 0.1 + 0.2, y: -77.7, ...box }));
      expect(Math.min(once.width, once.height), JSON.stringify(box)).toBeGreaterThanOrEqual(8);
      expect(Math.max(once.width, once.height), JSON.stringify(box)).toBeLessThanOrEqual(1e9);
      expect(els.settlePictureBox(once), JSON.stringify(box)).toBe(once);
    }
  });

  test('a drawing with a picture needs format 4, whatever else it holds', () => {
    const base = imageEl('zz');
    const formula = { ...base, type: 'formula', latex: 'x', fontSize: 20 } as unknown as SceneElement;
    const note = { ...base, type: 'markdown', source: '# a', fontSize: 20 } as unknown as SceneElement;
    expect(els.sceneVersionOf([imageEl('a1')])).toBe(4);
    expect(els.sceneVersionOf([formula, note, imageEl('a1')])).toBe(4);
    expect(els.sceneVersionOf([formula, note])).toBe(3);
    expect(els.sceneVersionOf([formula])).toBe(2);
    expect(els.sceneVersionOf([])).toBe(1);
    expect(SCENE_VERSION).toBe(4);
  });

  test('it is hit anywhere in its box, see-through parts included', () => {
    const el = imageEl('a1', { x: 100, y: 100, width: 200, height: 100 });
    expect(els.hitTest(el, 200, 150, 0)).toBe(true);
    expect(els.hitTest(el, 100, 100, 0)).toBe(true);
    expect(els.hitTest(el, 300, 200, 0)).toBe(true);
    expect(els.hitTest(el, 305, 150, 8)).toBe(true);
    expect(els.hitTest(el, 310, 150, 8)).toBe(false);
    expect(els.hitTest(el, 95, 150, 0)).toBe(false);
    expect(els.hitTest(el, 200, 215, 8)).toBe(false);
    // Turned a quarter, it is hit where it now lies.
    const turned = { ...el, angle: Math.PI / 2 };
    expect(els.hitTest(turned, 200, 60, 0)).toBe(true);
    expect(els.hitTest(turned, 110, 150, 0)).toBe(false);
  });

  test('an arrow can attach to it, and nothing in it is typed', () => {
    const el: SceneElement = imageEl('a1');
    expect(els.isBindable(el)).toBe(true);
    expect(els.isTyped(el)).toBe(false);
    expect(els.hasFontSize(el)).toBe(false);
    expect(els.isAutoSized(el)).toBe(false);
    expect(els.isShape(el)).toBe(false);
    const rectangle = { ...el, type: 'rectangle', text: '', fontSize: 20, fontFamily: 'hand', textAlign: 'center' } as unknown as SceneElement;
    expect([els.isBindable(rectangle), els.isTyped(rectangle)]).toEqual([true, true]);
    const line = { ...el, type: 'line', points: [[0, 0], [1, 1]], startArrowhead: 'none', endArrowhead: 'none', startBinding: null, endBinding: null } as unknown as SceneElement;
    expect([els.isBindable(line), els.isTyped(line)]).toEqual([false, false]);
    // Its outline is its box.
    expect(els.isInsideShape(imageEl('a1', { x: 0, y: 0, width: 100, height: 80 }), 99, 79)).toBe(true);
    expect(els.isInsideShape(imageEl('a1', { x: 0, y: 0, width: 100, height: 80 }), 101, 40)).toBe(false);
  });
});

describe('an image element read from a file, a journal or the clipboard', () => {
  const raw = (extra: Record<string, unknown> = {}) => ({ ...imageEl('a1', { id: 'p1', x: 10, y: 20, width: 300, height: 200 }), ...extra });
  const image = (elements: SceneElement[]) => elements[0] as ImageElement;

  test('it comes back as it was written', () => {
    const el = imageEl('3f2a-B_9', { id: 'p1', x: 10.5, y: -20.25, width: 300, height: 200, angle: 0.5, opacity: 40, groupIds: ['g1'] });
    expect(interop.restoreElements(JSON.parse(JSON.stringify([el])))).toEqual([el]);
  });

  test('one without a usable id for its bytes is dropped: it could never show anything', () => {
    for (const fileId of [undefined, null, '', 5, 'a/b', '__proto__', 'x'.repeat(65), { id: 'a1' }]) {
      expect(interop.restoreElements([raw({ fileId })]), String(fileId)).toEqual([]);
    }
    expect(interop.restoreElements([raw({ fileId: 'x'.repeat(64) })]).length).toBe(1);
  });

  test('only what an image element is made of is kept', () => {
    const [el] = interop.restoreElements([raw({ dataURL: RED, crop: { x: 1 }, scale: [-1, 1], status: 'saved', text: 'no', points: [[0, 0]] })]);
    expect(Object.keys(el).sort()).toEqual(Object.keys(imageEl('a1')).sort());
  });

  test('a box too small is raised to the smallest, about its centre', () => {
    expect(image(interop.restoreElements([raw({ x: 100, y: 100, width: 2, height: 4 })]))).toMatchObject({ x: 97, y: 94, width: 8, height: 16 });
    expect(image(interop.restoreElements([raw({ x: 100, y: 100, width: 0, height: 0 })]))).toMatchObject({ x: 96, y: 96, width: 8, height: 8 });
    expect(image(interop.restoreElements([raw({ x: 100, y: 100, width: 'wide', height: null })]))).toMatchObject({ x: 96, y: 96, width: 8, height: 8 });
    // A negative size is the same box drawn from the other corner.
    expect(image(interop.restoreElements([raw({ x: 100, y: 100, width: -40, height: -20 })]))).toMatchObject({ x: 60, y: 80, width: 40, height: 20 });
  });

  test('restore, serialise, restore: nothing changes the second time', () => {
    const odd: Record<string, unknown>[] = [
      {},
      { width: 2, height: 4 },
      { width: 0, height: 0 },
      { width: 0, height: 37 },
      { width: -3, height: 5, x: 1e9, y: -1e9 },
      { width: 4e9, height: 1e-12, x: 5, y: 5 },
      // A corner that lands within a hair of nothing once the box is grown about its centre.
      { x: 0.1 + 0.2, y: 0.1 + 0.2, width: 7.4, height: 7.4 },
      { x: 1e9, y: 1e9, width: 1, height: 1 },
      { x: -1e9, y: -1e9, width: 0, height: 0, angle: 2 },
      { x: 1e-10, y: -1e-10, width: 5, height: 9 },
      { width: 1 / 3, height: 2 / 3, x: 1 / 7, y: 1 / 9, angle: 0.3 },
    ];
    for (const extra of odd) {
      const first = interop.restoreElements([raw(extra)]);
      expect(first.length, JSON.stringify(extra)).toBe(1);
      const written = JSON.stringify(first);
      const second = interop.restoreElements(JSON.parse(written));
      expect(JSON.stringify(second), JSON.stringify(extra)).toBe(written);
      expect(second, JSON.stringify(extra)).toEqual(first);
      const el = image(second);
      expect(Math.min(el.width, el.height), JSON.stringify(extra)).toBeGreaterThanOrEqual(8);
      expect(Math.max(Math.abs(el.x), Math.abs(el.y)), JSON.stringify(extra)).toBeLessThanOrEqual(1e9);
    }
  });

  test('copied and pasted here, a picture is the same picture: its element names the same bytes', () => {
    const el = imageEl('a1', { id: 'p1' });
    const parsed = interop.parseClipboard(interop.serializeClipboard([el]));
    expect(parsed).toEqual({ elements: [el], skipped: 0, files: new Map(), unmade: [], dropped: 0 });
  });

  test('every import result says which pictures came along: none, until they are read', () => {
    expect(interop.fromExcalidraw([])).toEqual({ elements: [], skipped: 0, files: new Map(), unmade: [], dropped: 0 });
    const withArrow = interop.fromExcalidraw([
      { id: 'box', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 },
      { id: 'arrow', type: 'arrow', x: 200, y: 50, width: 96, height: 0, points: [[0, 0], [-96, 0]], endBinding: { elementId: 'box', focus: 0, gap: 4 } },
    ]);
    expect(withArrow).toMatchObject({ skipped: 0, dropped: 0, unmade: [] });
    expect(withArrow.files).toEqual(new Map());
    expect(interop.parseClipboard(JSON.stringify({ type: 'inkboard', elements: [imageEl('a1')] }))).toMatchObject({ skipped: 0, dropped: 0, unmade: [] });
  });

  test('sent to Excalidraw without its bytes, it goes as an image that says so', () => {
    const el = imageEl('a1', { id: 'p1', x: 5, y: 6, width: 70, height: 80, opacity: 50 });
    const { elements, files } = interop.toExcalidraw([el]);
    expect(elements).toEqual([
      expect.objectContaining({
        id: 'p1',
        type: 'image',
        x: 5,
        y: 6,
        width: 70,
        height: 80,
        opacity: 50,
        strokeColor: 'transparent',
        backgroundColor: 'transparent',
        roundness: null,
        fileId: 'a1',
        status: 'error',
        scale: [1, 1],
        crop: null,
      }),
    ]);
    expect(files).toEqual({});
  });
});

// ---------------------------------------------------------------- the editor

describe('the history lists every drawing it can bring back', () => {
  test('those to undo to, then those to redo to', () => {
    const store = new Store();
    const history = new History(store);
    const [one, two, three] = [[imageEl('a1')], [imageEl('a1'), imageEl('b2')], [imageEl('c3')]];
    expect(history.snapshots()).toEqual([[]]);
    for (const drawing of [one, two, three]) {
      store.setElements(drawing);
      history.record();
    }
    expect(history.snapshots()).toEqual([[], one, two, three]);
    history.undo();
    history.undo();
    // The current drawing last of those undone to, then what redo would bring back, nearest last.
    expect(history.snapshots()).toEqual([[], one, three, two]);
    expect(history.snapshots()[1]).toBe(one);
    // What is listed is a list of its own: the history is not reached through it.
    (history.snapshots() as unknown[]).length = 0;
    expect(history.snapshots().length).toBe(4);
    expect([...new Set(history.snapshots().flatMap((drawing) => pic.pictureIds(drawing)))].sort()).toEqual(['a1', 'b2', 'c3']);
  });
});

describe('a board with pictures through the scene host', () => {
  /** The parts of `Editor` the scene host uses, over the real store and the real table of pictures. */
  function editorStub() {
    const store = new Store();
    const pictures = new pic.PictureStore();
    const stub = {
      store,
      pictures,
      finishEditing: () => {},
      prepareToSave: () => {},
      sceneFile(): SceneFile {
        const files = pictures.filesFor(store.elements);
        return {
          type: 'inkboard',
          version: els.sceneVersionOf(store.elements),
          elements: [...store.elements],
          appState: { viewBackgroundColor: store.app.viewBackgroundColor, gridEnabled: store.app.gridEnabled },
          ...(files ? { files } : {}),
        };
      },
      loadScene(elements: readonly SceneElement[], options: { fileName?: string | null; background?: string; grid?: boolean; files?: SceneFiles } = {}): void {
        pictures.replace(options.files ?? pic.NO_FILES, pic.pictureIds(elements));
        store.setElements(elements);
        store.setApp({
          fileName: options.fileName ?? null,
          viewBackgroundColor: options.background ?? store.app.viewBackgroundColor,
          gridEnabled: options.grid ?? store.app.gridEnabled,
        });
      },
    };
    return { store, pictures, host: sceneHost(stub as unknown as Editor) };
  }

  const svg = urlOf(svgText(10, 10), 'image/svg+xml');
  /** A board in format 4 as it is on disk: two pictures, one of a kind this build cannot show. */
  function boardText(files: Record<string, unknown> = { a1: record(RED), b2: record(svg, 'image/svg+xml') }): string {
    const scene = {
      type: 'inkboard',
      version: 4,
      elements: [imageEl('b2', { id: 'p2', x: 300 }), imageEl('a1', { id: 'p1' }), imageEl('a1', { id: 'p3', x: 600 })],
      appState: { viewBackgroundColor: '#fffce8', gridEnabled: true },
      files,
    };
    return JSON.stringify(scene, null, 2);
  }

  test('it opens with its pictures in the table, and is written back as it was read', () => {
    const { store, pictures, host } = editorStub();
    const text = boardText();
    host.load(text, 'photos.inkboard');
    expect(store.elements.map((el) => [el.id, el.type, (el as ImageElement).fileId])).toEqual([
      ['p2', 'image', 'b2'],
      ['p1', 'image', 'a1'],
      ['p3', 'image', 'a1'],
    ]);
    expect([pictures.has('a1'), pictures.has('b2'), pictures.record('a1')?.dataURL, pictures.record('b2')]).toEqual([true, true, RED, undefined]);
    expect(host.serialize()).toBe(text);
    // `files` is the last thing in the file.
    expect(Object.keys(JSON.parse(host.serialize()))).toEqual(['type', 'version', 'elements', 'appState', 'files']);
  });

  test('a picture no element names is not kept; one that is named and not there is left out', () => {
    const { pictures, host } = editorStub();
    host.load(boardText({ zz: record(GREEN), a1: record(RED) }), 'photos.inkboard');
    expect([pictures.has('zz'), pictures.has('a1'), pictures.has('b2')]).toEqual([false, true, false]);
    const written = JSON.parse(host.serialize());
    expect(written.files).toEqual({ a1: record(RED) });
    expect(written.elements.length).toBe(3);
    expect(written.version).toBe(4);
  });

  test('a board whose pictures are gone keeps its elements, and has no files to write', () => {
    const { store, host } = editorStub();
    host.load(boardText({}), 'photos.inkboard');
    expect(store.elements.length).toBe(3);
    expect('files' in JSON.parse(host.serialize())).toBe(false);
    // `files` that is no table at all is read as none.
    for (const files of [null, 5, 'x', [record(RED)]]) expect(() => host.load(boardText(files as never), 'odd.inkboard')).not.toThrow();
  });

  test('a record that only names a picture makes it lacking, and is never written into a file', () => {
    const { pictures, host } = editorStub();
    host.load(boardText({ a1: named(RED), b2: record(svg, 'image/svg+xml') }), 'journal');
    expect([pictures.lacking(), pictures.isLacking('a1'), pictures.has('b2')]).toEqual([1, true, true]);
    expect(JSON.parse(host.serialize()).files).toEqual({ b2: record(svg, 'image/svg+xml') });
  });

  test('a board without pictures is written as it always was: no files, the format its elements need', () => {
    const { store, pictures, host } = editorStub();
    host.load(boardText(), 'photos.inkboard');
    host.load(JSON.stringify({ type: 'inkboard', version: 1, elements: [], appState: { viewBackgroundColor: '#ffffff', gridEnabled: false } }), 'plain.inkboard');
    expect([store.elements.length, pictures.totalChars()]).toEqual([0, 0]);
    expect(JSON.parse(host.serialize())).toEqual({ type: 'inkboard', version: 1, elements: [], appState: { viewBackgroundColor: '#ffffff', gridEnabled: false } });
    // An empty file is an empty board: the pictures of the one before are not left behind.
    host.load(boardText(), 'photos.inkboard');
    host.load('', 'blank.inkboard');
    expect([store.elements.length, pictures.totalChars(), pictures.lacking()]).toEqual([0, 0, 0]);
  });

  test('an empty board made beside one with pictures carries none of them', () => {
    const { host } = editorStub();
    host.load(boardText(), 'photos.inkboard');
    expect(JSON.parse(host.emptyContents())).toEqual({ type: 'inkboard', version: 1, elements: [], appState: { viewBackgroundColor: '#fffce8', gridEnabled: true } });
    expect(host.emptyContents()).toBe(JSON.stringify({ type: 'inkboard', version: 1, elements: [], appState: { viewBackgroundColor: '#fffce8', gridEnabled: true } }, null, 2));
  });

  test('format 4 is read; a newer one is refused and leaves the open board as it is', () => {
    const { store, pictures, host } = editorStub();
    host.load(boardText(), 'photos.inkboard');
    const { elements } = store;
    const newer = boardText().replace('"version": 4', `"version": ${SCENE_VERSION + 1}`);
    expect(() => host.load(newer, 'future.inkboard')).toThrow(/更新版本/);
    expect(store.elements).toBe(elements);
    expect(pictures.has('a1')).toBe(true);
  });
});

// -------------------------------------------------------------- the helpers

describe('the pictures other tests are made of', () => {
  test('bytes begin as files of their kind do and say their size', () => {
    expect(pngBytes(640, 480).length).toBe(PNG_HEAD_BYTES);
    expect(pngBytes(640, 480, 100).length).toBe(PNG_HEAD_BYTES + 100);
    expect(jpegBytes(0).length).toBe(JPEG_HEAD_BYTES);
    expect(sizeOf(png(640, 480, 50))).toEqual({ width: 640, height: 480 });
    expect(sizeOf(urlOf(pngBytes(70_000, 3), 'image/png'))).toEqual({ width: 70_000, height: 3 });
    expect(sizeOf(jpeg(10))).toEqual({ width: 64, height: 48 });
    expect(sizeOf(urlOf(jpegBytes(10, 1200, 900), 'image/jpeg'))).toEqual({ width: 1200, height: 900 });
    expect(sizeOf(urlOf(gifBytes(300, 200, 5), 'image/gif'))).toEqual({ width: 300, height: 200 });
    expect(sizeOf(urlOf(webpBytes(300, 200, 5), 'image/webp'))).toEqual({ width: 300, height: 200 });
    expect(sizeOf(urlOf(svgText(120, 90), 'image/svg+xml'))).toEqual({ width: 120, height: 90 });
    // A kind a browser shows and no board stores.
    expect(sizeOf(urlOf(bmpBytes(70_000, 900, 5), 'image/bmp'))).toEqual({ width: 70_000, height: 900 });
    expect(pic.sniffKind(bmpBytes(3, 4))).toBeNull();
    expect(pic.usableKind(urlOf(bmpBytes(3, 4), 'image/png'))).toBeNull();
    expect(sizeOf(PNG_1X1)).toEqual({ width: 1, height: 1 });
    expect(sizeOf(urlOf(brokenBytes(40), 'image/png'))).toBeNull();
    expect(sizeOf('nothing')).toBeNull();
    expect(pic.usableKind(urlOf(brokenBytes(40), 'image/png'))).toBe('image/png');
  });

  test('the same arguments give the same bytes, other sizes other bytes', () => {
    expect(pngBytes(4, 5, 60)).toEqual(pngBytes(4, 5, 60));
    expect(pngBytes(4, 5, 60).subarray(PNG_HEAD_BYTES)).not.toEqual(pngBytes(5, 4, 60).subarray(PNG_HEAD_BYTES));
    expect(bytesOf(urlOf(pngBytes(4, 5, 60), 'image/png'))).toEqual(pngBytes(4, 5, 60));
  });

  test('the fake decoder reads the size, refuses what says none, and can be held open', async () => {
    const decode = fakeDecoder();
    const decoded = await decode(png(640, 480));
    expect([decoded.width, decoded.height]).toEqual([640, 480]);
    expect(fakeImageOf(decoded)).toEqual({ fake: 'picture', dataURL: png(640, 480), width: 640, height: 480 });
    expect((await decode(png(0, 0))).width).toBe(0);
    await expect(decode(urlOf(brokenBytes(), 'image/png'))).rejects.toBeInstanceOf(Error);
    await expect(decode('data:text/plain;base64,aGVsbG8=')).rejects.toBeInstanceOf(Error);
    expect(decode.calls.length).toBe(4);

    decode.hold();
    let done = false;
    const waiting = decode(png(2, 2)).then(() => (done = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toBe(false);
    decode.release();
    await waiting;
    expect(done).toBe(true);
    // Released, it answers at once again.
    await expect(decode(png(3, 3))).resolves.toMatchObject({ width: 3 });
  });

  test('the fake codec notes what is asked and gives blobs of the scripted sizes that pass for pictures', async () => {
    const codec = fakeCodec({ sizes: [5000, null, 0, 700] });
    const source = await codec.decode(png(800, 600));
    expect(codec.decoder.calls).toEqual([png(800, 600)]);
    const raster = codec.raster(source, 400.4, 300, { x: 1, y: 2, width: 3, height: 4 }, [true, false])!;
    expect(raster.opaque).toBe(true);
    expect(codec.rasters).toEqual([{ source, width: 400.4, height: 300, from: { x: 1, y: 2, width: 3, height: 4 }, flip: [true, false] }]);

    const first = (await raster.encode('image/png'))!;
    expect([first.size, first.type]).toEqual([5000, 'image/png']);
    const url = urlOf(new Uint8Array(await first.arrayBuffer()), 'image/png');
    expect(pic.usableKind(url)).toBe('image/png');
    expect(sizeOf(url)).toEqual({ width: 400, height: 300 });
    expect(await raster.encode('image/jpeg', 0.9)).toBeNull();
    expect((await raster.encode('image/png'))!.size).toBe(0);
    const jpg = (await raster.encode('image/jpeg', 0.9))!;
    expect(pic.usableKind(urlOf(new Uint8Array(await jpg.arrayBuffer()), 'image/jpeg'))).toBe('image/jpeg');
    // The last size goes on.
    expect((await raster.encode('image/png'))!.size).toBe(700);
    expect(codec.encodes.map((call) => [call.type, call.quality, call.size])).toEqual([
      ['image/png', undefined, 5000],
      ['image/jpeg', 0.9, null],
      ['image/png', undefined, 0],
      ['image/jpeg', 0.9, 700],
      ['image/png', undefined, 700],
    ]);

    // Another source, or another part of this one, is another picture.
    const other = codec.raster(await codec.decode(png(801, 600)), 400, 300)!;
    const part = codec.raster(source, 400, 300, { x: 0, y: 0, width: 3, height: 4 })!;
    const bytes = async (made: Promise<Blob | null>) => [...new Uint8Array(await (await made)!.arrayBuffer())].join();
    const made = [await bytes(raster.encode('image/png')), await bytes(other.encode('image/png')), await bytes(part.encode('image/png'))];
    expect(new Set(made).size).toBe(3);

    codec.opaque = false;
    expect(codec.raster(source, 10, 10)!.opaque).toBe(false);
    codec.rasterable = false;
    expect(codec.raster(source, 10, 10)).toBeNull();
    expect(fakeCodec().raster(source, 10, 10)!.opaque).toBe(true);
    expect((await fakeCodec().raster(source, 10, 10)!.encode('image/png'))!.size).toBe(1000);
  });

  test('image elements made for tests are whole elements with ids of their own', () => {
    const [one, two] = [imageEl('a1'), imageEl('a1', { x: 5, id: 'mine' })];
    expect(one.id).not.toBe(imageEl('a1').id);
    expect(two).toMatchObject({ id: 'mine', x: 5, fileId: 'a1', type: 'image' });
    expect(interop.restoreElements([one])).toEqual([one]);
  });
});
