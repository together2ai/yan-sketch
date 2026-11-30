// @vitest-environment happy-dom
/**
 * Pictures as they are painted: how the bytes a board holds become
 * something to draw (decoded once, a grey box until then and in place of
 * what cannot be shown), the copy a picture is given for the dark canvas,
 * and how pictures get into what is exported (PNG, SVG, the clipboard).
 * Nothing here decodes a picture for real or looks at a pixel: the decoder
 * is a stand-in, and what is checked is what a canvas was asked to draw.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { beforeDarkFilter, throughDarkFilter } from '../src/markdownTheme';
import { darkCopy, toDarkPreimage } from '../src/pictureDark';
import {
  NO_FILES,
  PictureStore,
  type DecodedPicture,
  type PictureLook,
  type PictureSource,
  type SceneFiles,
} from '../src/pictures';
import { PictureView } from '../src/pictureView';
import type { SceneElement, SceneFileRecord } from '../src/types';
import {
  brokenBytes,
  fakeDecoder,
  fakeImageOf,
  imageEl,
  jpegBytes,
  pngBytes,
  svgText,
  urlOf,
  type FakeDecoder,
  type FakeImage,
} from './picture.helpers';

type Rendering = typeof import('../src/render');
type ExportModule = typeof import('../src/export');
type Io = typeof import('../src/io');
type Editor = InstanceType<typeof import('../src/editor')['Editor']>;

let rendering: Rendering;
let exporting: ExportModule;
let io: Io;

// ------------------------------------------------------------ canvas stand-in

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function times(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

/** Where a transform puts a point. */
const through = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** What `save()` keeps of a context, as far as these tests look at it. */
interface Settings {
  transform: Matrix;
  globalAlpha: number;
  fillStyle: string;
  strokeStyle: string;
  font: string;
  textAlign: string;
  lineWidth: number;
  lineCap: string;
  dash: number[];
  clipped: boolean;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: string;
}

interface Painted {
  name: 'drawImage' | 'fillRect' | 'strokeRect' | 'fillText';
  args: unknown[];
  /** How the context was set when it was asked. */
  at: Settings;
}

interface Recorder {
  ctx: CanvasRenderingContext2D;
  calls: Painted[];
  /** How many `save()`s are still open. */
  depth(): number;
  /** The context's own members, to replace one with. */
  own: Record<string, unknown>;
}

/** Every picture or canvas drawn onto any canvas, in order, with the canvas it went onto. */
let drawn: { onto: unknown; args: unknown[] }[] = [];

/**
 * A 2D context that paints nothing and says what it was asked to: the
 * calls that put something on the canvas, each with the transform, the
 * opacity and the styles in force. Whatever else is asked of it does
 * nothing. `save` and `restore` work, and an unmatched `restore` throws.
 */
