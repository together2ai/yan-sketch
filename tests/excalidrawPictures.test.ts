// @vitest-environment happy-dom
/**
 * Pictures between here and Excalidraw, and on the clipboard: which image
 * elements of a foreign drawing become pictures, what comes along as
 * their bytes and what has to be made first, how a picture is sent there,
 * and how a copied selection carries its pictures back.
 *
 * Nothing here decodes a picture. The bytes only begin as files of their
 * kind do (picture.helpers.ts).
 */

import { beforeAll, describe, expect, test } from 'vitest';
import { DESKTOP_LIMITS, SMALL_LIMITS, type PictureRecord } from '../src/pictures';
import type { ImageElement, LinearElement, Pt, SceneElement } from '../src/types';
import { PNG_1X1, PNG_HEAD_BYTES, bmpBytes, gifBytes, imageEl, jpegBytes, pngBytes, svgText, urlOf, webpBytes } from './picture.helpers';

type Elements = typeof import('../src/elements');
type Interop = typeof import('../src/interop');
type ImportResult = ReturnType<Interop['fromExcalidraw']>;

let elements: Elements;
let interop: Interop;

beforeAll(async () => {
  // Every character is half the font size wide: nothing here depends on how text measures.
  HTMLCanvasElement.prototype.getContext = (() => {
    const state: Record<string, unknown> = { font: '10px sans-serif' };
    state.measureText = (line: string) => ({ width: [...line].length * 5 });
    return new Proxy(state, { get: (target, key: string) => (key in target ? target[key] : () => undefined) });
  }) as never;
  (globalThis as { Path2D?: unknown }).Path2D ??= class {};
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  elements = await import('../src/elements');
  interop = await import('../src/interop');
});

/** Ids as Excalidraw gives its files: forty hex digits. */
const ID_A = 'a'.repeat(40);
const ID_B = 'b'.repeat(40);
const ID_C = 'c'.repeat(40);

/** 234 bytes: a whole number of groups, so its base64 has no padding. */
const PNG = urlOf(pngBytes(640, 480, 201), 'image/png');
const PNG_BODY = PNG.slice(PNG.indexOf(',') + 1);
const JPEG = urlOf(jpegBytes(60), 'image/jpeg');
const SVG = urlOf(svgText(300, 150), 'image/svg+xml');

/** An image element as Excalidraw writes it. */
const image = (id: string, fileId: unknown, more: Record<string, unknown> = {}) => ({
  id,
  type: 'image',
  x: 10,
  y: 20,
  width: 200,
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
  seed: 7,
  version: 3,
  isDeleted: false,
  boundElements: null,
  link: null,
  locked: false,
  fileId,
  status: 'saved',
  scale: [1, 1],
  crop: null,
  ...more,
});

/** A record of Excalidraw's `files`. */
const record = (id: string, dataURL: unknown, mimeType = 'image/png') => ({ id, mimeType, dataURL, created: 1_700_000_000_000, lastRetrieved: 1_700_000_000_001 });

/** What a drawing looks like once it has been a file or the clipboard: plain data. */
const asData = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const fileIds = (result: ImportResult): string[] => result.elements.map((el) => (el as ImageElement).fileId);
/** That nothing was taken of an image: no element, no bytes, and it is counted. */
const expectDropped = (result: ImportResult, what: string): void => {
  expect(result.elements, what).toEqual([]);
  expect(result.files.size, what).toBe(0);
  expect(result.unmade, what).toEqual([]);
  expect(result.dropped, what).toBe(1);
  expect(result.skipped, what).toBe(0);
};

const ends = (line: LinearElement): [Pt, Pt] => {
  const points = elements.scenePoints(line);
  return [points[0], points[points.length - 1]];
};
const arrowOf = (drawing: readonly SceneElement[]): LinearElement => drawing.find((el): el is LinearElement => el.type === 'arrow')!;

