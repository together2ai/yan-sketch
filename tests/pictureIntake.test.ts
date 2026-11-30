// @vitest-environment happy-dom
/**
 * Pictures on their way onto a board: what is made of a file before a
 * board stores it, how files chosen, pasted or dropped become elements,
 * what a paste is taken for, and how the pictures of a drawing from
 * elsewhere are settled.
 *
 * Nothing here decodes or encodes a picture: the bytes only begin as
 * files of their kind do, and a fake codec stands in for the canvas
 * (picture.helpers.ts).
 */

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ImportResult } from '../src/interop';
import {
  DESKTOP_LIMITS,
  MAX_SOURCE_PIXELS,
  MemorySpool,
  SMALL_LIMITS,
  budgetText,
  pictureMark,
  spoolKey,
  usableKind,
  type PictureCrop,
  type PictureLimits,
  type PictureRecord,
  type UnmadePicture,
} from '../src/pictures';
import { sha1Hex } from '../src/sha1';
import type { ImageElement, SceneElement } from '../src/types';
import {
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
  svgText,
  urlOf,
  webpBytes,
  type FakeCodec,
} from './picture.helpers';

type Intake = typeof import('../src/pictureIntake');
type Interop = typeof import('../src/interop');
type Elements = typeof import('../src/elements');
type EditorModule = typeof import('../src/editor');
type Editor = InstanceType<EditorModule['Editor']>;
type SettledImport = import('../src/pictureIntake').SettledImport;
type SettleOptions = import('../src/pictureIntake').SettleOptions;

let intake: Intake;
let interop: Interop;
let elements: Elements;
let EditorClass: EditorModule['Editor'];

let editor: Editor;
let codec: FakeCodec;
/** What the editor has said since the test started. */
let said: { message: string; remark: boolean }[] = [];

/** Limits small enough that a test need not make megabytes to go over them. */
const LIMITS: PictureLimits = { fileBytes: 200_000, storedBytes: 10_000, storedSide: 1600, boardChars: 1_000_000 };
/** An encoded picture one byte heavier than `LIMITS` stores. */
const TOO_HEAVY = LIMITS.storedBytes + 1;

/** Canvas stand-in: draws nothing, and measures every character as half the font size. */
function fakeContext(): object {
  const state: Record<string | symbol, unknown> = {
    font: '10px sans-serif',
    measureText: (line: string) => {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10);
      return { width: line.length * size * 0.5 };
    },
  };
  return new Proxy(state, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
    set: (target, key, value) => {
      target[key] = value;
      return true;
    },
  });
}

beforeAll(async () => {
  HTMLCanvasElement.prototype.getContext = fakeContext as never;
  (globalThis as { Path2D?: unknown }).Path2D ??= class {};
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  elements = await import('../src/elements');
  intake = await import('../src/pictureIntake');
  interop = await import('../src/interop');
  ({ Editor: EditorClass } = await import('../src/editor'));
});

beforeEach(() => {
  codec = fakeCodec();
  said = [];
  const stage = document.createElement('div');
  document.body.append(stage);
  // A view of 1000 x 800 with its middle at (500, 400): pictures are fitted to it.
  Object.defineProperties(stage, { clientWidth: { value: 1000 }, clientHeight: { value: 800 } });
  editor = new EditorClass(stage);
  editor.pictureCodec = codec;
  // The drawing is painted now and then: nothing is to be decoded for that either.
  editor.pictureView.decoder = fakeDecoder();
  editor.notify = (message, remark) => said.push({ message, remark: remark === true });
});

afterEach(() => {
  vi.restoreAllMocks();
  editor.stage.remove();
});

const blobOf = (content: Uint8Array | string, type = ''): Blob => new Blob([typeof content === 'string' ? content : content.slice()], { type });
const fileOf = (content: Uint8Array | string, name: string, type = ''): File =>
  new File([typeof content === 'string' ? content : content.slice()], name, { type });
const png = (bytes: Uint8Array): PictureRecord => ({ mimeType: 'image/png', dataURL: urlOf(bytes, 'image/png') });
const prepare = (content: Uint8Array | string, type = '', limits = LIMITS, bake?: { crop: PictureCrop | null; flip: readonly [boolean, boolean] }) =>
  intake.preparePicture(blobOf(content, type), limits, codec, bake);
/** The image elements of the drawing, bottom to top. */
const shown = (): ImageElement[] => editor.store.elements.filter((el): el is ImageElement => el.type === 'image');
const insert = (files: readonly Blob[], at: [number, number] | null = null): Promise<boolean> => intake.insertPictureFiles(editor, files, at);
const notice = (message: string) => ({ message, remark: false });
/** Lets whatever is under way run as far as it can without a timer. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The name Excalidraw gives a picture: the SHA-1 of its file. */
const nameOf = (content: Uint8Array | string): string => sha1Hex(typeof content === 'string' ? new TextEncoder().encode(content) : content);

/** An image element as Excalidraw writes one, 160 x 100 at the origin unless `more` says otherwise. */
const excalidrawImage = (id: string, fileId: string | null, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  type: 'image',
  x: 0,
  y: 0,
  width: 160,
  height: 100,
  angle: 0,
  strokeColor: 'transparent',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  groupIds: [],
  frameId: null,
  roundness: null,
  seed: 1,
  version: 1,
  versionNonce: 1,
  isDeleted: false,
  boundElements: null,
  updated: 1,
  link: null,
  locked: false,
  fileId,
  status: 'saved',
  scale: [1, 1],
  crop: null,
  ...more,
});

/** The record Excalidraw keeps of a picture, under its name. */
const excalidrawFile = (content: Uint8Array | string, mimeType: string): [string, Record<string, unknown>] => [
  nameOf(content),
  { id: nameOf(content), mimeType, dataURL: urlOf(content, mimeType), created: 1 },
];

/** What Excalidraw puts on the clipboard for these elements and files. */
const excalidrawClipboard = (els: Record<string, unknown>[], files: [string, Record<string, unknown>][] = []): string =>
  JSON.stringify({ type: 'excalidraw/clipboard', elements: els, files: Object.fromEntries(files) });

/** Why `promise` was refused; fails if it was not, or with anything but a refusal. */
async function refusal(promise: Promise<unknown>): Promise<string> {
  let error: unknown;
  try {
    await promise;
  } catch (thrown) {
    error = thrown;
  }
  expect(error).toBeInstanceOf(intake.PictureRefusal);
  expect(error).toBeInstanceOf(Error);
  return (error as InstanceType<Intake['PictureRefusal']>).reason;
}

// ----------------------------------------------------------------- one file

describe('a file a board can store is taken as it is', () => {
  test.each([
    ['PNG', pngBytes(640, 480, 200), 'image/png'],
    ['JPEG', jpegBytes(200, 640, 480), 'image/jpeg'],
    ['GIF', gifBytes(640, 480, 200), 'image/gif'],
    ['WebP', webpBytes(640, 480, 200), 'image/webp'],
  ] as const)('a %s keeps its bytes, and its id is their SHA-1', async (_kind, bytes, mimeType) => {
    const made = await prepare(bytes);
    expect(made).toEqual({ id: sha1Hex(bytes), record: { mimeType, dataURL: urlOf(bytes, mimeType) }, width: 640, height: 480, scaled: false });
    expect(bytesOf(made.record.dataURL)).toEqual(bytes);
    expect(made.id).toMatch(/^[0-9a-f]{40}$/);
    // Decoded once, to learn that it is a picture and how large; never painted.
    expect(codec.decoder.calls).toEqual([urlOf(bytes, mimeType)]);
    expect(codec.rasters).toEqual([]);
  });

  test('what it is, its bytes say: not its name, not its type', async () => {
    const bytes = pngBytes(64, 48, 20);
    const made = await intake.preparePicture(fileOf(bytes, 'photo.jpg', 'image/jpeg'), LIMITS, codec);
    expect(made.record).toEqual(png(bytes));
  });

  test('up to the heaviest and the longest a board stores, to the byte and the pixel', async () => {
    const heaviest = pngBytes(LIMITS.storedSide, 10, LIMITS.storedBytes - 33);
    expect(heaviest.length).toBe(LIMITS.storedBytes);
    expect((await prepare(heaviest)).id).toBe(sha1Hex(heaviest));
    expect(codec.rasters).toEqual([]);

    const heavier = pngBytes(LIMITS.storedSide, 10, LIMITS.storedBytes - 32);
    expect((await prepare(heavier)).id).not.toBe(sha1Hex(heavier));
    const longer = pngBytes(10, LIMITS.storedSide + 1, 100);
    expect((await prepare(longer)).id).not.toBe(sha1Hex(longer));
    expect(codec.rasters).toHaveLength(2);
  });
});

describe('a picture too large is made anew', () => {
  test('one too long is made smaller, as a PNG if that fits', async () => {
    const bytes = pngBytes(3200, 1600, 100);
    const made = await prepare(bytes);
    expect(codec.rasters).toHaveLength(1);
    expect(codec.rasters[0]).toMatchObject({ width: 1600, height: 800 });
    expect(codec.rasters[0].from).toBeUndefined();
    expect(codec.rasters[0].flip).toBeUndefined();
    // Painted from the file that was given.
    expect(fakeImageOf(codec.rasters[0].source).dataURL).toBe(urlOf(bytes, 'image/png'));
    expect(codec.encodes.map((call) => call.type)).toEqual(['image/png']);
    const encoded = bytesOf(made.record.dataURL);
    expect(encoded).toHaveLength(1000);
    expect(made.record.mimeType).toBe('image/png');
    expect(usableKind(made.record.dataURL)).toBe('image/png');
    expect(made.id).toBe(sha1Hex(encoded));
    // How large it is to be shown: as large as it came.
    expect([made.width, made.height]).toEqual([3200, 1600]);
    expect(made.scaled).toBe(true);
  });

  test('one too heavy as a PNG is tried as a JPEG, when nothing shows through it', async () => {
    codec.sizes = [TOO_HEAVY, 5000];
    const made = await prepare(pngBytes(3200, 1600, 100));
    expect(codec.rasters).toHaveLength(1);
    expect(codec.encodes.map(({ type, quality }) => ({ type, quality }))).toEqual([
      { type: 'image/png', quality: undefined },
      { type: 'image/jpeg', quality: 0.9 },
    ]);
    expect(made.record.mimeType).toBe('image/jpeg');
    expect(usableKind(made.record.dataURL)).toBe('image/jpeg');
    expect(bytesOf(made.record.dataURL)).toHaveLength(5000);
    expect(made.id).toBe(sha1Hex(bytesOf(made.record.dataURL)));
  });

  test('one still too heavy is made a quarter smaller, again and again, until it fits', async () => {
    codec.sizes = [TOO_HEAVY, TOO_HEAVY, TOO_HEAVY, TOO_HEAVY, LIMITS.storedBytes];
    const made = await prepare(pngBytes(3200, 1600, 100));
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([
      [1600, 800],
      [1200, 600],
      [900, 450],
    ]);
    expect(codec.encodes.map((call) => call.type)).toEqual(['image/png', 'image/jpeg', 'image/png', 'image/jpeg', 'image/png']);
    expect(made.record.mimeType).toBe('image/png');
    expect(bytesOf(made.record.dataURL)).toHaveLength(LIMITS.storedBytes);
    expect(made.scaled).toBe(true);
  });

  test('after six sizes that are all too heavy it is refused', async () => {
    codec.sizes = [TOO_HEAVY];
    expect(await refusal(prepare(pngBytes(3200, 1600, 100)))).toBe('tooLargeStill');
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([
      [1600, 800],
      [1200, 600],
      [900, 450],
      [675, 338],
      [506, 253],
      [380, 190],
    ]);
    expect(codec.encodes).toHaveLength(12);
  });

  test('an encoder that gives nothing, or a file of no bytes, has given no picture', async () => {
    codec.sizes = [0, null, 3000];
    const made = await prepare(pngBytes(3200, 1600, 100));
    expect(codec.encodes.map((call) => call.type)).toEqual(['image/png', 'image/jpeg', 'image/png']);
    expect(codec.rasters).toHaveLength(2);
    expect(bytesOf(made.record.dataURL)).toHaveLength(3000);
  });

  test('one too heavy but not too long is made anew at its own size', async () => {
    const bytes = pngBytes(100, 80, LIMITS.storedBytes);
    const made = await prepare(bytes);
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([[100, 80]]);
    expect(made.id).not.toBe(sha1Hex(bytes));
    expect([made.width, made.height, made.scaled]).toEqual([100, 80, false]);
  });

  test('a JPEG stays a JPEG, however often it is made smaller', async () => {
    codec.sizes = [TOO_HEAVY, TOO_HEAVY, 2000];
    const made = await prepare(jpegBytes(100, 4000, 3000));
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([
      [1600, 1200],
      [1200, 900],
      [900, 675],
    ]);
    expect(codec.encodes.map(({ type, quality }) => ({ type, quality }))).toEqual(Array(3).fill({ type: 'image/jpeg', quality: 0.9 }));
    expect(made.record.mimeType).toBe('image/jpeg');
    expect([made.width, made.height, made.scaled]).toEqual([4000, 3000, true]);
  });

  test('a picture something shows through stays a PNG', async () => {
    codec.opaque = false;
    codec.sizes = [TOO_HEAVY, TOO_HEAVY, 2000];
    const made = await prepare(pngBytes(3200, 1600, 100));
    expect(codec.encodes.map((call) => call.type)).toEqual(['image/png', 'image/png', 'image/png']);
    expect(codec.rasters).toHaveLength(3);
    expect(made.record.mimeType).toBe('image/png');

    // And is refused rather than lose what shows through.
    codec.sizes = [TOO_HEAVY];
    codec.encodes.length = 0;
    expect(await refusal(prepare(pngBytes(3200, 1600, 100)))).toBe('tooLargeStill');
    expect(codec.encodes.map((call) => call.type)).toEqual(Array(6).fill('image/png'));
  });

  test('a kind the webview shows and no board stores becomes a PNG of the same size', async () => {
    const bytes = bmpBytes(64, 48, 10);
    const made = await prepare(bytes, 'image/bmp');
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([[64, 48]]);
    expect(made.record.mimeType).toBe('image/png');
    expect(usableKind(made.record.dataURL)).toBe('image/png');
    expect([made.width, made.height, made.scaled]).toEqual([64, 48, false]);
  });

  test('the limits of the place decide: what the desktop stores as it is, a smaller place makes smaller', async () => {
    const large = pngBytes(3000, 2000, 600_000);
    expect((await prepare(large, '', DESKTOP_LIMITS)).id).toBe(sha1Hex(large));
    expect(codec.rasters).toEqual([]);
    const smaller = await prepare(large, '', SMALL_LIMITS);
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([[1600, 1067]]);
    expect([smaller.width, smaller.height, smaller.scaled]).toEqual([3000, 2000, true]);

    // 600 KB at 800 x 600: only too heavy for the smaller place.
    const heavy = pngBytes(800, 600, 600_000);
    expect((await prepare(heavy, '', DESKTOP_LIMITS)).id).toBe(sha1Hex(heavy));
    const lighter = await prepare(heavy, '', SMALL_LIMITS);
    expect(codec.rasters[1]).toMatchObject({ width: 800, height: 600 });
    expect(lighter.scaled).toBe(false);
  });
});

