// @vitest-environment happy-dom
/**
 * Pictures in the interface: the toolbar button and the menu items that
 * insert one, what the style panel offers for one, how an arrow, Enter and
 * a double click treat one, the lines of the help and of the empty board,
 * pasting from the context menu, and the preview of the export dialog.
 *
 * Nothing here decodes or encodes a picture: the bytes only begin as files
 * of their kind do, and fakes stand in for the decoder and the codec
 * (picture.helpers.ts). The command that inserts a picture is the tests'
 * own: it notes that it was run, and opens no file dialog.
 */

import { beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import type { CommandId } from '../src/commands';
import type { ExportOptions } from '../src/export';
import { ICONS } from '../src/icons';
import { sha1Hex } from '../src/sha1';
import type { CurrentStyle, ImageElement, LinearElement, SceneElement, ShapeElement, ToolType } from '../src/types';
import { fakeCodec, fakeDecoder, imageEl, jpegBytes, pngBytes, urlOf, type FakeDecoder, type FakeImage } from './picture.helpers';

type Elements = typeof import('../src/elements');
type EditorModule = typeof import('../src/editor');
type Editor = InstanceType<EditorModule['Editor']>;
type UI = import('../src/ui').UI;

let elements: Elements;
let editor: Editor;
let ui: UI;
let root: HTMLElement;
let decoder: FakeDecoder;

/** The commands of the app that the interface has run since the test began. */
let commandsRun: CommandId[] = [];
/** What the export dialog handed on to be copied or saved since the test began. */
let copied: ExportOptions[] = [];
let saved: { format: string; options: ExportOptions }[] = [];

/** What each canvas was asked to paint with `drawImage`, in order. */
const painted = new WeakMap<HTMLCanvasElement, unknown[][]>();
const contexts = new WeakMap<HTMLCanvasElement, object>();

/**
 * Canvas stand-in: paints nothing, measures every character as half the
 * font size, and notes the pictures it is given to draw.
 */
function contextOf(canvas: HTMLCanvasElement): object {
  const known = contexts.get(canvas);
  if (known) return known;
  const images: unknown[][] = [];
  painted.set(canvas, images);
  const state: Record<string | symbol, unknown> = {
    font: '10px sans-serif',
    globalAlpha: 1,
    measureText: (line: string) => {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10);
      return { width: [...line].length * size * 0.5 };
    },
    drawImage: (...args: unknown[]) => void images.push(args),
  };
  const context = new Proxy(state, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
    set: (target, key, value) => {
      target[key] = value;
      return true;
    },
  });
  contexts.set(canvas, context);
  return context;
}

beforeAll(async () => {
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    return contextOf(this);
  } as never;
  (globalThis as { Path2D?: unknown }).Path2D ??= class {};
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  // The dialog's buttons hand the drawing on to be saved or copied: what they hand on is noted, nothing is written.
  vi.doMock('../src/io', async (original) => ({
    ...(await original<typeof import('../src/io')>()),
    copyImage: (_editor: Editor, options: ExportOptions) => {
      copied.push(options);
      return Promise.resolve();
    },
    exportImage: (_editor: Editor, format: string, options: ExportOptions) => {
      saved.push({ format, options });
      return Promise.resolve();
    },
  }));
  elements = await import('../src/elements');
  const { Editor } = await import('../src/editor');
  const { mountUI } = await import('../src/ui');
  const { attachPointer } = await import('../src/pointer');
  const { attachKeyboard } = await import('../src/keyboard');

  root = document.createElement('div');
  const stage = document.createElement('div');
  root.append(stage);
  document.body.append(root);
  editor = new Editor(stage);
  const run = (id: CommandId): void => void commandsRun.push(id);
  ui = mountUI(root, editor, run);
  // No pointer to capture here.
  editor.overlayCanvas.setPointerCapture = () => undefined;
  editor.overlayCanvas.releasePointerCapture = () => undefined;
  attachKeyboard(editor, attachPointer(editor, ui), ui, run);
});