function recorder(canvas?: { width: number; height: number }): Recorder {
  const calls: Painted[] = [];
  const stack: Settings[] = [];
  let now: Settings = {
    transform: IDENTITY,
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    font: '10px sans-serif',
    textAlign: 'start',
    lineWidth: 1,
    lineCap: 'butt',
    dash: [],
    clipped: false,
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
  };
  const paints =
    (name: Painted['name']) =>
    (...args: unknown[]): void => {
      calls.push({ name, args, at: { ...now } });
      if (name === 'drawImage') drawn.push({ onto: canvas, args });
    };
  const own: Record<string, unknown> = {
    canvas,
    save: () => void stack.push({ ...now }),
    restore: () => {
      const before = stack.pop();
      if (!before) throw new Error('restore() without a matching save()');
      now = before;
    },
    translate: (x: number, y: number) => void (now.transform = times(now.transform, [1, 0, 0, 1, x, y])),
    rotate: (angle: number) => void (now.transform = times(now.transform, [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0])),
    scale: (x: number, y: number) => void (now.transform = times(now.transform, [x, 0, 0, y, 0, 0])),
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => void (now.transform = [a, b, c, d, e, f]),
    getTransform: () => {
      const [a, b, c, d, e, f] = now.transform;
      return { a, b, c, d, e, f };
    },
    setLineDash: (dash: number[]) => void (now.dash = [...dash]),
    clip: () => void (now.clipped = true),
    measureText: (text: string) => ({ width: [...text].length * 7 }),
    drawImage: paints('drawImage'),
    fillRect: paints('fillRect'),
    strokeRect: paints('strokeRect'),
    fillText: paints('fillText'),
  };
  const ctx = new Proxy(own, {
    get: (target, key) => (key in target ? target[key as string] : key in now ? now[key as keyof Settings] : () => undefined),
    set: (target, key, value) => {
      if (key in now) (now as unknown as Record<string | symbol, unknown>)[key] = value;
      else target[key as string] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, depth: () => stack.length, own };
}

const recorders = new WeakMap<object, Recorder>();

/** The recording context of a canvas element: the one `getContext` gives for it in these tests. */
function recorderOf(canvas: HTMLCanvasElement): Recorder {
  let made = recorders.get(canvas);
  if (!made) recorders.set(canvas, (made = recorder(canvas)));
  return made;
}

const named = (recording: Recorder, name: Painted['name']): Painted[] => recording.calls.filter((call) => call.name === name);
const textsOf = (recording: Recorder): string[] => named(recording, 'fillText').map((call) => String(call.args[0]));

/** Rough.js draws nothing here: a picture has no sketched outline. */
const rc = { draw: () => undefined } as never;

const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
/** Lets everything that waits for a turn of its own have it. */
const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const toasted = (): string | null => document.querySelector('.toast')?.textContent ?? null;

beforeAll(async () => {
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    return recorderOf(this).ctx;
  } as never;
  (globalThis as { Path2D?: unknown }).Path2D ??= class {};
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  rendering = await import('../src/render');
  exporting = await import('../src/export');
  io = await import('../src/io');
});

beforeEach(() => {
  drawn = [];
  document.querySelector('.toast')?.remove();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ------------------------------------------------------------------- boards

const PNG = (width: number, height: number, filler = 0): string => urlOf(pngBytes(width, height, filler), 'image/png');

/** What a board's file holds of these pictures, by id; `lacking` are only named, as a journal names them. */
function filesOf(pictures: Record<string, string>, lacking: readonly string[] = []): SceneFiles {
  const held = new Map<string, SceneFileRecord>();
  for (const [id, dataURL] of Object.entries(pictures)) held.set(id, { mimeType: /^data:([^;,]*)/.exec(dataURL)?.[1] ?? '', dataURL });
  return { held, absent: new Map(lacking.map((id) => [id, { mimeType: 'image/png', mark: '100.abc' }])) };
}

interface Board {
  store: PictureStore;
  view: PictureView;
  decoder: FakeDecoder;
  /** How often the view said there is something new to paint. */
  readied(): number;
}

/** A table holding these pictures and a view of it that decodes with the stand-in. */
function board(pictures: Record<string, string>, lacking: readonly string[] = []): Board {
  const store = new PictureStore();
  store.replace(filesOf(pictures, lacking), [...Object.keys(pictures), ...lacking]);
  const view = new PictureView(store);
  const decoder = fakeDecoder();
  view.decoder = decoder;
  let readied = 0;
  view.onReady = () => readied++;
  return { store, view, decoder, readied: () => readied };
}

/** The picture a look shows, or its state when it shows none. */
function shownBy(look: PictureLook): unknown {
  return look.state === 'ready' ? look.image : look.state;
}

/** What stands for a dark copy here: it says which picture it is of, and how large it is. */
interface FakeDark {
  darkOf: string;
  width: number;
  height: number;
}

/** A darkener that makes nothing, and counts what it was asked for. */
function fakeDarkener(size?: { width: number; height: number }): { darken: (picture: DecodedPicture) => CanvasImageSource; asked: string[] } {
  const asked: string[] = [];
  const darken = (picture: DecodedPicture): CanvasImageSource => {
    const { dataURL } = fakeImageOf(picture);
    asked.push(dataURL);
    const dark: FakeDark = { darkOf: dataURL, width: size?.width ?? picture.width, height: size?.height ?? picture.height };
    return dark as unknown as CanvasImageSource;
  };
  return { darken, asked };
}

const darkOf = (look: PictureLook): string | undefined => (look.state === 'ready' ? (look.image as unknown as Partial<FakeDark>).darkOf : undefined);

// -------------------------------------------------------------------- looks

describe('what a picture looks like', () => {
  test('it is on its way until it is decoded, and then it is the decoded picture', async () => {
    const url = PNG(64, 48);
    const { view, decoder, readied } = board({ a: url });
    expect(view.look('a')).toEqual({ state: 'loading' });
    expect(decoder.calls).toEqual([url]);
    expect(view.naturalSize('a')).toBeNull();
    expect(readied()).toBe(0);

    await view.whenReady(['a']);
    const look = view.look('a');
    expect(look.state).toBe('ready');
    expect(fakeImageOf({ image: shownBy(look) as CanvasImageSource, width: 0, height: 0 })).toMatchObject({ fake: 'picture', dataURL: url, width: 64, height: 48 });
    expect(view.naturalSize('a')).toEqual({ width: 64, height: 48 });
    // The editor is told once, to paint again.
    expect(readied()).toBe(1);
  });

  test('a picture is decoded once, however many elements show it and however often it is asked for', async () => {
    const { view, decoder, readied } = board({ a: PNG(64, 48), b: urlOf(jpegBytes(40), 'image/jpeg') });
    const elements = [imageEl('a'), imageEl('a', { x: 200 }), imageEl('b', { x: 400 }), imageEl('a', { x: 600 })];
    const view1000 = { width: 1000, height: 600, dpr: 1, scrollX: 0, scrollY: 0, zoom: 1 };
    const options = { background: '#ffffff', grid: false, editingId: null, erasing: new Set<string>(), dark: false, pictures: view };
    const first = recorder();
    rendering.renderScene(first.ctx, rc, elements, view1000, options);
    rendering.renderScene(first.ctx, rc, elements, view1000, options);
    expect(decoder.calls).toHaveLength(2);
    expect(named(first, 'drawImage')).toEqual([]);

    await view.whenReady(['a', 'b', 'a']);
    void view.whenReady(['a']);
    view.look('a');
    view.look('a', true);
    const second = recorder();
    rendering.renderScene(second.ctx, rc, elements, view1000, options);
    expect(decoder.calls).toHaveLength(2);
    expect(readied()).toBe(2);
    // The three elements of the one picture are painted from the same decoded picture.
    const images = named(second, 'drawImage').map((call) => call.args[0]);
    expect(images).toHaveLength(4);
    expect(images[0]).toBe(shownBy(view.look('a')));
    expect(images[1]).toBe(images[0]);
    expect(images[3]).toBe(images[0]);
    expect(images[2]).toBe(shownBy(view.look('b')));
  });

  test('bytes that are no picture, or one of no size, or one too large to paint, cannot be shown', async () => {
    const { view, decoder, readied } = board({
      garbage: urlOf(brokenBytes(20), 'image/png'),
      empty: PNG(0, 0),
      huge: PNG(10_000, 5001),
      large: PNG(10_000, 5000),
    });
    for (const id of ['garbage', 'empty', 'huge', 'large']) expect(view.look(id).state).toBe('loading');
    await view.whenReady(['garbage', 'empty', 'huge', 'large']);
    expect(view.look('garbage')).toEqual({ state: 'broken' });
    expect(view.look('empty')).toEqual({ state: 'broken' });
    expect(view.look('huge')).toEqual({ state: 'broken' });
    // Fifty million pixels are still painted.
    expect(view.look('large').state).toBe('ready');
    expect(view.naturalSize('garbage')).toBeNull();
    expect(view.naturalSize('huge')).toBeNull();
    // That a picture cannot be shown is news too: its box is painted again, with what it says now.
    expect(readied()).toBe(4);
    // Asked again, on either canvas, it is not decoded again.
    view.look('garbage');
    view.look('garbage', true);
    expect(decoder.calls).toHaveLength(4);
  });

  test('a decoder that throws instead of rejecting leaves a picture that cannot be shown', async () => {
    const { view } = board({ a: PNG(8, 8) });
    view.decoder = () => {
      throw new Error('no decoder');
    };
    expect(view.look('a').state).toBe('loading');
    await expect(view.whenReady(['a'])).resolves.toBeUndefined();
    expect(view.look('a')).toEqual({ state: 'broken' });
  });

  test('a record of a kind this build does not show is never handed to the decoder', async () => {
    const { view, store, decoder, readied } = board({
      drawing: urlOf(svgText(40, 30), 'image/svg+xml'),
      // Said to be a PNG, and begins as a drawing in text does.
      liar: urlOf(svgText(40, 30), 'image/png'),
      text: 'data:text/plain;base64,aGVsbG8=',
    });
    for (const id of ['drawing', 'liar', 'text']) {
      expect(store.has(id)).toBe(true);
      expect(view.look(id)).toEqual({ state: 'broken' });
      expect(view.look(id, true)).toEqual({ state: 'broken' });
      expect(view.record(id)).toBeUndefined();
      expect(view.naturalSize(id)).toBeNull();
    }
    await view.whenReady(['drawing', 'liar', 'text']);
    expect(decoder.calls).toEqual([]);
    expect(readied()).toBe(0);
  });

  test('a picture the board has no bytes of is missing; one a journal only names is on its way', async () => {
    const { view, store, decoder } = board({ a: PNG(8, 8) }, ['named']);
    expect(view.look('nowhere')).toEqual({ state: 'missing' });
    expect(view.look('nowhere', true)).toEqual({ state: 'missing' });
    expect(view.look('named')).toEqual({ state: 'loading' });
    expect(view.look('named', true)).toEqual({ state: 'loading' });
    expect(view.record('named')).toBeUndefined();
    // Neither is waited for: there is nothing to decode.
    await view.whenReady(['nowhere', 'named']);
    expect(decoder.calls).toEqual([]);

    // Its bytes arrive (found in the spool or the file, or put in again): it is decoded like any other.
    const url = PNG(20, 10);
    store.add('named', { mimeType: 'image/png', dataURL: url });
    expect(view.look('named').state).toBe('loading');
    expect(decoder.calls).toEqual([url]);
    await view.whenReady(['named']);
    expect(view.look('named').state).toBe('ready');
    expect(view.record('named')).toEqual({ mimeType: 'image/png', dataURL: url });
  });

  test('whenReady waits for the pictures it is given, and for those only', async () => {
    const { view, decoder } = board({ a: PNG(8, 8), b: PNG(9, 9), bad: urlOf(brokenBytes(), 'image/png') });
    decoder.hold();
    let done = false;
    const waiting = view.whenReady(['a', 'bad']).then(() => (done = true));
    await turn();
    expect(done).toBe(false);
    // It has the pictures decoded itself: nothing need have painted them first. Not the one it was not given.
    expect(decoder.calls).toHaveLength(2);
    expect(view.look('a').state).toBe('loading');

    decoder.release();
    await waiting;
    expect(view.look('a').state).toBe('ready');
    expect(view.look('bad').state).toBe('broken');
    expect(decoder.calls).toHaveLength(2);
    // With nothing to wait for it is done at once.
    await expect(view.whenReady([])).resolves.toBeUndefined();
    await expect(view.whenReady(['a', 'a', 'bad'])).resolves.toBeUndefined();
  });

  test('what was decoded for one board is not shown on the next', async () => {
    const url = PNG(64, 48);
    const { view, store, decoder } = board({ a: url });
    await view.whenReady(['a']);
    const before = shownBy(view.look('a'));
    expect(view.look('a').state).toBe('ready');

    // The same file is put on screen again: the picture is decoded for it anew.
    store.replace(filesOf({ a: url }), ['a']);
    expect(view.look('a').state).toBe('loading');
    expect(view.naturalSize('a')).toBeNull();
    await view.whenReady(['a']);
    expect(decoder.calls).toEqual([url, url]);
    expect(shownBy(view.look('a'))).not.toBe(before);

    // A board without it: it is gone, though something was decoded under its id before.
    store.replace(NO_FILES, []);
    expect(view.look('a')).toEqual({ state: 'missing' });
    expect(view.naturalSize('a')).toBeNull();
  });
});

// ----------------------------------------------------------------- painting

describe('a picture on the canvas', () => {
  const image = { fake: 'picture' } as unknown as CanvasImageSource;
  /** A source that answers as it is told, and notes what it was asked. */
  function scripted(looks: Record<string, PictureLook>, asked: [string, boolean | undefined][] = []): PictureSource {
    return {
      look: (id, filtered) => {
        asked.push([id, filtered]);
        return looks[id] ?? { state: 'missing' };
      },
      record: () => undefined,
    };
  }

  test('one that is ready is drawn once over its box, turned with its element and as see-through', () => {
    const el = imageEl('a', { x: 40, y: 30, width: 200, height: 100, angle: Math.PI / 2, opacity: 50 });
    const recording = recorder();
    rendering.renderElement(recording.ctx, rc, el, { pictures: scripted({ a: { state: 'ready', image } }), alpha: 0.5 });

    expect(recording.calls).toHaveLength(1);
    const [call] = recording.calls;
    expect(call.name).toBe('drawImage');
    // Stretched over the whole box, whatever the picture's own shape.
    expect(call.args).toEqual([image, 0, 0, 200, 100]);
    expect(call.at.globalAlpha).toBe(0.25);
    expect(call.at.imageSmoothingEnabled).toBe(true);
    expect(call.at.imageSmoothingQuality).toBe('high');
    // A quarter turn about the centre (140, 80): the box's top left corner is at the top right now.
    const [left, top] = through(call.at.transform, 0, 0);
    expect(left).toBeCloseTo(190);
    expect(top).toBeCloseTo(-20);
    const [right, bottom] = through(call.at.transform, 200, 100);
    expect(right).toBeCloseTo(90);
    expect(bottom).toBeCloseTo(180);
    expect(recording.depth()).toBe(0);
  });

  test('the canvas says whether it is shown through the dark filter, and the picture is asked for accordingly', () => {
    const asked: [string, boolean | undefined][] = [];
    const pictures = scripted({ a: { state: 'ready', image } }, asked);
    const el = imageEl('a');
    rendering.renderElement(recorder().ctx, rc, el, { pictures });
    rendering.renderElement(recorder().ctx, rc, el, { pictures, filtered: true });
    const view = { width: 800, height: 600, dpr: 1, scrollX: 0, scrollY: 0, zoom: 1 };
    const options = { background: '#ffffff', grid: false, editingId: null, erasing: new Set<string>(), pictures };
    rendering.renderScene(recorder().ctx, rc, [el], view, { ...options, dark: true });
    rendering.renderScene(recorder().ctx, rc, [el], view, { ...options, dark: false });
    expect(asked).toEqual([
      ['a', false],
      ['a', true],
      ['a', true],
      ['a', false],
    ]);
  });

  test.each([
    ['loading', []],
    ['missing', ['图片丢失']],
    ['broken', ['无法显示']],
  ] as const)('one that is %s is a grey box in its place, and no picture is drawn', (state, words) => {
    const el = imageEl('a', { x: 10, y: 20, width: 240, height: 120 });
    const recording = recorder();
    rendering.renderElement(recording.ctx, rc, el, { pictures: scripted({ a: { state } }) });

    expect(named(recording, 'drawImage')).toEqual([]);
    const [ground] = named(recording, 'fillRect');
    expect(ground.args).toEqual([0, 0, 240, 120]);
    expect(ground.at.fillStyle).toBe('#e9ecef');
    expect(through(ground.at.transform, 0, 0)).toEqual([10, 20]);
    const [edge] = named(recording, 'strokeRect');
    expect(edge.args).toEqual([0.5, 0.5, 239, 119]);
    expect(edge.at.strokeStyle).toBe('#adb5bd');
    expect(edge.at.lineWidth).toBe(1);
    expect(edge.at.dash).toEqual([4, 4]);

    expect(textsOf(recording)).toEqual(words);
    for (const label of named(recording, 'fillText')) {
      expect(label.at.fillStyle).toBe('#868e96');
      expect(label.at.font).toMatch(/^14px /);
      // In the middle of the box, and cut off at its edge.
      expect(label.at.textAlign).toBe('center');
      expect(label.args[1]).toBe(120);
      expect(Math.abs((label.args[2] as number) - 60)).toBeLessThan(14);
      expect(label.at.clipped).toBe(true);
    }
    // What it set for itself is not left behind for the next element.
    expect(recording.depth()).toBe(0);
  });

  test('the words of the box are no taller than a third of it', () => {
    const recording = recorder();
    rendering.renderElement(recording.ctx, rc, imageEl('a', { width: 300, height: 24 }), { pictures: scripted({ a: { state: 'broken' } }) });
    const [label] = named(recording, 'fillText');
    expect(label.args[0]).toBe('无法显示');
    expect(label.at.font).toMatch(/^8px /);
  });

  test('without a source of pictures an image element is painted as missing', () => {
    const recording = recorder();
    rendering.renderElement(recording.ctx, rc, imageEl('a'));
    expect(named(recording, 'drawImage')).toEqual([]);
    expect(textsOf(recording)).toEqual(['图片丢失']);
  });

  test('a see-through box is see-through evenly: it is painted whole on a layer, which is copied once', () => {
    const target = recorder({ width: 500, height: 400 });
    const el = imageEl('a', { x: 10, y: 20, width: 240, height: 120, opacity: 40 });
    rendering.renderElement(target.ctx, rc, el, { pictures: scripted({ a: { state: 'missing' } }) });

    // Nothing of it goes onto the canvas piece by piece, the words over their ground.
    expect(named(target, 'fillRect')).toEqual([]);
    expect(named(target, 'fillText')).toEqual([]);
    const copies = named(target, 'drawImage');
    expect(copies).toHaveLength(1);
    expect(copies[0].at.globalAlpha).toBe(0.4);
    expect(copies[0].args.slice(1)).toEqual([0, 0, 240, 120, 10, 20, 240, 120]);
    const layer = recorderOf(copies[0].args[0] as HTMLCanvasElement);
    expect(textsOf(layer).at(-1)).toBe('图片丢失');
    expect(named(layer, 'fillRect').at(-1)!.at.globalAlpha).toBe(1);
  });

  test('a picture that cannot be drawn after all takes nothing else along', () => {
    const bad = { fake: 'picture', bad: true } as unknown as CanvasImageSource;
    const pictures = scripted({ bad: { state: 'ready', image: bad }, good: { state: 'ready', image } });
    const recording = recorder();
    const draw = recording.own.drawImage as (...args: unknown[]) => void;
    recording.own.drawImage = (...args: unknown[]) => {
      // What a canvas does when it is handed an `<img>` that did not decode.
      if (args[0] === bad) throw new DOMException('The image is in the broken state', 'InvalidStateError');
      draw(...args);
    };
    const elements = [imageEl('bad', { x: 0, y: 0 }), imageEl('good', { x: 300, y: 200, width: 50, height: 40 })];
    const view = { width: 800, height: 600, dpr: 1, scrollX: 0, scrollY: 0, zoom: 1 };
    const options = { background: '#ffffff', grid: false, editingId: null, erasing: new Set<string>(), dark: false, pictures };
    expect(() => rendering.renderScene(recording.ctx, rc, elements, view, options)).not.toThrow();

    // The element after it is painted, and where it belongs: nothing was left open.
    const images = named(recording, 'drawImage');
    expect(images).toHaveLength(1);
    expect(images[0].args).toEqual([image, 0, 0, 50, 40]);
    expect(through(images[0].at.transform, 0, 0)).toEqual([300, 200]);
    expect(recording.depth()).toBe(0);
  });

  test('a picture out of sight is not asked for, so nothing decodes it until something waits for it', async () => {
    const { view, decoder } = board({ far: PNG(64, 48) });
    const far = imageEl('far', { x: 5000, y: 5000 });
    const sceneView = { width: 800, height: 600, dpr: 1, scrollX: 0, scrollY: 0, zoom: 1 };
    rendering.renderScene(recorder().ctx, rc, [far], sceneView, { background: '#ffffff', grid: false, editingId: null, erasing: new Set<string>(), dark: false, pictures: view });
    expect(decoder.calls).toEqual([]);
    await view.whenReady(['far']);
    expect(decoder.calls).toHaveLength(1);
    expect(view.look('far').state).toBe('ready');
  });
});

// ---------------------------------------------------------------- dark mode

describe('the copy of a picture for the dark canvas', () => {
  test('it is made only when the dark canvas asks, in a turn of its own, and the picture is a grey box meanwhile', async () => {
    const url = PNG(64, 48);
    const { view, readied } = board({ a: url });
    const { darken, asked } = fakeDarkener();
    view.darkener = darken;
    await view.whenReady(['a']);
    const original = shownBy(view.look('a'));

    // The light canvas, and everything that is exported, never has one made.
    view.look('a');
    view.look('a', false);
    await turn();
    expect(asked).toEqual([]);

    expect(view.look('a', true)).toEqual({ state: 'loading' });
    expect(view.look('a', true)).toEqual({ state: 'loading' });
    // Not at once: whoever asked is in the middle of painting.
    expect(asked).toEqual([]);
    const before = readied();
    await turn();
    expect(asked).toEqual([url]);
    expect(readied()).toBe(before + 1);
    expect(darkOf(view.look('a', true))).toBe(url);

    // It is made once, and the light canvas still gets the picture itself.
    view.look('a', true);
    await turn();
    expect(asked).toHaveLength(1);
    expect(shownBy(view.look('a'))).toBe(original);
    expect(shownBy(view.look('a', false))).toBe(original);
  });

  test('a picture that is not decoded yet is on its way on the dark canvas too', async () => {
    const { view, decoder } = board({ a: PNG(64, 48) });
    const { darken, asked } = fakeDarkener();
    view.darkener = darken;
    decoder.hold();
    expect(view.look('a', true)).toEqual({ state: 'loading' });
    await turn();
    expect(asked).toEqual([]);
    decoder.release();
    await view.whenReady(['a']);
    expect(view.look('a', true)).toEqual({ state: 'loading' });
    await turn();
    expect(darkOf(view.look('a', true))).toBe(decoder.calls[0]);
  });

  test('copies are made one a turn, in the order they were asked for', async () => {
    const urls = { a: PNG(10, 10), b: PNG(20, 20), c: PNG(30, 30) };
    const { view, readied } = board(urls);
    const { darken, asked } = fakeDarkener();
    view.darkener = darken;
    await view.whenReady(['a', 'b', 'c']);
    const before = readied();
    for (const id of ['b', 'a', 'c']) expect(view.look(id, true).state).toBe('loading');

    await turn();
    expect(asked).toEqual([urls.b]);
    expect(readied()).toBe(before + 1);
    await turn();
    expect(asked).toEqual([urls.b, urls.a]);
    await turn();
    expect(asked).toEqual([urls.b, urls.a, urls.c]);
    expect(readied()).toBe(before + 3);
    for (const id of ['a', 'b', 'c'] as const) expect(darkOf(view.look(id, true))).toBe(urls[id]);
    await turn();
    expect(asked).toHaveLength(3);
  });

  const noCopy: [string, () => CanvasImageSource | null][] = [
    ['gives none', () => null],
    [
      'throws',
      () => {
        throw new Error('no canvas');
      },
    ],
  ];

  test.each(noCopy)('when making it %s, the picture itself is painted, and it is not tried again', async (_how, darkener) => {
    const { view, readied } = board({ a: PNG(64, 48) });
    let asked = 0;
    view.darkener = () => {
      asked++;
      return darkener();
    };
    await view.whenReady(['a']);
    const original = shownBy(view.look('a'));
    const before = readied();
    expect(view.look('a', true)).toEqual({ state: 'loading' });
    await turn();
    // Shown inverted by the filter, rather than not at all.
    expect(shownBy(view.look('a', true))).toBe(original);
    expect(readied()).toBe(before + 1);
    view.look('a', true);
    await turn();
    expect(asked).toBe(1);
  });

  test('a copy is not made for a picture that went out of sight, or off the board, before its turn', async () => {
    const urls = { a: PNG(10, 10), b: PNG(20, 20), c: PNG(30, 30) };
    const { view, store } = board(urls);
    const { darken, asked } = fakeDarkener();
    view.darkener = darken;
    await view.whenReady(['a', 'b', 'c']);
    for (const id of ['a', 'b', 'c']) view.look(id, true);
    await turn();
    expect(asked).toEqual([urls.a]);

    // The next paint shows only the first and the last: the one between has scrolled away.
    view.look('a', true);
    view.look('c', true);
    await turn();
    await turn();
    expect(asked).toEqual([urls.a, urls.c]);
    // Back in sight, it is asked for anew and made.
    expect(view.look('b', true)).toEqual({ state: 'loading' });
    await turn();
    expect(asked).toEqual([urls.a, urls.c, urls.b]);

    // Another board is put on screen while one of its pictures waits.
    const next = board({ d: PNG(40, 40) });
    const made = fakeDarkener();
    next.view.darkener = made.darken;
    await next.view.whenReady(['d']);
    next.view.look('d', true);
    next.store.replace(NO_FILES, []);
    await turn();
    expect(made.asked).toEqual([]);
    expect(store.has('a')).toBe(true);
  });

  /** Six pictures whose dark copies are 2048 x 2048: five of them are within what is kept, six are not. */
  async function sixLarge(): Promise<{ view: PictureView; asked: string[]; ids: string[] }> {
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    const { view } = board(Object.fromEntries(ids.map((id, i) => [id, PNG(3000, 3000, i + 1)])));
    const { darken, asked } = fakeDarkener({ width: 2048, height: 2048 });
    view.darkener = darken;
    await view.whenReady(ids);
    return { view, asked, ids };
  }

  test('the copies kept are within 24 million pixels: the one painted longest ago makes room', async () => {
    const { view, asked, ids } = await sixLarge();
    // Five paints, each showing one more picture than the last.
    for (let shown = 1; shown <= 5; shown++) {
      for (const id of ids.slice(0, shown)) view.look(id, true);
      await turn();
    }
    expect(asked).toHaveLength(5);
    // Then four paints that leave out one more each time, from the first on.
    for (let from = 1; from <= 4; from++) {
      for (const id of ids.slice(from, 5)) expect(view.look(id, true).state).toBe('ready');
      await turn();
    }
    expect(asked).toHaveLength(5);

    // A sixth is painted, alone: the first, painted longest ago, gives way, and no other.
    expect(view.look('p6', true).state).toBe('loading');
    await turn();
    expect(asked).toHaveLength(6);
    expect(view.look('p6', true).state).toBe('ready');
    await turn();
    for (const id of ['p2', 'p3', 'p4', 'p5']) expect(view.look(id, true).state, id).toBe('ready');
    await turn();
    expect(asked).toHaveLength(6);
    // Painted again, it is made again.
    expect(view.look('p1', true).state).toBe('loading');
    await turn();
    expect(asked).toHaveLength(7);
    expect(view.look('p1', true).state).toBe('ready');
  });

  test('what one paint shows is never dropped for one another of it shows, and goes once it is out of sight', async () => {
    const { view, asked, ids } = await sixLarge();
    for (const id of ids) expect(view.look(id, true).state).toBe('loading');
    for (let i = 0; i < 6; i++) await turn();
    expect(asked).toHaveLength(6);
    // All six are in sight: dropping one would have it made again on the next paint, and another dropped for it.
    for (let paint = 0; paint < 3; paint++) {
      for (const id of ids) expect(view.look(id, true).state, id).toBe('ready');
      await turn();
    }
    expect(asked).toHaveLength(6);

    // A paint that shows the last one only: of the others, no more are kept than there is room for.
    expect(view.look('p6', true).state).toBe('ready');
    await turn();
    const kept = ids.filter((id) => view.look(id, true).state === 'ready');
    expect(kept).toHaveLength(5);
    expect(kept).toContain('p6');
  });

  test('a copy that made room, or whose picture left the board, gives up its pixels there and then', async () => {
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    const { view, store } = board(Object.fromEntries(ids.map((id, i) => [id, PNG(3000, 3000, i + 1)])));
    const made: HTMLCanvasElement[] = [];
    view.darkener = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 2048;
      canvas.height = 2048;
      made.push(canvas);
      return canvas;
    };
    await view.whenReady(ids);
    // Held on to, so that it is the view that lets go of what it kept for them, not the collector.
    const entries = ids.map((id) => store.entry(id));
    // Six paints of one picture each.
    for (const id of ids) {
      view.look(id, true);
      await turn();
    }
    expect(made.map((canvas) => [canvas.width, canvas.height])).toEqual([[0, 0], ...ids.slice(1).map(() => [2048, 2048])]);

    // Another board: when its first copy is made, those of the last one go.
    store.replace(filesOf({ q: PNG(10, 10) }), ['q']);
    await view.whenReady(['q']);
    view.look('q', true);
    await turn();
    expect(made.map((canvas) => canvas.width)).toEqual([0, 0, 0, 0, 0, 0, 2048]);
    expect(view.look('q', true)).toEqual({ state: 'ready', image: made[6] });
    expect(entries).toHaveLength(6);
  });
});

describe('how a picture is made ready for the dark filter', () => {
  const channels = (color: string): number[] => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
  const hex = (rgb: ArrayLike<number>): string => `#${[0, 1, 2].map((i) => rgb[i].toString(16).padStart(2, '0')).join('')}`;
  /** One pixel of `color`, made ready. */
  function prepared(color: string, alpha = 255): Uint8ClampedArray {
    const pixel = Uint8ClampedArray.from([...channels(color), alpha]);
    toDarkPreimage(pixel);
    return pixel;
  }

  test.each([
    '#000000',
    '#ffffff',
    '#ff0000',
    '#00ff00',
    '#0000ff',
    '#808080',
    '#121212',
    '#ededed',
    '#567d46',
    '#e0ac69',
    '#87ceeb',
    '#1971c2',
    '#f08c00',
    '#2f9e44',
  ])('%s is painted as the colour the filter shows as it, the one a note of that colour is painted in', (color) => {
    expect(hex(prepared(color))).toBe(beforeDarkFilter(color));
  });

  test('over the whole range it is that colour, to the rounding of a byte', () => {
    for (let r = 0; r <= 255; r += 17) {
      for (let g = 0; g <= 255; g += 17) {
        for (let b = 0; b <= 255; b += 17) {
          const color = hex([r, g, b]);
          const wanted = channels(beforeDarkFilter(color));
          const got = prepared(color);
          for (const i of [0, 1, 2]) expect(Math.abs(got[i] - wanted[i]), color).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  test('what the filter can show comes through it as itself', () => {
    // Greys between the filter's darkest and lightest, and colours that are not vivid.
    for (const color of ['#808080', '#1e1e1e', '#dddddd', '#567d46', '#2f9e44', '#8a6f5b', '#4b6584']) {
      const shown = channels(throughDarkFilter(hex(prepared(color))));
      for (const [i, channel] of channels(color).entries()) expect(Math.abs(shown[i] - channel), color).toBeLessThanOrEqual(1);
    }
    // What it cannot is as near as it gets: black and white come out as the dark canvas's own ends.
    expect(throughDarkFilter(hex(prepared('#000000')))).toBe('#121212');
    expect(throughDarkFilter(hex(prepared('#ffffff')))).toBe('#ededed');
  });

  test('every pixel is changed, and how see-through it is, is not', () => {
    const pixels = Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 128, 86, 125, 70, 0, 128, 128, 128, 7]);
    toDarkPreimage(pixels);
    expect([...pixels]).toEqual([0, 0, 0, 255, 255, 255, 255, 128, 114, 159, 95, 0, 127, 127, 127, 7]);
  });

  /** A context for the canvas a copy is made on: it hands out `data` as what was drawn, and notes what is put back. */
  function copyContext(data: Uint8ClampedArray, own: Record<string, unknown> = {}) {
    const calls: { name: string; args: unknown[] }[] = [];
    const context = {
      drawImage: (...args: unknown[]) => void calls.push({ name: 'drawImage', args }),
      getImageData: (...args: unknown[]) => {
        calls.push({ name: 'getImageData', args });
        return { data };
      },
      putImageData: (...args: unknown[]) => void calls.push({ name: 'putImageData', args: [[...(args[0] as { data: Uint8ClampedArray }).data], ...args.slice(1)] }),
      ...own,
    };
    return { context, calls };
  }

  /** Runs `darkCopy` with canvases whose context is `context`. */
  function copyWith(context: object | null, picture: DecodedPicture): HTMLCanvasElement | null {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => context) as never;
    try {
      return darkCopy(picture);
    } finally {
      HTMLCanvasElement.prototype.getContext = getContext;
    }
  }

  const image = { fake: 'picture' } as unknown as CanvasImageSource;

  test('the copy is the picture drawn on a canvas of its own and its pixels made ready', () => {
    const { context, calls } = copyContext(Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 128]));
    const copy = copyWith(context, { image, width: 300, height: 200 });
    expect(copy).toBeInstanceOf(HTMLCanvasElement);
    expect([copy!.width, copy!.height]).toEqual([300, 200]);
    expect(calls).toEqual([
      { name: 'drawImage', args: [image, 0, 0, 300, 200] },
      { name: 'getImageData', args: [0, 0, 300, 200] },
      { name: 'putImageData', args: [[0, 0, 0, 255, 255, 255, 255, 128], 0, 0] },
    ]);
  });

  test('a large picture gets a smaller copy, 2048 pixels on its longer side, in its own shape', () => {
    const wide = copyContext(new Uint8ClampedArray(4));
    const copy = copyWith(wide.context, { image, width: 4096, height: 1024 });
    expect([copy!.width, copy!.height]).toEqual([2048, 512]);
    expect(wide.calls[0].args).toEqual([image, 0, 0, 2048, 512]);

    const tall = copyWith(copyContext(new Uint8ClampedArray(4)).context, { image, width: 1000, height: 3000 });
    expect([tall!.width, tall!.height]).toEqual([683, 2048]);
    // Never larger than the picture, and never without a pixel.
    const small = copyWith(copyContext(new Uint8ClampedArray(4)).context, { image, width: 2048, height: 2048 });
    expect([small!.width, small!.height]).toEqual([2048, 2048]);
    const sliver = copyWith(copyContext(new Uint8ClampedArray(4)).context, { image, width: 30_000, height: 3 });
    expect([sliver!.width, sliver!.height]).toEqual([2048, 1]);
  });

  test('there is none without a canvas to make it on, or when the canvas cannot be read back', () => {
    expect(copyWith(null, { image, width: 300, height: 200 })).toBeNull();
    const tainted = copyContext(new Uint8ClampedArray(4), {
      getImageData: () => {
        throw new DOMException('The canvas has been tainted by cross-origin data', 'SecurityError');
      },
    });
    expect(copyWith(tainted.context, { image, width: 300, height: 200 })).toBeNull();
    expect(tainted.calls.map((call) => call.name)).toEqual(['drawImage']);
    const undrawable = copyContext(new Uint8ClampedArray(4), {
      drawImage: () => {
        throw new DOMException('The image is in the broken state', 'InvalidStateError');
      },
    });
    expect(copyWith(undrawable.context, { image, width: 300, height: 200 })).toBeNull();
    expect(copyWith(copyContext(new Uint8ClampedArray(4)).context, { image, width: 0, height: 200 })).toBeNull();
  });

  test('a view that is given no other darkener makes its copies this way', async () => {
    const { view } = board({ a: PNG(64, 48) });
    await view.whenReady(['a']);
    const original = shownBy(view.look('a'));
    view.look('a', true);
    // The canvases of these tests cannot be read back: there is no copy, and the picture is painted as it is.
    await turn();
    expect(shownBy(view.look('a', true))).toBe(original);
  });
});

// ---------------------------------------------------------------- exporting

describe('pictures in what is exported', () => {
  const OPTIONS = { background: null, padding: 10, scale: 1 };
  const parse = (svg: string): Document => new DOMParser().parseFromString(svg, 'image/svg+xml');

  test('an SVG holds the picture as it is stored, once, stretched over the box of its element', async () => {
    const url = PNG(64, 48, 300);
    const { view } = board({ a: url });
    await view.whenReady(['a']);
    const el = imageEl('a', { x: 40, y: 30, width: 200, height: 100, angle: Math.PI / 2, opacity: 50 });
    const svg = exporting.renderToSvg([el], { ...OPTIONS, pictures: view });

    const images = parse(svg).querySelectorAll('image');
    expect(images).toHaveLength(1);
    const [image] = images;
    expect(image.getAttribute('xlink:href')).toBe(url);
    expect(image.getAttribute('preserveAspectRatio')).toBe('none');
    expect(['x', 'y', 'width', 'height'].map((name) => image.getAttribute(name))).toEqual(['0', '0', '200', '100']);
    // Under the old name only, which is declared: the bytes are in the file once.
    expect(image.getAttribute('href')).toBeNull();
    expect(svg.split(url)).toHaveLength(2);
    expect(svg).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"');
    // Turned and see-through by the group every element has, not once more.
    const group = image.parentElement!;
    expect(group.getAttribute('transform')).toContain('rotate(90)');
    expect(group.getAttribute('opacity')).toBe('0.5');
    expect(image.getAttribute('transform')).toBeNull();
    expect(image.getAttribute('opacity')).toBeNull();
    // No grey box with it.
    expect(parse(svg).querySelectorAll('rect')).toHaveLength(0);
  });

  test('an SVG holds a picture that has not been painted yet all the same', () => {
    const url = PNG(64, 48);
    const { view, decoder } = board({ a: url });
    decoder.hold();
    const svg = exporting.renderToSvg([imageEl('a')], { ...OPTIONS, pictures: view });
    expect(parse(svg).querySelector('image')!.getAttribute('xlink:href')).toBe(url);
    decoder.release();
  });

  test('a character among the bytes that a decoder skips and XML cannot hold does not get into an SVG', () => {
    const clean = PNG(64, 48, 60);
    const { view, decoder } = board({ a: `${clean.slice(0, 60)}\f${clean.slice(60)}` });
    decoder.hold();
    const svg = exporting.renderToSvg([imageEl('a')], { ...OPTIONS, pictures: view });
    expect(svg).not.toContain('\f');
    expect(parse(svg).querySelector('image')!.getAttribute('xlink:href')).toBe(clean);
    decoder.release();
  });

  test.each([
    ['of which the board has no bytes', 'gone', '图片丢失'],
    ['of a kind that is kept and not shown', 'drawing', '无法显示'],
    ['whose bytes are no picture', 'garbage', '无法显示'],
    ['that a journal only names', 'named', null],
  ] as const)('in an SVG a picture %s is a grey box', async (_which, id, words) => {
    const { view } = board({ drawing: urlOf(svgText(40, 30), 'image/svg+xml'), garbage: urlOf(brokenBytes(20), 'image/png') }, ['named']);
    await view.whenReady(['drawing', 'garbage']);
    const el = imageEl(id, { width: 240, height: 120 });
    const svg = exporting.renderToSvg([el], { ...OPTIONS, pictures: view });
    const doc = parse(svg);

    expect(doc.querySelectorAll('image')).toHaveLength(0);
    expect(svg).not.toContain('base64');
    expect(svg).not.toContain('xlink');
    const [box] = doc.querySelectorAll('rect');
    expect(box.getAttribute('fill')).toBe('#e9ecef');
    expect(box.getAttribute('stroke')).toBe('#adb5bd');
    expect(box.getAttribute('stroke-dasharray')).toBe('4 4');
    expect(['x', 'y', 'width', 'height'].map((name) => box.getAttribute(name))).toEqual(['0.5', '0.5', '239', '119']);
    const labels = [...doc.querySelectorAll('text')];
    expect(labels.map((label) => label.textContent)).toEqual(words ? [words] : []);
    for (const label of labels) {
      expect(label.getAttribute('fill')).toBe('#868e96');
      expect(label.getAttribute('font-size')).toBe('14');
      expect(label.getAttribute('text-anchor')).toBe('middle');
      expect(label.getAttribute('x')).toBe('120');
      // Cut off at the box it stands in: it lies in a drawing of its own, of that size.
      const frame = label.parentElement!;
      expect(frame.tagName).toBe('svg');
      expect([frame.getAttribute('width'), frame.getAttribute('height')]).toEqual(['240', '120']);
    }
  });

  test('without a source of pictures an SVG shows an image element as missing, and a drawing without pictures is as it was', () => {
    const svg = exporting.renderToSvg([imageEl('a')], OPTIONS);
    expect(parse(svg).querySelectorAll('image')).toHaveLength(0);
    expect(parse(svg).querySelector('text')!.textContent).toBe('图片丢失');
    expect(exporting.renderToSvg([], OPTIONS)).not.toContain('xlink');
  });

  test('a PNG is painted from the pictures as they are, never from their dark copies', async () => {
    const { view } = board({ a: PNG(64, 48) });
    const { darken, asked } = fakeDarkener();
    view.darkener = darken;
    await view.whenReady(['a']);
    const el = imageEl('a', { x: 40, y: 30, width: 200, height: 100 });
    const canvas = exporting.renderToCanvas([el, imageEl('gone', { x: 400, y: 30 })], { background: '#ffffff', padding: 10, scale: 2, pictures: view });

    const recording = recorderOf(canvas);
    const images = named(recording, 'drawImage');
    expect(images).toHaveLength(1);
    expect(images[0].args).toEqual([shownBy(view.look('a')), 0, 0, 200, 100]);
    // At twice the size, the padding kept clear.
    expect(through(images[0].at.transform, 0, 0)).toEqual([20, 20]);
    expect(through(images[0].at.transform, 200, 100)).toEqual([420, 220]);
    expect(textsOf(recording)).toEqual(['图片丢失']);
    await turn();
    expect(asked).toEqual([]);
  });

  describe('from the app', () => {
    let editor: Editor;
    let decoder: FakeDecoder;
    let downloads: Blob[];
    /** Pictures drawn onto a canvas other than the app's own: onto what is being exported. */
    const exported = (): unknown[][] => drawn.filter(({ onto }) => onto !== editor.staticCanvas).map(({ args }) => args);
    const urlsOf = (draws: unknown[][]): (string | undefined)[] => draws.map(([image]) => (image as Partial<FakeImage>).dataURL);

    beforeAll(async () => {
      const { Editor } = await import('../src/editor');
      const stage = document.createElement('div');
      document.body.append(stage);
      // A stage with a size, so that the editor has a canvas to paint the drawing on.
      Object.defineProperties(stage, { clientWidth: { value: 1600 }, clientHeight: { value: 1200 } });
      editor = new Editor(stage);
    });

    beforeEach(() => {
      decoder = fakeDecoder();
      editor.pictureView.decoder = decoder;
      editor.pictureView.darkener = fakeDarkener().darken;
      editor.store.setApp({ theme: 'light' });
      downloads = [];
      vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
        downloads.push(blob as Blob);
        return 'blob:exported';
      });
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    });

    /** Puts a board with these pictures on screen. */
    function open(elements: SceneElement[], pictures: Record<string, string>, lacking: readonly string[] = []): void {
      editor.loadScene(elements, { fileName: '画板.inkboard', files: filesOf(pictures, lacking) });
    }

    test('the board paints a picture once it is decoded, and in dark mode its dark copy', async () => {
      const url = PNG(64, 48);
      const el = imageEl('a', { width: 200, height: 100 });
      decoder.hold();
      open([el], { a: url });
      await frame();
      expect(drawn).toEqual([]);

      decoder.release();
      await editor.pictureView.whenReady(['a']);
      // The view says so, and the editor paints again without the drawing having changed.
      await frame();
      await frame();
      const light = drawn.filter(({ onto }) => onto === editor.staticCanvas);
      expect(light.length).toBeGreaterThan(0);
      expect(light.at(-1)!.args).toEqual([shownBy(editor.pictureView.look('a')), 0, 0, 200, 100]);
      expect((light.at(-1)!.args[0] as Partial<FakeImage>).dataURL).toBe(url);

      drawn = [];
      editor.store.setApp({ theme: 'dark' });
      // A paint that asks for the copy, a turn in which it is made, a paint that shows it.
      await frame();
      await turn();
      await frame();
      await frame();
      const dark = drawn.filter(({ onto }) => onto === editor.staticCanvas);
      expect(dark.length).toBeGreaterThan(0);
      expect(dark.at(-1)!.args).toEqual([shownBy(editor.pictureView.look('a', true)), 0, 0, 200, 100]);
      expect((dark.at(-1)!.args[0] as Partial<FakeDark>).darkOf).toBe(url);
      // Never the picture as it is: the filter would show it inverted.
      expect(dark.every(({ args }) => (args[0] as Partial<FakeDark>).darkOf === url)).toBe(true);
    });

    test('saving a PNG waits for the pictures, then paints them, also in dark mode as they are', async () => {
      const url = PNG(64, 48);
      editor.store.setApp({ theme: 'dark' });
      decoder.hold();
      open([imageEl('a', { width: 200, height: 100 })], { a: url });
      const saving = io.exportImage(editor, 'png', { background: '#ffffff', padding: 24, scale: 2 });
      await frame();
      await turn();
      // Nothing is painted for the file, let alone saved, while its picture is not decoded.
      expect(exported()).toEqual([]);
      expect(downloads).toEqual([]);

      decoder.release();
      await saving;
      expect(urlsOf(exported())).toEqual([url]);
      expect(exported()[0].slice(1)).toEqual([0, 0, 200, 100]);
      expect(downloads).toHaveLength(1);
      expect(downloads[0].type).toBe('image/png');
      expect(toasted()).toBeNull();
    });

    test('saving an SVG waits for the pictures too, and holds them', async () => {
      const url = PNG(64, 48, 100);
      decoder.hold();
      open([imageEl('a')], { a: url });
      const saving = io.exportImage(editor, 'svg', OPTIONS, false);
      await frame();
      await turn();
      expect(downloads).toEqual([]);

      decoder.release();
      await saving;
      expect(downloads).toHaveLength(1);
      expect(downloads[0].type).toBe('image/svg+xml');
      const images = parse(await downloads[0].text()).querySelectorAll('image');
      expect(images).toHaveLength(1);
      expect(images[0].getAttribute('xlink:href')).toBe(url);
      expect(toasted()).toBeNull();
    });

    test.each(['png', 'svg'] as const)('saving a %s says how many pictures are grey boxes in it', async (format) => {
      open(
        [imageEl('good'), imageEl('good', { x: 200 }), imageEl('gone', { x: 400 }), imageEl('garbage', { x: 600 }), imageEl('garbage', { x: 800 }), imageEl('named', { x: 1000 })],
        { good: PNG(64, 48), garbage: urlOf(brokenBytes(20), 'image/png') },
        ['named'],
      );
      await io.exportImage(editor, format, OPTIONS, false);
      expect(downloads).toHaveLength(1);
      // Pictures, not elements: the one that is gone, the one that is no picture, the one not taken back yet.
      expect(toasted()).toBe('有 3 张图片无法显示，导出中以占位框代替');
      if (format === 'png') expect(urlsOf(exported())).toEqual([PNG(64, 48), PNG(64, 48)]);
      else expect(parse(await downloads[0].text()).querySelectorAll('image')).toHaveLength(2);
    });

    test('only the pictures of what is exported count: the selection, when there is one', async () => {
      const good = imageEl('good');
      open([good, imageEl('gone', { x: 400 })], { good: PNG(64, 48) });
      editor.store.select([good.id]);
      await io.exportImage(editor, 'png', OPTIONS);
      expect(downloads).toHaveLength(1);
      expect(toasted()).toBeNull();
    });

    test('pictures handed to an export are the ones it shows', async () => {
      open([imageEl('a', { width: 200, height: 100 })], { a: PNG(64, 48) });
      const other = { fake: 'picture', dataURL: 'another' } as unknown as CanvasImageSource;
      const pictures: PictureSource = { look: () => ({ state: 'ready', image: other }), record: () => undefined };
      await io.exportImage(editor, 'png', { ...OPTIONS, pictures });
      expect(exported()).toEqual([[other, 0, 0, 200, 100]]);
      expect(toasted()).toBeNull();
    });

    /** A clipboard that takes what it is given as a browser does: it waits for the picture it was promised. */
    function fakeClipboard(): { written: Blob[]; writes: () => number } {
      const written: Blob[] = [];
      let writes = 0;
      vi.stubGlobal(
        'ClipboardItem',
        class {
          constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
        },
      );
      const write = async (items: { items: Record<string, Blob | Promise<Blob>> }[]): Promise<void> => {
        writes++;
        for (const item of items) written.push(await item.items['image/png']);
      };
      Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true });
      return { written, writes: () => writes };
    }

    test('copying as PNG hands the clipboard its promise at once, and paints once the pictures are decoded', async () => {
      const url = PNG(64, 48);
      const clipboard = fakeClipboard();
      decoder.hold();
      open([imageEl('a', { width: 200, height: 100 })], { a: url });
      const copying = io.copyImage(editor, { background: '#ffffff', padding: 24, scale: 2 });
      // Within the click that asked for it: a write begun later, after a wait, is refused by the webview.
      expect(clipboard.writes()).toBe(1);
      await frame();
      await turn();
      expect(exported()).toEqual([]);
      expect(clipboard.written).toEqual([]);
      expect(toasted()).toBeNull();

      decoder.release();
      await copying;
      expect(urlsOf(exported())).toEqual([url]);
      expect(clipboard.written).toHaveLength(1);
      expect(toasted()).toBe('图片已复制到剪贴板');
    });

    test('copying as PNG says how many pictures are grey boxes in it', async () => {
      const clipboard = fakeClipboard();
      open([imageEl('good'), imageEl('gone', { x: 400 }), imageEl('drawing', { x: 800 })], { good: PNG(64, 48), drawing: urlOf(svgText(40, 30), 'image/svg+xml') });
      await io.copyImage(editor, OPTIONS);
      expect(clipboard.written).toHaveLength(1);
      expect(toasted()).toBe('有 2 张图片无法显示，导出中以占位框代替');
    });

    test('a clipboard that refuses is said as before', async () => {
      vi.stubGlobal(
        'ClipboardItem',
        class {
          constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
        },
      );
      Object.defineProperty(navigator, 'clipboard', { value: { write: () => Promise.reject(new Error('denied')) }, configurable: true });
      open([imageEl('gone')], {});
      await io.copyImage(editor, OPTIONS);
      expect(toasted()).toBe('无法写入剪贴板，请改用“保存 PNG”');
    });
  });
});