describe('an SVG is painted once and stored as what that gives', () => {
  test('at twice its own size, as a PNG, and shown at its own size', async () => {
    codec.opaque = false;
    const made = await prepare(svgText(400, 300), 'image/svg+xml');
    // An `<img>` shows a drawing only when it is told that it is one.
    expect(codec.decoder.calls).toEqual([urlOf(svgText(400, 300), 'image/svg+xml')]);
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([[800, 600]]);
    expect(made.record.mimeType).toBe('image/png');
    expect(usableKind(made.record.dataURL)).toBe('image/png');
    expect(made.id).toBe(sha1Hex(bytesOf(made.record.dataURL)));
    expect([made.width, made.height, made.scaled]).toEqual([400, 300, false]);
  });

  test('a small one at least 256 long, a large one no longer than a board stores', async () => {
    await prepare(svgText(32, 16), 'image/svg+xml');
    const enlarged = await prepare(svgText(1200, 900), 'image/svg+xml');
    const reduced = await prepare(svgText(4000, 1000), 'image/svg+xml');
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([
      [256, 128],
      [1600, 1200],
      [1600, 400],
    ]);
    expect(enlarged.scaled).toBe(false);
    expect([reduced.width, reduced.height, reduced.scaled]).toEqual([4000, 1000, true]);
  });

  test('it is known by how it begins, whatever its type says, and never stored as it came', async () => {
    const made = await intake.preparePicture(fileOf(svgText(100, 50), 'drawing.png', 'image/png'), LIMITS, codec);
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([[256, 128]]);
    expect(made.record.mimeType).toBe('image/png');
  });

  test('one whose canvas cannot be read back is refused as unsafe', async () => {
    codec.rasterable = false;
    expect(await refusal(prepare(svgText(400, 300), 'image/svg+xml'))).toBe('unsafe');
    // Also one known only by its type, beginning in a way no drawing is known by.
    expect(await refusal(prepare(`<!-- drawn by hand -->\n${svgText(40, 40)}`, 'image/svg+xml'))).toBe('unsafe');
    expect(codec.encodes).toEqual([]);
  });
});

describe('a picture cut or mirrored where it comes from is made so', () => {
  const crop = (x: number, y: number, width: number, height: number, naturalWidth = 400, naturalHeight = 300): PictureCrop => ({
    x,
    y,
    width,
    height,
    naturalWidth,
    naturalHeight,
  });

  test('the part and the mirroring reach the canvas, and the part is what is shown', async () => {
    const bytes = pngBytes(400, 300, 50);
    const made = await prepare(bytes, '', LIMITS, { crop: crop(100, 50, 200, 100), flip: [true, false] });
    expect(codec.rasters).toHaveLength(1);
    expect(codec.rasters[0]).toMatchObject({ width: 200, height: 100, from: { x: 100, y: 50, width: 200, height: 100 }, flip: [true, false] });
    // Small enough to be kept as it came, and yet made anew: it is another picture now.
    expect(made.id).not.toBe(sha1Hex(bytes));
    expect(made.id).toBe(sha1Hex(bytesOf(made.record.dataURL)));
    expect([made.width, made.height, made.scaled]).toEqual([200, 100, false]);
  });

  test('a part measured on another size of the picture is scaled to this one', async () => {
    await prepare(pngBytes(400, 300, 50), '', LIMITS, { crop: crop(200, 100, 400, 200, 800, 600), flip: [false, false] });
    expect(codec.rasters[0]).toMatchObject({ width: 200, height: 100, from: { x: 100, y: 50, width: 200, height: 100 } });
    expect(codec.rasters[0].flip).toBeUndefined();
  });

  test('a part reaching past the picture ends where the picture does', async () => {
    const made = await prepare(pngBytes(400, 300, 50), '', LIMITS, { crop: crop(300, 200, 500, 500), flip: [false, false] });
    expect(codec.rasters[0]).toMatchObject({ width: 100, height: 100, from: { x: 300, y: 200, width: 100, height: 100 } });
    expect([made.width, made.height]).toEqual([100, 100]);
  });

  test('only mirrored, it is painted whole', async () => {
    const made = await prepare(pngBytes(400, 300, 50), '', LIMITS, { crop: null, flip: [false, true] });
    expect(codec.rasters[0]).toMatchObject({ width: 400, height: 300, flip: [false, true] });
    expect(codec.rasters[0].from).toBeUndefined();
    expect([made.width, made.height]).toEqual([400, 300]);
  });

  test('the part, not the picture, decides how much smaller it must be', async () => {
    const made = await prepare(pngBytes(4000, 3000, 50), '', LIMITS, { crop: crop(1000, 1000, 1000, 500, 4000, 3000), flip: [false, false] });
    expect(codec.rasters[0]).toMatchObject({ width: 1000, height: 500 });
    expect(made.scaled).toBe(false);
  });

  test('with nothing to cut or mirror it is taken as it is', async () => {
    const bytes = pngBytes(400, 300, 50);
    const made = await prepare(bytes, '', LIMITS, { crop: null, flip: [false, false] });
    expect(made.id).toBe(sha1Hex(bytes));
    expect(codec.rasters).toEqual([]);
  });
});

describe('what is refused', () => {
  test('a file of no bytes, unread', async () => {
    expect(await refusal(prepare(new Uint8Array(0)))).toBe('unreadable');
    expect(codec.decoder.calls).toEqual([]);
  });

  test('a file larger than any that is read, unread', async () => {
    expect(await refusal(prepare(pngBytes(10, 10, LIMITS.fileBytes)))).toBe('tooLarge');
    expect(codec.decoder.calls).toEqual([]);
    // To the byte: one of exactly that size is read.
    await prepare(pngBytes(10, 10, LIMITS.fileBytes - 33));
    expect(codec.decoder.calls).toHaveLength(1);
  });

  test('what is no picture, whatever it is called', async () => {
    expect(await refusal(intake.preparePicture(fileOf('just some text', 'notes.png', 'image/png'), LIMITS, codec))).toBe('unreadable');
    expect(await refusal(prepare(brokenBytes(40)))).toBe('unreadable');
  });

  test('a picture of no size', async () => {
    expect(await refusal(prepare(pngBytes(0, 0)))).toBe('unreadable');
    expect(await refusal(prepare(pngBytes(100, 0)))).toBe('unreadable');
  });

  test('a picture of more pixels than any that is painted', async () => {
    expect(20_000 * 5_001).toBeGreaterThan(MAX_SOURCE_PIXELS);
    expect(await refusal(prepare(pngBytes(20_000, 5_001)))).toBe('tooLarge');
    expect(codec.rasters).toEqual([]);
    // To the pixel: one of exactly that many is taken.
    expect(10_000 * 10_000).toBe(MAX_SOURCE_PIXELS);
    await prepare(pngBytes(10_000, 10_000));
    expect(codec.rasters).toHaveLength(1);
  });

  test('a picture that cannot be painted, when it must be', async () => {
    codec.rasterable = false;
    expect(await refusal(prepare(pngBytes(3200, 1600)))).toBe('unreadable');
    expect(await refusal(prepare(bmpBytes(64, 48), 'image/bmp'))).toBe('unreadable');
  });
});