beforeEach(async () => {
  editor.finishEditing();
  ui.closePopups();
  for (const close of root.querySelectorAll<HTMLButtonElement>('.modal-header .icon-btn')) close.click();
  for (const toast of root.querySelectorAll('.toast')) toast.remove();
  // An empty board that holds no picture.
  editor.loadScene([]);
  editor.store.setApp({ zoom: 1, scrollX: 0, scrollY: 0, gridEnabled: false, toolLocked: false, current: { ...editor.store.app.current, ...STYLE } });
  editor.pictureCodec = fakeCodec();
  decoder = fakeDecoder();
  editor.pictureView.decoder = decoder;
  editor.pictureView.darkener = () => null;
  commandsRun = [];
  copied = [];
  saved = [];
  await frame();
});

const STYLE: CurrentStyle = {
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'hachure',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  roundness: 'round',
  fontSize: 20,
  fontFamily: 'hand',
  textAlign: 'left',
  startArrowhead: 'none',
  endArrowhead: 'arrow',
};

/** The interface follows the editor once per drawn frame: waits for the next one. */
const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** Lets everything that only waits for promises run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const canvas = (): HTMLCanvasElement => editor.overlayCanvas;

/** The board takes the picture these bytes are, as a PNG; its id. */
function put(bytes: Uint8Array): string {
  const id = sha1Hex(bytes);
  editor.pictures.add(id, { mimeType: 'image/png', dataURL: urlOf(bytes, 'image/png') });
  return id;
}

/** A picture of 200 x 150 the board holds, with its top left corner at 400, 200 unless `box` says otherwise. */
function picture(box: Partial<ImageElement> = {}): ImageElement {
  return imageEl(put(pngBytes(200, 150, 64)), { x: 400, y: 200, width: 200, height: 150, ...box });
}

/** The drawing is these elements, the ones named selected, and that is a step to undo back to. */
async function show(all: readonly SceneElement[], selected: readonly SceneElement[] = []): Promise<void> {
  editor.store.setElements(all);
  editor.store.setApp({ tool: 'selection', editingId: null, selectedIds: new Set(selected.map((el) => el.id)) });
  editor.commit();
  await frame();
}

function fire(name: string, x: number, y: number): void {
  const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, buttons: name === 'pointerup' ? 0 : 1, isPrimary: true };
  canvas().dispatchEvent(new PointerEvent(name, init));
}

/** The buttons of the toolbar, left to right. */
const toolbarButtons = (): HTMLButtonElement[] => [...root.querySelectorAll<HTMLButtonElement>('.toolbar .tool-btn')];

const labelOf = (el: Element): string => el.getAttribute('aria-label') ?? '';

function toolbarButton(label: string): HTMLButtonElement {
  const found = toolbarButtons().find((button) => labelOf(button) === label);
  if (!found) throw new Error(`no toolbar button called ${label}`);
  return found;
}

/** The items of the open menu, top to bottom. */
const menuItems = (): HTMLButtonElement[] => [...root.querySelectorAll<HTMLButtonElement>('.popup .menu-item')];

const menuLabels = (): string[] => menuItems().map((item) => item.querySelector('.menu-label')?.textContent ?? '');

function menuItem(label: string): HTMLButtonElement {
  const found = menuItems()[menuLabels().indexOf(label)];
  if (!found) throw new Error(`no menu item called ${label}`);
  return found;
}

/** A right click on the canvas: on what is there, or on nothing. */
function rightClick(x: number, y: number): void {
  canvas().dispatchEvent(new MouseEvent('contextmenu', { clientX: x, clientY: y, button: 2, bubbles: true, cancelable: true }));
}

/** How an icon reads once it is in the page. */
function inPage(icon: string): string {
  const holder = document.createElement('span');
  holder.innerHTML = icon;
  return holder.innerHTML;
}

/** The titles of the sections the style panel shows, top to bottom; none while the panel is away. */
function panelSections(): string[] {
  const panel = root.querySelector<HTMLElement>('.panel')!;
  if (panel.hidden) return [];
  return [...panel.querySelectorAll<HTMLElement>('.panel-section')].filter((section) => !section.hidden).map((section) => section.querySelector('h3')?.textContent ?? '');
}

