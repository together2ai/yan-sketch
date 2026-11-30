// @vitest-environment happy-dom
/**
 * Pictures on their way between boards and into the app: copying and
 * pasting them, the paste and drop events, the key that inserts one,
 * importing a drawing that has some, and exporting a board file.
 *
 * Nothing here decodes or encodes a picture: the bytes only begin as
 * files of their kind do, and a fake codec stands in for the canvas
 * (picture.helpers.ts).
 */

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CommandId } from '../src/commands';
import {
  DESKTOP_LIMITS,
  MemorySpool,
  SMALL_LIMITS,
  budgetText,
  pictureMark,
  spoolKey,
  usableKind,
  type PictureLimits,
  type PictureRecord,
  type SceneFiles,
} from '../src/pictures';
import { sha1Hex } from '../src/sha1';
import type { ImageElement, MarkdownElement, SceneElement, SceneFileRecord } from '../src/types';
import type { Workspace } from '../src/workspace';
import { bytesOf, fakeCodec, fakeDecoder, imageEl, jpegBytes, pngBytes, svgText, urlOf, type FakeCodec } from './picture.helpers';

type Elements = typeof import('../src/elements');
type DropFiles = typeof import('../src/dropFiles');
type Io = typeof import('../src/io');
type Dom = typeof import('../src/dom');
type SceneHostModule = typeof import('../src/sceneHost');
type EditorModule = typeof import('../src/editor');
type Editor = InstanceType<EditorModule['Editor']>;

let elements: Elements;
let dropFiles: DropFiles;
let io: Io;
let dom: Dom;
let sceneHost: SceneHostModule['sceneHost'];
let EditorClass: EditorModule['Editor'];

/** The board the keyboard and dropped files are wired to, as in the app. */
let editor: Editor;
let codec: FakeCodec;
/** What that board has said since the test started. */
let said: { message: string; remark: boolean }[] = [];
/** The commands of the app that keys have run since the test started. */
let commandsRun: CommandId[] = [];
/** Boards made for one test, besides the one above. */
let others: Editor[] = [];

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

/** A board of its own, with a view of 1000 x 800 whose middle is (500, 400), that decodes and makes nothing for real. */
function board(): { board: Editor; said: { message: string; remark: boolean }[] } {
  const stage = document.createElement('div');
  document.body.append(stage);
  Object.defineProperties(stage, { clientWidth: { value: 1000 }, clientHeight: { value: 800 } });
  const made = new EditorClass(stage);
  const heard: { message: string; remark: boolean }[] = [];
  made.pictureCodec = fakeCodec();
  made.pictureView.decoder = fakeDecoder();
  made.notify = (message, remark) => void heard.push({ message, remark: remark === true });
  return { board: made, said: heard };
}

/** Another board, as another window would have: gone when the test is over. */
function another(): { board: Editor; said: { message: string; remark: boolean }[] } {
  const made = board();
  others.push(made.board);
  return made;
}

beforeAll(async () => {
  HTMLCanvasElement.prototype.getContext = fakeContext as never;
  (globalThis as { Path2D?: unknown }).Path2D ??= class {};
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  elements = await import('../src/elements');
  dropFiles = await import('../src/dropFiles');
  io = await import('../src/io');
  dom = await import('../src/dom');
  ({ sceneHost } = await import('../src/sceneHost'));
  ({ Editor: EditorClass } = await import('../src/editor'));
  const { attachKeyboard } = await import('../src/keyboard');

  ({ board: editor } = board());
  // As the interface wires it: what the editor has to say is shown as a toast.
  editor.notify = (message, remark) => {
    said.push({ message, remark: remark === true });
    dom.toast(message, remark);
  };
  attachKeyboard(
    editor,
    { setSpaceDown: () => undefined },
    { openContextMenu: () => undefined, closePopups: () => undefined },
    (command) => void commandsRun.push(command),
  );
  dropFiles.attachFileDrop(editor.stage, editor, () => document.querySelector('.modal-backdrop') !== null);
});

beforeEach(() => {
  codec = fakeCodec();
  editor.pictureCodec = codec;
  editor.pictureView.decoder = fakeDecoder();
  editor.pictureLimits = SMALL_LIMITS;
  editor.pictures.spool = null;
  editor.pointer = null;
  editor.gesture = false;
  // What an earlier test copied is not at hand in this one: a copy of something else has taken its place.
  editor.loadScene([elements.newShape('rectangle', 0, 0, editor.store.app.current)]);
  editor.selectAll();
  editor.copySelection();
  open([]);
  for (const toast of document.querySelectorAll('.toast')) toast.remove();
  said = [];
  commandsRun = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const other of others) other.stage.remove();
  others = [];
});

// ------------------------------------------------------------------ helpers

const PNG = (width: number, height: number, filler = 40): string => urlOf(pngBytes(width, height, filler), 'image/png');
/** The name a picture goes by: the SHA-1 of its bytes. */
const idOf = (dataURL: string): string => sha1Hex(bytesOf(dataURL));
const png = (dataURL: string): PictureRecord => ({ mimeType: 'image/png', dataURL });
const filesOf = (pictures: Record<string, string>): SceneFiles => ({
  held: new Map(Object.entries(pictures).map(([id, dataURL]) => [id, { mimeType: 'image/png', dataURL }])),
  absent: new Map(),
});
/** Puts a drawing with these pictures on screen, seen at 100 % from the origin. */
function open(drawing: SceneElement[], pictures: Record<string, string> = {}, on: Editor = editor): void {
  on.loadScene(drawing, { files: filesOf(pictures) });
  on.store.setApp({ zoom: 1, scrollX: 0, scrollY: 0 });
}
/** The image elements of a board, bottom to top. */
const shown = (on: Editor = editor): ImageElement[] => on.store.elements.filter((el): el is ImageElement => el.type === 'image');
const notes = (): MarkdownElement[] => editor.store.elements.filter((el): el is MarkdownElement => el.type === 'markdown');
const types = (on: Editor = editor): string[] => on.store.elements.map((el) => el.type);
const centre = (el: SceneElement): [number, number] => [el.x + el.width / 2, el.y + el.height / 2];
const notice = (message: string) => ({ message, remark: false });
const toasted = (): string | null => document.querySelector('.toast')?.textContent ?? null;
/** Lets whatever is under way run as far as it can without a timer. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const box = (): SceneElement => ({ ...elements.newShape('rectangle', 10, 10, editor.store.app.current), width: 120, height: 80 });

/** What a board puts on the clipboard for its whole drawing. */
function copyAll(on: Editor = editor): string {
  on.selectAll();
  const text = on.copySelection();
  if (text === null) throw new Error('nothing to copy');
  return text;
}

/** What copying this drawing on a board of its own, in another window, puts on the clipboard. */
function copiedElsewhere(drawing: SceneElement[], pictures: Record<string, string>): string {
  const { board: other } = another();
  open(drawing, pictures, other);
  return copyAll(other);
}