describe('the canvas a picture is painted on to be made anew', () => {
  type Call = [name: string, ...args: unknown[]];
  /** The canvases contexts were asked of since the test started, with what was called on each. */
  let made: { canvas: HTMLCanvasElement; calls: Call[] }[] = [];
  /** How much the pixel at (x, y) of what was painted covers: 255 lets nothing show through. */
  let alpha: (x: number, y: number) => number = () => 255;
  let source: Awaited<ReturnType<FakeCodec['decode']>>;
  const calls = (name: string): Call[] => made[made.length - 1].calls.filter((call) => call[0] === name);

  /** A context that paints nothing, notes what it is asked, and reads back pixels as `alpha` says. */
  function recordingContext(this: HTMLCanvasElement): object {
    const log: Call[] = [];
    made.push({ canvas: this, calls: log });
    const state: Record<string | symbol, unknown> = {
      getImageData: (x: number, y: number, width: number, height: number) => {
        log.push(['getImageData', x, y, width, height]);
        const data = new Uint8ClampedArray(width * height * 4);
        for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) data[(row * width + col) * 4 + 3] = alpha(x + col, y + row);
        return { data, width, height };
      },
    };
    return new Proxy(state, {
      get: (target, key) => (key in target ? target[key] : (...args: unknown[]) => void log.push([String(key), ...args])),
      set: (target, key, value) => {
        target[key] = value;
        return true;
      },
    });
  }

  beforeEach(async () => {
    made = [];
    alpha = () => 255;
    source = await fakeDecoder()(urlOf(pngBytes(400, 300), 'image/png'));
    HTMLCanvasElement.prototype.getContext = recordingContext as never;
  });
  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = fakeContext as never;
  });

  test('the whole picture, at the size asked for, on a canvas of its own', () => {
    const raster = intake.canvasCodec.raster(source, 200, 150);
    expect(made).toHaveLength(1);
    expect([made[0].canvas.width, made[0].canvas.height]).toEqual([200, 150]);
    expect(made[0].canvas.isConnected).toBe(false);
    expect(calls('drawImage')).toEqual([['drawImage', source.image, 0, 0, 400, 300, 0, 0, 200, 150]]);
    expect([calls('translate'), calls('scale')]).toEqual([[['translate', 0, 0]], [['scale', 1, 1]]]);
    expect(raster?.opaque).toBe(true);
    // Another canvas each time: nothing of one picture is left under the next.
    intake.canvasCodec.raster(source, 200, 150);
    expect(made).toHaveLength(2);
    expect(made[1].canvas).not.toBe(made[0].canvas);
  });

  test('a part of it, mirrored as asked', () => {
    const part = { x: 100, y: 50, width: 200, height: 100 };
    intake.canvasCodec.raster(source, 200, 100, part, [true, false]);
    expect(calls('drawImage')).toEqual([['drawImage', source.image, 100, 50, 200, 100, 0, 0, 200, 100]]);
    expect([calls('translate'), calls('scale')]).toEqual([[['translate', 200, 0]], [['scale', -1, 1]]]);
    const order = made[0].calls.map(([name]) => name).filter((name) => ['translate', 'scale', 'drawImage'].includes(name));
    expect(order).toEqual(['translate', 'scale', 'drawImage']);

    intake.canvasCodec.raster(source, 200, 100, part, [false, true]);
    expect([calls('translate'), calls('scale')]).toEqual([[['translate', 0, 100]], [['scale', 1, -1]]]);
    intake.canvasCodec.raster(source, 200, 100, undefined, [true, true]);
    expect([calls('translate'), calls('scale')]).toEqual([[['translate', 200, 100]], [['scale', -1, -1]]]);
  });

  test('a canvas has whole pixels, and at least one', () => {
    intake.canvasCodec.raster(source, 0.2, 99.6);
    expect([made[0].canvas.width, made[0].canvas.height]).toEqual([1, 100]);
    expect(calls('drawImage')).toEqual([['drawImage', source.image, 0, 0, 400, 300, 0, 0, 1, 100]]);
  });

  test('it says whether anything shows through, read back a part at a time', () => {
    alpha = (x, y) => (x === 3 && y === 2 ? 254 : 255);
    expect(intake.canvasCodec.raster(source, 4, 3)?.opaque).toBe(false);
    expect(calls('getImageData')).toEqual([['getImageData', 0, 0, 4, 3]]);

    // The one pixel that shows through in the last row of a canvas too large to be read in one go.
    alpha = (x, y) => (x === 1999 && y === 1099 ? 0 : 255);
    expect(intake.canvasCodec.raster(source, 2000, 1100)?.opaque).toBe(false);
    const reads = calls('getImageData') as [string, number, number, number, number][];
    expect(reads.length).toBeGreaterThan(1);
    expect(reads.every(([, , , width, height]) => width * height <= 1 << 20)).toBe(true);
    expect(reads.reduce((rows, [, , , , height]) => rows + height, 0)).toBe(1100);

    alpha = () => 255;
    expect(intake.canvasCodec.raster(source, 2000, 1100)?.opaque).toBe(true);
  });

  test('where there is no canvas to paint on, there is nothing', () => {
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    expect(intake.canvasCodec.raster(source, 200, 150)).toBeNull();
  });

  test('a canvas that may not be read back gives nothing', () => {
    alpha = () => {
      throw new DOMException('The canvas has been tainted by cross-origin data.', 'SecurityError');
    };
    expect(intake.canvasCodec.raster(source, 200, 150)).toBeNull();
  });

  test('it is encoded as the kind and at the quality asked for; an encoder that fails gives nothing', async () => {
    const asked: unknown[][] = [];
    let answer: (callback: BlobCallback) => void = (callback) => callback(new Blob(['encoded'], { type: 'image/jpeg' }));
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback, type, quality) {
      asked.push([this, type, quality]);
      answer(callback);
    });
    const raster = intake.canvasCodec.raster(source, 200, 150)!;
    const blob = await raster.encode('image/jpeg', 0.9);
    expect(await blob?.text()).toBe('encoded');
    await raster.encode('image/png');
    expect(asked).toEqual([
      [made[0].canvas, 'image/jpeg', 0.9],
      [made[0].canvas, 'image/png', undefined],
    ]);

    answer = (callback) => callback(null);
    expect(await raster.encode('image/png')).toBeNull();
    answer = () => {
      throw new DOMException('The canvas has been tainted by cross-origin data.', 'SecurityError');
    };
    expect(await raster.encode('image/png')).toBeNull();
  });
});

describe('which files are offered as pictures', () => {
  test('those whose type says so, and those named like one', () => {
    expect(intake.isPictureFile({ type: 'image/png' })).toBe(true);
    expect(intake.isPictureFile({ name: 'scan', type: 'image/tiff' })).toBe(true);
    for (const name of ['a.png', 'a.jpg', 'a.jpeg', 'a.gif', 'a.webp', 'a.svg', 'a.bmp', 'a.avif', 'a.heic', 'a.heif', 'a.tif', 'a.tiff', 'PHOTO.JPG']) {
      expect(intake.isPictureFile({ name, type: '' })).toBe(true);
    }
    expect(intake.isPictureFile(fileOf(pngBytes(1, 1), 'shot.png'))).toBe(true);
  });

  test('not a note, an archive, or a file that says nothing of itself', () => {
    expect(intake.isPictureFile({ name: 'notes.md', type: 'text/markdown' })).toBe(false);
    expect(intake.isPictureFile({ name: 'archive.zip', type: 'application/zip' })).toBe(false);
    expect(intake.isPictureFile({ name: 'png', type: '' })).toBe(false);
    expect(intake.isPictureFile({ type: '' })).toBe(false);
  });
});

// ---------------------------------------------------- files onto the drawing

describe('files are put on the drawing as pictures', () => {
  test('one, where it was let go: selected, the tool back to selecting, one step to undo', async () => {
    editor.setTool('rectangle');
    const bytes = pngBytes(200, 100, 50);
    await insert([fileOf(bytes, 'a.png', 'image/png')], [300, 200]);
    expect(editor.store.elements).toHaveLength(1);
    const [el] = shown();
    expect(el).toMatchObject({ type: 'image', fileId: sha1Hex(bytes), x: 200, y: 150, width: 200, height: 100, angle: 0, opacity: 100 });
    expect(editor.pictures.entry(el.fileId)?.dataURL).toBe(urlOf(bytes, 'image/png'));
    expect([...editor.store.app.selectedIds]).toEqual([el.id]);
    expect(editor.store.app.tool).toBe('selection');
    expect(said).toEqual([]);

    editor.undo();
    expect(editor.store.elements).toEqual([]);
    expect(editor.history.canUndo).toBe(false);
    editor.redo();
    expect(shown()).toHaveLength(1);
  });

  test('without a place, in the middle of the view, no larger than fits it', async () => {
    editor.pictureLimits = DESKTOP_LIMITS;
    const bytes = pngBytes(2000, 1000, 50);
    await insert([fileOf(bytes, 'wide.png')]);
    // 60 % of a view 1000 wide, about its middle at (500, 400).
    expect(shown()[0]).toMatchObject({ fileId: sha1Hex(bytes), x: 200, y: 250, width: 600, height: 300 });
  });

  test('several: in their order, side by side, all selected, undone together', async () => {
    const all = [pngBytes(100, 80, 1), pngBytes(100, 80, 2), pngBytes(100, 80, 3)];
    await insert(all.map((bytes, i) => fileOf(bytes, `${i}.png`)), [500, 400]);
    const [a, b, c] = shown();
    expect(shown().map((el) => el.fileId)).toEqual(all.map(sha1Hex));
    // A grid of two columns, 24 apart, with (500, 400) in its middle.
    expect([a.x, a.y, b.x, b.y, c.x, c.y]).toEqual([388, 308, 512, 308, 388, 412]);
    expect([...editor.store.app.selectedIds].sort()).toEqual([a.id, b.id, c.id].sort());
    expect(said).toEqual([]);
    editor.undo();
    expect(editor.store.elements).toEqual([]);
    expect(editor.history.canUndo).toBe(false);
  });

  test('the same file twice is two elements showing one picture', async () => {
    const bytes = pngBytes(100, 80, 5);
    await insert([fileOf(bytes, 'a.png'), fileOf(bytes, 'copy of a.png')]);
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(bytes), sha1Hex(bytes)]);
    expect(editor.pictures.totalChars()).toBe(urlOf(bytes, 'image/png').length);
  });

  test('no more than 20 at once: the others are not read, and it says so', async () => {
    const files = Array.from({ length: 22 }, (_, i) => fileOf(pngBytes(20 + i, 20), `${i}.png`));
    await insert(files);
    expect(shown()).toHaveLength(20);
    expect(shown().map((el) => el.fileId)).toEqual(Array.from({ length: 20 }, (_, i) => sha1Hex(pngBytes(20 + i, 20))));
    expect(codec.decoder.calls).toHaveLength(20);
    expect(said).toEqual([notice('一次最多插入 20 张图片，其余的已忽略')]);
    editor.undo();
    expect(editor.store.elements).toEqual([]);
  });

  test('no files, nothing happens', async () => {
    await insert([]);
    expect(editor.store.elements).toEqual([]);
    expect(editor.history.canUndo).toBe(false);
    expect(said).toEqual([]);
  });

  test('a picture made smaller on the way in is remarked on, and stored as it was made', async () => {
    // The limits the editor starts with: those of a place without a spool.
    expect(editor.pictureLimits).toBe(SMALL_LIMITS);
    await insert([fileOf(pngBytes(3200, 1600, 50), 'large.png')]);
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([[1600, 800]]);
    const [el] = shown();
    expect(editor.pictures.record(el.fileId)?.mimeType).toBe('image/png');
    expect(el.fileId).toBe(sha1Hex(bytesOf(editor.pictures.record(el.fileId)!.dataURL)));
    // Shown as large as it came, fitted to the view.
    expect([el.width, el.height]).toEqual([600, 300]);
    expect(said).toEqual([{ message: '图片较大，已缩小后插入', remark: true }]);
  });

  test('where a board stores more, the same file goes in as it is, and nothing is said', async () => {
    editor.pictureLimits = DESKTOP_LIMITS;
    const bytes = pngBytes(3200, 1600, 50);
    await insert([fileOf(bytes, 'large.png')]);
    expect(shown()[0].fileId).toBe(sha1Hex(bytes));
    expect(codec.rasters).toEqual([]);
    expect(said).toEqual([]);
  });
});

describe('whether it had something to say', () => {
  test('nothing for pictures that went in; that one was made smaller is only a remark', async () => {
    expect(await insert([])).toBe(false);
    expect(await insert([fileOf(pngBytes(100, 80, 5), 'a.png')])).toBe(false);
    expect(await insert([fileOf(pngBytes(3200, 1600, 50), 'large.png')])).toBe(false);
    expect(said).toEqual([{ message: '图片较大，已缩小后插入', remark: true }]);
  });

  test('a refusal, a full board, another board on screen', async () => {
    expect(await insert([fileOf(brokenBytes(20), 'bad.png'), fileOf(pngBytes(100, 80, 5), 'a.png')])).toBe(true);
    editor.pictureLimits = { ...SMALL_LIMITS, boardChars: editor.pictures.totalChars() };
    expect(await insert([fileOf(pngBytes(101, 80, 5), 'b.png')])).toBe(true);
    codec.decoder.hold();
    const done = insert([fileOf(pngBytes(102, 80, 5), 'c.png')]);
    await vi.waitFor(() => expect(codec.decoder.calls).toHaveLength(4));
    editor.loadScene([]);
    codec.decoder.release();
    expect(await done).toBe(true);
    expect(said.map(({ remark }) => remark)).toEqual([false, false, false]);
  });
});