// ------------------------------------------------------------------- inserting

describe('inserting a picture', () => {
  const TOOL_LABELS: Record<ToolType, string> = {
    hand: '抓手',
    selection: '选择',
    rectangle: '矩形',
    diamond: '菱形',
    ellipse: '椭圆',
    arrow: '箭头',
    line: '线条',
    freedraw: '画笔',
    text: '文字',
    formula: '公式',
    markdown: 'Markdown',
    eraser: '橡皮',
  };

  test('the toolbar has a button for it between Markdown and the eraser', () => {
    expect(toolbarButtons().map(labelOf)).toEqual([
      '保持所选工具',
      '抓手',
      '选择',
      '矩形',
      '菱形',
      '椭圆',
      '箭头',
      '线条',
      '画笔',
      '文字',
      '公式',
      'Markdown',
      '插入图片',
      '橡皮',
    ]);
    const button = toolbarButton('插入图片');
    expect(button.title).toBe('插入图片 — I');
    expect(button.querySelector('.tool-key')?.textContent).toBe('I');
    // A glyph of its own: the framed picture already stands for exporting one.
    expect(button.querySelector('span')?.innerHTML).toBe(inPage(ICONS.picture));
    expect(ICONS.picture).not.toBe(ICONS.image);
    expect(root.querySelector('.export-btn span')?.innerHTML).toBe(inPage(ICONS.image));
  });

  test('the button runs the command and is no tool: what is selected and drawn with stays', async () => {
    const box = elements.newShape('rectangle', 100, 100, STYLE);
    await show([{ ...box, width: 80, height: 60 }], [box]);
    editor.store.setApp({ tool: 'rectangle' });
    await frame();

    toolbarButton('插入图片').click();
    await frame();

    expect(commandsRun).toEqual(['insert_image']);
    expect(editor.store.app.tool).toBe('rectangle');
    expect([...editor.store.app.selectedIds]).toEqual([box.id]);
    expect(toolbarButton('插入图片').hasAttribute('aria-pressed')).toBe(false);
    expect(toolbarButton('矩形').getAttribute('aria-pressed')).toBe('true');
  });

  test('each tool’s button is still the one pressed for it, the eraser past the picture button too', async () => {
    // Of the buttons after the first, which keeps the chosen tool and is pressed or not by itself.
    const pressed = (): string[] =>
      toolbarButtons()
        .slice(1)
        .filter((button) => button.getAttribute('aria-pressed') === 'true')
        .map(labelOf);
    for (const tool of Object.keys(TOOL_LABELS) as ToolType[]) {
      editor.store.setApp({ tool });
      await frame();
      expect(pressed(), tool).toEqual([TOOL_LABELS[tool]]);
      expect(toolbarButton('插入图片').hasAttribute('aria-pressed'), tool).toBe(false);
    }
    // And a click on a button still chooses its own tool.
    toolbarButton('橡皮').click();
    expect(editor.store.app.tool).toBe('eraser');
    toolbarButton('Markdown').click();
    expect(editor.store.app.tool).toBe('markdown');
    expect(commandsRun).toEqual([]);
  });

  test('the main menu has it after importing a file', () => {
    root.querySelector<HTMLButtonElement>('.menu-btn')!.click();
    const labels = menuLabels();
    expect(labels[labels.indexOf('导入文件…') + 1]).toBe('插入图片…');
    const item = menuItem('插入图片…');
    expect(item.querySelector('kbd')?.textContent).toBe('I');
    expect(item.querySelector('.menu-icon')?.innerHTML).toBe(inPage(ICONS.picture));

    item.click();
    expect(commandsRun).toEqual(['insert_image']);
    expect(root.querySelector('.popup')).toBeNull();
  });

  test('the menu of the empty canvas has it after pasting', () => {
    rightClick(300, 300);
    expect(menuLabels().slice(0, 3)).toEqual(['粘贴', '插入图片…', '全选']);
    const item = menuItem('插入图片…');
    expect(item.querySelector('kbd')?.textContent).toBe('I');

    item.click();
    expect(commandsRun).toEqual(['insert_image']);
    expect(root.querySelector('.popup')).toBeNull();
  });

  test('the empty board says which key inserts one', () => {
    const lines = [...root.querySelectorAll('.welcome p')].map((line) => line.textContent);
    expect(lines).toContain('按 9 插入公式 · 按 M 写 Markdown · 按 I 插入图片');
  });

  test('the list of shortcuts has the key, and how a picture is resized', () => {
    ui.openHelp();
    const list = root.querySelector('.shortcuts')!;
    const names = [...list.querySelectorAll('dt')].map((name) => name.textContent);
    const keys = [...list.querySelectorAll('dd')].map((key) => key.textContent);
    const rows = names.map((name, i) => [name, keys[i]]);
    expect(rows).toContainEqual(['插入图片', 'I']);
    expect(rows).toContainEqual(['图片缩放', '默认等比，按住 Shift 自由拉伸']);
  });
});