/** A spool whose `put` waits until it is let through, and notes how many pictures the board showed when it was asked. */
function heldSpool(): { spool: MemorySpool; shownAtPut: number[]; release(): void } {
  const spool = new MemorySpool();
  const put = spool.put.bind(spool);
  const shownAtPut: number[] = [];
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(spool, 'put').mockImplementation(async (key, record) => {
    shownAtPut.push(shown().length);
    await gate;
    return put(key, record);
  });
  return { spool, shownAtPut, release };
}

/** An element as Excalidraw writes one, 160 x 100 at the origin unless `more` says otherwise. */
const raw = (type: string, id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  type,
  x: 0,
  y: 0,
  width: 160,
  height: 100,
  angle: 0,
  strokeColor: '#1e1e1e',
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
  ...more,
});
const rawImage = (id: string, fileId: string): Record<string, unknown> =>
  raw('image', id, { strokeColor: 'transparent', fileId, status: 'saved', scale: [1, 1], crop: null });
/** The record Excalidraw keeps of a picture, under its name. */
const rawFile = (dataURL: string, mimeType = 'image/png'): [string, Record<string, unknown>] => [
  idOf(dataURL),
  { id: idOf(dataURL), mimeType, dataURL, created: 1 },
];
/** What Excalidraw puts on the clipboard for these elements and files. */
const excalidrawClipboard = (els: Record<string, unknown>[], files: [string, Record<string, unknown>][] = []): string =>
  JSON.stringify({ type: 'excalidraw/clipboard', elements: els, files: Object.fromEntries(files) });
/** A drawing as Excalidraw saves it. */
const excalidrawFile = (els: Record<string, unknown>[], files: [string, Record<string, unknown>][] = []): string =>
  JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'https://excalidraw.com',
    elements: els,
    appState: { viewBackgroundColor: '#fdf8f6', gridSize: null },
    files: Object.fromEntries(files),
  });

// ------------------------------------------------------------ copy and paste

describe('a picture is copied with its bytes', () => {
  const url = PNG(100, 80);

  test('pasted back on the same board: at once, the same picture, no second record', () => {
    const el = imageEl('a', { x: 40, y: 40 });
    open([el], { a: url });
    const held = editor.pictures.entry('a');
    const text = copyAll();
    // The bytes go along once, for Excalidraw and for this app alike.
    expect(text.split(url)).toHaveLength(2);
    expect(JSON.parse(text).files.a).toMatchObject({ id: 'a', mimeType: 'image/png', dataURL: url });

    editor.pointer = [300, 200];
    editor.paste(text);
    // Nothing was waited for.
    expect(shown()).toHaveLength(2);
    const [original, pasted] = shown();
    expect(original).toBe(el);
    expect(pasted.id).not.toBe(el.id);
    expect(pasted).toMatchObject({ fileId: 'a', width: 100, height: 80 });
    expect(centre(pasted)).toEqual([300, 200]);
    expect([...editor.store.app.selectedIds]).toEqual([pasted.id]);
    expect(editor.pictures.entry('a')).toBe(held);
    expect(editor.pictures.totalChars()).toBe(url.length);
    expect(Object.keys(editor.sceneFile().files ?? {})).toEqual(['a']);
    expect(said).toEqual([]);
    editor.undo();
    expect(shown()).toEqual([el]);
  });

  test('a picture the board holds is not put by again, and its paste waits for nothing', async () => {
    const spool = new MemorySpool();
    editor.pictures.spool = spool;
    open([imageEl('a')], { a: url });
    await editor.pictures.mirror();
    const puts = spool.puts.length;
    editor.paste(copyAll());
    expect(shown()).toHaveLength(2);
    await settled();
    expect(spool.puts).toHaveLength(puts);
  });

  test('cut and pasted: off the board, and back with the picture the board kept', () => {
    const el = imageEl('a');
    open([el, box()], { a: url });
    editor.store.select([el.id]);
    const text = editor.cutSelection();
    expect(types()).toEqual(['rectangle']);
    editor.paste(text);
    expect(types()).toEqual(['rectangle', 'image']);
    expect(shown()[0].fileId).toBe('a');
    expect(editor.sceneFile().files).toEqual({ a: { mimeType: 'image/png', dataURL: url } });
    expect(said).toEqual([]);
  });

  test('pasted on another board from the text alone: the picture comes with it, at once', () => {
    open([imageEl('a', { width: 200, height: 160 }), box()], { a: url });
    const text = copyAll();
    const { board: other, said: heard } = another();
    other.paste(text);
    expect(types(other)).toEqual(['image', 'rectangle']);
    expect(shown(other)[0]).toMatchObject({ fileId: 'a', width: 200, height: 160 });
    expect(other.pictures.record('a')).toEqual(png(url));
    // Not known to be anywhere a journal could leave it out: there is no such place here.
    expect(other.pictures.entry('a')?.spooled).toBe(false);
    expect(other.sceneFile()).toMatchObject({ version: 4, files: { a: { mimeType: 'image/png', dataURL: url } } });
    expect(heard).toEqual([]);
    other.undo();
    expect(other.store.elements).toEqual([]);
  });

  test('a picture whose name this board holds for other bytes is pasted under a name of its own', async () => {
    // Here from Excalidraw, which keeps a smaller picture under the name of the file it was given; copied elsewhere as that file.
    const original = PNG(600, 450, 3000);
    const reduced = PNG(300, 225, 700);
    const name = idOf(original);
    open([imageEl(name)], { [name]: reduced });
    // With an arrow that ends on it.
    const { makeBinding } = await import('../src/bindings');
    const copied = imageEl(name, { x: 300, width: 200, height: 150 });
    const arrow: SceneElement = {
      ...elements.newLinear('arrow', 0, 75, editor.store.app.current),
      points: [[0, 0], [290, 0]],
      width: 290,
      endBinding: makeBinding(copied, 300, 75),
    };
    const text = copiedElsewhere([copied, arrow], { [name]: original });
    editor.paste(text);
    expect(types()).toEqual(['image', 'image', 'arrow']);
    expect(shown().map((el) => el.fileId)).toEqual([name, `${name}-2`]);
    expect(editor.pictures.record(`${name}-2`)).toEqual(png(original));
    expect(editor.pictures.record(name)).toEqual(png(reduced));
    expect(editor.store.elements[2]).toMatchObject({ endBinding: { elementId: shown()[1].id } });
    expect(said).toEqual([]);

    // Pasted once more it is the picture the board has by now.
    editor.paste(text);
    expect(shown().map((el) => el.fileId)).toEqual([name, `${name}-2`, `${name}-2`]);
    expect(editor.pictures.totalChars()).toBe(original.length + reduced.length);
    expect(said).toEqual([]);
  });

  test('a paste of nothing but what was last copied here needs no text', () => {
    open([imageEl('a')], { a: url });
    copyAll();
    open([]);
    editor.paste();
    expect(shown().map((el) => el.fileId)).toEqual(['a']);
    expect(editor.pictures.record('a')).toEqual(png(url));
  });
});