describe('an Excalidraw image with its file', () => {
  test('becomes a picture element in its box, and its bytes come along as they are', () => {
    const result = interop.fromExcalidraw([image('pic', ID_A, { angle: 0.5, opacity: 60, backgroundColor: '#ffc9c9' })], { [ID_A]: record(ID_A, PNG) });
    expect(result.elements).toEqual([
      {
        id: 'pic',
        type: 'image',
        fileId: ID_A,
        x: 10,
        y: 20,
        width: 200,
        height: 100,
        angle: 0.5,
        strokeColor: 'transparent',
        // A picture has no fill, whatever the file says.
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 2,
        strokeStyle: 'solid',
        roughness: 1,
        opacity: 60,
        roundness: 'sharp',
        seed: 7,
        groupIds: [],
      },
    ]);
    expect(result.files).toEqual(new Map([[ID_A, { mimeType: 'image/png', dataURL: PNG }]]));
    expect(result).toMatchObject({ skipped: 0, dropped: 0, unmade: [] });
  });

  test('is taken as it is in each kind that is stored, and the kind is what the bytes are', () => {
    const kinds: [string, Uint8Array][] = [
      ['image/png', pngBytes(10, 10, 50)],
      ['image/jpeg', jpegBytes(50)],
      ['image/gif', gifBytes(10, 10, 50)],
      ['image/webp', webpBytes(10, 10, 50)],
    ];
    for (const [kind, bytes] of kinds) {
      const dataURL = urlOf(bytes, kind);
      const result = interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, dataURL, kind) });
      expect(result.files, kind).toEqual(new Map([[ID_A, { mimeType: kind, dataURL }]]));
      expect(fileIds(result), kind).toEqual([ID_A]);
      expect(result, kind).toMatchObject({ dropped: 0, unmade: [] });
    }
    // A JPEG that says it is a PNG, in a record that says something else again: stored as the JPEG it is, its text to the letter.
    const mislabelled = urlOf(jpegBytes(50), 'image/png');
    const result = interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, mislabelled, 'text/html') });
    expect(result.files).toEqual(new Map([[ID_A, { mimeType: 'image/jpeg', dataURL: mislabelled }]]));
    // A real picture, padded as base64 is.
    expect(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, PNG_1X1) }).files.get(ID_A)).toEqual({ mimeType: 'image/png', dataURL: PNG_1X1 });
  });

  test('is shown by every element that names it, and its bytes are there once', () => {
    const scene = [image('one', ID_A), image('two', ID_A, { x: 400 }), image('three', ID_B, { y: 400 })];
    const result = interop.fromExcalidraw(scene, { [ID_A]: record(ID_A, PNG), [ID_B]: record(ID_B, JPEG, 'image/jpeg') });
    expect(fileIds(result)).toEqual([ID_A, ID_A, ID_B]);
    expect(result.files).toEqual(
      new Map([
        [ID_A, { mimeType: 'image/png', dataURL: PNG }],
        [ID_B, { mimeType: 'image/jpeg', dataURL: JPEG }],
      ]),
    );
    expect(result).toMatchObject({ dropped: 0, unmade: [], skipped: 0 });
  });

  test('that was deleted there is nothing here, and is not counted', () => {
    const result = interop.fromExcalidraw([image('gone', ID_A, { isDeleted: true })], { [ID_A]: record(ID_A, PNG) });
    expect(result).toEqual({ elements: [], skipped: 0, files: new Map(), unmade: [], dropped: 0 });
  });

  test('gets a box no side of which is under the smallest a picture has, about the centre it had', () => {
    const one = (more: Record<string, unknown>) => interop.fromExcalidraw([image('pic', ID_A, more)], { [ID_A]: record(ID_A, PNG) }).elements[0];
    expect(one({ x: 10, y: 20, width: 2, height: 1 })).toMatchObject({ x: 3, y: 16.5, width: 16, height: 8 });
    expect(one({ x: 0, y: 0, width: 0, height: 0 })).toMatchObject({ x: -4, y: -4, width: 8, height: 8 });
    // Drawn from its far corner.
    expect(one({ x: 100, y: 100, width: -50, height: -20 })).toMatchObject({ x: 50, y: 80, width: 50, height: 20 });
  });

  test('is read again as it is once it is written as an element of ours', () => {
    const odd: object[] = [
      image('pic', ID_A, { x: 10, y: 20, width: 2, height: 1 }),
      image('pic', ID_A, { x: 100, y: 100, width: -50, height: -20, angle: 1 }),
      image('pic', ID_A, { x: 0, y: 0, width: 0, height: 0 }),
      image('pic', ID_A, { x: 1e12, y: -1e12, width: 3e9, height: 5 }),
      image('pic', ID_A, { x: -1e9, y: 1e9, width: 1, height: 1 }),
      // A corner that lands within a hair of nothing once the box is grown about its centre.
      image('pic', ID_A, { x: 0.1 + 0.2, y: 0.1 + 0.2, width: 7.4, height: 7.4 }),
      image('pic', ID_B, { crop: { x: 0, y: 0, width: 5, height: 5, naturalWidth: 10, naturalHeight: 10 } }),
      { type: 'image', fileId: ID_A },
    ];
    for (const item of odd) {
      const { elements: imported } = interop.fromExcalidraw([item], { [ID_A]: record(ID_A, PNG), [ID_B]: record(ID_B, PNG) });
      expect(imported, JSON.stringify(item)).toHaveLength(1);
      const [el] = imported;
      expect(interop.restoreElements(asData(imported)), JSON.stringify(item)).toEqual(imported);
      expect(Math.min(el.width, el.height), JSON.stringify(item)).toBeGreaterThanOrEqual(8);
      expect(Math.max(Math.abs(el.x), Math.abs(el.y), el.width, el.height), JSON.stringify(item)).toBeLessThanOrEqual(1e9);
    }
  });
});

describe('a formula of ours that went to Excalidraw as a picture', () => {
  const sent = image('f', 'formulafile', {
    width: 120,
    height: 40,
    customData: { inkboard: { type: 'formula', latex: 'x^2', fontSize: 20, strokeColor: '#e03131' } },
  });
  const files = { formulafile: record('formulafile', urlOf(svgText(480, 160), 'image/svg+xml'), 'image/svg+xml') };

  test('comes back as the formula, not as a picture of it', () => {
    const result = interop.fromExcalidraw([sent], files);
    expect(result.elements).toHaveLength(1);
    expect(result.elements[0]).toMatchObject({ type: 'formula', id: 'f', latex: 'x^2', strokeColor: '#e03131' });
    expect(result.files.size).toBe(0);
    expect(result).toMatchObject({ skipped: 0, dropped: 0, unmade: [] });
    // Also where nothing came along for it.
    expect(interop.fromExcalidraw([sent]).elements[0]).toMatchObject({ type: 'formula', latex: 'x^2' });
  });

  test('is told from a picture beside it, there and back', () => {
    const [formula] = interop.restoreElements([{ id: 'f', type: 'formula', x: 0, y: 0, width: 50, height: 20, latex: 'a+b', fontSize: 20 }]);
    const picture = imageEl(ID_A, { id: 'p', x: 200 });
    const out = interop.toExcalidraw([formula, picture], (id) => (id === ID_A ? { mimeType: 'image/png', dataURL: PNG } : undefined));
    const back = interop.fromExcalidraw(asData(out.elements), asData(out.files));
    expect(back.elements.map((el) => el.type)).toEqual(['formula', 'image']);
    expect(back.elements[0]).toMatchObject({ latex: 'a+b' });
    expect(back.files).toEqual(new Map([[ID_A, { mimeType: 'image/png', dataURL: PNG }]]));
    expect(back).toMatchObject({ skipped: 0, dropped: 0, unmade: [] });
  });
});