// ----------------------------------------------------------------- style panel

describe('the style panel', () => {
  const slider = (): HTMLInputElement => root.querySelector<HTMLInputElement>('.panel .slider')!;

  test('for a picture it has opacity, layers and actions, and nothing else', async () => {
    const el = picture({ opacity: 40 });
    await show([el], [el]);
    expect(panelSections()).toEqual(['透明度', '图层', '操作']);
    expect(slider().value).toBe('40');
  });

  test('the opacity it sets is the picture’s', async () => {
    const el = picture();
    await show([el], [el]);
    slider().value = '70';
    slider().dispatchEvent(new Event('input', { bubbles: true }));
    slider().dispatchEvent(new Event('change', { bubbles: true }));
    expect(editor.store.get(el.id)?.opacity).toBe(70);
  });

  test('with a rectangle selected beside the picture, the stroke is back', async () => {
    const el = picture();
    const box: ShapeElement = { ...elements.newShape('rectangle', 100, 100, STYLE), width: 80, height: 60 };
    await show([el, box], [el, box]);
    expect(panelSections()).toContain('描边');
    expect(panelSections()).toEqual(expect.arrayContaining(['透明度', '图层', '操作']));

    // The stroke chosen there is the rectangle's: a picture has none.
    const swatch = [...root.querySelectorAll<HTMLButtonElement>('.panel .swatch')].find((button) => button.title === '#e03131')!;
    swatch.click();
    expect(editor.store.get(box.id)?.strokeColor).toBe('#e03131');
    expect(editor.store.get(el.id)?.strokeColor).toBe('transparent');
  });

  test('a picture and a Markdown note have no stroke between them', async () => {
    const el = picture();
    const note = elements.newMarkdown(100, 100, STYLE, 'a note');
    await show([el, note], [el, note]);
    expect(panelSections()).toEqual(['字号', '透明度', '图层', '操作']);
  });
});

// ----------------------------------------------------------------- interaction