describe('pictures too large for the clipboard', () => {
  /** A PNG by its first bytes whose data URL is a little over half of what a clipboard is given. */
  const large = (width: number): string => `${urlOf(pngBytes(width, width), 'image/png')}${'AAAA'.repeat(2_025_000)}`;
  const remark = { message: '图片较大，剪贴板里没有带上图片数据：只能在当前窗口内粘贴', remark: true };

  test('the copy carries no bytes and says so; it is still pasted in this window, also on another board', () => {
    const [one, two] = [large(10), large(20)];
    expect(one.length + two.length).toBeGreaterThan(16_000_000);
    editor.pictureLimits = DESKTOP_LIMITS;
    // Nothing is to be read out of sixteen million characters to paint them.
    editor.pictureView.decoder = () => Promise.reject(new Error('not decoded here'));
    open([imageEl('one'), imageEl('two', { x: 200 })], { one, two });
    const text = copyAll();
    expect(said).toEqual([remark]);
    expect(text).not.toContain('base64,');
    expect(JSON.parse(text).files).toEqual({});

    // Where the pictures are, nothing more is needed.
    editor.paste(text);
    expect(shown().map((el) => el.fileId)).toEqual(['one', 'two', 'one', 'two']);

    // On a board that never had them, they come from what was copied.
    open([]);
    editor.paste(text);
    expect(shown().map((el) => el.fileId)).toEqual(['one', 'two']);
    expect(editor.pictures.record('one')?.dataURL).toBe(one);
    expect(editor.pictures.record('two')?.dataURL).toBe(two);
    expect(said).toEqual([remark]);

    // In another window there is nothing to take them from.
    const { board: other, said: heard } = another();
    other.pictureLimits = DESKTOP_LIMITS;
    other.paste(text);
    expect(other.store.elements).toEqual([]);
    expect(heard).toEqual([notice('剪贴板里有 2 张图片缺少数据，没有粘贴')]);
  });

  test('up to what a clipboard is given, the bytes go along and nothing is said', () => {
    const url = PNG(64, 48, 3000);
    open([imageEl('a')], { a: url });
    expect(copyAll()).toContain(url);
    expect(said).toEqual([]);
  });

  test('the next copy takes the place of the last: its pictures are no longer at hand', () => {
    const url = PNG(100, 80);
    open([imageEl('a')], { a: url });
    copyAll();
    // A drawing that names the picture and brings no bytes.
    const named = JSON.stringify({ type: 'inkboard', elements: [imageEl('a')] });
    const shape = box();
    open([shape]);
    editor.paste(named);
    expect(shown().map((el) => el.fileId)).toEqual(['a']);

    editor.store.select([shape.id]);
    editor.copySelection();
    open([]);
    editor.paste(named);
    expect(shown()).toEqual([]);
    expect(said).toEqual([notice('剪贴板里有 1 张图片缺少数据，没有粘贴')]);
  });
});

describe('a pasted picture new to the board is kept safe before anything names it', () => {
  const url = PNG(100, 80);
  const key = spoolKey('a', pictureMark(url));

  test('it is in the spool before its element exists', async () => {
    const text = copiedElsewhere([imageEl('a'), box()], { a: url });
    const { spool, shownAtPut, release } = heldSpool();
    editor.pictures.spool = spool;
    editor.pointer = [300, 200];
    editor.paste(text);
    await settled();
    // Asked for, not yet confirmed: nothing of the paste is on the board, nor its picture in the table.
    expect(shownAtPut).toEqual([0]);
    expect(editor.store.elements).toEqual([]);
    expect(editor.pictures.has('a')).toBe(false);

    release();
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect([...spool.items.keys()]).toEqual([key]);
    expect(spool.items.get(key)?.record).toEqual(png(url));
    expect(editor.pictures.entry('a')).toMatchObject({ dataURL: url, spooled: true });
    // The drawing as it was copied, around where the pointer was when it was pasted: one step.
    expect(types()).toEqual(['image', 'rectangle']);
    expect(editor.store.app.selectedIds.size).toBe(2);
    editor.undo();
    expect(editor.store.elements).toEqual([]);
    expect(editor.history.canUndo).toBe(false);
    expect(said).toEqual([]);
  });

  test('a spool that refuses it refuses the paste, and says why', async () => {
    const text = copiedElsewhere([imageEl('a'), box()], { a: url });
    const spool = new MemorySpool();
    spool.failing = new Error('磁盘已满');
    editor.pictures.spool = spool;
    editor.paste(text);
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(said).toEqual([notice('图片没有粘贴：无法写入本机的临时存储（磁盘已满）')]);
    // Nothing of it, the shape included.
    expect(editor.store.elements).toEqual([]);
    expect(editor.pictures.has('a')).toBe(false);
    expect(editor.history.canUndo).toBe(false);
  });

  test('a drawing without pictures waits for no spool', () => {
    const { spool, shownAtPut } = heldSpool();
    editor.pictures.spool = spool;
    editor.paste(copiedElsewhere([box()], {}));
    expect(types()).toEqual(['rectangle']);
    expect(shownAtPut).toEqual([]);
  });

  test('without a spool it is pasted at once, known not to be in one', () => {
    editor.paste(copiedElsewhere([imageEl('a')], { a: url }));
    expect(shown()).toHaveLength(1);
    expect(editor.pictures.entry('a')?.spooled).toBe(false);
  });
});

describe('another board on screen by the time a paste is ready', () => {
  const url = PNG(100, 80);

  test('switched while the spool was taking the picture: nothing is pasted, and only that is said', async () => {
    const text = copiedElsewhere([imageEl('a'), box()], { a: url });
    const { spool, release } = heldSpool();
    editor.pictures.spool = spool;
    editor.paste(text);
    await settled();
    const next = box();
    open([next]);
    release();
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(said).toEqual([notice('画板已切换，没有粘贴')]);
    expect(editor.store.elements).toEqual([next]);
    expect(editor.pictures.has('a')).toBe(false);
    expect(editor.history.canUndo).toBe(false);
  });

  test('switched while a picture was being made: nothing is pasted either', async () => {
    const drawing = urlOf(svgText(40, 30), 'image/svg+xml');
    codec.decoder.hold();
    editor.paste(excalidrawClipboard([rawImage('pic', idOf(drawing)), raw('rectangle', 'box')], [rawFile(drawing, 'image/svg+xml')]));
    await settled();
    expect(editor.store.elements).toEqual([]);
    open([]);
    codec.decoder.release();
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(said).toEqual([notice('画板已切换，没有粘贴')]);
    expect(editor.store.elements).toEqual([]);
    expect(editor.pictures.totalChars()).toBe(0);
  });

  test('the same board still on screen: an edit made meanwhile is no reason not to paste', async () => {
    const text = copiedElsewhere([imageEl('a')], { a: url });
    const { spool, release } = heldSpool();
    editor.pictures.spool = spool;
    editor.pointer = [300, 200];
    editor.paste(text);
    await settled();
    editor.insert([box()]);
    editor.pointer = [900, 700];
    release();
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(types()).toEqual(['rectangle', 'image']);
    // Where the pointer was when it was pasted, not where it is by now.
    expect(centre(shown()[0])).toEqual([300, 200]);
    expect(said).toEqual([]);
  });
});