describe('an image for which what came along is no picture', () => {
  test('is left out when its data is of a kind that is not taken', () => {
    const urls: [string, string][] = [
      ['a page', `data:text/html;base64,${PNG_BODY}`],
      ['a kind of picture that is not taken', `data:image/tiff;base64,${PNG_BODY}`],
      ['an icon', `data:image/x-icon;base64,${PNG_BODY}`],
      ['no base64', `data:image/png,${PNG_BODY}`],
      ['a parameter before base64', `data:image/png;charset=utf-8;base64,${PNG_BODY}`],
      ['capitals', `DATA:IMAGE/PNG;BASE64,${PNG_BODY}`],
      ['a space before it', ` data:image/png;base64,${PNG_BODY}`],
      ['an address', 'https://example.com/picture.png'],
      ['a drawing in text', `data:image/svg+xml;utf8,${svgText(10, 10)}`],
      ['nothing', ''],
    ];
    for (const [what, dataURL] of urls) {
      expectDropped(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, dataURL) }), what);
    }
  });

  test('is left out when its data is not base64', () => {
    const bodies: [string, string][] = [
      ['empty', ''],
      ['a space', `${PNG_BODY.slice(0, 100)} ${PNG_BODY.slice(100)}`],
      ['a line break', `${PNG_BODY.slice(0, 76)}\n${PNG_BODY.slice(76)}`],
      ['a percent sign', `${PNG_BODY.slice(0, 100)}%2B${PNG_BODY.slice(103)}`],
      ['the digits of addresses', `${PNG_BODY.slice(0, 100)}-_${PNG_BODY.slice(102)}`],
      ['a letter no base64 has', `${PNG_BODY.slice(0, 100)}é${PNG_BODY.slice(101)}`],
      ['three =', `${PNG_BODY}===`],
      ['= in the middle', `${PNG_BODY.slice(0, 100)}=${PNG_BODY.slice(100)}`],
      ['= and then more', `${PNG_BODY}=A`],
      ['only =', '=='],
      ['one digit over', `${PNG_BODY}A`],
      ['padding that fills no group', `${PNG_BODY}=`],
      ['a tag at its end', `${PNG_BODY}"><script>`],
    ];
    for (const [what, body] of bodies) {
      expectDropped(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, `data:image/png;base64,${body}`) }), what);
    }
    // The same bytes with the last group padded are a picture.
    const padded = `data:image/png;base64,${PNG_BODY.slice(0, -1)}=`;
    expect(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, padded) }).files.get(ID_A)).toEqual({ mimeType: 'image/png', dataURL: padded });
  });

  test('is left out when its record is no record', () => {
    const records: [string, unknown][] = [
      ['null', null],
      ['the data itself', PNG],
      ['a list', [record(ID_A, PNG)]],
      ['a number', 5],
      ['true', true],
      ['no data', { id: ID_A, mimeType: 'image/png', created: 1 }],
      ['data that is a number', record(ID_A, 5)],
      ['data that is null', record(ID_A, null)],
      ['data that is an object', record(ID_A, { toString: 'data:image/png;base64,AAAA' })],
      ['data that is a list', record(ID_A, [PNG])],
    ];
    for (const [what, item] of records) {
      expectDropped(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: item }), what);
    }
  });

  test('is left out when it names its picture by nothing that can be an id', () => {
    const good = record('x', PNG);
    // As a file has it: a key of the table's own that is called `__proto__`.
    const inherited = JSON.parse(`{"__proto__": ${JSON.stringify(good)}}`) as Record<string, unknown>;
    expect(Object.keys(inherited)).toEqual(['__proto__']);
    expectDropped(interop.fromExcalidraw([image('pic', '__proto__')], inherited), '__proto__');
    const ids: unknown[] = ['', 5, null, undefined, true, {}, [ID_A], 'a/b', 'a.b', 'a b', '../a', 'é', 'x'.repeat(65)];
    for (const id of ids) {
      const files = typeof id === 'string' ? { [id]: good } : { [ID_A]: good };
      expectDropped(interop.fromExcalidraw([image('pic', id)], files), JSON.stringify(id));
    }
    // The longest id there is is one.
    const longest = 'x'.repeat(64);
    expect(fileIds(interop.fromExcalidraw([image('pic', longest)], { [longest]: good }))).toEqual([longest]);
    // Nothing of it reached what every object has.
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(({} as Record<string, unknown>).dataURL).toBeUndefined();
  });

  test('is counted one by one, beside those that are taken', () => {
    const scene = [image('a', ID_A), image('b', ID_B), image('c', null), image('d', ID_C), { id: 'frame', type: 'frame', x: 0, y: 0, width: 10, height: 10 }];
    const result = interop.fromExcalidraw(scene, { [ID_A]: record(ID_A, PNG), [ID_B]: record(ID_B, 'data:text/plain;base64,AAAA'), [ID_C]: null });
    expect(result.elements.map((el) => el.id)).toEqual(['a']);
    expect(result.dropped).toBe(3);
    // A kind of element there is nothing for here is something else.
    expect(result.skipped).toBe(1);
  });

  test('is left out when its data is longer than any picture read, and that is found out in one pass', () => {
    const head = 'data:image/png;base64,';
    expectDropped(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, head + 'A'.repeat(44_000_000)) }), 'over the longest');
    // Tens of millions of digits and then one that is none.
    expectDropped(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, `${head}${'A'.repeat(30_000_000)}!`) }), 'a long body ending badly');
    expectDropped(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, `${head}${'AAA '.repeat(5_000_000)}`) }), 'a long body of spaces');
    // As long as it may be, it is one to be made smaller.
    const longest = head + 'A'.repeat(44_000_000 - head.length);
    const result = interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, longest) });
    expect(result.unmade).toHaveLength(1);
    expect(result.unmade[0].dataURL).toBe(longest);
    expect(result).toMatchObject({ dropped: 0 });
  });
});

describe('an image for which nothing came along', () => {
  test('is kept, with nothing in the files: whoever takes the drawing in may have its picture', () => {
    const tables: unknown[] = [undefined, null, {}, [], [record(ID_A, PNG)], 'files', 7, true, { [ID_B]: record(ID_B, PNG) }];
    for (const files of tables) {
      const result = interop.fromExcalidraw([image('pic', ID_A)], files);
      expect(result.elements, JSON.stringify(files)).toMatchObject([{ type: 'image', id: 'pic', fileId: ID_A, x: 10, y: 20, width: 200, height: 100 }]);
      expect(result.files.size, JSON.stringify(files)).toBe(0);
      expect(result, JSON.stringify(files)).toMatchObject({ skipped: 0, dropped: 0, unmade: [] });
    }
    // Called without files at all, as a caller that knows of none does.
    expect(fileIds(interop.fromExcalidraw([image('pic', ID_A)]))).toEqual([ID_A]);
  });

  test('is not given what every object has under its name', () => {
    for (const name of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', '__defineGetter__']) {
      const result = interop.fromExcalidraw([image('pic', name)], {});
      expect(fileIds(result), name).toEqual([name]);
      expect(result.files.size, name).toBe(0);
      expect(result, name).toMatchObject({ dropped: 0, unmade: [] });
    }
    // A table that has a record of its own under such a name is read by it, and still asked the safe way.
    const named = asData({ hasOwnProperty: record('hasOwnProperty', PNG), constructor: record('constructor', JPEG) });
    const result = interop.fromExcalidraw([image('one', 'hasOwnProperty'), image('two', 'constructor'), image('three', 'toString')], named);
    expect(fileIds(result)).toEqual(['hasOwnProperty', 'constructor', 'toString']);
    expect([...result.files.keys()]).toEqual(['hasOwnProperty', 'constructor']);
    // A table without a prototype is a table.
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { [ID_A]: record(ID_A, PNG) });
    expect(interop.fromExcalidraw([image('pic', ID_A)], bare).files.has(ID_A)).toBe(true);
  });
});

