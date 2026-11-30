// @vitest-environment happy-dom
/**
 * The look of a whole drawing, sketched by hand or clean, and the switch
 * between the two.
 */

import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { CurrentStyle, FormulaElement, LinearElement, SceneElement, ShapeElement, TextElement } from '../src/types';

type BoardStyleModule = typeof import('../src/boardStyle');
type Bindings = typeof import('../src/bindings');
type Elements = typeof import('../src/elements');
type MathModule = typeof import('../src/math');
type Text = typeof import('../src/text');
type EditorModule = typeof import('../src/editor');
type Editor = InstanceType<EditorModule['Editor']>;

let boardStyle: BoardStyleModule;
let bindings: Bindings;
let elements: Elements;
let text: Text;
let math: MathModule;
let editor: Editor;
let root: HTMLElement;
let sketchButton: HTMLButtonElement;
let cleanButton: HTMLButtonElement;
/** Messages the editor has shown since the test started. */
let notices: string[] = [];

/** Width of a character of the regular font, as a share of the font size, once the font has loaded. */
const REGULAR_WIDTH = 0.6;
/** What it measures as right now: a test sets another value to stand for the fallback drawn until the font arrives. */
let regularWidth = REGULAR_WIDTH;

/**
 * Canvas stand-in: draws nothing, and measures every character as half the
 * font size, or a little wider in the regular font, so that a change of font
 * changes the width of text as it does with the real fonts.
 */
function fakeContext(): object {
  const state: Record<string | symbol, unknown> = {
    font: '10px sans-serif',
    measureText: (line: string) => {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10);
      return { width: line.length * size * (/Nunito/.test(String(state.font)) ? regularWidth : 0.5) };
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
  // Freehand strokes are painted as paths, which this environment does not have.
  (globalThis as { Path2D?: unknown }).Path2D ??= class {};
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  boardStyle = await import('../src/boardStyle');
  bindings = await import('../src/bindings');
  elements = await import('../src/elements');
  text = await import('../src/text');
  math = await import('../src/math');
  const { Editor } = await import('../src/editor');
  const { mountUI } = await import('../src/ui');

  root = document.createElement('div');
  const stage = document.createElement('div');
  root.append(stage);
  document.body.append(root);
  editor = new Editor(stage);
  // The two commands as the application wires them.
  mountUI(root, editor, (id) => {
    if (id === 'style_sketch') editor.setBoardStyle('sketch');
    if (id === 'style_clean') editor.setBoardStyle('clean');
  });
  [sketchButton, cleanButton] = [...root.querySelectorAll<HTMLButtonElement>('.style-btn')];
  // What the editor says is noted, and shown as the application shows it.
  const show = editor.notify;
  editor.notify = (message, remark) => {
    notices.push(message);
    show(message, remark);
  };
});

/** The message showing at the bottom of the window, if one is. */
const showing = (): string | null => document.querySelector('.toast')?.textContent ?? null;