describe('a board that filled up while a paste was on its way', () => {
  const url = PNG(100, 80, 1450);
  /** Another picture, as large as the pasted one, goes in meanwhile. */
  function fill(): void {
    editor.pictures.add('other', png(PNG(101, 80, 1450)));
    editor.insert([imageEl('other')]);
  }

  test('the pictures that no longer fit are left out, the rest is pasted, and that is said', async () => {
    const limits: PictureLimits = { ...SMALL_LIMITS, boardChars: url.length };
    editor.pictureLimits = limits;
    const text = copiedElsewhere([imageEl('a'), box()], { a: url });
    const { spool, release } = heldSpool();
    editor.pictures.spool = spool;
    editor.paste(text);
    await settled();
    fill();
    release();
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(types()).toEqual(['image', 'rectangle']);
    expect(shown().map((el) => el.fileId)).toEqual(['other']);
    expect(editor.pictures.has('a')).toBe(false);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(limits)}），1 张没有插入`)]);
    // The shape alone is the step.
    editor.undo();
    expect(types()).toEqual(['image']);
  });

  test('nothing but such pictures: nothing is pasted, and that is what is said', async () => {
    const limits: PictureLimits = { ...SMALL_LIMITS, boardChars: url.length };
    editor.pictureLimits = limits;
    const text = copiedElsewhere([imageEl('a'), imageEl('a', { x: 200 })], { a: url });
    const { spool, release } = heldSpool();
    editor.pictures.spool = spool;
    editor.paste(text);
    await settled();
    fill();
    const before = editor.store.elements;
    release();
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(editor.store.elements).toBe(before);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(limits)}），2 张没有插入`)]);
  });

  test('a picture made while it filled up is measured when it goes in as well', async () => {
    const drawing = urlOf(svgText(40, 30), 'image/svg+xml');
    // What is made of the drawing is 1000 bytes: some 1350 characters.
    const limits: PictureLimits = { ...SMALL_LIMITS, boardChars: 1500 };
    editor.pictureLimits = limits;
    codec.decoder.hold();
    editor.paste(excalidrawClipboard([rawImage('pic', idOf(drawing)), raw('rectangle', 'box')], [rawFile(drawing, 'image/svg+xml')]));
    await settled();
    editor.pictures.add('other', png(PNG(101, 80, 300)));
    editor.insert([imageEl('other')]);
    codec.decoder.release();
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(types()).toEqual(['image', 'rectangle']);
    expect(shown().map((el) => el.fileId)).toEqual(['other']);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(limits)}），1 张没有插入`)]);
  });
});

describe('a picture the board only keeps for undo is counted when a paste brings it back', () => {
  const url = PNG(100, 80, 1450);
  const other = PNG(101, 80, 1450);
  /** The picture is cut, and another as large takes its place on the board. */
  function cutAndReplace(): string {
    open([imageEl('a')], { a: url });
    editor.selectAll();
    const text = editor.cutSelection()!;
    editor.pictures.add('other', png(other));
    editor.insert([imageEl('other')]);
    return text;
  }

  test('no room for both: it is left out, and that is said', () => {
    const limits: PictureLimits = { ...SMALL_LIMITS, boardChars: url.length + 10 };
    editor.pictureLimits = limits;
    const text = cutAndReplace();
    // Still at hand, for an undo of the cut.
    expect(editor.pictures.has('a')).toBe(true);
    editor.paste(text);
    expect(shown().map((el) => el.fileId)).toEqual(['other']);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(limits)}），1 张没有插入`)]);
    // What the file would hold stays within what a board may hold.
    expect(editor.pictures.chars(shown().map((el) => el.fileId))).toBeLessThanOrEqual(limits.boardChars);
  });

  test('room for both: it comes back, twice for the cost of once', () => {
    editor.pictureLimits = { ...SMALL_LIMITS, boardChars: url.length + other.length };
    const text = cutAndReplace();
    editor.paste(text);
    editor.paste(text);
    expect(shown().map((el) => el.fileId)).toEqual(['other', 'a', 'a']);
    expect(said).toEqual([]);
  });

  test('a picture the board shows costs nothing to paste again, however full the board', () => {
    editor.pictureLimits = { ...SMALL_LIMITS, boardChars: url.length };
    open([imageEl('a')], { a: url });
    editor.selectAll();
    editor.paste(editor.copySelection()!);
    expect(shown().map((el) => el.fileId)).toEqual(['a', 'a']);
    expect(said).toEqual([]);
  });
});

describe('a paste that is ready while the user is in the middle of something waits for it to be over', () => {
  const url = PNG(100, 80);

  test('kept safe while a text was begun: the text is not ended, and the paste goes in once it is finished', async () => {
    const text = copiedElsewhere([imageEl('a'), box()], { a: url });
    const { spool, release } = heldSpool();
    editor.pictures.spool = spool;
    editor.pointer = [300, 200];
    editor.paste(text);
    await settled();
    editor.createTextAt(600, 500);
    const field = editor.stage.querySelector<HTMLTextAreaElement>('textarea')!;
    field.value = 'hel';
    field.dispatchEvent(new Event('input'));
    const typing = editor.store.app.editingId;
    expect(typing).not.toBeNull();
    release();
    await settled();
    await settled();
    // Safe in the spool, and not on the drawing: the text box is open, and the keys still go to it.
    expect([...spool.items.keys()]).toEqual([spoolKey('a', pictureMark(url))]);
    expect(editor.store.app.editingId).toBe(typing);
    expect(field.isConnected).toBe(true);
    expect(types()).toEqual(['text']);
    expect(editor.pictures.has('a')).toBe(false);

    editor.finishEditing();
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(types()).toEqual(['text', 'image', 'rectangle']);
    expect(editor.pictures.entry('a')).toMatchObject({ dataURL: url, spooled: true });
    expect(editor.store.app.selectedIds.size).toBe(2);
    expect(said).toEqual([]);
    // The text is a step of its own, and the paste the one after it.
    editor.undo();
    expect(editor.store.elements.map((el) => (el.type === 'text' ? el.text : el.type))).toEqual(['hel']);
  });

  test('a picture made while a pointer gesture was begun: the gesture is not cut short', async () => {
    const drawing = urlOf(svgText(40, 30), 'image/svg+xml');
    codec.decoder.hold();
    editor.paste(excalidrawClipboard([rawImage('pic', idOf(drawing)), raw('rectangle', 'box')], [rawFile(drawing, 'image/svg+xml')]));
    await settled();
    editor.setTool('freedraw');
    editor.gesture = true;
    codec.decoder.release();
    await settled();
    await settled();
    expect(editor.store.elements).toEqual([]);
    expect(editor.pictures.totalChars()).toBe(0);
    expect(editor.history.canUndo).toBe(false);
    expect(editor.store.app.tool).toBe('freedraw');

    // Nobody is told when a gesture ends: that it has is seen soon after.
    editor.gesture = false;
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(types()).toEqual(['image', 'rectangle']);
    expect(said).toEqual([]);
  });

  test('another board on screen by the time it is over: nothing is pasted, and that is said', async () => {
    const text = copiedElsewhere([imageEl('a'), box()], { a: url });
    editor.pictures.spool = new MemorySpool();
    editor.gesture = true;
    editor.paste(text);
    await settled();
    expect(editor.store.elements).toEqual([]);
    const next = box();
    open([next]);
    editor.gesture = false;
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(said).toEqual([notice('画板已切换，没有粘贴')]);
    expect(editor.store.elements).toEqual([next]);
    expect(editor.pictures.has('a')).toBe(false);
  });

  test('a paste that waits for nothing goes in at once and ends the text, as ever', () => {
    editor.createTextAt(600, 500);
    expect(editor.store.app.editingId).not.toBeNull();
    editor.paste(copiedElsewhere([imageEl('a'), box()], { a: url }));
    expect(editor.store.app.editingId).toBeNull();
    expect(types()).toEqual(['image', 'rectangle']);
  });
});