describe('a file that is refused says why, by its name', () => {
  test('too large to be read', async () => {
    editor.pictureLimits = { ...SMALL_LIMITS, fileBytes: 100 };
    await insert([fileOf(pngBytes(10, 10, 200), 'big.png')]);
    expect(said).toEqual([notice('“big.png”太大（超过 32 MB），没有插入')]);
    expect(editor.store.elements).toEqual([]);
  });

  test('of too many pixels', async () => {
    await insert([fileOf(pngBytes(20_000, 5_001), 'poster.png')]);
    expect(said).toEqual([notice('“poster.png”太大（超过 32 MB），没有插入')]);
  });

  test('no picture', async () => {
    await insert([fileOf(brokenBytes(20), 'bad.png', 'image/png')]);
    expect(said).toEqual([notice('无法读取图片“bad.png”')]);
    expect(editor.store.elements).toEqual([]);
    expect(editor.history.canUndo).toBe(false);
  });

  test('a drawing that cannot be turned into a picture safely', async () => {
    codec.rasterable = false;
    await insert([fileOf(svgText(100, 100), 'drawing.svg', 'image/svg+xml')]);
    expect(said).toEqual([notice('“drawing.svg”含有无法安全转换的内容，没有插入')]);
    expect(editor.store.elements).toEqual([]);
  });

  test('still too heavy however small it is made', async () => {
    codec.sizes = [SMALL_LIMITS.storedBytes + 1];
    await insert([fileOf(pngBytes(3200, 1600, 50), 'huge.png')]);
    expect(said).toEqual([notice('“huge.png”压缩后仍然太大，没有插入')]);
    expect(editor.store.elements).toEqual([]);
  });

  test('what has no name, a pasted picture, is called a picture', async () => {
    await insert([blobOf(brokenBytes(20), 'image/png')]);
    expect(said).toEqual([notice('无法读取图片“图片”')]);
  });

  test('the others still go in, and only the first refusal is said', async () => {
    const good = pngBytes(100, 80, 5);
    await insert([fileOf(brokenBytes(20), 'first.png'), fileOf(good, 'good.png'), fileOf(new Uint8Array(0), 'second.png'), fileOf(pngBytes(3200, 1600), 'large.png')]);
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(good), expect.stringMatching(/^[0-9a-f]{40}$/)]);
    // One message: not the second refusal, not the remark on the picture made smaller.
    expect(said).toEqual([notice('无法读取图片“first.png”')]);
  });

  test('that there were too many is said before any refusal', async () => {
    const files = [fileOf(brokenBytes(20), 'bad.png'), ...Array.from({ length: 20 }, (_, i) => fileOf(pngBytes(20 + i, 20), `${i}.png`))];
    await insert(files);
    expect(shown()).toHaveLength(19);
    expect(said).toEqual([notice('一次最多插入 20 张图片，其余的已忽略')]);
  });

  test('it never rejects, whatever goes wrong while reading', async () => {
    codec.decode = () => {
      throw new TypeError('no decoder here');
    };
    await expect(insert([fileOf(pngBytes(10, 10), 'a.png')])).resolves.toBe(true);
    expect(said).toEqual([notice('无法读取图片“a.png”')]);
    expect(editor.store.elements).toEqual([]);
  });
});

describe('a board takes only so much', () => {
  /** A picture of `side` x 10 whose data URL is `chars` long (1002 for 733 bytes). */
  const sized = (side: number, filler = 700): Uint8Array => pngBytes(side, 10, filler);
  const CHARS = urlOf(sized(1), 'image/png').length;
  const full = (count: number, spare = 0): PictureLimits => ({ ...SMALL_LIMITS, boardChars: count * CHARS + spare });

  test('pictures that no longer fit are left out and counted', async () => {
    editor.pictureLimits = full(2, CHARS - 1);
    await insert([sized(1), sized(2), sized(3), sized(4)].map((bytes, i) => fileOf(bytes, `${i}.png`)));
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(sized(1)), sha1Hex(sized(2))]);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(editor.pictureLimits)}），2 张没有插入`)]);
    // What was left out is not kept either.
    expect(editor.pictures.has(sha1Hex(sized(3)))).toBe(false);
    expect(editor.pictures.totalChars()).toBe(2 * CHARS);
  });

  test('with the limits of the browser preview it says about 750 KB', async () => {
    const [first, second] = [pngBytes(10, 10, 450_000), pngBytes(11, 10, 450_000)];
    await insert([fileOf(first, 'a.png'), fileOf(second, 'b.png')]);
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(first)]);
    expect(said).toEqual([notice('这个画板的图片已达上限（约 750 KB），1 张没有插入')]);
  });

  test('to the character: what fills the board exactly goes in', async () => {
    editor.pictureLimits = full(2);
    await insert([fileOf(sized(1), 'a.png'), fileOf(sized(2), 'b.png')]);
    expect(shown()).toHaveLength(2);
    expect(said).toEqual([]);
  });

  test('the same picture several times costs once', async () => {
    editor.pictureLimits = full(1);
    await insert([fileOf(sized(1), 'a.png'), fileOf(sized(1), 'b.png'), fileOf(sized(1), 'c.png')]);
    expect(shown()).toHaveLength(3);
    expect(said).toEqual([]);
  });

  test('a picture the board shows already costs nothing more, even on a full board', async () => {
    editor.pictureLimits = full(1);
    await insert([fileOf(sized(1), 'a.png')]);
    await insert([fileOf(sized(1), 'a again.png')]);
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(sized(1)), sha1Hex(sized(1))]);
    expect(said).toEqual([]);

    await insert([fileOf(sized(2), 'b.png')]);
    expect(shown()).toHaveLength(2);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(editor.pictureLimits)}），1 张没有插入`)]);
  });

  test('a smaller one after one that did not fit may still go in', async () => {
    editor.pictureLimits = full(1, 200);
    const small = sized(3, 20);
    await insert([fileOf(sized(1), 'a.png'), fileOf(sized(2), 'b.png'), fileOf(small, 'small.png')]);
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(sized(1)), sha1Hex(small)]);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(editor.pictureLimits)}），1 张没有插入`)]);
  });

  test('the pictures the board was opened with count', async () => {
    editor.pictureLimits = full(2, 10);
    const held = imageEl('held-1');
    editor.loadScene([held], { files: { held: new Map([['held-1', png(sized(9))]]), absent: new Map() } });
    await insert([fileOf(sized(1), 'a.png'), fileOf(sized(2), 'b.png')]);
    expect(shown().map((el) => el.fileId)).toEqual(['held-1', sha1Hex(sized(1))]);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(editor.pictureLimits)}），1 张没有插入`)]);
  });

  test('a refusal is said rather than that the board is full', async () => {
    editor.pictureLimits = full(1);
    await insert([fileOf(brokenBytes(20), 'bad.png'), fileOf(sized(1), 'a.png'), fileOf(sized(2), 'b.png')]);
    expect(shown()).toHaveLength(1);
    expect(said).toEqual([notice('无法读取图片“bad.png”')]);
  });

  test.each([
    ['without a spool', false],
    ['while a spool takes them', true],
  ] as const)('inserts under way together, %s: each is measured against the board as it is when it goes in', async (_where, spooled) => {
    editor.pictureLimits = full(1);
    if (spooled) editor.pictures.spool = new MemorySpool();
    const all = [sized(1), sized(2), sized(3)];
    // Each is begun before the one before it is in.
    await Promise.all(all.map((bytes, i) => insert([fileOf(bytes, `${i}.png`)])));
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(all[0])]);
    expect(editor.pictures.totalChars()).toBe(CHARS);
    const left = notice(`这个画板的图片已达上限（约 ${budgetText(editor.pictureLimits)}），1 张没有插入`);
    expect(said).toEqual([left, left]);
  });

  test('those left out when they were read and those left out when they went in are counted together', async () => {
    editor.pictureLimits = full(2);
    editor.gesture = true;
    const done = insert([sized(1), sized(2), sized(3)].map((bytes, i) => fileOf(bytes, `${i}.png`)));
    await settled();
    // Two of the three fitted when they were read. By the time they go in, there is room for one.
    editor.pictures.add('other', png(sized(9)));
    editor.insert([imageEl('other')]);
    editor.gesture = false;
    await done;
    expect(shown().map((el) => el.fileId)).toEqual(['other', sha1Hex(sized(1))]);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(editor.pictureLimits)}），2 张没有插入`)]);
  });
});

describe('a file whose name the board holds for other bytes', () => {
  // As after a drawing from Excalidraw: it names a picture after the file it was given, and keeps a smaller one.
  const original = pngBytes(600, 450, 3000);
  const name = sha1Hex(original);
  const reduced = png(pngBytes(300, 225, 700));
  const file = (): File => fileOf(original, 'photo.png', 'image/png');
  const hold = (record: PictureRecord): void => {
    editor.loadScene([imageEl(name, { width: 300, height: 225 })], { files: { held: new Map([[name, record]]), absent: new Map() } });
    editor.store.setApp({ zoom: 1, scrollX: 0, scrollY: 0 });
  };
  beforeEach(() => hold(reduced));

  test('goes by a name made of its own, and shows its own bytes', async () => {
    await insert([file()], [500, 400]);
    expect(shown().map((el) => el.fileId)).toEqual([name, `${name}-2`]);
    expect(shown()[1]).toMatchObject({ x: 200, y: 175, width: 600, height: 450 });
    expect(editor.pictures.entry(`${name}-2`)?.dataURL).toBe(urlOf(original, 'image/png'));
    // What the board had under the name stays what it was.
    expect(editor.pictures.entry(name)?.dataURL).toBe(reduced.dataURL);
    expect(Object.keys(editor.sceneFile().files ?? {})).toEqual([name, `${name}-2`]);
    expect(said).toEqual([]);
  });

  test('inserted again it lands on the same name, and costs nothing more', async () => {
    editor.pictureLimits = { ...SMALL_LIMITS, boardChars: reduced.dataURL.length + urlOf(original, 'image/png').length };
    await insert([file(), file()]);
    await insert([file()]);
    expect(shown().map((el) => el.fileId)).toEqual([name, `${name}-2`, `${name}-2`, `${name}-2`]);
    expect(editor.pictures.totalChars()).toBe(editor.pictureLimits.boardChars);
    expect(said).toEqual([]);
  });

  test('it is kept safe under that name', async () => {
    // What the board was opened with is put by first, as ever.
    const spool = new MemorySpool();
    editor.pictures.spool = spool;
    await editor.pictures.mirror();
    const before = spool.puts.length;
    await insert([file()]);
    expect(spool.puts.slice(before)).toEqual([spoolKey(`${name}-2`, pictureMark(urlOf(original, 'image/png')))]);
    expect(editor.pictures.entry(`${name}-2`)?.spooled).toBe(true);
  });

  test('the same bytes written another way on the board are the picture that is there', async () => {
    const relabelled = urlOf(original, 'image/jpeg');
    hold({ mimeType: 'image/png', dataURL: relabelled });
    await insert([file()]);
    expect(shown().map((el) => el.fileId)).toEqual([name, name]);
    expect(editor.pictures.totalChars()).toBe(relabelled.length);
  });
});

describe('pictures that are ready while the user is in the middle of something wait for it to be over', () => {
  const bytes = pngBytes(100, 80, 5);
  const id = sha1Hex(bytes);
  const file = (): File => fileOf(bytes, 'a.png', 'image/png');

  test('a text being typed is not ended: they go in once it is finished', async () => {
    codec.decoder.hold();
    const done = insert([file()], [300, 200]);
    await vi.waitFor(() => expect(codec.decoder.calls).toHaveLength(1));
    editor.createTextAt(100, 100);
    const field = editor.stage.querySelector<HTMLTextAreaElement>('textarea')!;
    field.value = 'hel';
    field.dispatchEvent(new Event('input'));
    const typing = editor.store.app.editingId;
    expect(typing).not.toBeNull();
    codec.decoder.release();
    await settled();
    await settled();
    // Read and ready, and not on the drawing: the text box is open, and the keys still go to it.
    expect(editor.store.app.editingId).toBe(typing);
    expect(field.isConnected).toBe(true);
    expect(shown()).toEqual([]);
    expect(editor.pictures.has(id)).toBe(false);

    editor.finishEditing();
    await done;
    expect(editor.store.elements.map((el) => el.type)).toEqual(['text', 'image']);
    expect([...editor.store.app.selectedIds]).toEqual([shown()[0].id]);
    expect(said).toEqual([]);
    // The text is a step of its own, and the pictures the one after it.
    editor.undo();
    expect(editor.store.elements.map((el) => (el.type === 'text' ? el.text : el.type))).toEqual(['hel']);
    editor.undo();
    expect(editor.store.elements).toEqual([]);
  });

  test('a pointer gesture is not cut short: they go in once it is over', async () => {
    editor.setTool('freedraw');
    editor.gesture = true;
    const done = insert([file()], [300, 200]);
    await settled();
    await settled();
    expect(editor.store.elements).toEqual([]);
    expect(editor.pictures.has(id)).toBe(false);
    expect(editor.history.canUndo).toBe(false);
    expect(editor.store.app.tool).toBe('freedraw');

    // Nobody is told when a gesture ends: that it has is seen soon after.
    editor.gesture = false;
    await done;
    expect(shown().map((el) => el.fileId)).toEqual([id]);
    expect(editor.store.app.tool).toBe('selection');
    expect(said).toEqual([]);
  });

  test('a text begun as the one before it ends is waited for as well', async () => {
    editor.createTextAt(100, 100);
    const done = insert([file()]);
    await settled();
    // As a click elsewhere with the text tool does: the one text is finished and the next begun in one go.
    editor.finishEditing();
    editor.createTextAt(300, 300);
    await settled();
    expect(shown()).toEqual([]);
    expect(editor.store.app.editingId).not.toBeNull();
    editor.finishEditing();
    await done;
    expect(shown()).toHaveLength(1);
  });

  test('another board on screen by the time it is over: nothing is inserted, and that is said', async () => {
    editor.gesture = true;
    const done = insert([file()]);
    await settled();
    editor.loadScene([]);
    editor.gesture = false;
    await done;
    expect(editor.store.elements).toEqual([]);
    expect(editor.pictures.has(id)).toBe(false);
    expect(said).toEqual([notice('画板已切换，图片没有插入')]);
  });

  test('the board is measured when they go in, not when they were ready', async () => {
    editor.pictureLimits = { ...SMALL_LIMITS, boardChars: urlOf(bytes, 'image/png').length };
    editor.gesture = true;
    const done = insert([file()]);
    await settled();
    // Meanwhile another picture, as large, has filled the board.
    editor.pictures.add('other', png(pngBytes(101, 80, 5)));
    editor.insert([imageEl('other')]);
    editor.gesture = false;
    await done;
    expect(shown().map((el) => el.fileId)).toEqual(['other']);
    expect(editor.pictures.has(id)).toBe(false);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(editor.pictureLimits)}），1 张没有插入`)]);
  });

  test('a name the board has come to hold for other bytes by then is no longer theirs', async () => {
    const spool = new MemorySpool();
    editor.pictures.spool = spool;
    editor.gesture = true;
    const done = insert([file()]);
    await settled();
    editor.pictures.add(id, png(pngBytes(50, 40, 5)));
    editor.insert([imageEl(id)]);
    editor.gesture = false;
    await done;
    expect(shown().map((el) => el.fileId)).toEqual([id, `${id}-2`]);
    // Put by under the name it had: under this one it is not known to be in the spool.
    expect(editor.pictures.entry(`${id}-2`)).toMatchObject({ dataURL: urlOf(bytes, 'image/png'), spooled: false });
    expect(spool.puts).toEqual([spoolKey(id, pictureMark(urlOf(bytes, 'image/png')))]);
  });

  test('what there is to say when nothing is to go in is said at once', async () => {
    editor.createTextAt(100, 100);
    editor.gesture = true;
    expect(await insert([fileOf(brokenBytes(20), 'bad.png')])).toBe(true);
    expect(said).toEqual([notice('无法读取图片“bad.png”')]);
    expect(editor.store.app.editingId).not.toBeNull();
  });

  test('those that waited go in in the order they came', async () => {
    const [first, second] = [pngBytes(100, 80, 1), pngBytes(100, 80, 2)];
    editor.gesture = true;
    const done = [insert([fileOf(first, 'a.png')]), insert([fileOf(second, 'b.png')])];
    await settled();
    editor.gesture = false;
    await Promise.all(done);
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(first), sha1Hex(second)]);
  });
});