describe('a picture on the canvas', () => {
  test('an arrow drawn onto it attaches to it', async () => {
    const el = picture();
    await show([el]);
    editor.store.setApp({ tool: 'arrow' });

    fire('pointerdown', 100, 275);
    fire('pointermove', 250, 275);
    fire('pointermove', 500, 275);
    fire('pointerup', 500, 275);

    const arrow = editor.store.elements.find((other): other is LinearElement => other.type === 'arrow')!;
    expect(arrow.endBinding?.elementId).toBe(el.id);
    expect(arrow.startBinding ?? null).toBeNull();
    // It ends at the picture's box, which is its outline, not where the pointer was let go inside it.
    const [endX, endY] = elements.scenePoints(arrow).at(-1)!;
    expect(endX).toBeLessThanOrEqual(el.x);
    expect(endX).toBeGreaterThan(el.x - 20);
    expect(endY).toBeCloseTo(275);
  });

  test('an arrow begun on it attaches at its start', async () => {
    const el = picture();
    await show([el]);
    editor.store.setApp({ tool: 'arrow' });

    fire('pointerdown', 500, 275);
    fire('pointermove', 700, 275);
    fire('pointermove', 800, 275);
    fire('pointerup', 800, 275);

    const arrow = editor.store.elements.find((other): other is LinearElement => other.type === 'arrow')!;
    expect(arrow.startBinding?.elementId).toBe(el.id);
    expect(arrow.endBinding ?? null).toBeNull();
  });

  test('Enter and a double click open nothing on it', async () => {
    const el = picture();
    await show([el], [el]);

    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    window.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(editor.store.app.editingId).toBeNull();

    canvas().dispatchEvent(new MouseEvent('dblclick', { clientX: 500, clientY: 275, bubbles: true }));
    expect(editor.store.app.editingId).toBeNull();
    expect(editor.store.elements).toEqual([el]);
    expect(document.querySelector('textarea')).toBeNull();

    // Beside it, a double click begins a text as on any empty spot.
    canvas().dispatchEvent(new MouseEvent('dblclick', { clientX: 100, clientY: 100, bubbles: true }));
    expect(editor.store.app.editingId).not.toBeNull();
    expect(document.querySelector('textarea')).not.toBeNull();
  });
});

// ------------------------------------------------------- pasting from the menu