describe('what a paste leaves out is said', () => {
  const url = PNG(100, 80, 1450);

  test('a picture named without bytes that are nowhere at hand: the rest is pasted', () => {
    editor.paste(excalidrawClipboard([rawImage('pic', 'nowhere'), raw('rectangle', 'box')]));
    expect(types()).toEqual(['rectangle']);
    expect(said).toEqual([notice('剪贴板里有 1 张图片缺少数据，没有粘贴')]);
  });

  test('nothing but such pictures: that is what is said, not that there was nothing to paste', () => {
    editor.paste(excalidrawClipboard([rawImage('one', 'nowhere'), rawImage('two', 'nowhere')]));
    expect(editor.store.elements).toEqual([]);
    expect(said).toEqual([notice('剪贴板里有 2 张图片缺少数据，没有粘贴')]);
    expect(editor.history.canUndo).toBe(false);
  });

  test('what came along as a picture and is none counts with them', () => {
    const text = excalidrawClipboard(
      [rawImage('bad', 'garbage'), rawImage('pic', 'nowhere'), raw('rectangle', 'box')],
      [['garbage', { id: 'garbage', mimeType: 'image/png', dataURL: 'data:text/html;base64,PGI+' }]],
    );
    editor.paste(text);
    expect(types()).toEqual(['rectangle']);
    expect(said).toEqual([notice('剪贴板里有 2 张图片缺少数据，没有粘贴')]);
  });

  test('a board that is full takes the drawing without the pictures that no longer fit', () => {
    const limits: PictureLimits = { ...SMALL_LIMITS, boardChars: 3000 };
    editor.pictureLimits = limits;
    const there = PNG(64, 48, 1450);
    open([imageEl('there')], { there });
    expect(there.length + url.length).toBeGreaterThan(limits.boardChars);
    editor.paste(copiedElsewhere([imageEl('a'), box()], { a: url }));
    expect(types()).toEqual(['image', 'rectangle']);
    expect(shown().map((el) => el.fileId)).toEqual(['there']);
    expect(editor.pictures.has('a')).toBe(false);
    expect(said).toEqual([notice(`这个画板的图片已达上限（约 ${budgetText(limits)}），1 张没有插入`)]);
    // What the board shows already costs nothing more.
    editor.paste(copyAll());
    expect(shown().map((el) => el.fileId)).toEqual(['there', 'there']);
    expect(said).toHaveLength(1);
  });

  test('elements of kinds a board has none of are counted, and pictures are not among them', () => {
    editor.paste(excalidrawClipboard([raw('frame', 'frame'), rawImage('pic', idOf(url)), raw('rectangle', 'box')], [rawFile(url)]));
    expect(types()).toEqual(['image', 'rectangle']);
    expect(said).toEqual([notice('已忽略 1 个暂不支持的元素（框架、嵌入内容等）')]);
  });

  test('one message: what a board has no element for before what became of the pictures', () => {
    editor.paste(excalidrawClipboard([raw('frame', 'frame'), rawImage('pic', 'nowhere')]));
    expect(editor.store.elements).toEqual([]);
    expect(said).toEqual([notice('已忽略 1 个暂不支持的元素（框架、嵌入内容等）')]);
  });

  test('a drawing of no elements at all has nothing to paste', () => {
    editor.paste(excalidrawClipboard([]));
    expect(editor.store.elements).toEqual([]);
    expect(said).toEqual([notice('剪贴板里没有可粘贴的图形')]);
  });
});

describe('a picture copied in Excalidraw', () => {
  test('one a board stores as it is comes with the paste, at once, under the name it had there', () => {
    const url = PNG(320, 200, 500);
    editor.paste(excalidrawClipboard([rawImage('pic', idOf(url))], [rawFile(url)]));
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toMatchObject({ fileId: idOf(url), width: 160, height: 100 });
    expect(editor.pictures.record(idOf(url))).toEqual(png(url));
    expect(said).toEqual([]);
  });

  test('a drawing in text is made a picture first, kept safe, and named after what was made', async () => {
    const drawing = urlOf(svgText(40, 30), 'image/svg+xml');
    const spool = new MemorySpool();
    editor.pictures.spool = spool;
    editor.paste(excalidrawClipboard([rawImage('pic', idOf(drawing)), raw('rectangle', 'box')], [rawFile(drawing, 'image/svg+xml')]));
    // Making it takes a while: nothing of the paste is there before it is done.
    expect(editor.store.elements).toEqual([]);
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(types()).toEqual(['image', 'rectangle']);
    const [{ fileId }] = shown();
    const record = editor.pictures.record(fileId);
    expect(record?.mimeType).toBe('image/png');
    expect(usableKind(record?.dataURL ?? '')).toBe('image/png');
    expect(fileId).toBe(idOf(record?.dataURL ?? ''));
    expect(JSON.stringify(editor.sceneFile())).not.toContain('unmade-');
    expect(spool.puts).toEqual([spoolKey(fileId, pictureMark(record?.dataURL ?? ''))]);
    expect(editor.pictures.entry(fileId)?.spooled).toBe(true);
    editor.undo();
    expect(editor.store.elements).toEqual([]);
    expect(said).toEqual([]);
  });

  test('a picture heavier than is stored here is made lighter within the limits of this place', async () => {
    const heavy = urlOf(jpegBytes(SMALL_LIMITS.storedBytes, 640, 480), 'image/jpeg');
    editor.paste(excalidrawClipboard([rawImage('pic', idOf(heavy))], [rawFile(heavy, 'image/jpeg')]));
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(codec.encodes.map((call) => call.type)).toEqual(['image/jpeg']);
    expect(bytesOf(editor.pictures.record(shown()[0].fileId)?.dataURL ?? '').length).toBeLessThanOrEqual(SMALL_LIMITS.storedBytes);

    // Where a board stores that much, it is taken as it is.
    const { board: desktop } = another();
    desktop.pictureLimits = DESKTOP_LIMITS;
    desktop.paste(excalidrawClipboard([rawImage('pic', idOf(heavy))], [rawFile(heavy, 'image/jpeg')]));
    expect(shown(desktop).map((el) => el.fileId)).toEqual([idOf(heavy)]);
  });
});