describe('a picture is kept safe before anything names it', () => {
  let spool: MemorySpool;
  beforeEach(() => {
    spool = new MemorySpool();
    editor.pictures.spool = spool;
  });

  test('with a spool, it is in the spool before its element exists', async () => {
    const bytes = pngBytes(100, 80, 5);
    const id = sha1Hex(bytes);
    const record = png(bytes);
    const put = spool.put.bind(spool);
    let asked = 0;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    spool.put = async (key, kept) => {
      asked++;
      await gate;
      await put(key, kept);
    };
    const done = insert([fileOf(bytes, 'a.png')]);
    await vi.waitFor(() => expect(asked).toBe(1));
    await settled();
    // The spool has not answered: nothing of the picture is on the board.
    expect(editor.store.elements).toEqual([]);
    expect(editor.pictures.has(id)).toBe(false);

    open();
    await done;
    expect(spool.items.get(spoolKey(id, pictureMark(record.dataURL)))?.record).toEqual(record);
    expect(shown().map((el) => el.fileId)).toEqual([id]);
    // Known to be there: a journal may name it without its bytes.
    expect(editor.pictures.entry(id)?.spooled).toBe(true);
    expect(said).toEqual([]);
  });

  test('a picture that comes twice is put there once', async () => {
    const bytes = pngBytes(100, 80, 5);
    await insert([fileOf(bytes, 'a.png'), fileOf(bytes, 'b.png')]);
    expect(shown()).toHaveLength(2);
    expect(spool.puts).toEqual([spoolKey(sha1Hex(bytes), pictureMark(urlOf(bytes, 'image/png')))]);
  });

  test('a spool that refuses it refuses the insert, and says why', async () => {
    spool.failing = new Error('磁盘已满');
    const bytes = pngBytes(100, 80, 5);
    await insert([fileOf(bytes, 'a.png')]);
    expect(editor.store.elements).toEqual([]);
    expect(editor.pictures.has(sha1Hex(bytes))).toBe(false);
    expect(editor.history.canUndo).toBe(false);
    expect(said).toEqual([notice('图片没有插入：无法写入本机的临时存储（磁盘已满）')]);
  });

  test('those it took before it refused are still inserted', async () => {
    const put = spool.put.bind(spool);
    const keys = new Set<string>();
    spool.put = async (key, kept) => {
      keys.add(key);
      if (keys.size > 1) throw new Error('存储空间不足');
      await put(key, kept);
    };
    const all = [pngBytes(100, 80, 1), pngBytes(100, 80, 2), pngBytes(100, 80, 3)];
    await insert(all.map((bytes, i) => fileOf(bytes, `${i}.png`)));
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(all[0])]);
    expect(editor.pictures.entry(sha1Hex(all[0]))?.spooled).toBe(true);
    expect(editor.pictures.has(sha1Hex(all[1]))).toBe(false);
    // It stopped there: the third was not offered.
    expect(keys.size).toBe(2);
    expect(said).toEqual([notice('图片没有插入：无法写入本机的临时存储（存储空间不足）')]);
  });

  test('that the board is full is said rather than that the spool refused', async () => {
    const bytes = pngBytes(100, 80, 700);
    editor.pictureLimits = { ...SMALL_LIMITS, boardChars: urlOf(bytes, 'image/png').length };
    spool.failing = new Error('磁盘已满');
    await insert([fileOf(bytes, 'a.png'), fileOf(pngBytes(101, 80, 700), 'b.png')]);
    expect(editor.store.elements).toEqual([]);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(editor.pictureLimits)}），1 张没有插入`)]);
  });

  test('and that the spool refused rather than that a picture was made smaller', async () => {
    const put = spool.put.bind(spool);
    const keys = new Set<string>();
    spool.put = async (key, kept) => {
      keys.add(key);
      if (keys.size > 1) throw new Error('磁盘已满');
      await put(key, kept);
    };
    await insert([fileOf(pngBytes(3200, 1600, 5), 'large.png'), fileOf(pngBytes(100, 80, 5), 'b.png')]);
    expect(shown()).toHaveLength(1);
    expect(said).toEqual([notice('图片没有插入：无法写入本机的临时存储（磁盘已满）')]);
  });

  test('without a spool it is inserted all the same, known not to be in one', async () => {
    editor.pictures.spool = null;
    const bytes = pngBytes(100, 80, 5);
    await insert([fileOf(bytes, 'a.png')]);
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(bytes)]);
    expect(editor.pictures.entry(sha1Hex(bytes))?.spooled).toBe(false);
    expect(said).toEqual([]);
  });
});

describe('another board on screen by the time the pictures are ready', () => {
  test('switched while a file was being read: nothing is inserted, kept or put by, and only that is said', async () => {
    const spool = new MemorySpool();
    editor.pictures.spool = spool;
    const bytes = pngBytes(100, 80, 5);
    codec.decoder.hold();
    const done = insert([fileOf(brokenBytes(20), 'bad.png'), fileOf(bytes, 'a.png')]);
    await vi.waitFor(() => expect(codec.decoder.calls).toHaveLength(1));
    const other = imageEl('other-1');
    editor.loadScene([other], { files: { held: new Map([['other-1', png(pngBytes(7, 7))]]), absent: new Map() } });
    await editor.pictures.mirror();
    const mirrored = [...spool.puts];
    codec.decoder.release();
    await done;

    expect(editor.store.elements).toEqual([other]);
    expect(editor.pictures.has(sha1Hex(bytes))).toBe(false);
    expect(spool.puts).toEqual(mirrored);
    expect(editor.history.canUndo).toBe(false);
    expect(said).toEqual([notice('画板已切换，图片没有插入')]);
  });

  test('switched while the spool was taking it: nothing is inserted either', async () => {
    const spool = new MemorySpool();
    editor.pictures.spool = spool;
    const put = spool.put.bind(spool);
    let asked = 0;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    spool.put = async (key, kept) => {
      asked++;
      await gate;
      await put(key, kept);
    };
    const bytes = pngBytes(100, 80, 5);
    const done = insert([fileOf(bytes, 'a.png')]);
    await vi.waitFor(() => expect(asked).toBe(1));
    editor.loadScene([]);
    open();
    await done;

    expect(editor.store.elements).toEqual([]);
    expect(editor.pictures.has(sha1Hex(bytes))).toBe(false);
    expect(said).toEqual([notice('画板已切换，图片没有插入')]);
  });

  test('the same board still on screen: an edit made meanwhile is no reason not to insert', async () => {
    const bytes = pngBytes(100, 80, 5);
    codec.decoder.hold();
    const done = insert([fileOf(bytes, 'a.png')], [0, 0]);
    await vi.waitFor(() => expect(codec.decoder.calls).toHaveLength(1));
    const box = { ...elements.newShape('rectangle', 10, 10, editor.store.app.current), width: 120, height: 80 };
    editor.insert([box]);
    codec.decoder.release();
    await done;
    expect(editor.store.elements.map((el) => el.type)).toEqual(['rectangle', 'image']);
    expect(said).toEqual([]);
  });
});

// ------------------------------------------------------------------ choosing

describe('choosing files', () => {
  test('a fresh picker for several pictures is opened at once, and hands over what was chosen', () => {
    const opened: HTMLInputElement[] = [];
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      opened.push(this);
    });
    const picked: File[][] = [];
    intake.choosePictures((files) => picked.push(files));
    // Within the same turn: a dialog opened later is not the user's doing any more.
    expect(opened).toHaveLength(1);
    const [input] = opened;
    expect([input.type, input.multiple, input.accept]).toEqual(['file', true, 'image/*']);
    expect(picked).toEqual([]);

    const chosen = [fileOf(pngBytes(1, 1), 'a.png'), fileOf(pngBytes(2, 2), 'b.png')];
    Object.defineProperty(input, 'files', { value: chosen, configurable: true });
    input.dispatchEvent(new Event('change'));
    expect(picked).toEqual([chosen]);

    intake.choosePictures(() => undefined);
    expect(opened).toHaveLength(2);
    expect(opened[1]).not.toBe(input);
  });

});

// ------------------------------------------------------------------- pasting

describe('the pictures a paste carries', () => {
  const shot = fileOf(pngBytes(10, 10), 'image.png', 'image/png');
  const photo = fileOf(jpegBytes(10), 'IMG_0001.HEIC');
  const text = fileOf('some text', 'notes.txt', 'text/plain');

  test('its files, those that are pictures', () => {
    const data = new DataTransfer();
    data.items.add(shot);
    data.items.add(text);
    data.items.add(photo);
    expect(intake.pastedPictures(data)).toEqual([shot, photo]);
  });

  test('where it lists none, the files among its items', () => {
    const items = [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      { kind: 'file', type: 'image/png', getAsFile: () => shot },
      { kind: 'file', type: 'text/plain', getAsFile: () => text },
      { kind: 'file', type: 'image/png', getAsFile: () => null },
    ];
    expect(intake.pastedPictures({ files: [], items } as unknown as DataTransfer)).toEqual([shot]);
  });

  test('a paste of text alone carries none', () => {
    const data = new DataTransfer();
    data.setData('text/plain', 'hello');
    expect(intake.pastedPictures(data)).toEqual([]);
  });
});

describe('what a paste is taken for', () => {
  const bytes = pngBytes(100, 80, 5);
  let picture: File;
  let drawing: string;
  beforeEach(() => {
    picture = fileOf(bytes, 'image.png', 'image/png');
    const box = { ...elements.newShape('rectangle', 10, 10, editor.store.app.current), width: 120, height: 80 };
    drawing = JSON.stringify({ type: 'inkboard', elements: [box] });
  });
  const types = (): string[] => editor.store.elements.map((el) => el.type);

  test('a drawing, though a picture comes with it', async () => {
    const paste = vi.spyOn(editor, 'paste');
    expect(intake.pasteClipboard(editor, drawing, [picture])).toBe(true);
    expect(paste.mock.calls).toEqual([[drawing]]);
    await settled();
    expect(types()).toEqual(['rectangle']);
    // The picture was not so much as read.
    expect(codec.decoder.calls).toEqual([]);
  });

  test('a drawing copied in Excalidraw with pictures in it, though a picture comes with it', async () => {
    // What the editor makes of the drawing is its own matter: here only who is handed the paste.
    const paste = vi.spyOn(editor, 'paste').mockImplementation(() => {});
    const copied = excalidrawClipboard([excalidrawImage('shown', nameOf(bytes))], [excalidrawFile(bytes, 'image/png')]);
    expect(intake.pasteClipboard(editor, copied, [picture])).toBe(true);
    expect(paste.mock.calls).toEqual([[copied]]);
    await settled();
    expect(editor.store.elements).toEqual([]);
    expect(codec.decoder.calls).toEqual([]);
  });

  test('a picture, though text comes with it: its address, or its name', async () => {
    const paste = vi.spyOn(editor, 'paste');
    expect(intake.pasteClipboard(editor, 'https://example.com/cat.png', [picture])).toBe(true);
    await vi.waitFor(() => expect(types()).toEqual(['image']));
    expect(paste).not.toHaveBeenCalled();
    expect(shown()[0].fileId).toBe(sha1Hex(bytes));
  });

  test('text, when it is cells of a table, though a picture of them comes with it', async () => {
    const paste = vi.spyOn(editor, 'paste');
    const cells = 'name\tprice\ntea\t3';
    expect(intake.pasteClipboard(editor, cells, [picture])).toBe(true);
    expect(paste.mock.calls).toEqual([[cells]]);
    await settled();
    expect(editor.store.elements).toHaveLength(1);
    expect(shown()).toEqual([]);
    expect(codec.decoder.calls).toEqual([]);
  });

  test('text, when it was copied as text and comes formatted as well, though a picture of it comes with it', async () => {
    const paste = vi.spyOn(editor, 'paste');
    // One column of cells, one cell, a sentence from an office application: no TAB in any of them.
    const column = 'Alice\nBob\nCarol';
    const table = '<html><head><meta charset="utf-8"><style>td { color: red }</style></head><body><table><tr><td>Alice</td></tr><tr><td>Bob</td></tr><tr><td>Carol</td></tr></table></body></html>';
    expect(intake.pasteClipboard(editor, column, [picture], { html: table })).toBe(true);
    expect(intake.pasteClipboard(editor, 'Total revenue', [picture], { rtf: true })).toBe(true);
    expect(intake.pasteClipboard(editor, 'The plan was agreed on Tuesday.', [picture], { html: '<p>The plan was agreed on <b>Tuesday</b>.</p>', rtf: true })).toBe(true);
    expect(paste.mock.calls).toEqual([[column], ['Total revenue'], ['The plan was agreed on Tuesday.']]);
    await settled();
    expect(types()).toEqual(['text', 'text', 'text']);
    // The pictures were not so much as read.
    expect(codec.decoder.calls).toEqual([]);
  });

  test('a picture, when the formatted text is only that picture: one copied in a browser, whatever wraps it', async () => {
    const paste = vi.spyOn(editor, 'paste');
    // The text beside it is what stands for it where pictures do not show, or where it comes from.
    const wrapped = `<meta charset='utf-8'><html><body><!--StartFragment--><img src="https://example.com/cat.png" alt="A cat"/><!--EndFragment--></body></html>`;
    expect(intake.pasteClipboard(editor, 'A cat', [picture], { html: wrapped })).toBe(true);
    await vi.waitFor(() => expect(types()).toEqual(['image']));
    const bare = `<meta charset='utf-8'><style>img { border: 0 }</style>\n<a href="https://example.com"><img src="https://example.com/cat.png"></a>&nbsp;`;
    expect(intake.pasteClipboard(editor, 'https://example.com/cat.png', [picture], { html: bare })).toBe(true);
    await vi.waitFor(() => expect(types()).toEqual(['image', 'image']));
    expect(paste).not.toHaveBeenCalled();
  });

  test('a picture, when no text comes with it, however much is said in its formatted form', async () => {
    const paste = vi.spyOn(editor, 'paste');
    expect(intake.pasteClipboard(editor, ' \n', [picture], { html: '<p>words</p>', rtf: true })).toBe(true);
    await vi.waitFor(() => expect(types()).toEqual(['image']));
    expect(paste).not.toHaveBeenCalled();
  });

  test('text copied as text is pasted though the picture that comes with it cannot be read', async () => {
    const unreadable = fileOf(brokenBytes(20), 'image.png', 'image/png');
    expect(intake.pasteClipboard(editor, 'Some words', [unreadable], { html: '<span>Some words</span>' })).toBe(true);
    await settled();
    expect(types()).toEqual(['text']);
    expect(said).toEqual([]);
  });

  test('the name of a file that cannot be read is not pasted in its place', async () => {
    // Copied in a file manager: the text is its name, and nothing says it was copied as text.
    const unreadable = fileOf(brokenBytes(20), 'holiday.png', 'image/png');
    expect(intake.pasteClipboard(editor, 'holiday.png', [unreadable], { html: '', rtf: false })).toBe(true);
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(editor.store.elements).toEqual([]);
    expect(said).toEqual([notice('无法读取图片“holiday.png”')]);
  });

  test('a picture alone: put where the pointer is', async () => {
    const paste = vi.spyOn(editor, 'paste');
    editor.pointer = [300, 200];
    expect(intake.pasteClipboard(editor, '', [picture])).toBe(true);
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(paste).not.toHaveBeenCalled();
    expect(shown()[0]).toMatchObject({ x: 250, y: 160, width: 100, height: 80 });
  });

  test('a picture alone, the pointer never over the canvas: in the middle of the view', async () => {
    expect(editor.pointer).toBeNull();
    expect(intake.pasteClipboard(editor, '', [picture])).toBe(true);
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(shown()[0]).toMatchObject({ x: 450, y: 360 });
  });

  test('text alone, as ever', () => {
    const paste = vi.spyOn(editor, 'paste');
    expect(intake.pasteClipboard(editor, 'hello', [])).toBe(true);
    expect(intake.pasteClipboard(editor, drawing, [])).toBe(true);
    expect(paste.mock.calls).toEqual([['hello'], [drawing]]);
    expect(types()).toEqual(['text', 'rectangle']);
  });

  test('nothing at all is not taken', async () => {
    const paste = vi.spyOn(editor, 'paste');
    expect(intake.pasteClipboard(editor, '', [])).toBe(false);
    await settled();
    expect(paste).not.toHaveBeenCalled();
    expect(editor.store.elements).toEqual([]);
    expect(said).toEqual([]);
  });
});

// ------------------------------------------- pictures that come with a drawing

describe('the pictures of a drawing from elsewhere are settled', () => {
  const A = png(pngBytes(10, 10, 700));
  const B = png(pngBytes(11, 10, 700));
  const SMALL = png(pngBytes(12, 10, 100));
  let box: SceneElement;
  let options: SettleOptions;
  beforeEach(() => {
    box = { ...elements.newShape('rectangle', 10, 10, editor.store.app.current), width: 120, height: 80 };
    options = { limits: LIMITS, codec };
  });

  const coming = (els: SceneElement[], files: [string, PictureRecord][] = [], unmade: UnmadePicture[] = [], dropped = 0): ImportResult => ({
    elements: els,
    skipped: 0,
    files: new Map(files),
    unmade,
    dropped,
  });
  /** Settles what needs nothing made: at once, without a promise. */
  function now(result: ImportResult, opts: SettleOptions = options): SettledImport {
    const made = intake.settlePictures(result, opts);
    expect(made).not.toBeInstanceOf(Promise);
    return made as SettledImport;
  }
  const svg = (id: string, w = 100, h = 50): UnmadePicture => ({ id, dataURL: urlOf(svgText(w, h), 'image/svg+xml'), crop: null, flip: [false, false] });

  test('bytes that came along are taken, at once, and the elements stay as they are', () => {
    const [first, second] = [imageEl('a'), imageEl('b')];
    const made = now(coming([box, first, second], [['a', A], ['b', B]]));
    expect(made.elements).toHaveLength(3);
    [box, first, second].forEach((el, i) => expect(made.elements[i]).toBe(el));
    expect([...made.files]).toEqual([['a', A], ['b', B]]);
    expect([made.dropped, made.over]).toEqual([0, 0]);
    expect(codec.decoder.calls).toEqual([]);
  });

  test('a drawing without pictures passes through', () => {
    const made = now(coming([box]));
    expect(made).toEqual({ elements: [box], files: new Map(), dropped: 0, over: 0 });
  });

  test('bytes that did not come along are taken from where they are at hand', () => {
    const el = imageEl('a');
    const asked: string[] = [];
    const have = (id: string): PictureRecord | undefined => {
      asked.push(id);
      return id === 'a' ? A : undefined;
    };
    const made = now(coming([el]), { ...options, have });
    expect(made.elements).toEqual([el]);
    expect([...made.files]).toEqual([['a', A]]);
    expect(asked).toEqual(['a']);
    // What came along goes first.
    expect([...now(coming([el], [['a', B]]), { ...options, have }).files]).toEqual([['a', B]]);
  });

  test('a picture the board holds needs no bytes, and is not taken again', () => {
    const el = imageEl('a');
    const held = (id: string): string | undefined => (id === 'a' ? A.dataURL : undefined);
    expect(now(coming([el]), { ...options, held })).toEqual({ elements: [el], files: new Map(), dropped: 0, over: 0 });
    // Not when its bytes come along as well, or are at hand elsewhere too.
    expect(now(coming([el], [['a', A]]), { ...options, held }).files.size).toBe(0);
    expect(now(coming([el]), { ...options, held, have: () => A }).files.size).toBe(0);
  });

  test('an element whose picture is nowhere is left out and counted', () => {
    const [lost, kept, again] = [imageEl('gone'), imageEl('a'), imageEl('gone')];
    const made = now(coming([lost, box, kept, again], [['a', A]]), { ...options, have: () => undefined, held: () => undefined });
    expect(made.elements).toEqual([box, kept]);
    expect([...made.files]).toEqual([['a', A]]);
    expect([made.dropped, made.over]).toEqual([2, 0]);
  });

  test('those the import had left out already are counted with them', () => {
    expect(now(coming([imageEl('gone'), imageEl('a')], [['a', A]], [], 3)).dropped).toBe(4);
    expect(now(coming([box], [], [], 2)).dropped).toBe(2);
  });

  test('an incoming picture under an id the board holds for other bytes goes by its own bytes', () => {
    const [first, second, other] = [imageEl('a', { x: 40, angle: 1 }), imageEl('a'), imageEl('b')];
    const held = (id: string): string | undefined => (id === 'a' ? B.dataURL : undefined);
    const made = now(coming([first, second, other], [['a', A], ['b', SMALL]]), { ...options, held });
    const renamed = sha1Hex(bytesOf(A.dataURL));
    expect(made.elements).toEqual([{ ...first, fileId: renamed }, { ...second, fileId: renamed }, other]);
    expect([...made.files]).toEqual([[renamed, A], ['b', SMALL]]);
    expect([made.dropped, made.over]).toEqual([0, 0]);
  });

  test('so does one at hand elsewhere under such an id', () => {
    const el = imageEl('a');
    const made = now(coming([el]), { ...options, have: () => A, held: (id) => (id === 'a' ? B.dataURL : undefined) });
    const renamed = sha1Hex(bytesOf(A.dataURL));
    expect(made.elements).toEqual([{ ...el, fileId: renamed }]);
    expect([...made.files]).toEqual([[renamed, A]]);
  });

  test('no id is left standing for two pictures, whatever ids the incoming ones bring', () => {
    // The id the first would take in place of the one the board has is, here, the id of another incoming picture.
    const hashed = sha1Hex(bytesOf(A.dataURL));
    const held = (id: string): string | undefined => (id === 'a' ? B.dataURL : undefined);
    for (const els of [
      [imageEl('a'), imageEl(hashed)],
      [imageEl(hashed), imageEl('a')],
    ]) {
      const came = new Map([['a', A], [hashed, SMALL]]);
      const made = now(coming(els, [...came]), { ...options, held });
      const left = made.elements as ImageElement[];
      expect(left.length + made.dropped).toBe(2);
      expect(left.length).toBeGreaterThan(0);
      // Each element left shows the picture it came with.
      for (const el of left) {
        const from = els.find((source) => source.id === el.id)!;
        expect(made.files.get(el.fileId)).toBe(came.get(from.fileId));
        expect(held(el.fileId)).toBeUndefined();
      }
    }
  });

  test('the same bytes written another way are the picture that is there already, not another', () => {
    // As another program may write the file A is: said to be of another kind than its bytes are.
    const bytes = bytesOf(A.dataURL);
    const name = sha1Hex(bytes);
    const relabelled: PictureRecord = { mimeType: 'image/png', dataURL: urlOf(bytes, 'image/jpeg') };
    expect(relabelled.dataURL).not.toBe(A.dataURL);

    // The board has it under the name both give it.
    const el = imageEl(name);
    const onBoard = (id: string): string | undefined => (id === name ? A.dataURL : undefined);
    expect(now(coming([el], [[name, relabelled]]), { ...options, held: onBoard, room: 0 })).toEqual({ elements: [el], files: new Map(), dropped: 0, over: 0 });

    // It came along a moment ago, and comes again under a name the board has for other bytes.
    const [first, second] = [imageEl(name), imageEl('a')];
    const made = now(coming([first, second], [[name, A], ['a', relabelled]]), { ...options, held: (id) => (id === 'a' ? B.dataURL : undefined) });
    expect(made.elements).toEqual([first, { ...second, fileId: name }]);
    expect([...made.files]).toEqual([[name, A]]);
    expect([made.dropped, made.over]).toEqual([0, 0]);
  });

  test('a picture whose own name, that of its bytes, the board holds for other bytes gets a name made of it', () => {
    // As Excalidraw names a picture after the file it was given and keeps a smaller one: one name, two pictures.
    const name = sha1Hex(bytesOf(A.dataURL));
    const [first, second] = [imageEl(name, { x: 40 }), imageEl(name)];
    const result = coming([first, box, second], [[name, A]]);
    const made = now(result, { ...options, held: (id) => (id === name ? B.dataURL : undefined) });
    expect(made.elements).toEqual([{ ...first, fileId: `${name}-2` }, box, { ...second, fileId: `${name}-2` }]);
    expect([...made.files]).toEqual([[`${name}-2`, A]]);
    expect([made.dropped, made.over]).toEqual([0, 0]);

    // Once the board has it under that name, it comes to the same name again, and there is nothing more to take.
    const there = { elements: made.elements, files: new Map(), dropped: 0, over: 0 };
    const holding = (dataURL: string) => (id: string): string | undefined => (id === name ? B.dataURL : id === `${name}-2` ? dataURL : undefined);
    expect(now(result, { ...options, held: holding(A.dataURL), room: 0 })).toEqual(there);
    // Also where it is written another way there.
    expect(now(result, { ...options, held: holding(urlOf(bytesOf(A.dataURL), 'image/jpeg')), room: 0 })).toEqual(there);
    // A name that stands for yet other bytes is passed over.
    const third = now(result, { ...options, held: holding(SMALL.dataURL) });
    expect([...third.files]).toEqual([[`${name}-3`, A]]);
    expect(third.elements.filter((el) => el.type === 'image').map((el) => (el as ImageElement).fileId)).toEqual([`${name}-3`, `${name}-3`]);
    expect([third.dropped, third.over]).toEqual([0, 0]);
  });

  test('a made name is counted against the room of the board like any other', () => {
    const name = sha1Hex(bytesOf(A.dataURL));
    const held = (id: string): string | undefined => (id === name ? B.dataURL : undefined);
    expect(now(coming([imageEl(name)], [[name, A]]), { ...options, held, room: A.dataURL.length - 1 })).toEqual({ elements: [], files: new Map(), dropped: 0, over: 1 });
  });

  test('a picture that must be made first is made, and its elements named after it', async () => {
    codec.opaque = false;
    const [first, second] = [imageEl('unmade-0', { x: 40 }), imageEl('unmade-0')];
    const pending = intake.settlePictures(coming([first, box, second], [], [svg('unmade-0')]), options);
    expect(pending).toBeInstanceOf(Promise);
    const made = await pending;
    expect(made.files.size).toBe(1);
    const [[id, record]] = [...made.files];
    expect(record.mimeType).toBe('image/png');
    expect(usableKind(record.dataURL)).toBe('image/png');
    expect(id).toBe(sha1Hex(bytesOf(record.dataURL)));
    expect(made.elements).toEqual([{ ...first, fileId: id }, box, { ...second, fileId: id }]);
    expect([made.dropped, made.over]).toEqual([0, 0]);
    // Made once, as an SVG is: at least 256 long.
    expect(codec.decoder.calls).toEqual([urlOf(svgText(100, 50), 'image/svg+xml')]);
    expect(codec.rasters.map(({ width, height }) => [width, height])).toEqual([[256, 128]]);
    expect(JSON.stringify([made.elements, [...made.files.keys()]])).not.toContain('unmade-');

    // Made again for a board that holds what it makes: named after it all the same, and not taken twice.
    const again = await intake.settlePictures(coming([first], [], [svg('unmade-0')]), {
      ...options,
      held: (held) => (held === id ? record.dataURL : undefined),
      room: 0,
    });
    expect(again).toEqual({ elements: [{ ...first, fileId: id }], files: new Map(), dropped: 0, over: 0 });
  });

  test('how it was cut and mirrored there is made into it', async () => {
    const source = pngBytes(400, 300, 50);
    const cut: UnmadePicture = {
      id: 'unmade-0',
      dataURL: urlOf(source, 'image/png'),
      crop: { x: 100, y: 50, width: 200, height: 100, naturalWidth: 400, naturalHeight: 300 },
      flip: [false, true],
    };
    const el = imageEl('unmade-0');
    const made = await intake.settlePictures(coming([el], [], [cut]), options);
    expect(codec.rasters).toHaveLength(1);
    expect(codec.rasters[0]).toMatchObject({ width: 200, height: 100, from: { x: 100, y: 50, width: 200, height: 100 }, flip: [false, true] });
    expect(made.elements[0]).not.toEqual(el);
    expect((made.elements[0] as ImageElement).fileId).not.toBe(sha1Hex(source));
    expect(made.files.has((made.elements[0] as ImageElement).fileId)).toBe(true);
  });

  test('one heavier than a board stores is made lighter', async () => {
    const heavy: UnmadePicture = { id: 'unmade-0', dataURL: urlOf(pngBytes(100, 80, LIMITS.storedBytes), 'image/png'), crop: null, flip: [false, false] };
    const made = await intake.settlePictures(coming([imageEl('unmade-0')], [], [heavy]), options);
    const [[id, record]] = [...made.files];
    expect(bytesOf(record.dataURL)).toHaveLength(1000);
    expect(made.elements.map((el) => (el as ImageElement).fileId)).toEqual([id]);
  });

  test('one that cannot be made takes its elements with it, the others stay', async () => {
    const broken: UnmadePicture = { id: 'unmade-0', dataURL: urlOf(brokenBytes(20), 'image/png'), crop: null, flip: [false, false] };
    const kept = imageEl('unmade-1');
    const result = coming([imageEl('unmade-0'), box, imageEl('unmade-0'), kept, imageEl('a')], [['a', A]], [broken, svg('unmade-1')], 1);
    const made = await intake.settlePictures(result, options);
    expect(made.elements.map((el) => el.id)).toEqual([box.id, kept.id, result.elements[4].id]);
    expect(made.files.size).toBe(2);
    expect([made.dropped, made.over]).toEqual([3, 0]);
    expect(JSON.stringify([made.elements, [...made.files.keys()]])).not.toContain('unmade-');
  });

  test('many parts of one picture: it is read and decoded once, and every part cut from it', async () => {
    const sheet = urlOf(pngBytes(400, 300, 50), 'image/png');
    const other = urlOf(pngBytes(200, 100, 50), 'image/png');
    const part = (id: string, dataURL: string, x: number): UnmadePicture => ({
      id,
      dataURL,
      crop: { x, y: 0, width: 100, height: 100, naturalWidth: 400, naturalHeight: 300 },
      flip: [false, false],
    });
    // The parts of the two pictures come mixed, as their elements lie in the drawing.
    const unmade = [part('unmade-0', sheet, 0), part('unmade-1', other, 0), part('unmade-2', sheet, 100), part('unmade-3', sheet, 200)];
    const els = unmade.map(({ id }) => imageEl(id));
    const made = await intake.settlePictures(coming(els, [], unmade), options);

    expect(codec.decoder.calls).toEqual([sheet, other]);
    // One picture after the other: all that is cut from the first before the second is so much as decoded.
    expect(codec.rasters.map(({ source, from }) => [fakeImageOf(source).dataURL, from?.x])).toEqual([
      [sheet, 0],
      [sheet, 100],
      [sheet, 200],
      [other, 0],
    ]);
    expect(made.elements).toHaveLength(4);
    expect(made.files.size).toBe(4);
    expect(new Set(made.elements.map((el) => (el as ImageElement).fileId)).size).toBe(4);
    expect([made.dropped, made.over]).toEqual([0, 0]);
    expect(JSON.stringify([made.elements, [...made.files.keys()]])).not.toContain('unmade-');
  });

  test('a picture that cannot be decoded takes all its parts with it, and is asked for once', async () => {
    const bad = urlOf(brokenBytes(20), 'image/png');
    const part = (id: string, x: number): UnmadePicture => ({
      id,
      dataURL: bad,
      crop: { x, y: 0, width: 10, height: 10, naturalWidth: 40, naturalHeight: 30 },
      flip: [false, false],
    });
    const result = coming([imageEl('unmade-0'), box, imageEl('unmade-1'), imageEl('unmade-2')], [], [part('unmade-0', 0), part('unmade-1', 10), part('unmade-2', 20)]);
    const made = await intake.settlePictures(result, options);
    expect(codec.decoder.calls).toEqual([bad]);
    expect(codec.rasters).toEqual([]);
    expect(made).toEqual({ elements: [box], files: new Map(), dropped: 3, over: 0 });
  });

  test('an unsafe drawing is one that cannot be made', async () => {
    codec.rasterable = false;
    const made = await intake.settlePictures(coming([imageEl('unmade-0'), box], [], [svg('unmade-0')]), options);
    expect(made).toEqual({ elements: [box], files: new Map(), dropped: 1, over: 0 });
  });

  test('a picture to be made that no element names is not made, and nothing is waited for', () => {
    const made = now(coming([imageEl('a'), box], [['a', A]], [svg('unmade-0')]));
    expect(made.elements).toHaveLength(2);
    expect(codec.decoder.calls).toEqual([]);
  });

  describe('a board that takes only so much more', () => {
    test('pictures new to it are admitted in the order of their elements while they fit', () => {
      const [a, b1, small, b2] = [imageEl('a'), imageEl('b'), imageEl('s'), imageEl('b')];
      const room = A.dataURL.length + SMALL.dataURL.length;
      const made = now(coming([a, box, b1, small, b2], [['a', A], ['b', B], ['s', SMALL]]), { ...options, room });
      expect(made.elements).toEqual([a, box, small]);
      expect([...made.files]).toEqual([['a', A], ['s', SMALL]]);
      // Elements, not pictures, are counted: both of the one that did not fit.
      expect([made.dropped, made.over]).toEqual([0, 2]);
    });

    test('to the character, and one named twice costs once', () => {
      const [first, second] = [imageEl('a'), imageEl('a')];
      const made = now(coming([first, second], [['a', A]]), { ...options, room: A.dataURL.length });
      expect(made.elements).toEqual([first, second]);
      expect(made.over).toBe(0);
      expect(now(coming([first, second], [['a', A]]), { ...options, room: A.dataURL.length - 1 })).toEqual({
        elements: [],
        files: new Map(),
        dropped: 0,
        over: 2,
      });
    });

    test('what the board holds already costs nothing, even when it is full', () => {
      const [mine, yours] = [imageEl('a'), imageEl('b')];
      const held = (id: string): string | undefined => (id === 'a' ? A.dataURL : undefined);
      const made = now(coming([mine, yours], [['a', A], ['b', B]]), { ...options, held, room: 0 });
      expect(made.elements).toEqual([mine]);
      expect(made.files.size).toBe(0);
      expect([made.dropped, made.over]).toEqual([0, 1]);
    });

    test('a picture made first is counted as it was made', async () => {
      const el = imageEl('unmade-0');
      const result = coming([el, imageEl('s')], [['s', SMALL]], [svg('unmade-0')]);
      // The made picture is 1000 bytes, some 1350 characters: it does not fit beside the small one.
      const made = await intake.settlePictures(result, { ...options, room: 1000 });
      expect(made.elements).toEqual([result.elements[1]]);
      expect([...made.files]).toEqual([['s', SMALL]]);
      expect([made.dropped, made.over]).toEqual([0, 1]);
      const roomy = await intake.settlePictures(result, { ...options, room: 2000 });
      expect(roomy.elements).toHaveLength(2);
      expect(roomy.over).toBe(0);
    });

    test('without a limit everything is taken', () => {
      const big = png(pngBytes(13, 10, 150_000));
      const made = now(coming([imageEl('a'), imageEl('big')], [['a', A], ['big', big]]));
      expect(made.files.size).toBe(2);
      expect(made.over).toBe(0);
    });
  });

  // Not a result put together by hand: the text a clipboard holds, as the reader of drawings makes it out.
  describe('as the clipboard gives it', () => {
    const whole = pngBytes(320, 200, 400);
    const drawn = svgText(120, 60);
    const source = pngBytes(400, 300, 50);
    const part = { x: 100, y: 50, width: 200, height: 100, naturalWidth: 400, naturalHeight: 300 };
    const read = (text: string): ImportResult => {
      const parsed = interop.parseClipboard(text, LIMITS);
      expect(parsed).not.toBeNull();
      return parsed!;
    };
    /** Every image element left names a picture a board stores, and none goes by a name made up on the way. */
    function expectSettled(made: SettledImport, held: (id: string) => string | undefined = () => undefined): void {
      for (const el of made.elements) {
        if (el.type !== 'image') continue;
        const dataURL = made.files.get(el.fileId)?.dataURL ?? held(el.fileId);
        expect(dataURL).toBeDefined();
        expect(usableKind(dataURL!)).not.toBeNull();
      }
      expect(JSON.stringify([made.elements, [...made.files.keys()]])).not.toContain('unmade-');
    }

    test('a picture, a drawing and a mirrored part of a picture, copied in Excalidraw', async () => {
      const copied = excalidrawClipboard(
        [
          excalidrawImage('whole', nameOf(whole)),
          { id: 'box', type: 'rectangle', x: 0, y: 200, width: 120, height: 80 },
          excalidrawImage('drawn', nameOf(drawn), { x: 200, width: 120, height: 60 }),
          excalidrawImage('part', nameOf(source), { x: 400, width: 200, height: 100, angle: 0.5, opacity: 60, scale: [-1, 1], crop: part }),
        ],
        [excalidrawFile(whole, 'image/png'), excalidrawFile(drawn, 'image/svg+xml'), excalidrawFile(source, 'image/png')],
      );
      const pending = intake.settlePictures(read(copied), options);
      expect(pending).toBeInstanceOf(Promise);
      const made = await pending;

      expect(made.elements.map((el) => [el.id, el.type])).toEqual([
        ['whole', 'image'],
        ['box', 'rectangle'],
        ['drawn', 'image'],
        ['part', 'image'],
      ]);
      expect([made.dropped, made.over]).toEqual([0, 0]);
      const [first, , second, third] = made.elements as ImageElement[];

      // The picture a board stores comes as it is, under the name it had there.
      expect(first.fileId).toBe(nameOf(whole));
      expect(made.files.get(first.fileId)).toEqual(png(whole));
      // The other two are made, once each: the drawing at least 256 long, the part cut out and turned over.
      expect(codec.decoder.calls).toEqual([urlOf(drawn, 'image/svg+xml'), urlOf(source, 'image/png')]);
      expect(codec.rasters.map(({ source: from, ...asked }) => ({ of: fakeImageOf(from).dataURL, ...asked }))).toEqual([
        { of: urlOf(drawn, 'image/svg+xml'), width: 256, height: 128, from: undefined, flip: undefined },
        { of: urlOf(source, 'image/png'), width: 200, height: 100, from: { x: 100, y: 50, width: 200, height: 100 }, flip: [true, false] },
      ]);
      expect(made.files.size).toBe(3);
      for (const el of [second, third]) {
        const record = made.files.get(el.fileId)!;
        expect(record.mimeType).toBe('image/png');
        expect(el.fileId).toBe(sha1Hex(bytesOf(record.dataURL)));
      }
      expect(new Set([first.fileId, second.fileId, third.fileId]).size).toBe(3);
      expectSettled(made);
      // They are where they were, as large, turned and see-through as they were.
      expect(first).toMatchObject({ x: 0, y: 0, width: 160, height: 100, angle: 0, opacity: 100 });
      expect(second).toMatchObject({ x: 200, y: 0, width: 120, height: 60 });
      expect(third).toMatchObject({ x: 400, y: 0, width: 200, height: 100, angle: 0.5, opacity: 60 });
    });

    test('one picture shown whole and in part: taken as it is, and the part made of it', async () => {
      const copied = excalidrawClipboard(
        [excalidrawImage('whole', nameOf(source)), excalidrawImage('part', nameOf(source), { crop: part }), excalidrawImage('again', nameOf(source), { crop: part })],
        [excalidrawFile(source, 'image/png')],
      );
      const made = await intake.settlePictures(read(copied), options);
      const [first, second, third] = made.elements as ImageElement[];
      expect(first.fileId).toBe(nameOf(source));
      expect(second.fileId).not.toBe(first.fileId);
      expect(third.fileId).toBe(second.fileId);
      expect([...made.files.keys()]).toEqual([first.fileId, second.fileId]);
      expect(made.files.get(first.fileId)).toEqual(png(source));
      // Both elements showing the part share the one made of it.
      expect(codec.rasters).toHaveLength(1);
      expectSettled(made);
    });

    test('a picture heavier than a board stores is made lighter, and one of a kind no board stores made anew', async () => {
      const heavy = pngBytes(100, 80, LIMITS.storedBytes);
      const bitmap = bmpBytes(64, 48, 200);
      const copied = excalidrawClipboard(
        [excalidrawImage('heavy', nameOf(heavy)), excalidrawImage('bitmap', nameOf(bitmap))],
        [excalidrawFile(heavy, 'image/png'), excalidrawFile(bitmap, 'image/bmp')],
      );
      const made = await intake.settlePictures(read(copied), options);
      expect(made.elements).toHaveLength(2);
      expect([made.dropped, made.over]).toEqual([0, 0]);
      for (const el of made.elements as ImageElement[]) {
        expect(bytesOf(made.files.get(el.fileId)!.dataURL)).toHaveLength(1000);
        expect(el.fileId).toBe(sha1Hex(bytesOf(made.files.get(el.fileId)!.dataURL)));
      }
      expectSettled(made);
    });

    test('what is no picture and what has none anywhere is left out, each counted once', () => {
      const held = (id: string): string | undefined => (id === 'mine' ? A.dataURL : undefined);
      const copied = excalidrawClipboard(
        [
          // Not stored yet when it was copied; a file that is no picture; a name alone; a name the board knows.
          excalidrawImage('pending', null, { status: 'pending' }),
          excalidrawImage('page', 'page'),
          excalidrawImage('named', 'nowhere'),
          excalidrawImage('known', 'mine'),
          { id: 'box', type: 'rectangle', x: 0, y: 200, width: 120, height: 80 },
        ],
        [['page', { id: 'page', mimeType: 'text/html', dataURL: 'data:text/html;base64,PGI+aGk8L2I+', created: 1 }]],
      );
      const parsed = read(copied);
      expect(parsed.dropped).toBe(2);
      const made = now(parsed, { ...options, held });
      expect(made.elements.map((el) => el.id)).toEqual(['known', 'box']);
      expect(made.files.size).toBe(0);
      expect([made.dropped, made.over]).toEqual([3, 0]);
      expectSettled(made, held);
    });

    test('a copy made here comes back with its pictures, at once', () => {
      const record = png(pngBytes(64, 48, 300));
      const id = sha1Hex(bytesOf(record.dataURL));
      const [el, twin] = [imageEl(id), imageEl(id, { x: 200 })];
      const copied = interop.serializeClipboard([el, box, twin], (asked) => (asked === id ? record : undefined));
      // The bytes travel once, for both halves of the text and both elements.
      expect(copied.split(record.dataURL)).toHaveLength(2);
      const made = now(read(copied));
      expect(made.elements).toEqual([el, box, twin]);
      expect([...made.files]).toEqual([[id, record]]);
      expect([made.dropped, made.over]).toEqual([0, 0]);

      // Read as Excalidraw reads it, the same text gives the same picture under the same name.
      const { inkboard: _ours, ...theirs } = JSON.parse(copied) as Record<string, unknown>;
      const foreign = now(read(JSON.stringify(theirs)));
      expect((foreign.elements.filter((item) => item.type === 'image') as ImageElement[]).map((item) => item.fileId)).toEqual([id, id]);
      expect([...foreign.files]).toEqual([[id, record]]);
    });

    test('a copy made here without its bytes finds them where they are at hand, or is left out', () => {
      const record = png(pngBytes(64, 48, 300));
      const id = sha1Hex(bytesOf(record.dataURL));
      const el = imageEl(id);
      const copied = interop.serializeClipboard([el]);
      expect(copied).not.toContain('base64,');
      expect([...now(read(copied), { ...options, have: (asked) => (asked === id ? record : undefined) }).files]).toEqual([[id, record]]);
      expect(now(read(copied), { ...options, held: (asked) => (asked === id ? record.dataURL : undefined) })).toEqual({
        elements: [el],
        files: new Map(),
        dropped: 0,
        over: 0,
      });
      expect(now(read(copied))).toEqual({ elements: [], files: new Map(), dropped: 1, over: 0 });
    });
  });
});