const SKETCH: CurrentStyle = {
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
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
const CLEAN: CurrentStyle = { ...SKETCH, roughness: 0, fontFamily: 'normal' };

const box = (style: CurrentStyle, label = ''): ShapeElement => ({ ...elements.newShape('rectangle', 0, 0, style), width: 200, height: 120, text: label });
const note = (style: CurrentStyle, content = 'note'): TextElement => elements.newText(0, 300, style, content);
const arrow = (style: CurrentStyle): LinearElement => ({
  ...elements.newLinear('arrow', 300, 0, style),
  width: 100,
  height: 0,
  points: [
    [0, 0],
    [100, 0],
  ],
});
const formula = (style: CurrentStyle): FormulaElement => elements.newFormula(0, 500, style, 'x^2');

/** The interface follows the editor once per drawn frame: waits for the next one. */
const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** How many states the undo history holds. */
const undoSteps = (): number => (editor.history as unknown as { undoStack: unknown[] }).undoStack.length;

const get = <T extends SceneElement>(el: T): T => editor.store.get(el.id) as T;
const pressed = (): [string | null, string | null] => [sketchButton.getAttribute('aria-pressed'), cleanButton.getAttribute('aria-pressed')];

/** Starts a test from this drawing and these defaults, with nothing selected and an empty history. */
async function start(drawing: SceneElement[], current: CurrentStyle = SKETCH): Promise<void> {
  editor.finishEditing();
  root.querySelector('.main-menu')?.remove();
  document.querySelector('.toast')?.remove();
  notices = [];
  editor.store.setElements(drawing);
  editor.store.setApp({ selectedIds: new Set(), tool: 'selection', editingId: null, current: { ...current } });
  editor.history.reset();
  await frame();
}

beforeEach(() => {
  regularWidth = REGULAR_WIDTH;
  return start([]);
});

/** The font arrives that text was measured without: from now on it measures as itself. */
function fontArrives(): void {
  regularWidth = REGULAR_WIDTH;
  editor.refitText();
}

/** Types into the text box that is open: what it holds is now `content`. */
function type(content: string): void {
  const textarea = root.querySelector<HTMLTextAreaElement>('textarea.text-editor')!;
  textarea.value = content;
  textarea.dispatchEvent(new Event('input'));
}

/** Writes a label into a shape as the user does: opens its text box, types, closes it. */
function write(shape: ShapeElement, content: string): void {
  editor.editText(shape.id);
  type(content);
  editor.finishEditing();
}

/** What new elements are drawn with, as far as a look decides it. */
const next = (): [number, string] => [editor.store.app.current.roughness, editor.store.app.current.fontFamily];

/** Moves one element a little: a step that has nothing to do with the look. */
function nudge(el: SceneElement): void {
  editor.store.setApp({ selectedIds: new Set([el.id]) });
  editor.nudge(10, 0);
  editor.store.setApp({ selectedIds: new Set() });
}

describe('the look of a drawing', () => {
  test('an empty drawing has the look of what would be drawn next', () => {
    expect(boardStyle.boardStyleOf([], SKETCH)).toBe('sketch');
    expect(boardStyle.boardStyleOf([], CLEAN)).toBe('clean');
    expect(boardStyle.boardStyleOf([], { ...SKETCH, roughness: 2 })).toBe('sketch');
  });

  test('rough lines with the regular font, or exact lines with handwriting, are a mix', () => {
    expect(boardStyle.boardStyleOf([], { ...SKETCH, fontFamily: 'normal' })).toBeNull();
    expect(boardStyle.boardStyleOf([], { ...CLEAN, fontFamily: 'hand' })).toBeNull();
    expect(boardStyle.boardStyleOf([box(SKETCH), note(CLEAN)], SKETCH)).toBeNull();
    expect(boardStyle.boardStyleOf([box(SKETCH), box(CLEAN)], SKETCH)).toBeNull();
    expect(boardStyle.boardStyleOf([note(SKETCH), note(CLEAN)], SKETCH)).toBeNull();
  });

  test('the code font belongs to both looks', () => {
    expect(boardStyle.boardStyleOf([], { ...SKETCH, fontFamily: 'code' })).toBe('sketch');
    expect(boardStyle.boardStyleOf([], { ...CLEAN, fontFamily: 'code' })).toBe('clean');
    expect(boardStyle.boardStyleOf([box(SKETCH, 'a'), note({ ...SKETCH, fontFamily: 'code' })], CLEAN)).toBe('sketch');
    expect(boardStyle.boardStyleOf([box(CLEAN, 'a'), note({ ...CLEAN, fontFamily: 'code' })], SKETCH)).toBe('clean');
  });

  test('what is drawn decides, not what would be drawn next', () => {
    expect(boardStyle.boardStyleOf([box(SKETCH)], CLEAN)).toBe('sketch');
    expect(boardStyle.boardStyleOf([note(CLEAN)], SKETCH)).toBe('clean');
  });

  test('only what shows counts: the font of a shape without a label does not', () => {
    expect(boardStyle.boardStyleOf([box({ ...SKETCH, fontFamily: 'normal' })], SKETCH)).toBe('sketch');
    expect(boardStyle.boardStyleOf([box({ ...SKETCH, fontFamily: 'normal' }, 'label')], SKETCH)).toBeNull();
  });

  test('lines and arrows count like shapes', () => {
    const plain = (style: CurrentStyle): LinearElement => ({ ...arrow(style), type: 'line' });
    expect(boardStyle.boardStyleOf([arrow(CLEAN)], SKETCH)).toBe('clean');
    expect(boardStyle.boardStyleOf([plain(SKETCH)], CLEAN)).toBe('sketch');
    expect(boardStyle.boardStyleOf([box(SKETCH), arrow(CLEAN)], SKETCH)).toBeNull();
    expect(boardStyle.boardStyleOf([note(CLEAN), plain(SKETCH)], CLEAN)).toBeNull();
  });

  test('nor does the roughness of text, formulas or freehand strokes, which are not drawn with it', () => {
    const stroke = elements.newFreedraw(0, 0, CLEAN, true);
    expect(boardStyle.boardStyleOf([note({ ...SKETCH, roughness: 0 })], SKETCH)).toBe('sketch');
    expect(boardStyle.boardStyleOf([formula(CLEAN), stroke, box(SKETCH)], SKETCH)).toBe('sketch');
    // Nothing here shows a look: the next element's does.
    expect(boardStyle.boardStyleOf([formula(CLEAN), stroke], SKETCH)).toBe('sketch');
    expect(boardStyle.boardStyleOf([formula(SKETCH), stroke], CLEAN)).toBe('clean');
  });
});

describe('switching the whole drawing', () => {
  test('to sketched: every line turns rough and every text handwritten', async () => {
    const shape = box(CLEAN, 'label');
    const line = arrow(CLEAN);
    const words = note(CLEAN);
    await start([shape, line, words], CLEAN);
    editor.setBoardStyle('sketch');
    expect(get(shape)).toMatchObject({ roughness: 1, fontFamily: 'hand' });
    expect(get(line).roughness).toBe(1);
    expect(get(words).fontFamily).toBe('hand');
    expect(editor.boardStyle()).toBe('sketch');
  });

  test('to clean: every line turns exact and handwriting becomes the regular font', async () => {
    const shape = box(SKETCH, 'label');
    const line = arrow({ ...SKETCH, roughness: 2 });
    const words = note(SKETCH);
    await start([shape, line, words]);
    editor.setBoardStyle('clean');
    expect(get(shape)).toMatchObject({ roughness: 0, fontFamily: 'normal' });
    expect(get(line).roughness).toBe(0);
    expect(get(words).fontFamily).toBe('normal');
    expect(editor.boardStyle()).toBe('clean');
  });

  test('every kind of shape and line takes the look', async () => {
    const kinds: SceneElement[] = [{ ...box(CLEAN, 'a'), type: 'ellipse' }, { ...box(CLEAN, 'b'), type: 'diamond' }, { ...arrow(CLEAN), type: 'line' }];
    await start(kinds, CLEAN);
    editor.setBoardStyle('sketch');
    for (const el of kinds) expect(get(el).roughness).toBe(1);
    expect((get(kinds[0]) as ShapeElement).fontFamily).toBe('hand');
    expect((get(kinds[1]) as ShapeElement).fontFamily).toBe('hand');
    editor.setBoardStyle('clean');
    for (const el of kinds) expect(get(el).roughness).toBe(0);
    expect((get(kinds[0]) as ShapeElement).fontFamily).toBe('normal');
    expect((get(kinds[1]) as ShapeElement).fontFamily).toBe('normal');
  });

  test('very sketchy lines stay as sketchy as they were', async () => {
    const wild = box({ ...SKETCH, roughness: 2 });
    const plain = box(CLEAN);
    await start([wild, plain], CLEAN);
    editor.setBoardStyle('sketch');
    expect(get(wild).roughness).toBe(2);
    expect(get(plain).roughness).toBe(1);
  });

  test('text in the code font is left alone both ways', async () => {
    const code = note({ ...CLEAN, fontFamily: 'code' }, 'let x = 1');
    const labelled = box({ ...CLEAN, fontFamily: 'code' }, 'fn()');
    await start([code, labelled], CLEAN);
    editor.setBoardStyle('sketch');
    expect(get(code)).toBe(code);
    expect(get(labelled)).toMatchObject({ roughness: 1, fontFamily: 'code' });
    expect(editor.boardStyle()).toBe('sketch');
    editor.setBoardStyle('clean');
    expect(get(code)).toBe(code);
    expect(get(labelled)).toMatchObject({ roughness: 0, fontFamily: 'code' });
  });

  test('there and back gives the drawing it started from', async () => {
    const drawing = [box(SKETCH), arrow(SKETCH), note(SKETCH, 'two\nlines'), note({ ...SKETCH, fontFamily: 'code' }), formula(SKETCH)];
    await start(drawing);
    editor.setBoardStyle('clean');
    editor.setBoardStyle('sketch');
    expect(editor.store.elements).toEqual(drawing);
  });

  test('text is measured again in its new font, from the edge it is aligned to', async () => {
    const left = note(SKETCH, 'one\ntwo');
    const right = { ...note({ ...SKETCH, textAlign: 'right' }, 'one\ntwo'), y: 400 };
    await start([left, right]);
    editor.setBoardStyle('clean');
    const size = text.measureText('one\ntwo', 20, 'normal');
    expect(size.height).not.toBe(left.height);
    expect(size.width).not.toBe(left.width);
    for (const el of [left, right]) expect(get(el)).toMatchObject({ width: size.width, height: size.height });
    expect(get(left).x).toBe(left.x);
    expect(get(right).x + get(right).width).toBe(right.x + right.width);
  });

  test('a shape grows around its centre when its label no longer fits', async () => {
    const tight = { ...box(SKETCH, 'one\ntwo\nthree') };
    const fitted = { ...tight, height: text.minHeightForLabel(tight) };
    await start([fitted]);
    editor.setBoardStyle('clean');
    const grown = get(fitted);
    expect(grown.height).toBe(text.minHeightForLabel(grown));
    expect(grown.height).toBeGreaterThan(fitted.height);
    expect(grown.y + grown.height / 2).toBeCloseTo(fitted.y + fitted.height / 2);
  });

  test('an arrow attached to a shape that grows follows its edge, all in one step', async () => {
    const tight = box(SKETCH, 'one\ntwo\nthree');
    const shape = { ...tight, height: text.minHeightForLabel(tight) };
    const loose: LinearElement = {
      ...elements.newLinear('arrow', 100, -200, SKETCH),
      width: 0,
      height: 190,
      points: [
        [0, 0],
        [0, 190],
      ],
      endBinding: { elementId: shape.id, ax: 0.5, ay: 0.5 },
    };
    const drawing = [...bindings.rebindArrows([shape, loose])];
    const line = drawing[1];
    await start(drawing);
    const before = undoSteps();
    editor.setBoardStyle('clean');
    expect(get(shape).height).toBeGreaterThan(shape.height);
    // The arrow ends where an arrow attached to the shape as it is now ends, which is not where it ended.
    expect(get(line)).not.toEqual(line);
    expect([...bindings.rebindArrows(editor.store.elements)]).toEqual([...editor.store.elements]);
    expect(undoSteps()).toBe(before + 1);
    editor.undo();
    expect(editor.store.elements).toEqual(drawing);
  });

  test('the tool in use stays in use', async () => {
    await start([box(CLEAN)], CLEAN);
    editor.setTool('rectangle');
    editor.setBoardStyle('sketch');
    expect(editor.store.app.tool).toBe('rectangle');
  });

  test('formulas and freehand strokes are not touched', async () => {
    const math = formula(CLEAN);
    const stroke = elements.newFreedraw(0, 0, CLEAN, true);
    await start([math, stroke, box(CLEAN)], CLEAN);
    editor.setBoardStyle('sketch');
    expect(get(math)).toBe(math);
    expect(get(stroke)).toBe(stroke);
  });

  test('everything changes whatever is selected, and the selection stays', async () => {
    const one = box(CLEAN);
    const other = box(CLEAN);
    await start([one, other], CLEAN);
    editor.store.setApp({ selectedIds: new Set([one.id]) });
    editor.setBoardStyle('sketch');
    expect(get(one).roughness).toBe(1);
    expect(get(other).roughness).toBe(1);
    expect([...editor.store.app.selectedIds]).toEqual([one.id]);
  });

  test('the font of a shape without a label shows nowhere, and is left alone', async () => {
    const empty = box(CLEAN);
    await start([empty], CLEAN);
    editor.setBoardStyle('sketch');
    expect(get(empty)).toMatchObject({ roughness: 1, fontFamily: 'normal' });
  });
});

describe('what is drawn next', () => {
  test('follows the look that was chosen', async () => {
    await start([], CLEAN);
    editor.setBoardStyle('sketch');
    expect(editor.store.app.current).toMatchObject({ roughness: 1, fontFamily: 'hand' });
    editor.setBoardStyle('clean');
    expect(editor.store.app.current).toMatchObject({ roughness: 0, fontFamily: 'normal' });
  });

  test('from the code font as well: new text is in the font of the look', async () => {
    await start([], { ...CLEAN, fontFamily: 'code' });
    editor.setBoardStyle('sketch');
    expect(editor.store.app.current.fontFamily).toBe('hand');
    await start([], { ...SKETCH, fontFamily: 'code' });
    editor.setBoardStyle('clean');
    expect(editor.store.app.current.fontFamily).toBe('normal');
  });

  test('very sketchy stays the default when the drawing is switched to sketched', async () => {
    await start([box(CLEAN)], { ...SKETCH, roughness: 2 });
    editor.setBoardStyle('sketch');
    expect(editor.store.app.current.roughness).toBe(2);
  });

  test('very sketchy does not survive a switch to clean', async () => {
    await start([], { ...SKETCH, roughness: 2 });
    editor.setBoardStyle('clean');
    expect(editor.store.app.current.roughness).toBe(0);
  });

  test('is set even when the drawing already has that look', async () => {
    const shape = box(SKETCH);
    await start([shape], CLEAN);
    editor.setBoardStyle('sketch');
    expect(get(shape)).toBe(shape);
    expect(editor.store.app.current).toMatchObject({ roughness: 1, fontFamily: 'hand' });
  });

  test('nothing else about it changes', async () => {
    await start([], { ...CLEAN, strokeColor: '#e03131', strokeWidth: 4, roundness: 'sharp', fontSize: 36 });
    editor.setBoardStyle('sketch');
    expect(editor.store.app.current).toEqual({ ...SKETCH, strokeColor: '#e03131', strokeWidth: 4, roundness: 'sharp', fontSize: 36 });
  });
});

describe('the first label of a shape', () => {
  /** The fonts of the style panel that show as chosen. */
  const chosenFonts = (): string[] =>
    [...root.querySelectorAll<HTMLButtonElement>('.option-btn')]
      .filter((button) => button.querySelector('.font-sample') && button.getAttribute('aria-pressed') === 'true')
      .map((button) => button.title);

  test('is in the look the drawing was switched to, whatever font the shape had before', async () => {
    // Drawn while the code font was the one in use, as the text beside it.
    const empty = box({ ...CLEAN, fontFamily: 'code' });
    await start([empty, note({ ...CLEAN, fontFamily: 'code' })], { ...CLEAN, fontFamily: 'code' });
    editor.setBoardStyle('sketch');
    write(empty, 'label');
    expect(get(empty)).toMatchObject({ text: 'label', fontFamily: 'hand' });
  });

  test('also when the press changed nothing that shows', async () => {
    // A clean drawing as Excalidraw files give it: shapes without a label carry the handwriting font.
    const empty = box({ ...CLEAN, fontFamily: 'hand' });
    await start([empty, box(CLEAN, 'label')]);
    cleanButton.click();
    write(empty, 'new');
    expect(get(empty)).toMatchObject({ text: 'new', fontFamily: 'normal' });
    expect(editor.boardStyle()).toBe('clean');
  });

  test('and after undo and redo around that press', async () => {
    const empty = box({ ...CLEAN, fontFamily: 'hand' });
    const other = { ...box(CLEAN), x: 400 };
    await start([empty, other]);
    // A text box opened and left empty: closing it replaces the drawing by an equal one.
    editor.createTextAt(600, 600);
    cleanButton.click();
    nudge(other);
    editor.undo();
    editor.redo();
    editor.undo();
    write(empty, 'new');
    expect(get(empty).fontFamily).toBe('normal');
    expect(editor.boardStyle()).toBe('clean');
  });

  test('the text box is in that font before anything is typed, and the style panel shows it', async () => {
    const fonts = await import('../src/fonts');
    const empty = box({ ...CLEAN, fontFamily: 'hand' });
    await start([empty], CLEAN);
    editor.editText(empty.id);
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea.text-editor')!;
    expect(textarea.style.font).toContain('Nunito');
    expect(textarea.style.lineHeight).toBe(String(fonts.lineHeightOf('normal')));
    await frame();
    expect(chosenFonts()).toEqual(['常规']);
  });

  test('a font picked while the box is still empty is the one written in', async () => {
    const empty = box({ ...CLEAN, fontFamily: 'hand' });
    await start([empty], CLEAN);
    editor.editText(empty.id);
    editor.applyStyle({ fontFamily: 'code' });
    type('typed');
    editor.finishEditing();
    expect(get(empty)).toMatchObject({ text: 'typed', fontFamily: 'code' });
  });

  test('opened and closed without typing, the shape is as it was and there is nothing to undo', async () => {
    const empty = box({ ...CLEAN, fontFamily: 'hand' });
    await start([empty], CLEAN);
    editor.editText(empty.id);
    editor.finishEditing();
    expect(get(empty)).toBe(empty);
    expect(editor.history.canUndo).toBe(false);
  });

  test('a label that is there keeps its font, whatever is written next', async () => {
    const shape = box(SKETCH, 'label');
    await start([shape], { ...SKETCH, fontFamily: 'code' });
    editor.editText(shape.id);
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea.text-editor')!;
    expect(textarea.style.font).toContain('Excalifont');
    await frame();
    expect(chosenFonts()).toEqual(['手写']);
    type('label, and more');
    editor.finishEditing();
    expect(get(shape)).toMatchObject({ text: 'label, and more', fontFamily: 'hand' });
  });

  test('a label keeps its font for as long as its box is open, also when the box is empty on the way', async () => {
    // Cleared by mistake and brought back by the box's own undo: the same label as before.
    const shape = box({ ...CLEAN, fontFamily: 'code' }, 'fn()');
    await start([shape], CLEAN);
    editor.editText(shape.id);
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea.text-editor')!;
    type('');
    expect(textarea.style.font).toContain('Comic Shanns');
    await frame();
    expect(chosenFonts()).toEqual(['等宽']);
    type('fn()');
    editor.finishEditing();
    expect(get(shape)).toMatchObject({ text: 'fn()', fontFamily: 'code' });
  });

  test('one taken away, and written again another time, is a first label again', async () => {
    const shape = box(SKETCH, 'label');
    await start([shape], CLEAN);
    write(shape, '');
    expect(get(shape)).toMatchObject({ text: '', fontFamily: 'hand' });
    write(shape, 'again');
    expect(get(shape)).toMatchObject({ text: 'again', fontFamily: 'normal' });
  });

  test('a first label is in the font of new text however often the box is emptied while it is written', async () => {
    // As an input method does it in some browsers: the letters typed so far are taken out before the word goes in.
    const empty = box({ ...CLEAN, fontFamily: 'hand' });
    await start([empty], CLEAN);
    editor.editText(empty.id);
    type('ni');
    type('');
    type('你');
    editor.finishEditing();
    expect(get(empty)).toMatchObject({ text: '你', fontFamily: 'normal' });
  });
});

describe('undo', () => {
  test('a switch is one step, and undoing it restores every element', async () => {
    const drawing = [box(CLEAN, 'label'), arrow(CLEAN), note(CLEAN)];
    await start(drawing, CLEAN);
    const before = undoSteps();
    editor.setBoardStyle('sketch');
    expect(undoSteps()).toBe(before + 1);
    editor.undo();
    expect(editor.store.elements).toEqual(drawing);
    editor.redo();
    expect(editor.boardStyle()).toBe('sketch');
  });

  test('a switch that changes nothing is not a step', async () => {
    await start([box(SKETCH, 'label'), note(SKETCH)]);
    const before = undoSteps();
    editor.setBoardStyle('sketch');
    expect(undoSteps()).toBe(before);
    expect(editor.history.canUndo).toBe(false);
  });

  test('a press that changes nothing leaves attached arrows where they are', async () => {
    const shape = box(SKETCH);
    // Attached to the box, but ending 50px short of it, as an arrow from an imported file may.
    const line: LinearElement = { ...arrow(SKETCH), x: -150, y: 60, endBinding: { elementId: shape.id, ax: 0.5, ay: 0.5 } };
    expect([...bindings.rebindArrows([shape, line])]).not.toEqual([shape, line]);
    await start([shape, line]);
    const before = undoSteps();
    editor.setBoardStyle('sketch');
    expect(get(line)).toBe(line);
    expect(undoSteps()).toBe(before);
  });

  test('a press of the look the drawing has touches nothing, whatever fonts show nowhere', async () => {
    // Exact lines, and the handwriting font on a shape that has no label to show it in.
    const hidden = box({ ...CLEAN, fontFamily: 'hand' });
    const line: LinearElement = { ...arrow(CLEAN), x: -150, y: 60, endBinding: { elementId: hidden.id, ax: 0.5, ay: 0.5 } };
    await start([hidden, line, box(CLEAN, 'label')], CLEAN);
    expect(editor.boardStyle()).toBe('clean');
    const drawing = editor.store.elements;
    editor.setBoardStyle('clean');
    expect(editor.store.elements).toBe(drawing);
    expect(editor.history.canUndo).toBe(false);
  });

  test('and leaves what was undone to be redone', async () => {
    const other = box(CLEAN);
    await start([box({ ...CLEAN, fontFamily: 'hand' }), other], CLEAN);
    nudge(other);
    editor.undo();
    editor.setBoardStyle('clean');
    expect(editor.history.canRedo).toBe(true);
    editor.redo();
    expect(get(other).x).toBe(other.x + 10);
  });

  test('undoing a switch also puts back what is drawn next, and redoing sets it again', async () => {
    await start([box(CLEAN)], CLEAN);
    editor.setBoardStyle('sketch');
    editor.undo();
    expect(editor.boardStyle()).toBe('clean');
    expect(next()).toEqual([0, 'normal']);
    editor.redo();
    expect(editor.boardStyle()).toBe('sketch');
    expect(next()).toEqual([1, 'hand']);
  });

  test('the code font and very sketchy lines come back as what is drawn next', async () => {
    await start([box(CLEAN)], { ...CLEAN, fontFamily: 'code' });
    editor.setBoardStyle('sketch');
    editor.undo();
    expect(next()).toEqual([0, 'code']);
    await start([box(SKETCH)], { ...SKETCH, roughness: 2 });
    editor.setBoardStyle('clean');
    editor.undo();
    expect(next()).toEqual([2, 'hand']);
  });

  test('undoing or redoing another step leaves what is drawn next alone', async () => {
    const shape = box(CLEAN);
    await start([shape], CLEAN);
    editor.setBoardStyle('sketch');
    nudge(shape);
    // Chosen in the style panel after the switch.
    editor.store.setApp({ current: { ...editor.store.app.current, roughness: 2, fontFamily: 'code' } });
    editor.undo();
    expect(next()).toEqual([2, 'code']);
    editor.undo();
    expect(next()).toEqual([0, 'normal']);
    editor.redo();
    expect(next()).toEqual([1, 'hand']);
    editor.store.setApp({ current: { ...editor.store.app.current, roughness: 2, fontFamily: 'code' } });
    editor.redo();
    expect(next()).toEqual([2, 'code']);
  });

  test('text being typed is finished first, as a step of its own', async () => {
    const words = note(CLEAN, 'typed');
    await start([words, box(CLEAN)], CLEAN);
    editor.editText(words.id);
    expect(editor.store.app.editingId).toBe(words.id);
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea.text-editor')!;
    textarea.value = 'typed more';
    textarea.dispatchEvent(new Event('input'));
    const before = undoSteps();
    editor.setBoardStyle('sketch');
    expect(editor.store.app.editingId).toBeNull();
    expect(root.querySelector('textarea.text-editor')).toBeNull();
    expect(get(words)).toMatchObject({ text: 'typed more', fontFamily: 'hand' });
    expect(undoSteps()).toBe(before + 2);
    editor.undo();
    expect(get(words)).toMatchObject({ text: 'typed more', fontFamily: 'normal' });
    editor.undo();
    expect(get(words)).toMatchObject({ text: 'typed', fontFamily: 'normal' });
  });

  test('a formula being edited is finished first as well', async () => {
    const math = formula(CLEAN);
    await start([math, box(CLEAN), note({ ...CLEAN, fontFamily: 'code' })], CLEAN);
    editor.editText(math.id);
    expect(editor.store.app.editingId).toBe(math.id);
    expect(root.querySelector('.formula-input')).not.toBeNull();
    editor.setBoardStyle('sketch');
    expect(editor.store.app.editingId).toBeNull();
    expect(root.querySelector('.formula-input')).toBeNull();
    // Finished without a word, so the code font is pointed out as after any other press.
    expect(notices).toEqual(['等宽字体的文字保持不变']);
  });
});

describe('a font that arrives after the switch', () => {
  test('corrects the text without a step, and undo and redo of the switch stay exact', async () => {
    regularWidth = 0.55;
    const words = note(SKETCH, 'some words');
    await start([words, box(SKETCH)]);
    editor.setBoardStyle('clean');
    const early = get(words).width;
    const steps = undoSteps();
    fontArrives();
    const settled = text.measureText('some words', 20, 'normal').width;
    expect(settled).not.toBe(early);
    expect(get(words).width).toBe(settled);
    expect(undoSteps()).toBe(steps);
    editor.undo();
    expect(get(words)).toEqual(words);
    expect(next()).toEqual([1, 'hand']);
    editor.redo();
    expect(get(words).width).toBe(settled);
    expect(next()).toEqual([0, 'normal']);
  });

  test('text of a state that was no longer the latest is measured again when undo brings it back', async () => {
    regularWidth = 0.55;
    const words = note(SKETCH, 'some words');
    const shape = box(SKETCH);
    await start([words, shape]);
    editor.setBoardStyle('clean');
    nudge(shape);
    // Only the latest state is corrected when the font arrives: the one the switch produced is not.
    fontArrives();
    editor.undo();
    expect(get(shape).x).toBe(shape.x);
    expect(get(words).width).toBe(text.measureText('some words', 20, 'normal').width);
    // Measuring again is no step: what was undone can still be redone.
    expect(editor.history.canRedo).toBe(true);
    editor.redo();
    expect(get(shape).x).toBe(shape.x + 10);
    editor.undo();
    editor.undo();
    expect(get(words)).toEqual(words);
    expect(next()).toEqual([1, 'hand']);
  });

  test('and when redo brings it back', async () => {
    regularWidth = 0.55;
    const words = note(SKETCH, 'some words');
    await start([words, box(SKETCH)]);
    editor.setBoardStyle('clean');
    editor.undo();
    // The switch is undone when the font arrives: its drawing waits, as it was measured, to be redone.
    fontArrives();
    editor.redo();
    expect(get(words).width).toBe(text.measureText('some words', 20, 'normal').width);
    expect(next()).toEqual([0, 'normal']);
    editor.undo();
    expect(get(words)).toEqual(words);
    expect(next()).toEqual([1, 'hand']);
  });

  test('rotated text keeps the edge it is aligned to where it is', async () => {
    regularWidth = 0.55;
    const tilted: TextElement = { ...note({ ...CLEAN, textAlign: 'right' }, 'some words'), angle: 0.7 };
    await start([tilted], CLEAN);
    /** Where the top right corner of the text is on the canvas. */
    const corner = (el: TextElement) => math.rotatePoint(el.x + el.width, el.y, ...elements.elementCenter(el), el.angle);
    fontArrives();
    const settled = get(tilted);
    expect(settled.width).not.toBe(tilted.width);
    expect(corner(settled)[0]).toBeCloseTo(corner(tilted)[0]);
    expect(corner(settled)[1]).toBeCloseTo(corner(tilted)[1]);
  });
});

describe('text in the code font', () => {
  test('is pointed out when the look is switched, since it stays as it is', async () => {
    await start([box(CLEAN), note({ ...CLEAN, fontFamily: 'code' })], CLEAN);
    editor.setBoardStyle('sketch');
    expect(notices).toEqual(['等宽字体的文字保持不变']);
  });

  test('nothing is said when there is none, or none that shows', async () => {
    await start([box({ ...CLEAN, fontFamily: 'code' }), note(CLEAN)], { ...CLEAN, fontFamily: 'code' });
    editor.setBoardStyle('sketch');
    editor.setBoardStyle('clean');
    expect(notices).toEqual([]);
    expect(showing()).toBeNull();
  });

  test('the note shows at the bottom of the window', async () => {
    await start([note({ ...CLEAN, fontFamily: 'code' })], CLEAN);
    editor.setBoardStyle('sketch');
    expect(showing()).toBe('等宽字体的文字保持不变');
  });

  test('it gives way to a message that is showing, and takes the place of none', async () => {
    await start([note({ ...CLEAN, fontFamily: 'code' })], CLEAN);
    editor.notify('已复制');
    editor.setBoardStyle('sketch');
    expect(showing()).toBe('已复制');
    // Any other message still takes the place of the note.
    document.querySelector('.toast')!.remove();
    editor.setBoardStyle('clean');
    editor.notify('已复制');
    expect(showing()).toBe('已复制');
  });
});

describe('the switch at the bottom of the window', () => {
  test('names the two looks', () => {
    expect(sketchButton.textContent).toBe('手绘');
    expect(sketchButton.title).toContain('手绘风格');
    expect(cleanButton.textContent).toBe('工整');
    expect(cleanButton.title).toContain('工整风格');
  });

  test('shows which look the drawing has', async () => {
    await start([box(SKETCH)]);
    expect(pressed()).toEqual(['true', 'false']);
    await start([box(CLEAN)], CLEAN);
    expect(pressed()).toEqual(['false', 'true']);
  });

  test('shows neither for a drawing that mixes both', async () => {
    await start([box(SKETCH), box(CLEAN)]);
    expect(pressed()).toEqual(['false', 'false']);
  });

  test('a press switches the whole drawing', async () => {
    const shape = box(SKETCH, 'label');
    await start([shape]);
    cleanButton.click();
    await frame();
    expect(get(shape)).toMatchObject({ roughness: 0, fontFamily: 'normal' });
    expect(pressed()).toEqual(['false', 'true']);
    sketchButton.click();
    await frame();
    expect(get(shape)).toMatchObject({ roughness: 1, fontFamily: 'hand' });
    expect(pressed()).toEqual(['true', 'false']);
  });

  test('follows a change made to one element in the style panel', async () => {
    const one = box(SKETCH);
    await start([one, box(SKETCH)]);
    editor.store.setApp({ selectedIds: new Set([one.id]) });
    editor.applyStyle({ roughness: 0 });
    await frame();
    expect(pressed()).toEqual(['false', 'false']);
  });

  test('the menu marks the look the drawing has', async () => {
    const { ICONS } = await import('../src/icons');
    const tick = Object.assign(document.createElement('span'), { innerHTML: ICONS.check }).innerHTML;
    await start([box(CLEAN)], CLEAN);
    root.querySelector<HTMLButtonElement>('.menu-btn')!.click();
    const items = [...root.querySelectorAll<HTMLElement>('.main-menu .menu-item')];
    const item = (label: string) => items.find((el) => el.querySelector('.menu-label')?.textContent === label)!;
    const icon = (label: string) => item(label).querySelector('.menu-icon')!.innerHTML;
    // A checked item shows a tick in place of its own icon; the tick is what an item of its own has not.
    expect(icon('工整风格')).not.toBe(icon('手绘风格'));
    expect(icon('工整风格')).toBe(tick);
    expect(icon('手绘风格')).not.toBe(tick);
    item('手绘风格').click();
    expect(editor.boardStyle()).toBe('sketch');
    expect(root.querySelector('.main-menu')).toBeNull();
  });

  test('the menu marks the sketched look, and neither for a drawing that mixes both', async () => {
    const { ICONS } = await import('../src/icons');
    const tick = Object.assign(document.createElement('span'), { innerHTML: ICONS.check }).innerHTML;
    /** Which of the two items is ticked when the menu is opened now. */
    const ticked = (): boolean[] => {
      root.querySelector<HTMLButtonElement>('.menu-btn')!.click();
      const items = [...root.querySelectorAll<HTMLElement>('.main-menu .menu-item')];
      const marks = ['手绘风格', '工整风格'].map(
        (label) => items.find((el) => el.querySelector('.menu-label')?.textContent === label)!.querySelector('.menu-icon')!.innerHTML === tick,
      );
      root.querySelector<HTMLButtonElement>('.menu-btn')!.click();
      expect(root.querySelector('.main-menu')).toBeNull();
      return marks;
    };
    await start([box(SKETCH)]);
    expect(ticked()).toEqual([true, false]);
    await start([box(SKETCH), box(CLEAN)]);
    expect(ticked()).toEqual([false, false]);
  });
});

describe('a formula left with a mistake when the look is switched', () => {
  // Last in this file: from here on the formula engine is loaded.
  /** A drawing with text in the code font, and its formula open with a mistake typed into it. */
  async function mistake(): Promise<FormulaElement> {
    const { loadFormulaEngine } = await import('../src/formula');
    await loadFormulaEngine();
    const math = formula(CLEAN);
    await start([math, note({ ...CLEAN, fontFamily: 'code' })], CLEAN);
    editor.editText(math.id);
    const input = root.querySelector<HTMLTextAreaElement>('.formula-input')!;
    input.value = String.raw`\frac{a}{`;
    input.dispatchEvent(new Event('input'));
    return math;
  }

  test('is said, and the note about the code font does not take that message away', async () => {
    const math = await mistake();
    cleanButton.click();
    expect(get(math).latex).toBe('x^2');
    expect(showing()).toContain('公式有误');
    // Once that message has had its time, the next press points the code font out as always.
    document.querySelector('.toast')!.remove();
    sketchButton.click();
    expect(showing()).toBe('等宽字体的文字保持不变');
  });

  test('also when the look is picked in the menu with the keyboard, which closes the formula box first', async () => {
    const math = await mistake();
    root.querySelector<HTMLButtonElement>('.menu-btn')!.click();
    const label = () => document.activeElement?.querySelector('.menu-label')?.textContent;
    for (let presses = 0; label() !== '手绘风格' && presses < 20; presses++) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    }
    expect(label()).toBe('手绘风格');
    // Moving into the menu has closed the box, and that said what was wrong.
    expect(editor.store.app.editingId).toBeNull();
    expect(showing()).toContain('公式有误');
    (document.activeElement as HTMLElement).click();
    expect(editor.boardStyle()).toBe('sketch');
    expect(get(math).latex).toBe('x^2');
    expect(showing()).toContain('公式有误');
  });
});