// ------------------------------------------------------------ the paste event

describe('pasting into the window', () => {
  /** A paste of this text and these files, as the system clipboard gives it. */
  function paste(text: string, files: File[] = [], more: Record<string, string> = {}): ClipboardEvent {
    const data = new DataTransfer();
    if (text) data.setData('text/plain', text);
    for (const [kind, value] of Object.entries(more)) data.setData(kind, value);
    for (const file of files) data.items.add(file);
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    return event;
  }
  const bytes = pngBytes(100, 80, 5);
  const picture = (): File => new File([bytes.slice()], 'image.png', { type: 'image/png' });

  test('a picture on the clipboard is put on the drawing where the pointer is', async () => {
    editor.pointer = [300, 200];
    const event = paste('', [picture()]);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(shown()[0]).toMatchObject({ fileId: sha1Hex(bytes), x: 250, y: 160, width: 100, height: 80 });
    expect(editor.pictures.record(sha1Hex(bytes))).toEqual(png(urlOf(bytes, 'image/png')));
    expect(said).toEqual([]);
  });

  test('a drawing copied here comes back with its picture', () => {
    const url = PNG(100, 80);
    const text = copiedElsewhere([imageEl('a')], { a: url });
    expect(paste(text).defaultPrevented).toBe(true);
    expect(shown().map((el) => el.fileId)).toEqual(['a']);
    expect(editor.pictures.record('a')).toEqual(png(url));
  });

  test('text is pasted as ever', () => {
    expect(paste('hello').defaultPrevented).toBe(true);
    expect(types()).toEqual(['text']);
  });

  test('text copied as text stays text, though a picture of it comes along', async () => {
    // One column of cells and one cell: neither has a TAB in it.
    const table = '<table><tr><td>Alice</td></tr><tr><td>Bob</td></tr></table>';
    expect(paste('Alice\nBob', [picture()], { 'text/html': table }).defaultPrevented).toBe(true);
    expect(paste('Total revenue', [picture()], { 'text/rtf': '{\\rtf1 Total revenue}' }).defaultPrevented).toBe(true);
    await settled();
    expect(editor.store.elements).toHaveLength(2);
    expect(shown()).toEqual([]);
    expect(codec.decoder.calls).toEqual([]);
  });

  test('a picture copied in a browser is still the picture: the text beside it only stands for it', async () => {
    const html = `<meta charset='utf-8'><html><body><!--StartFragment--><img src="https://example.com/cat.png" alt="A cat"/><!--EndFragment--></body></html>`;
    expect(paste('A cat', [picture()], { 'text/html': html }).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(types()).toEqual(['image']);
  });

  test('a clipboard of nothing the board takes is left to the browser', async () => {
    expect(paste('').defaultPrevented).toBe(false);
    expect(paste('', [new File(['PK\x03\x04'], 'archive.zip', { type: 'application/zip' })]).defaultPrevented).toBe(false);
    await settled();
    expect(editor.store.elements).toEqual([]);
    expect(said).toEqual([]);
  });

  test('while text is being typed the paste is the text box’s own', async () => {
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    try {
      expect(paste('hello', [picture()]).defaultPrevented).toBe(false);
      await settled();
      expect(editor.store.elements).toEqual([]);
    } finally {
      field.blur();
      field.remove();
    }
  });
});

// -------------------------------------------------------------------- the key

describe('the key that inserts a picture', () => {
  function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    (document.activeElement ?? document.body).dispatchEvent(event);
    return event;
  }

  test('I runs the command, and is no tool', () => {
    expect(press('i').defaultPrevented).toBe(true);
    expect(commandsRun).toEqual(['insert_image']);
    expect(editor.store.app.tool).toBe('selection');
    // With the caps lock on as well.
    press('I');
    expect(commandsRun).toEqual(['insert_image', 'insert_image']);
  });

  test('not with the command key held', () => {
    expect(press('i', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(press('i', { metaKey: true }).defaultPrevented).toBe(false);
    expect(press('i', { altKey: true }).defaultPrevented).toBe(false);
    expect(commandsRun).toEqual([]);
  });

  test('not while text is being typed', () => {
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    try {
      expect(press('i').defaultPrevented).toBe(false);
      expect(commandsRun).toEqual([]);
    } finally {
      field.blur();
      field.remove();
    }
    press('i');
    expect(commandsRun).toEqual(['insert_image']);
  });

  test('not while a dialog is open over the canvas', () => {
    const modal = dom.openModal('对话框', document.createElement('div'));
    try {
      expect(press('i').defaultPrevented).toBe(false);
      expect(commandsRun).toEqual([]);
    } finally {
      modal.close();
    }
    press('i');
    expect(commandsRun).toEqual(['insert_image']);
  });
});

// ------------------------------------------------------------ dropping files

describe('files dropped on the canvas', () => {
  /** A drag event carrying `files`, aimed at the canvas, at (400, 300) of the window. */
  function drop(files: File[]): Event {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: 400, clientY: 300, dataTransfer: { types: ['Files'], files, dropEffect: 'none' } });
    editor.overlayCanvas.dispatchEvent(event);
    return event;
  }
  const shot = pngBytes(120, 90, 30);
  const photo = jpegBytes(60, 200, 150);
  const note = (): File => new File(['# From a file\n\ntext'], 'notes.md', { type: 'text/markdown' });
  const picture = (): File => new File([shot.slice()], 'shot.png', { type: 'image/png' });
  const archive = (): File => new File(['PK\x03\x04'], 'archive.zip', { type: 'application/zip' });

  test('a note, a picture and an archive: the note, then the picture, and that the rest was left', async () => {
    expect(drop([archive(), picture(), note()]).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    await settled();
    expect(types()).toEqual(['markdown', 'image']);
    expect(notes()[0].source).toBe('# From a file\n\ntext');
    expect(shown()[0]).toMatchObject({ fileId: sha1Hex(shot), width: 120, height: 90 });
    // Both where the files were let go.
    const at = editor.toScene(400, 300);
    expect(centre(notes()[0])[0]).toBeCloseTo(at[0]);
    expect(centre(notes()[0])[1]).toBeCloseTo(at[1]);
    expect(centre(shown()[0])).toEqual(at);
    expect(toasted()).toBe('已放入图片和文本文件，其余的已忽略');
    // Two steps: the notes, then the pictures.
    editor.undo();
    expect(types()).toEqual(['markdown']);
    editor.undo();
    expect(editor.store.elements).toEqual([]);
    expect(editor.history.canUndo).toBe(false);
  });

  test('pictures alone: side by side, one step, nothing to say', async () => {
    drop([picture(), new File([photo.slice()], 'photo.jpg', { type: 'image/jpeg' })]);
    await vi.waitFor(() => expect(shown()).toHaveLength(2));
    await settled();
    expect(shown().map((el) => el.fileId)).toEqual([sha1Hex(shot), sha1Hex(photo)]);
    expect(shown()[0].x + shown()[0].width).toBeLessThan(shown()[1].x);
    expect(editor.store.app.selectedIds.size).toBe(2);
    expect(toasted()).toBeNull();
    editor.undo();
    expect(editor.store.elements).toEqual([]);
  });

  test('a picture and an archive: the picture, and that the rest was left', async () => {
    drop([picture(), archive()]);
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    await settled();
    expect(toasted()).toBe('已放入图片和文本文件，其余的已忽略');
  });

  test('neither a picture nor a text: refused, and says what is taken', async () => {
    expect(drop([archive()]).defaultPrevented).toBe(true);
    await settled();
    expect(editor.store.elements).toEqual([]);
    expect(toasted()).toBe('只能拖入图片、Markdown 或文本文件（.md、.txt）');
  });

  test('a file named as a note is one, whatever it says it is', async () => {
    drop([new File(['# Not a picture'], 'readme.md', { type: 'image/png' })]);
    await vi.waitFor(() => expect(notes()).toHaveLength(1));
    await settled();
    expect(shown()).toEqual([]);
    expect(toasted()).toBeNull();
  });

  test('what a picture gave cause to say is not cut short by what was left over', async () => {
    drop([new File(['not a picture at all'], 'broken.png', { type: 'image/png' }), archive()]);
    await vi.waitFor(() => expect(said).toHaveLength(1));
    await settled();
    expect(editor.store.elements).toEqual([]);
    expect(toasted()).toBe('无法读取图片“broken.png”');
  });

  test('nor is what a note gave cause to say', async () => {
    drop([new File(['  \n'], 'empty.md'), picture(), archive()]);
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    await settled();
    expect(notes()).toEqual([]);
    expect(toasted()).toBe('文件是空的');
  });

  test('that the rest was left is said though something else is showing', async () => {
    dom.toast('已保存到“未命名画板”');
    drop([note(), archive()]);
    await vi.waitFor(() => expect(notes()).toHaveLength(1));
    await settled();
    expect(toasted()).toBe('已放入图片和文本文件，其余的已忽略');
  });

  test('and rather than that a picture was made smaller on the way in', async () => {
    drop([new File([pngBytes(3200, 1600, 50).slice()], 'large.png', { type: 'image/png' }), archive()]);
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    await settled();
    expect(said).toEqual([{ message: '图片较大，已缩小后插入', remark: true }]);
    expect(toasted()).toBe('已放入图片和文本文件，其余的已忽略');
  });

  test('a picture dropped while a text is being typed ends the text and goes in: a drop takes no focus', async () => {
    editor.createTextAt(600, 500);
    const field = editor.stage.querySelector<HTMLTextAreaElement>('textarea')!;
    field.value = 'hel';
    field.dispatchEvent(new Event('input'));
    expect(editor.store.app.editingId).not.toBeNull();
    drop([picture()]);
    // Nothing else ends the edit here: without the drop doing it, the picture would wait unseen.
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(editor.store.app.editingId).toBeNull();
    expect(editor.store.elements.map((el) => (el.type === 'text' ? el.text : el.type))).toEqual(['hel', 'image']);
    expect(toasted()).toBeNull();
  });

  test('notes are still taken by themselves, and files that are none are passed over in silence', async () => {
    await dropFiles.dropNotes(editor, [archive(), picture()], [0, 0]);
    expect(editor.store.elements).toEqual([]);
    expect(toasted()).toBeNull();
    await dropFiles.dropNotes(editor, [note()], [0, 0]);
    expect(types()).toEqual(['markdown']);
    expect(toasted()).toBeNull();
  });
});

// ------------------------------------------------------------------ importing

describe('importing a drawing', () => {
  /** A workspace that only takes what is added to it. */
  function workspaceOf(accepts = true): { workspace: Workspace; added: { stem: string; contents: string }[] } {
    const added: { stem: string; contents: string }[] = [];
    const add = async (stem: string, contents: string): Promise<boolean> => {
      added.push({ stem, contents });
      return accepts;
    };
    return { workspace: { add } as unknown as Workspace, added };
  }

  /** The user picks this file in the dialog that importing opens. */
  function choose(name: string, text: string): void {
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      Object.defineProperty(this, 'files', { value: [{ name, text: async () => text }], configurable: true });
      this.dispatchEvent(new Event('change'));
    });
  }

  /** Imports this file, and gives the board made of it (`null`: none was made). */
  async function imported(name: string, text: string, accepts = true): Promise<{ stem: string; contents: string; scene: Record<string, unknown> } | null> {
    const { workspace, added } = workspaceOf(accepts);
    choose(name, text);
    await io.importScene(workspace, editor);
    expect(added.length).toBeLessThanOrEqual(1);
    return added.length ? { ...added[0], scene: JSON.parse(added[0].contents) } : null;
  }
  const fileIds = (scene: Record<string, unknown>): string[] =>
    (scene.elements as SceneElement[]).filter((el): el is ImageElement => el.type === 'image').map((el) => el.fileId);

  test('an Excalidraw drawing with pictures becomes a board of the fourth format, its pictures by id after everything else', async () => {
    const [low, high] = [PNG(320, 200, 300), PNG(64, 48, 200)].sort((a, b) => (idOf(a) < idOf(b) ? -1 : 1));
    const text = excalidrawFile(
      [rawImage('first', idOf(high)), raw('rectangle', 'box'), rawImage('second', idOf(low)), rawImage('third', idOf(high))],
      [rawFile(high), rawFile(low)],
    );
    const made = await imported('drawing.excalidraw', text);
    expect(made?.stem).toBe('drawing');
    const scene = made!.scene;
    expect(Object.keys(scene)).toEqual(['type', 'version', 'elements', 'appState', 'files']);
    expect(scene).toMatchObject({ type: 'inkboard', version: 4, appState: { viewBackgroundColor: '#fdf8f6', gridEnabled: false } });
    expect((scene.elements as SceneElement[]).map((el) => el.type)).toEqual(['image', 'rectangle', 'image', 'image']);
    expect(fileIds(scene)).toEqual([idOf(high), idOf(low), idOf(high)]);
    expect(Object.keys(scene.files as object)).toEqual([idOf(low), idOf(high)]);
    expect(scene.files).toEqual({ [idOf(low)]: { mimeType: 'image/png', dataURL: low }, [idOf(high)]: { mimeType: 'image/png', dataURL: high } });
    // Written as a board is saved.
    expect(made!.contents).toBe(JSON.stringify(scene, null, 2));
    expect(toasted()).toBeNull();

    // And it opens as one, with its pictures.
    const { board: other } = another();
    sceneHost(other).load(made!.contents, 'drawing.inkboard');
    expect(shown(other).map((el) => el.fileId)).toEqual([idOf(high), idOf(low), idOf(high)]);
    expect(other.pictures.record(idOf(low))).toEqual(png(low));
    expect(other.pictures.record(idOf(high))).toEqual(png(high));
    expect(other.sceneFile().files).toEqual(scene.files);
  });

  test('a drawing without pictures is a board as it always was: no files, the format its elements need', async () => {
    const made = await imported('plain.excalidraw', excalidrawFile([raw('rectangle', 'box')]));
    expect(Object.keys(made!.scene)).toEqual(['type', 'version', 'elements', 'appState']);
    expect(made!.scene.version).toBe(1);
    expect(toasted()).toBeNull();
  });

  test('a picture no board stores as it is is made into one on the way', async () => {
    const drawing = urlOf(svgText(40, 30), 'image/svg+xml');
    const made = await imported('icons.excalidraw', excalidrawFile([rawImage('pic', idOf(drawing))], [rawFile(drawing, 'image/svg+xml')]));
    const scene = made!.scene;
    const [fileId] = fileIds(scene);
    const files = scene.files as Record<string, SceneFileRecord>;
    expect(Object.keys(files)).toEqual([fileId]);
    expect(files[fileId].mimeType).toBe('image/png');
    expect(usableKind(files[fileId].dataURL)).toBe('image/png');
    expect(fileId).toBe(idOf(files[fileId].dataURL));
    expect(made!.contents).not.toContain('unmade-');
    expect(made!.contents).not.toContain('svg');
    // Made by what the editor makes pictures with, within its limits.
    expect(codec.rasters).toHaveLength(1);
    expect(toasted()).toBeNull();
  });

  test('pictures that cannot be read are left out, and that is said', async () => {
    const url = PNG(64, 48);
    const text = excalidrawFile(
      [rawImage('kept', idOf(url)), rawImage('nameless', 'nowhere'), rawImage('bad', 'garbage'), raw('rectangle', 'box')],
      [rawFile(url), ['garbage', { id: 'garbage', mimeType: 'image/png', dataURL: 'data:text/html;base64,PGI+' }]],
    );
    const made = await imported('mixed.excalidraw', text);
    expect((made!.scene.elements as SceneElement[]).map((el) => el.type)).toEqual(['image', 'rectangle']);
    expect(Object.keys(made!.scene.files as object)).toEqual([idOf(url)]);
    expect(toasted()).toBe('有 2 张图片无法读取，已忽略');
  });

  test('elements a board has none of are said first, and pictures are not among them', async () => {
    const url = PNG(64, 48);
    const made = await imported('frames.excalidraw', excalidrawFile([raw('frame', 'frame'), rawImage('kept', idOf(url)), rawImage('nameless', 'nowhere')], [rawFile(url)]));
    expect(fileIds(made!.scene)).toEqual([idOf(url)]);
    expect(toasted()).toBe('已导入，忽略了 1 个暂不支持的元素（框架、嵌入内容等）');
  });

  test('nothing is said of a drawing the workspace did not take', async () => {
    const made = await imported('frames.excalidraw', excalidrawFile([raw('frame', 'frame'), rawImage('nameless', 'nowhere')]), false);
    expect(made).not.toBeNull();
    expect(toasted()).toBeNull();
  });

  test('a board of ours comes with the pictures its elements name, to the letter', async () => {
    const [a, b] = [PNG(10, 10), PNG(20, 20)];
    const odd = urlOf(svgText(8, 8), 'image/svg+xml');
    const text = JSON.stringify({
      type: 'inkboard',
      version: 4,
      elements: [imageEl('b'), imageEl('gone'), imageEl('a'), imageEl('odd'), imageEl('b')],
      appState: { viewBackgroundColor: '#101010', gridEnabled: true },
      files: {
        b: { mimeType: 'image/png', dataURL: b },
        unused: { mimeType: 'image/png', dataURL: PNG(30, 30) },
        // Not what the bytes are, and nothing this build shows: kept as written all the same.
        a: { mimeType: 'image/x-other', dataURL: a },
        odd: { mimeType: 'image/svg+xml', dataURL: odd },
      },
    });
    const made = await imported('board.inkboard', text);
    expect(made?.stem).toBe('board');
    const scene = made!.scene;
    expect(scene).toMatchObject({ type: 'inkboard', version: 4, appState: { viewBackgroundColor: '#101010', gridEnabled: true } });
    // An element whose picture the file lacks stays: it shows as missing.
    expect(fileIds(scene)).toEqual(['b', 'gone', 'a', 'odd', 'b']);
    expect(Object.keys(scene.files as object)).toEqual(['a', 'b', 'odd']);
    expect(scene.files).toEqual({
      a: { mimeType: 'image/x-other', dataURL: a },
      b: { mimeType: 'image/png', dataURL: b },
      odd: { mimeType: 'image/svg+xml', dataURL: odd },
    });
    // Nothing was made of them.
    expect(codec.decoder.calls).toEqual([]);
    expect(toasted()).toBeNull();
  });

  test('a file of more than 64 MiB is refused without being read as a drawing', async () => {
    const most = 64 << 20;
    // Not even JSON: had it been parsed, that is what would be said.
    expect(await imported('huge.excalidraw', 'x'.repeat(most + 1))).toBeNull();
    expect(toasted()).toBe('文件太大，无法导入');

    for (const toast of document.querySelectorAll('.toast')) toast.remove();
    const whole = excalidrawFile([raw('rectangle', 'box')]);
    const made = await imported('large.excalidraw', whole + ' '.repeat(most - whole.length));
    expect(made?.stem).toBe('large');
    expect(toasted()).toBeNull();
  });

  test('a board that would come out over 60 MiB is refused as well', async () => {
    const heavy = `data:image/png;base64,${'A'.repeat(61 << 20)}`;
    const text = JSON.stringify({ type: 'inkboard', version: 4, elements: [imageEl('heavy')], appState: {}, files: { heavy: { mimeType: 'image/png', dataURL: heavy } } });
    expect(text.length).toBeLessThanOrEqual(64 << 20);
    expect(await imported('heavy.inkboard', text)).toBeNull();
    expect(toasted()).toBe('文件太大，无法导入');
  });
});