describe('an image whose picture has to be made first', () => {
  const crop = { x: 64, y: 48, width: 320, height: 240, naturalWidth: 640, naturalHeight: 480 };
  const good = { [ID_A]: record(ID_A, PNG) };
  /** The one picture to be made, with the element carrying its temporary id and nothing stored. */
  const expectUnmade = (result: ImportResult, expected: object, what: string): void => {
    expect(result.unmade, what).toEqual([{ id: 'unmade-1', ...expected }]);
    expect(result.elements, what).toMatchObject([{ type: 'image', id: 'pic', fileId: 'unmade-1', x: 10, y: 20, width: 200, height: 100 }]);
    expect(result.files.size, what).toBe(0);
    expect(result, what).toMatchObject({ dropped: 0, skipped: 0 });
  };

  test('is listed with its data when it is a drawing, or of a kind that is not stored', () => {
    const svg = interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, SVG, 'image/svg+xml') });
    expectUnmade(svg, { dataURL: SVG, crop: null, flip: [false, false] }, 'svg');
    const others: [string, string][] = [
      ['bmp', urlOf(bmpBytes(40, 30), 'image/bmp')],
      ['avif', urlOf(new Uint8Array([0, 0, 0, 28, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]), 'image/avif')],
      ['a PNG said to be a BMP', urlOf(pngBytes(40, 30), 'image/bmp')],
      ['a drawing said to be a PNG', urlOf(svgText(40, 30), 'image/png')],
      ['bytes of no kind said to be a PNG', urlOf('not a picture at all', 'image/png')],
    ];
    for (const [what, dataURL] of others) {
      expectUnmade(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, dataURL) }), { dataURL, crop: null, flip: [false, false] }, what);
    }
  });

  test('is listed with the part of it that is shown', () => {
    const cropped = interop.fromExcalidraw([image('pic', ID_A, { crop: { ...crop, more: 'x' } })], good);
    expectUnmade(cropped, { dataURL: PNG, crop, flip: [false, false] }, 'cropped');
    expect(Object.keys(cropped.unmade[0].crop!)).toEqual(['x', 'y', 'width', 'height', 'naturalWidth', 'naturalHeight']);
    // A part that is not said in numbers is no part, but the picture is still made anew.
    const vague: unknown[] = [{}, { ...crop, width: '320' }, { ...crop, naturalHeight: undefined }, { ...crop, x: null }, { ...crop, y: Infinity }, { ...crop, height: NaN }];
    for (const part of vague) {
      expectUnmade(interop.fromExcalidraw([image('pic', ID_A, { crop: part })], good), { dataURL: PNG, crop: null, flip: [false, false] }, JSON.stringify(part));
    }
  });

  test('is listed with the way it is mirrored', () => {
    const scales: [unknown, [boolean, boolean]][] = [
      [[-1, 1], [true, false]],
      [[1, -1], [false, true]],
      [[-1, -1], [true, true]],
      [[-2.5, 0.5], [true, false]],
      [[-1], [true, false]],
      // Not two numbers above nought: not mirrored, but not to be taken as it is either.
      [[0, 1], [false, false]],
      [[1], [false, false]],
      [[], [false, false]],
      ['abc', [false, false]],
      [{ 0: -1, 1: -1 }, [false, false]],
      [-1, [false, false]],
    ];
    for (const [scale, flip] of scales) {
      expectUnmade(interop.fromExcalidraw([image('pic', ID_A, { scale })], good), { dataURL: PNG, crop: null, flip }, JSON.stringify(scale));
    }
    expectUnmade(interop.fromExcalidraw([image('pic', ID_A, { scale: [1, -1], crop })], good), { dataURL: PNG, crop, flip: [false, true] }, 'a mirrored part');
  });

  test('is not listed when it is whole and upright: no part, and a scale that is absent or above nought', () => {
    const plain: Record<string, unknown>[] = [{ scale: undefined }, { scale: null }, { scale: [1, 1] }, { scale: [2, 0.5] }, { crop: null }, { crop: undefined }, { crop: 'all' }, { crop: 5 }, { crop: [] }];
    for (const more of plain) {
      const result = interop.fromExcalidraw([image('pic', ID_A, more)], good);
      expect(result.unmade, JSON.stringify(more)).toEqual([]);
      expect(result.files, JSON.stringify(more)).toEqual(new Map([[ID_A, { mimeType: 'image/png', dataURL: PNG }]]));
      expect(fileIds(result), JSON.stringify(more)).toEqual([ID_A]);
    }
  });

  test('is listed when it is larger than a stored picture may be', () => {
    // Bytes, not characters: one more than fits is too many.
    const fits = urlOf(pngBytes(100, 100, SMALL_LIMITS.storedBytes - PNG_HEAD_BYTES), 'image/png');
    const over = urlOf(pngBytes(100, 100, SMALL_LIMITS.storedBytes - PNG_HEAD_BYTES + 1), 'image/png');
    const small = (dataURL: string) => interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, dataURL) }, SMALL_LIMITS);
    expect(small(fits).files).toEqual(new Map([[ID_A, { mimeType: 'image/png', dataURL: fits }]]));
    expect(small(fits).unmade).toEqual([]);
    expectUnmade(small(over), { dataURL: over, crop: null, flip: [false, false] }, 'one byte over');
    // Without limits given, the desktop's are meant.
    for (const result of [interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, over) }), interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, over) }, DESKTOP_LIMITS)]) {
      expect(result.files).toEqual(new Map([[ID_A, { mimeType: 'image/png', dataURL: over }]]));
      expect(result.unmade).toEqual([]);
    }
    const large = urlOf(pngBytes(100, 100, DESKTOP_LIMITS.storedBytes), 'image/png');
    expectUnmade(interop.fromExcalidraw([image('pic', ID_A)], { [ID_A]: record(ID_A, large) }), { dataURL: large, crop: null, flip: [false, false] }, 'over the desktop limit');
  });

  test('shares what is made with the elements that show the same of the same picture, and no other', () => {
    const scene = [
      image('a', ID_A, { crop }),
      image('b', ID_A, { crop: { ...crop } }),
      image('c', ID_A, { crop: { ...crop, x: 0 } }),
      image('d', ID_A),
      image('e', ID_A, { scale: [-1, 1] }),
      image('f', ID_A, { crop, scale: [-1, 1] }),
      image('g', ID_B, { crop }),
      image('h', ID_A, { scale: [-3, 2] }),
    ];
    const result = interop.fromExcalidraw(scene, { [ID_A]: record(ID_A, PNG), [ID_B]: record(ID_B, JPEG) });
    expect(fileIds(result)).toEqual(['unmade-1', 'unmade-1', 'unmade-2', ID_A, 'unmade-3', 'unmade-4', 'unmade-5', 'unmade-3']);
    expect(result.unmade).toEqual([
      { id: 'unmade-1', dataURL: PNG, crop, flip: [false, false] },
      { id: 'unmade-2', dataURL: PNG, crop: { ...crop, x: 0 }, flip: [false, false] },
      { id: 'unmade-3', dataURL: PNG, crop: null, flip: [true, false] },
      { id: 'unmade-4', dataURL: PNG, crop, flip: [true, false] },
      { id: 'unmade-5', dataURL: JPEG, crop, flip: [false, false] },
    ]);
    // The whole picture is stored as it is for the element that shows it whole.
    expect(result.files).toEqual(new Map([[ID_A, { mimeType: 'image/png', dataURL: PNG }]]));
    expect(result.dropped).toBe(0);
  });

  test('gets a temporary id that no picture of the drawing has', () => {
    const scene = [image('a', 'unmade-1'), image('b', ID_A), image('c', 'unmade-2'), image('d', ID_B), image('e', 'unmade-4')];
    const files = { 'unmade-1': record('unmade-1', PNG), [ID_A]: record(ID_A, SVG), [ID_B]: record(ID_B, SVG), 'unmade-4': record('unmade-4', SVG) };
    const result = interop.fromExcalidraw(scene, files);
    expect(fileIds(result)).toEqual(['unmade-1', 'unmade-3', 'unmade-2', 'unmade-5', 'unmade-6']);
    expect(result.unmade.map((picture) => picture.id)).toEqual(['unmade-3', 'unmade-5', 'unmade-6']);
    expect([...result.files.keys()]).toEqual(['unmade-1']);
  });
});