describe('pasting from the context menu', () => {
  interface Item {
    types: string[];
    getType(type: string): Promise<Blob>;
    /** The kinds asked of it, in order. */
    asked: string[];
  }

  /** What one thing on the system clipboard is, by kind, in the order given. */
  function item(kinds: Record<string, Blob | string>): Item {
    const asked: string[] = [];
    return {
      types: Object.keys(kinds),
      asked,
      getType: async (type) => {
        asked.push(type);
        const value = kinds[type];
        return typeof value === 'string' ? new Blob([value], { type }) : value;
      },
    };
  }

  const png = (bytes: Uint8Array): Blob => new Blob([bytes.slice()], { type: 'image/png' });

  /** Stands in for the system clipboard until the test is over; counts what is asked of it. */
  function systemClipboard(parts: { read?: () => Promise<Item[]>; readText?: () => Promise<string> }): { reads: number; textReads: number } {
    const counts = { reads: 0, textReads: 0 };
    const { read, readText } = parts;
    const clipboard = {
      ...(read ? { read: () => (counts.reads++, read()) } : {}),
      ...(readText ? { readText: () => (counts.textReads++, readText()) } : {}),
    };
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
    onTestFinished(() => void Reflect.deleteProperty(navigator, 'clipboard'));
    return counts;
  }

  /** The editor's own paste, noted and not carried out: what the text becomes is not the menu's affair. */
  function notedPaste(): { calls: unknown[][] } {
    const noted = { calls: [] as unknown[][] };
    const spy = vi.spyOn(editor, 'paste').mockImplementation((...args: unknown[]) => void noted.calls.push(args));
    onTestFinished(() => spy.mockRestore());
    return noted;
  }

  /** Chooses 粘贴 in the menu of the empty canvas, opened at a point. */
  function pasteAt(x: number, y: number): void {
    rightClick(x, y);
    menuItem('粘贴').click();
  }

  const images = (): ImageElement[] => editor.store.elements.filter((el): el is ImageElement => el.type === 'image');

  test('a picture on the clipboard is put where the menu was opened', async () => {
    const bytes = pngBytes(40, 30, 100);
    const board = systemClipboard({ read: async () => [item({ 'image/png': png(bytes) })], readText: async () => '' });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(images()).toHaveLength(1));

    // Not fitted to a view that has no size here: as large as it is, its middle at the point.
    expect(images()[0]).toMatchObject({ fileId: sha1Hex(bytes), x: 380, y: 285, width: 40, height: 30 });
    expect(editor.pictures.has(sha1Hex(bytes))).toBe(true);
    expect([...editor.store.app.selectedIds]).toEqual([images()[0].id]);
    expect(paste.calls).toEqual([]);
    expect(board).toEqual({ reads: 1, textReads: 0 });
  });

  test('of a picture there in several kinds the first is taken', async () => {
    const first = pngBytes(40, 30, 100);
    const one = item({ 'text/html': '<img>', 'image/png': png(first), 'image/jpeg': new Blob([jpegBytes(100).slice()], { type: 'image/jpeg' }) });
    const other = item({ 'image/png': png(pngBytes(64, 64, 100)) });
    systemClipboard({ read: async () => [one, other] });

    pasteAt(400, 300);
    await vi.waitFor(() => expect(images()).toHaveLength(1));
    await settle();

    expect(images().map((el) => el.fileId)).toEqual([sha1Hex(first)]);
    expect(one.asked).toEqual(['image/png']);
    expect(other.asked).toEqual([]);
  });

  test('text on the clipboard is pasted as ⌘V pastes it', async () => {
    const board = systemClipboard({ read: async () => [item({ 'text/html': '<b>hello</b>', 'text/plain': 'hello' })], readText: async () => 'not asked for' });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(paste.calls).toEqual([['hello']]));
    await settle();

    expect(paste.calls).toHaveLength(1);
    expect(board.textReads).toBe(0);
  });

  test('cells copied from a table stay text though a picture of them came along', async () => {
    systemClipboard({ read: async () => [item({ 'text/plain': 'a\tb\n1\t2', 'image/png': png(pngBytes(40, 30, 100)) })] });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(paste.calls).toEqual([['a\tb\n1\t2']]));
    await settle();

    expect(images()).toEqual([]);
  });

  test('text copied as text stays text though a picture of it came along', async () => {
    // One column of cells: no TAB in it, and the table it was copied from beside it.
    const table = '<table><tr><td>Alice</td></tr><tr><td>Bob</td></tr></table>';
    const cells = item({ 'text/plain': 'Alice\nBob', 'text/html': table, 'image/png': png(pngBytes(40, 30, 100)) });
    systemClipboard({ read: async () => [cells] });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(paste.calls).toEqual([['Alice\nBob']]));
    await settle();

    expect(images()).toEqual([]);
    expect(cells.asked).toContain('text/html');
  });

  test('so does text that comes as rich text beside it, which is not read for that', async () => {
    const words = item({ 'text/plain': 'Total revenue', 'text/rtf': '{\\rtf1 Total revenue}', 'image/png': png(pngBytes(40, 30, 100)) });
    systemClipboard({ read: async () => [words] });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(paste.calls).toEqual([['Total revenue']]));
    await settle();

    expect(images()).toEqual([]);
    expect(words.asked).not.toContain('text/rtf');
  });

  test('a picture copied in a browser is still the picture: the text beside it only stands for it', async () => {
    const bytes = pngBytes(40, 30, 100);
    const html = `<meta charset='utf-8'><html><body><!--StartFragment--><img src="https://example.com/cat.png" alt="A cat"/><!--EndFragment--></body></html>`;
    systemClipboard({ read: async () => [item({ 'text/html': html, 'text/plain': 'A cat', 'image/png': png(bytes) })] });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(images()).toHaveLength(1));

    expect(images()[0].fileId).toBe(sha1Hex(bytes));
    expect(paste.calls).toEqual([]);
  });

  test('where the clipboard may not be read whole, its text is', async () => {
    const board = systemClipboard({ read: () => Promise.reject(new Error('not allowed')), readText: async () => 'from the text' });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(paste.calls).toEqual([['from the text']]));

    expect(board).toEqual({ reads: 1, textReads: 1 });
  });

  test('a kind that cannot be had is a clipboard that cannot be read', async () => {
    const broken: Item = { types: ['image/png'], asked: [], getType: () => Promise.reject(new Error('gone')) };
    systemClipboard({ read: async () => [broken], readText: async () => 'from the text' });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(paste.calls).toEqual([['from the text']]));
    expect(images()).toEqual([]);
  });

  test('a clipboard with nothing to paste leaves it to what was last copied here', async () => {
    const board = systemClipboard({ read: async () => [item({ 'text/html': '<hr>' })], readText: async () => '' });
    const paste = notedPaste();
    const copiedHere = vi.spyOn(editor, 'hasClipboard', 'get').mockReturnValue(true);
    onTestFinished(() => copiedHere.mockRestore());

    pasteAt(400, 300);
    // Without a text: the editor pastes its own copy.
    await vi.waitFor(() => expect(paste.calls).toEqual([[]]));

    expect(board).toEqual({ reads: 1, textReads: 1 });
  });

  test('and with nothing copied here either, it says how to paste', async () => {
    systemClipboard({ read: async () => [], readText: async () => '' });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(root.querySelector('.toast')?.textContent).toMatch(/^请使用 .*V 粘贴$/));

    expect(paste.calls).toEqual([]);
    expect(editor.store.elements).toEqual([]);
  });

  test('a clipboard that only gives text is read as before', async () => {
    const board = systemClipboard({ readText: async () => 'only text' });
    const paste = notedPaste();

    pasteAt(400, 300);
    await vi.waitFor(() => expect(paste.calls).toEqual([['only text']]));

    expect(board).toEqual({ reads: 0, textReads: 1 });
  });
});