// ------------------------------------------------------------------ exporting

describe('saving a copy of the board as a file', () => {
  let downloads: Blob[];
  beforeEach(() => {
    downloads = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      downloads.push(blob as Blob);
      return 'blob:exported';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  test('refused while the drawing only names some of its pictures; made, with them, once they are back', async () => {
    const url = PNG(100, 80);
    // As a drawing taken up again from a journal that names its picture without the bytes.
    const named: SceneFiles = { held: new Map(), absent: new Map([['a', { mimeType: 'image/png', mark: pictureMark(url) }]]) };
    editor.loadScene([imageEl('a')], { fileName: '画板.inkboard', files: named });
    expect(editor.pictures.lacking()).toBe(1);
    await io.exportCopy(editor);
    expect(downloads).toEqual([]);
    expect(toasted()).toBe('图片数据还没有取回，暂时无法导出画板文件');

    for (const toast of document.querySelectorAll('.toast')) toast.remove();
    await editor.pictures.supply(async () => filesOf({ a: url }));
    expect(editor.pictures.lacking()).toBe(0);
    await io.exportCopy(editor);
    expect(downloads).toHaveLength(1);
    expect(JSON.parse(await downloads[0].text())).toMatchObject({ version: 4, files: { a: { mimeType: 'image/png', dataURL: url } } });
    expect(toasted()).toBeNull();
  });
});