describe('an arrow of an Excalidraw drawing that is attached to a picture', () => {
  const box = { x: 0, y: 0, width: 200, height: 100 };
  const arrow = (from: Pt, to: Pt, endBinding: object) => ({
    id: 'arrow',
    type: 'arrow',
    x: from[0],
    y: from[1],
    points: [
      [0, 0],
      [to[0] - from[0], to[1] - from[1]],
    ],
    startBinding: null,
    endBinding,
  });
  const older = { elementId: 'box', focus: 0, gap: 4 };

  test('stays attached, and ends where it was drawn', () => {
    const scene = [image('box', ID_A, box), arrow([400, 50], [204, 50], older)];
    for (const files of [{ [ID_A]: record(ID_A, PNG) }, { [ID_A]: record(ID_A, SVG) }, undefined]) {
      const line = arrowOf(interop.fromExcalidraw(scene, files).elements);
      expect(line.endBinding).toEqual({ elementId: 'box', ax: 0.5, ay: 0.5 });
      const [start, end] = ends(line);
      expect(start).toEqual([400, 50]);
      // At the outline of the picture's box, a gap away: a few pixels along its line from where it was drawn.
      expect(end[1]).toBeCloseTo(50, 6);
      expect(Math.abs(end[0] - 204)).toBeLessThanOrEqual(3);
    }
  });

  test('is aimed at the point of the picture it names', () => {
    const scene = [image('box', ID_A, box), arrow([400, 50], [204, 50], { elementId: 'box', fixedPoint: [0.25, 0.5], focus: 0, gap: 4 })];
    expect(arrowOf(interop.fromExcalidraw(scene, { [ID_A]: record(ID_A, PNG) }).elements).endBinding).toEqual({ elementId: 'box', ax: 0.25, ay: 0.5 });
  });

  test('is attached to it as it would be to a box of the same size', () => {
    const arrows = [
      arrow([400, 50], [204, 50], older),
      arrow([300, -150], [150, -4], older),
      arrow([100, 300], [120, 105], older),
      // Drawn to stop well short of it: a picture is the size it was drawn, so the arrow is not drawn out to it.
      arrow([600, 50], [300, 50], older),
      // Drawn from just beside it: stopped a gap away, hardly anything would be left of it.
      arrow([207.5, 50], [201, 50], older),
    ];
    for (const line of arrows) {
      const toPicture = arrowOf(interop.fromExcalidraw([image('box', ID_A, box), line], { [ID_A]: record(ID_A, PNG) }).elements);
      const toBox = arrowOf(interop.fromExcalidraw([{ id: 'box', type: 'rectangle', ...box }, line]).elements);
      expect(ends(toPicture), JSON.stringify(line.points)).toEqual(ends(toBox));
      expect(toPicture.endBinding, JSON.stringify(line.points)).toEqual(toBox.endBinding);
    }
    // The one that stops short is where it was drawn, to the pixel.
    const short = arrowOf(interop.fromExcalidraw([image('box', ID_A, box), arrows[3]], { [ID_A]: record(ID_A, PNG) }).elements);
    expect(ends(short)).toEqual([
      [600, 50],
      [300, 50],
    ]);
  });

  test('is left where it was drawn, unattached, when the picture is not taken', () => {
    const result = interop.fromExcalidraw([image('box', ID_A, box), arrow([400, 50], [204, 50], older)], { [ID_A]: record(ID_A, 'data:text/html;base64,AAAA') });
    expect(result.dropped).toBe(1);
    expect(result.elements).toHaveLength(1);
    const line = arrowOf(result.elements);
    expect(line.endBinding).toBeNull();
    expect(ends(line)).toEqual([
      [400, 50],
      [204, 50],
    ]);
  });
});