// --------------------------------------------------------------- export dialog

describe('the export dialog', () => {
  const preview = (): HTMLElement => root.querySelector<HTMLElement>('.export-preview')!;
  const shownCanvas = (): HTMLCanvasElement => preview().firstElementChild as HTMLCanvasElement;
  const action = (label: string): HTMLButtonElement =>
    [...root.querySelectorAll<HTMLButtonElement>('.modal-actions button')].find((button) => button.textContent === label)!;

  /** The pictures a canvas was given to draw, as the fake decoder made them, with where they were drawn. */
  const drawn = (target: HTMLCanvasElement): unknown[][] =>
    (painted.get(target) ?? []).map(([image, ...box]) => [(image as FakeImage).dataURL, ...box]);

  test('the preview shows a picture that is decoded, at once', async () => {
    const el = picture();
    await show([el]);
    await editor.pictureView.whenReady([el.fileId]);

    ui.openExportDialog();

    expect(drawn(shownCanvas())).toEqual([[editor.pictures.record(el.fileId)!.dataURL, 0, 0, 200, 150]]);
  });

  test('a picture not decoded yet is a box at first, and the preview is rendered again when it is ready', async () => {
    decoder.hold();
    const el = picture();
    await show([el]);

    ui.openExportDialog();
    const first = shownCanvas();
    expect(drawn(first)).toEqual([]);

    // Still waiting: nothing is rendered meanwhile.
    await settle();
    expect(shownCanvas()).toBe(first);

    decoder.release();
    await editor.pictureView.whenReady([el.fileId]);
    await settle();

    const second = shownCanvas();
    expect(second).not.toBe(first);
    expect(preview().children).toHaveLength(1);
    expect(drawn(second)).toEqual([[editor.pictures.record(el.fileId)!.dataURL, 0, 0, 200, 150]]);
  });

  test('a preview that is no longer shown is not rendered again', async () => {
    decoder.hold();
    const el = picture();
    await show([el]);

    ui.openExportDialog();
    const closed = preview();
    const first = shownCanvas();
    root.querySelector<HTMLButtonElement>('.modal-header .icon-btn')!.click();
    expect(closed.isConnected).toBe(false);

    decoder.release();
    await editor.pictureView.whenReady([el.fileId]);
    await settle();

    expect(closed.firstElementChild).toBe(first);
  });

  test('what it copies and saves is given the board’s pictures', async () => {
    const el = picture();
    await show([el]);
    ui.openExportDialog();

    action('复制 PNG').click();
    action('保存 SVG').click();
    action('保存 PNG').click();

    expect(copied.map((options) => options.pictures === editor.pictureView)).toEqual([true]);
    expect(saved.map(({ format, options }) => [format, options.pictures === editor.pictureView])).toEqual([
      ['svg', true],
      ['png', true],
    ]);
  });
});