describe('more pictures than a drawing is taken with', () => {
  test('are left out past the thousandth, and one named before is still shown', () => {
    const scene: object[] = [];
    const files: Record<string, unknown> = {};
    for (let i = 0; i < 1005; i++) {
      const id = `file${i}`;
      scene.push(image(`el${i}`, id));
      files[id] = record(id, urlOf(pngBytes(i + 1, 1), 'image/png'));
    }
    scene.push(image('again', 'file0'));
    const result = interop.fromExcalidraw(scene, files);
    expect(result.elements).toHaveLength(1001);
    expect(result.files.size).toBe(1000);
    expect(result.dropped).toBe(5);
    expect(result.files.has('file999')).toBe(true);
    expect(result.files.has('file1000')).toBe(false);
    expect(result.elements.at(-1)).toMatchObject({ id: 'again', fileId: 'file0' });
  });

  test('are counted whatever came along for them: nothing, the picture, or one to be made', () => {
    const scene: object[] = [];
    const files: Record<string, unknown> = { whole: record('whole', PNG) };
    for (let i = 0; i < 400; i++) scene.push(image(`bare${i}`, `bare${i}`));
    for (let i = 0; i < 400; i++) {
      scene.push(image(`kept${i}`, `kept${i}`));
      files[`kept${i}`] = record(`kept${i}`, urlOf(pngBytes(i + 1, 2), 'image/png'));
    }
    // Three hundred parts of one picture: two hundred more pictures, then no more.
    const part = (i: number) => ({ x: i, y: 0, width: 10, height: 10, naturalWidth: 640, naturalHeight: 480 });
    for (let i = 0; i < 300; i++) scene.push(image(`part${i}`, 'whole', { crop: part(i) }));
    // A part that is made already is shown again; the whole picture would be one more.
    scene.push(image('same', 'whole', { crop: part(0) }), image('all', 'whole'), image('new', 'another'));
    const result = interop.fromExcalidraw(scene, files);
    expect(result.files.size).toBe(400);
    expect(result.unmade).toHaveLength(200);
    expect(result.elements).toHaveLength(1001);
    expect(result.dropped).toBe(102);
    expect(result.elements.at(-1)).toMatchObject({ id: 'same', fileId: 'unmade-1' });
    expect(result.files.has('whole')).toBe(false);
  });
});

describe('a drawing without pictures', () => {
  test('is read as it always was, by callers that give no files and no limits', () => {
    const scene = [
      { id: 'r', type: 'rectangle', x: 0, y: 0, width: 100, height: 60, seed: 1 },
      { id: 't', type: 'text', x: 0, y: 100, width: 50, height: 25, text: 'hello', fontSize: 20, seed: 2 },
      { id: 'a', type: 'arrow', x: 300, y: 30, points: [[0, 0], [-194, 0]], endBinding: { elementId: 'r', focus: 0, gap: 6 }, seed: 3 },
      { id: 'fr', type: 'frame', x: 0, y: 0, width: 500, height: 500 },
    ];
    const plain = interop.fromExcalidraw(scene);
    expect(plain.elements.map((el) => el.type)).toEqual(['rectangle', 'text', 'arrow']);
    expect(plain).toMatchObject({ skipped: 1, dropped: 0, unmade: [] });
    expect(plain.files).toEqual(new Map());
    // Files and limits change nothing of it.
    expect(interop.fromExcalidraw(scene, { [ID_A]: record(ID_A, PNG) }, SMALL_LIMITS)).toEqual(plain);
    const text = JSON.stringify({ type: 'excalidraw/clipboard', elements: scene, files: {} });
    expect(interop.parseClipboard(text)).toEqual(plain);
    expect(interop.parseClipboard(text, SMALL_LIMITS)).toEqual(plain);
  });

  test('is copied and sent as it always was', () => {
    const drawing = interop.restoreElements([
      { id: 'r', type: 'rectangle', x: 0, y: 0, width: 100, height: 60, seed: 1, text: 'box' },
      { id: 'l', type: 'line', x: 0, y: 100, points: [[0, 0], [50, 50]], seed: 2 },
    ]);
    const asked: string[] = [];
    const lookup = (id: string) => (asked.push(id), undefined);
    const stable = (payload: string) => payload.replace(/"(versionNonce|updated|id)":[^,}]+/g, '');
    expect(stable(interop.serializeClipboard(drawing, lookup))).toBe(stable(interop.serializeClipboard(drawing)));
    expect(interop.toExcalidraw(drawing, lookup).files).toEqual({});
    expect(asked).toEqual([]);
    expect(interop.parseClipboard(interop.serializeClipboard(drawing))).toEqual({ elements: drawing, skipped: 0, files: new Map(), unmade: [], dropped: 0 });
  });
});

describe('a picture sent to Excalidraw', () => {
  const A: PictureRecord = { mimeType: 'image/png', dataURL: PNG };
  const B: PictureRecord = { mimeType: 'image/jpeg', dataURL: JPEG };
  const table = new Map([
    [ID_A, A],
    [ID_B, B],
  ]);

  test('goes as an image under the id it has here, with the fields Excalidraw gives one', () => {
    const el = imageEl(ID_A, { id: 'p1', x: 5, y: 6, width: 70, height: 80, angle: 1, opacity: 50, groupIds: ['g'], strokeColor: '#e03131', backgroundColor: '#ffc9c9', roundness: 'round' });
    const { elements: sent, files } = interop.toExcalidraw([el], (id) => table.get(id));
    expect(sent).toEqual([
      expect.objectContaining({
        id: 'p1',
        type: 'image',
        x: 5,
        y: 6,
        width: 70,
        height: 80,
        angle: 1,
        opacity: 50,
        groupIds: ['g'],
        strokeColor: 'transparent',
        backgroundColor: 'transparent',
        roundness: null,
        fileId: ID_A,
        status: 'saved',
        scale: [1, 1],
        crop: null,
        isDeleted: false,
        locked: false,
        frameId: null,
        link: null,
        boundElements: null,
      }),
    ]);
    // Nothing of ours rides on it: it is a picture there as here.
    expect(sent[0]).not.toHaveProperty('customData');
    expect(files).toEqual({ [ID_A]: { id: ID_A, mimeType: 'image/png', dataURL: PNG, created: expect.any(Number) } });
  });

  test('takes its bytes along once, however many elements show it', () => {
    const drawing = [imageEl(ID_A, { id: 'p1' }), imageEl(ID_B, { id: 'p2' }), imageEl(ID_A, { id: 'p3' }), imageEl(ID_A, { id: 'p4' })];
    const { elements: sent, files } = interop.toExcalidraw(drawing, (id) => table.get(id));
    expect(sent.map((el) => [(el as ImageElement).fileId, (el as { status?: string }).status])).toEqual([
      [ID_A, 'saved'],
      [ID_B, 'saved'],
      [ID_A, 'saved'],
      [ID_A, 'saved'],
    ]);
    expect(Object.keys(files)).toEqual([ID_A, ID_B]);
    expect(files[ID_B]).toEqual({ id: ID_B, mimeType: 'image/jpeg', dataURL: JPEG, created: expect.any(Number) });
    expect(JSON.stringify({ sent, files }).split(PNG).length - 1).toBe(1);
  });

  test('says so when its bytes are not at hand, and nothing goes along for it', () => {
    const drawing = [imageEl(ID_A, { id: 'p1' }), imageEl(ID_C, { id: 'p2' })];
    const mixed = interop.toExcalidraw(drawing, (id) => table.get(id));
    expect(mixed.elements).toEqual([expect.objectContaining({ id: 'p1', fileId: ID_A, status: 'saved' }), expect.objectContaining({ id: 'p2', type: 'image', fileId: ID_C, status: 'error', scale: [1, 1], crop: null })]);
    expect(Object.keys(mixed.files)).toEqual([ID_A]);
    // Called as it always was, with no pictures to ask for.
    const bare = interop.toExcalidraw(drawing);
    expect(bare.elements).toEqual([expect.objectContaining({ fileId: ID_A, status: 'error' }), expect.objectContaining({ fileId: ID_C, status: 'error' })]);
    expect(bare.files).toEqual({});
  });

  test('never writes a name into the files that would be something else of them', () => {
    const { elements: sent, files } = interop.toExcalidraw([imageEl('__proto__', { id: 'p1' })], () => A);
    expect(sent).toEqual([expect.objectContaining({ fileId: '__proto__', status: 'error' })]);
    expect(Object.keys(files)).toEqual([]);
    expect(Object.getPrototypeOf(files)).toBe(Object.prototype);
    const named = interop.toExcalidraw([imageEl('constructor', { id: 'p1' }), imageEl('toString', { id: 'p2' }), imageEl('constructor', { id: 'p3' })], () => A);
    expect(Object.keys(named.files)).toEqual(['constructor', 'toString']);
    expect(named.files.constructor).toEqual({ id: 'constructor', mimeType: 'image/png', dataURL: PNG, created: expect.any(Number) });
  });

  test('comes back from there as the same picture', () => {
    const drawing = [imageEl(ID_A, { id: 'p1', x: 5, y: 6, width: 70, height: 80, angle: 1, opacity: 50 }), imageEl(ID_C, { id: 'p2', x: 300 })];
    const out = interop.toExcalidraw(drawing, (id) => table.get(id));
    const back = interop.fromExcalidraw(asData(out.elements), asData(out.files));
    expect(back.elements).toMatchObject([
      { type: 'image', id: 'p1', fileId: ID_A, x: 5, y: 6, width: 70, height: 80, angle: 1, opacity: 50 },
      { type: 'image', id: 'p2', fileId: ID_C, x: 300 },
    ]);
    expect(back.files).toEqual(new Map([[ID_A, A]]));
    expect(back).toMatchObject({ skipped: 0, dropped: 0, unmade: [] });
  });
});

describe('a copied selection with pictures', () => {
  const A: PictureRecord = { mimeType: 'image/png', dataURL: PNG };
  const B: PictureRecord = { mimeType: 'image/jpeg', dataURL: JPEG };
  const table = new Map([
    [ID_A, A],
    [ID_B, B],
  ]);
  const drawing: SceneElement[] = [imageEl(ID_A, { id: 'p1' }), imageEl(ID_A, { id: 'p2', x: 300, angle: 0.25 }), imageEl(ID_B, { id: 'p3', y: 300, opacity: 40 })];

  test('carries each picture once, for Excalidraw and for here alike', () => {
    const text = interop.serializeClipboard(drawing, (id) => table.get(id));
    expect(text.split(PNG).length - 1).toBe(1);
    expect(text.split(JPEG).length - 1).toBe(1);
    const payload = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['type', 'elements', 'files', 'inkboard']);
    expect(payload.type).toBe(interop.CLIPBOARD_TYPE);
    expect(payload.inkboard).toEqual(drawing);
    expect(payload.files).toEqual({
      [ID_A]: { id: ID_A, mimeType: 'image/png', dataURL: PNG, created: expect.any(Number) },
      [ID_B]: { id: ID_B, mimeType: 'image/jpeg', dataURL: JPEG, created: expect.any(Number) },
    });
  });

  test('is pasted here as the same elements, with the pictures that came along', () => {
    const parsed = interop.parseClipboard(interop.serializeClipboard(drawing, (id) => table.get(id)));
    expect(parsed).toEqual({
      elements: drawing,
      skipped: 0,
      files: new Map([
        [ID_A, A],
        [ID_B, B],
      ]),
      unmade: [],
      dropped: 0,
    });
  });

  test('is pasted as the same pictures from the half that is Excalidraw’s', () => {
    const { inkboard: _ours, ...theirs } = JSON.parse(interop.serializeClipboard(drawing, (id) => table.get(id))) as Record<string, unknown>;
    for (const type of [interop.CLIPBOARD_TYPE, 'excalidraw']) {
      const parsed = interop.parseClipboard(JSON.stringify({ ...theirs, type }))!;
      expect(parsed.elements, type).toMatchObject(drawing.map(({ id, x, y, width, height, angle, opacity }) => ({ type: 'image', id, x, y, width, height, angle, opacity })));
      expect(fileIds(parsed), type).toEqual([ID_A, ID_A, ID_B]);
      expect(parsed.files, type).toEqual(
        new Map([
          [ID_A, A],
          [ID_B, B],
        ]),
      );
      expect(parsed, type).toMatchObject({ skipped: 0, dropped: 0, unmade: [] });
    }
  });

  test('names the pictures whose bytes did not come along, and brings none for them', () => {
    // Copied without bytes: too many to carry, or none at hand.
    const bare = interop.parseClipboard(interop.serializeClipboard(drawing))!;
    expect(bare).toEqual({ elements: drawing, skipped: 0, files: new Map(), unmade: [], dropped: 0 });
    // Some at hand, some not.
    const some = interop.parseClipboard(interop.serializeClipboard(drawing, (id) => (id === ID_B ? B : undefined)))!;
    expect(some.elements).toEqual(drawing);
    expect(some.files).toEqual(new Map([[ID_B, B]]));
    expect(some.dropped).toBe(0);
  });

  test('takes the pictures of a board file pasted as text from the file’s own table', () => {
    const scene = { type: 'inkboard', version: 4, elements: drawing, appState: { viewBackgroundColor: '#ffffff', gridEnabled: false }, files: { [ID_A]: { mimeType: 'image/png', dataURL: PNG } } };
    const parsed = interop.parseClipboard(JSON.stringify(scene, null, 2))!;
    expect(parsed.elements).toEqual(drawing);
    expect(parsed.files).toEqual(new Map([[ID_A, A]]));
    expect(parsed).toMatchObject({ skipped: 0, dropped: 0, unmade: [] });
  });

  test('takes a picture of ours as it is whatever the limits, and one of Excalidraw’s within them', () => {
    const over = urlOf(pngBytes(100, 100, SMALL_LIMITS.storedBytes), 'image/png');
    const text = interop.serializeClipboard([imageEl(ID_A, { id: 'p1' })], () => ({ mimeType: 'image/png', dataURL: over }));
    const ours = interop.parseClipboard(text, SMALL_LIMITS)!;
    expect(ours.files).toEqual(new Map([[ID_A, { mimeType: 'image/png', dataURL: over }]]));
    expect(ours.unmade).toEqual([]);
    const { inkboard: _ours, ...rest } = JSON.parse(text) as Record<string, unknown>;
    const theirs = JSON.stringify(rest);
    const small = interop.parseClipboard(theirs, SMALL_LIMITS)!;
    expect(small.files.size).toBe(0);
    expect(small.unmade).toEqual([{ id: 'unmade-1', dataURL: over, crop: null, flip: [false, false] }]);
    expect(fileIds(small)).toEqual(['unmade-1']);
    // No limits given: the desktop's.
    expect(interop.parseClipboard(theirs)!.files).toEqual(new Map([[ID_A, { mimeType: 'image/png', dataURL: over }]]));
    expect(interop.parseClipboard(theirs, DESKTOP_LIMITS)!.unmade).toEqual([]);
  });

  test('is no drawing when the text is something else, pictures or not', () => {
    expect(interop.parseClipboard('hello')).toBeNull();
    expect(interop.parseClipboard(PNG)).toBeNull();
    expect(interop.parseClipboard(JSON.stringify({ elements: [image('pic', ID_A)], files: { [ID_A]: record(ID_A, PNG) } }))).toBeNull();
    expect(interop.parseClipboard(`{"elements": [], "files": {"${ID_A}": `)).toBeNull();
    expect(interop.parseClipboard(JSON.stringify(['"elements"']))).toBeNull();
  });

  test('is read without harm whatever stands where the pictures should be', () => {
    const tables: unknown[] = [undefined, null, 5, 'files', true, [], [record(ID_A, PNG)], { [ID_A]: null }, { [ID_A]: 5 }, { [ID_A]: [] }, { [ID_A]: { dataURL: 5 } }, { [ID_A]: { dataURL: 'data:text/html;base64,AAAA' } }];
    for (const files of tables) {
      const ours = interop.parseClipboard(JSON.stringify({ type: interop.CLIPBOARD_TYPE, elements: [], files, inkboard: drawing }))!;
      expect(ours.elements, JSON.stringify(files)).toEqual(drawing);
      expect(ours.files.size, JSON.stringify(files)).toBe(0);
      const theirs = interop.parseClipboard(JSON.stringify({ type: 'excalidraw', elements: [image('pic', ID_A, { crop: 5, scale: {} })], files }))!;
      expect(theirs.files.size, JSON.stringify(files)).toBe(0);
      expect(theirs.unmade, JSON.stringify(files)).toEqual([]);
      expect(theirs.elements.length + theirs.dropped, JSON.stringify(files)).toBe(1);
    }
  });
});

describe('reading the pictures of a files table', () => {
  const long = `data:image/png;base64,iVBORw0KGgoAAAAN${'A'.repeat(12_000_000)}`;
  const files = {
    [ID_A]: record(ID_A, PNG),
    // As a board file has it: no id of its own, and a kind that is not what the bytes are.
    [ID_B]: { mimeType: 'image/gif', dataURL: JPEG },
    gif: record('gif', urlOf(gifBytes(4, 4), 'image/gif'), 'image/gif'),
    webp: record('webp', urlOf(webpBytes(4, 4), 'image/webp'), 'image/webp'),
    svg: record('svg', SVG, 'image/svg+xml'),
    bmp: record('bmp', urlOf(bmpBytes(4, 4), 'image/bmp'), 'image/bmp'),
    noKind: record('noKind', urlOf('not a picture at all', 'image/png')),
    text: PNG,
    spaced: record('spaced', `${PNG} `),
    cut: record('cut', `${PNG}A`),
    empty: {},
    nothing: null,
    long: record('long', long),
  };
  const all = [...Object.keys(files), 'nothere', 'constructor', 'toString', '__proto__', 'a/b', ''];

  test('gives those that are stored as they are, by what their bytes are and to the letter', () => {
    expect(interop.readPictureRecords(files, all)).toEqual(
      new Map<string, PictureRecord>([
        [ID_A, { mimeType: 'image/png', dataURL: PNG }],
        [ID_B, { mimeType: 'image/jpeg', dataURL: JPEG }],
        ['gif', { mimeType: 'image/gif', dataURL: files.gif.dataURL as string }],
        ['webp', { mimeType: 'image/webp', dataURL: files.webp.dataURL as string }],
      ]),
    );
    // A record is only what a stored picture is: no id, no date.
    expect(Object.keys(interop.readPictureRecords(files, [ID_A]).get(ID_A)!)).toEqual(['mimeType', 'dataURL']);
  });

  test('gives only those asked for', () => {
    expect([...interop.readPictureRecords(files, [ID_B, 'svg', 'nothere']).keys()]).toEqual([ID_B]);
    expect([...interop.readPictureRecords(files, ['webp', ID_A, ID_A]).keys()]).toEqual(['webp', ID_A]);
    expect(interop.readPictureRecords(files, [])).toEqual(new Map());
  });

  test('gives nothing for what is no table, and never what every object has', () => {
    for (const none of [undefined, null, [], [record(ID_A, PNG)], 'files', 5, true]) {
      expect(interop.readPictureRecords(none, [ID_A, '0', 'length', 'constructor']), JSON.stringify(none)).toEqual(new Map());
    }
    const inherited = JSON.parse(`{"__proto__": ${JSON.stringify(record('x', PNG))}, "valueOf": ${JSON.stringify(record('valueOf', PNG))}}`) as Record<string, unknown>;
    expect([...interop.readPictureRecords(inherited, ['__proto__', 'valueOf', 'hasOwnProperty']).keys()]).toEqual(['valueOf']);
  });
});
