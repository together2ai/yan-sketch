// @vitest-environment happy-dom
/**
 * Markdown notes on the canvas: how a note is typeset, its two looks, how
 * its card behaves as an element (size, resizing, styling), and how it
 * travels (files, the clipboard, Excalidraw, pictures, dropped files). How
 * it is written is in markdownEditor.test.ts.
 */

import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MarkdownLayout, MarkdownOp } from '../src/markdownLayout';
import type { CurrentStyle, LinearElement, MarkdownElement, SceneElement } from '../src/types';

type Elements = typeof import('../src/elements');
type Layout = typeof import('../src/markdownLayout');
type Transform = typeof import('../src/transform');
type Interop = typeof import('../src/interop');
type ExportModule = typeof import('../src/export');
type Theme = typeof import('../src/markdownTheme');
type Rendering = typeof import('../src/render');
type DropFiles = typeof import('../src/dropFiles');
type Bindings = typeof import('../src/bindings');
type EditorModule = typeof import('../src/editor');
type Editor = InstanceType<EditorModule['Editor']>;

let elements: Elements;
let layout: Layout;
let transform: Transform;
let interop: Interop;
let exporting: ExportModule;
let theme: Theme;
let rendering: Rendering;
let dropFiles: DropFiles;
let bindings: Bindings;
let editor: Editor;
let root: HTMLElement;
let stage: HTMLElement;
/** Text painted on any canvas since the test started. */
let painted: string[] = [];
/** Every colour a canvas was told to fill with, in order. */
let inks: string[] = [];
/** How many pieces of text any canvas was asked to measure since the tests began. */
let measured = 0;

/**
 * Canvas stand-in: every character is half the font size wide, whatever the
 * font, so the place of everything in a typeset note can be worked out by
 * hand. Text painted is noted.
 */
function fakeContext(): object {
  const state: Record<string | symbol, unknown> = {
    font: '10px sans-serif',
    globalAlpha: 1,
    measureText: (line: string) => {
      measured++;
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10);
      return { width: [...line].length * size * 0.5 };
    },
    fillText: (line: string) => painted.push(line),
  };
  return new Proxy(state, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
    set: (target, key, value) => {
      target[key] = value;
      if (key === 'fillStyle') inks.push(String(value));
      return true;
    },
  });
}

beforeAll(async () => {
  HTMLCanvasElement.prototype.getContext = fakeContext as never;
  (globalThis as { Path2D?: unknown }).Path2D ??= class {};
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  elements = await import('../src/elements');
  layout = await import('../src/markdownLayout');
  transform = await import('../src/transform');
  interop = await import('../src/interop');
  exporting = await import('../src/export');
  theme = await import('../src/markdownTheme');
  rendering = await import('../src/render');
  dropFiles = await import('../src/dropFiles');
  bindings = await import('../src/bindings');
  const { Editor } = await import('../src/editor');
  const { mountUI } = await import('../src/ui');
  const { attachPointer } = await import('../src/pointer');
  const { attachKeyboard } = await import('../src/keyboard');

  root = document.createElement('div');
  stage = document.createElement('div');
  root.append(stage);
  document.body.append(root);
  // A stage with a size, so that the editor has a canvas to paint the drawing on.
  Object.defineProperties(stage, { clientWidth: { value: 1600 }, clientHeight: { value: 1200 } });
  editor = new Editor(stage);
  const ui = mountUI(root, editor, () => undefined);
  attachKeyboard(editor, attachPointer(editor, ui), ui, () => undefined);
  dropFiles.attachFileDrop(stage, editor, () => document.querySelector('.modal-backdrop') !== null);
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

const note = (source: string, style: CurrentStyle = STYLE): MarkdownElement => elements.newMarkdown(100, 100, style, source);
const get = <T extends SceneElement>(el: T): T => editor.store.get(el.id) as T;
const notes = (): MarkdownElement[] => editor.store.elements.filter((el): el is MarkdownElement => el.type === 'markdown');
const toasted = (): string | null => document.querySelector('.toast')?.textContent ?? null;

/** Starts a test from this drawing, with nothing selected and an empty history. */
async function start(drawing: SceneElement[] = [], current: CurrentStyle = STYLE): Promise<void> {
  editor.finishEditing();
  document.querySelector('.toast')?.remove();
  painted = [];
  editor.store.setElements(drawing);
  editor.store.setApp({ selectedIds: new Set(), tool: 'selection', editingId: null, current: { ...current }, scrollX: 0, scrollY: 0, zoom: 1, theme: 'light' });
  editor.history.reset();
  await frame();
}

beforeEach(() => start());

/** A note typeset in a column of 200px with text of 20px: ten pixels a character, twenty to a line. */
const typeset = (source: string, width = 200): MarkdownLayout => layout.layoutMarkdown(source, width, 20);
const textsOf = (result: MarkdownLayout) => result.ops.filter((op): op is Extract<MarkdownOp, { kind: 'text' }> => op.kind === 'text');
const rectsOf = (result: MarkdownLayout) => result.ops.filter((op): op is Extract<MarkdownOp, { kind: 'rect' }> => op.kind === 'rect');
const linesOf = (result: MarkdownLayout) => result.ops.filter((op): op is Extract<MarkdownOp, { kind: 'line' }> => op.kind === 'line');
const words = (result: MarkdownLayout): string[] => textsOf(result).map((op) => op.text);
/** The lines of a note as they read: what is on one baseline, from left to right, whatever way its parts are set. */
const rowsOf = (result: MarkdownLayout): string[] => {
  const rows = new Map<number, Extract<MarkdownOp, { kind: 'text' }>[]>();
  for (const op of textsOf(result)) rows.set(op.y, [...(rows.get(op.y) ?? []), op]);
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, ops]) => ops.sort((a, b) => a.x - b.x).map((op) => op.text).join(''));
};
/** The piece of text reading exactly `text`. */
const piece = (result: MarkdownLayout, text: string) => {
  const found = textsOf(result).find((op) => op.text === text);
  if (!found) throw new Error(`no piece of text reads ${JSON.stringify(text)}: ${JSON.stringify(words(result))}`);
  return found;
};

// ------------------------------------------------------------------ typesetting

describe('a typeset note', () => {
  test('wraps prose to its width, one line below the other', () => {
    const result = typeset('aaaa bbbb cccc dddd eeee ffff');
    expect(words(result)).toEqual(['aaaa bbbb cccc dddd', 'eeee ffff']);
    const [first, second] = textsOf(result);
    expect(first.x).toBe(0);
    // Lines are 1.6 times the text tall, and the text is centred in them.
    expect(first.y).toBeCloseTo(16 + 20 * 0.36);
    expect(second.y - first.y).toBeCloseTo(32);
    expect(result.height).toBeCloseTo(64);
  });

  test('is set in the system fonts, not in those of the board', () => {
    const result = typeset('prose and `code`', 600);
    expect(piece(result, 'prose and ').font).toEqual({ size: 20, mono: false, bold: false, italic: false });
    expect(layout.fontStack(piece(result, 'prose and ').font)).toMatch(/^system-ui, /);
    expect(layout.fontStack(piece(result, 'code').font)).toMatch(/^ui-monospace, /);
    expect(layout.cssFont({ size: 12, mono: false, bold: true, italic: true })).toMatch(/^italic bold 12px system-ui, /);
    for (const font of [layout.fontStack({ size: 1, mono: false, bold: false, italic: false }), layout.fontStack({ size: 1, mono: true, bold: false, italic: false })]) {
      expect(font).not.toMatch(/Excalifont|Nunito|Comic Shanns|Xiaolai/);
    }
  });

  test('keeps the lines of the source as lines', () => {
    expect(words(typeset('one\ntwo\nthree'))).toEqual(['one', 'two', 'three']);
  });

  test('breaks Chinese anywhere, but never puts closing punctuation at the start of a line', () => {
    // Twenty characters fill the line exactly; the full stop that follows takes the last of them down with it.
    const result = typeset('一二三四五六七八九十一二三四五六七八九十。然后');
    expect(words(result)).toEqual(['一二三四五六七八九十一二三四五六七八九', '十。然后']);
  });

  test('marks that close one after the other come down together, and nothing runs past the column', () => {
    const result = typeset(`${'好'.repeat(17)}真的吗？！”他说。`);
    expect(words(result)).toEqual([`${'好'.repeat(17)}真的`, '吗？！”他说。']);
    // A line of nothing but marks has nothing to bring down: it just breaks.
    const marks = typeset('。'.repeat(45));
    expect(words(marks)).toEqual(['。'.repeat(20), '。'.repeat(20), '。'.repeat(5)]);
    // Nor is a line emptied to keep a mark off the next one: the word that fills it stays.
    const word = typeset(`${'a'.repeat(19)}。。`);
    expect(words(word)).toEqual([`${'a'.repeat(19)}。`, '。']);
    expect(textsOf(word)[0].y).toBeCloseTo(16 + 20 * 0.36);
    const cell = typeset('| 问 | 答 |\n|---|---|\n| 你真的要走吗？！？！ | 是的我要走了再见吧朋友们明天见后天见 |');
    const rules = linesOf(cell).filter((line) => line.x1 === line.x2).map((line) => line.x1);
    const question = textsOf(cell).filter((op) => op.x < rules[1]);
    expect(question.every((op) => op.x + [...op.text].length * 10 <= rules[1])).toBe(true);
  });

  test('an ellipsis, and a quote closing a Latin word, are closing marks too', () => {
    // A Chinese ellipsis is two marks, which the line breaker would otherwise take for one word.
    expect(words(typeset(`${'好'.repeat(20)}……`))).toEqual(['好'.repeat(19), '好……']);
    expect(words(typeset(`他说：“${'好'.repeat(16)}……”`))).toEqual([`他说：“${'好'.repeat(15)}`, '好……”']);
    expect(words(typeset(`${'好'.repeat(20)}”and`))).toEqual(['好'.repeat(19), '好”and']);
    // Inside a word a mark changes nothing about how the word is set.
    expect(words(typeset('it’s “quoted” text…', 600))).toEqual(['it’s “quoted” text…']);
  });

  test('a mark inside a word belongs to the word: a line is not broken at an apostrophe, nor before a comma', () => {
    expect(words(typeset('aaaaaaaaaaaaaaaa it’s fine'))).toEqual(['aaaaaaaaaaaaaaaa', 'it’s fine']);
    expect(words(typeset('aaaaaaaaaaaaaaa don’t stop'))).toEqual(['aaaaaaaaaaaaaaa', 'don’t stop']);
    expect(words(typeset('aaaaaaaaaaaaaaaaa O’Brien said'))).toEqual(['aaaaaaaaaaaaaaaaa', 'O’Brien said']);
    // What follows a closing quote in the same word stays with it: a comma does not start a line.
    expect(words(typeset('aaaaaaaaaaa “quoted”, and more'))).toEqual(['aaaaaaaaaaa', '“quoted”, and more']);
    // At the end of a word a mark is still a closing mark: it brings the word down with it.
    expect(words(typeset('aaaaaaaaaaaaaa “word” next'))).toEqual(['aaaaaaaaaaaaaa', '“word” next']);
  });

  test('a word is not parted where it changes the way it is set: no line starts with the full stop after a link', () => {
    expect(rowsOf(typeset('aaaaaaaaaaaaaaa [link](u).'))).toEqual(['aaaaaaaaaaaaaaa', 'link.']);
    expect(rowsOf(typeset('aaaaaaaaaaaaaaa **bold**.'))).toEqual(['aaaaaaaaaaaaaaa', 'bold.']);
    expect(rowsOf(typeset('aaaaaaaaaaaaa **“bold”**, x'))).toEqual(['aaaaaaaaaaaaa', '“bold”, x']);
    expect(rowsOf(typeset('aaaaaaaaaaaaaaaaa **b**’s'))).toEqual(['aaaaaaaaaaaaaaaaa', 'b’s']);
    expect(rowsOf(typeset('aaaaaaaaaaaaaa (**bolder**)'))).toEqual(['aaaaaaaaaaaaaa', '(bolder)']);
    expect(rowsOf(typeset('aaaaaaaaaaaaaaaaa un**b**el'))).toEqual(['aaaaaaaaaaaaaaaaa', 'unbel']);
    // Code in a sentence fits the first line by itself (47.2 of the 50 left), but not with the full stop it must not lose.
    expect(rowsOf(typeset('aaaaaaaaaaaaaa `code`.'))).toEqual(['aaaaaaaaaaaaaa', 'code.']);
    // Between a word and a Chinese character a line breaks as ever, whichever comes first.
    expect(rowsOf(typeset(`x ${'a'.repeat(18)}好`))).toEqual([`x ${'a'.repeat(18)}`, '好']);
    expect(rowsOf(typeset(`${'好'.repeat(19)}ab`))).toEqual(['好'.repeat(19), 'ab']);
    // Between Chinese characters a line still breaks, however they are set.
    expect(rowsOf(typeset(`${'好'.repeat(19)}**好好**`))).toEqual(['好'.repeat(20), '好']);
    expect(rowsOf(typeset(`${'好'.repeat(19)}**好**，好`))).toEqual(['好'.repeat(19), '好，好']);
    // A word longer than the line is broken where it is full, at the change of style first.
    expect(rowsOf(typeset(`**${'a'.repeat(15)}**${'b'.repeat(15)}`))).toEqual(['a'.repeat(15), 'b'.repeat(15)]);
    // In a table, a column is at least as wide as such a word: the bold part and the rest of it.
    const table = typeset(`| x | y |\n|---|---|\n| **ab**cd, | ${'好'.repeat(40)} |`, 300);
    expect(piece(table, 'cd,').y).toBe(piece(table, 'ab').y);
    expect(piece(table, 'cd,').x).toBe(piece(table, 'ab').x + 20);
  });

  test('what exactly fills a line is on that line, however its widths were added up', () => {
    // Ten characters of 8.65 in a column of 86.5: the full stop is not sent on alone, nor its character with it.
    expect(rowsOf(layout.layoutMarkdown('好好好好好好好好好。', 86.5, 17.3))).toEqual(['好好好好好好好好好。']);
    expect(rowsOf(layout.layoutMarkdown('好好好好好好好a&nbsp;b', 86.5, 17.3))).toEqual(['好好好好好好好a\u00a0b']);
    expect(rowsOf(layout.layoutMarkdown('好好好好好好好好**a**b', 86.5, 17.3))).toEqual(['好好好好好好好好ab']);
    // A table column is as wide as its text, added up piece by piece: the text is one line in it.
    const cell = typeset('| h |\n|---|\n| 好`x`/`y` |', 600);
    expect(rowsOf(cell)).toEqual(['h', '好x/y']);
    expect(cell.height).toBeCloseTo(typeset('| h |\n|---|\n| 好 `x`/`y` |', 600).height);
    for (const [source, size] of [['aaa `ab`/`cd`', 20], ['see bbbbbbbb `x`/`y`', 16], ['see bbbbbbbbbbbb `c`.', 13], ['a `x`/`y`', 13]] as [string, number][]) {
      const table = layout.layoutMarkdown(`| h |\n|---|\n| ${source} |`, 600, size);
      expect(rowsOf(table), source).toHaveLength(2);
    }
  });

  test('a space there is no room for ends its line without opening another: no blank line follows it', () => {
    // The space is the link's own, so it is still there at the end of the line; the text ends five pixels short of the edge.
    const line = 32;
    expect(typeset('see [the documentation ](u)', 215).height).toBeCloseTo(line);
    const two = typeset('see [the documentation ](u)\nnext line', 215);
    expect(two.height).toBeCloseTo(2 * line);
    expect(rowsOf(two)).toEqual(['see the documentation', 'next line']);
    expect(typeset('aaaaaaaaaaaaaaaaaaaa&#32;', 200).height).toBeCloseTo(line);
    expect(typeset('aaaaaaaaaaaaaaaaaaaa [](u)', 200).height).toBeCloseTo(line);
    // In a table, the row is as tall as its text.
    const table = typeset('| a | b | c |\n|---|---|---|\n| [docs ](u) | x | y |', 150);
    expect(table.height).toBeCloseTo(typeset('| a | b | c |\n|---|---|---|\n| [docs](u) | x | y |', 150).height);
    // What follows the space on the same line of the source still goes to the next line.
    expect(rowsOf(typeset('aaaaaaaaaaaaaaaaaaaa bb'))).toEqual(['aaaaaaaaaaaaaaaaaaaa', 'bb']);
  });

  test('the marks of Latin text close what came before as well: a full stop does not start a line after a Chinese character', () => {
    for (const mark of ['.', ',', ';', ':', '!', '?', ')', ']', '}', '%', '．', '％', '］', '｝', '〕', '〗']) {
      expect(rowsOf(typeset(`${'好'.repeat(20)}${mark}`)), mark).toEqual(['好'.repeat(19), `好${mark}`]);
    }
    // A mark that opens is no such mark.
    expect(rowsOf(typeset(`${'好'.repeat(20)}(a`))).toEqual(['好'.repeat(20), '(a']);
  });

  test('an em space or a thin space is a place where a line breaks, and a character that is kept', () => {
    for (const space of ['\u2002', '\u2003', '\u2009']) {
      // The words at its two sides would fit the next line together, and are not kept together for that.
      expect(rowsOf(typeset(`xxxxx ${'a'.repeat(10)}${space}bbbbb`)), JSON.stringify(space)).toEqual([`xxxxx ${'a'.repeat(10)}${space}`, 'bbbbb']);
      // Between a word and one, a line breaks too: the space goes on with what follows it.
      expect(rowsOf(typeset(`xxxxx ${'a'.repeat(14)}${space}b`)), JSON.stringify(space)).toEqual([`xxxxx ${'a'.repeat(14)}`, `${space}b`]);
    }
  });

  test('a mark that begins a word is part of the word, not the end of what came before the space', () => {
    expect(rowsOf(typeset('aaaaaaaaaaaaaaaaaa ’tis'))).toEqual(['aaaaaaaaaaaaaaaaaa', '’tis']);
    expect(rowsOf(typeset('aaaaaaaaaaaaaaaaaa ’90s kids'))).toEqual(['aaaaaaaaaaaaaaaaaa', '’90s kids']);
    expect(rowsOf(typeset('aaaaaaaaaaaaa rock ’n’ roll'))).toEqual(['aaaaaaaaaaaaa rock', '’n’ roll']);
    expect(rowsOf(typeset('aaaaaaaaaaaaaaaaaa ”ord” x'))).toEqual(['aaaaaaaaaaaaaaaaaa', '”ord” x']);
    // At the very start of a note it is not left on a line of its own.
    expect(rowsOf(typeset(`’${'a'.repeat(20)}`))).toEqual([`’${'a'.repeat(19)}`, 'a']);
  });

  test('a no-break space after a closing mark does not part the mark from what it closes', () => {
    expect(rowsOf(typeset(`${'好'.repeat(20)}”&nbsp;他`))).toEqual(['好'.repeat(19), '好”\u00a0他']);
    expect(rowsOf(typeset(`${'好'.repeat(20)}。&nbsp;他`))).toEqual(['好'.repeat(19), '好。\u00a0他']);
    expect(rowsOf(typeset('aaaaaaaaaaaaaa “word”&nbsp;— x'))).toEqual(['aaaaaaaaaaaaaa', '“word”\u00a0— x']);
    // A word that fills the line with its ellipsis stays there: only what the space joins to it goes on.
    expect(rowsOf(typeset('aaaaaaaaaaaaaaaaaaa…&nbsp;b'))).toEqual(['aaaaaaaaaaaaaaaaaaa…', '\u00a0b']);
    // Nor does one between two Chinese characters let the line break there, across a change of style either.
    expect(rowsOf(typeset(`${'好'.repeat(19)}一&nbsp;二`))).toEqual(['好'.repeat(19), '一\u00a0二']);
    expect(rowsOf(typeset(`${'好'.repeat(18)}一&nbsp;二`))).toEqual(['好'.repeat(18), '一\u00a0二']);
    expect(rowsOf(typeset(`${'好'.repeat(19)}一**&nbsp;二**`))).toEqual(['好'.repeat(19), '一\u00a0二']);
  });

  test('a wide space indents a Chinese paragraph, and a no-break space keeps its neighbours on one line', () => {
    expect(words(typeset('　　首行缩进的段落'))).toEqual(['　　首行缩进的段落']);
    expect(textsOf(typeset('　　首行缩进的段落'))[0].x).toBe(0);
    expect(words(typeset('第一行\n　　第二行缩进'))).toEqual(['第一行', '　　第二行缩进']);
    expect(words(typeset('&nbsp;&nbsp;indented'))).toEqual(['\u00a0\u00a0indented']);
    // "10 km" written with a no-break space is one piece: it goes to the next line whole.
    expect(words(typeset('aaaaaaaaaaaaaaaaa 10&nbsp;km'))).toEqual(['aaaaaaaaaaaaaaaaa', '10\u00a0km']);
    expect(words(typeset('aaaaaaaaaaaaaaaaa 10 km'))).toEqual(['aaaaaaaaaaaaaaaaa 10', 'km']);
    // An ordinary space next to one is still where the line breaks, and is left out there.
    expect(words(typeset('aaaaaaaaaaaaaaaaaa&nbsp; b'))).toEqual(['aaaaaaaaaaaaaaaaaa\u00a0', 'b']);
    expect(words(typeset('aaaaaaaaaaaaaaaaaa &nbsp;b c'))).toEqual(['aaaaaaaaaaaaaaaaaa', '\u00a0b c']);
  });

  test('what comes down with a closing mark fits on its line with it, or stays where it is', () => {
    /** Whether everything of a note is inside its column. */
    const inside = (result: MarkdownLayout): boolean =>
      textsOf(result).every((op) => op.x >= 0 && op.x + [...op.text].length * op.font.size * 0.5 <= 200.01) &&
      rectsOf(result).every((rect) => rect.x >= 0 && rect.x + rect.width <= 200.01);
    // A word and its mark that fit on a line together come down together.
    expect(words(typeset(`a ${'b'.repeat(18)}。`))).toEqual(['a', `${'b'.repeat(18)}。`]);
    // Code with its padding is wider than the letters it is made of: with a run of marks behind it, it would not fit.
    const crowded = typeset(`${'好'.repeat(17)}\`xx 一cccc\`${'。'.repeat(16)}`);
    expect(inside(crowded)).toBe(true);
    // Nothing is lost on the way but the space the line was broken at.
    expect(words(crowded).join('').replace(/ /g, '')).toBe(`${'好'.repeat(17)}xx一cccc${'。'.repeat(16)}`);
    for (const source of [`${'好'.repeat(18)}\`c\`。。。`, `a \`${'c'.repeat(18)}\`。。`, `**${'粗'.repeat(19)}**\`x\`！？`]) expect(inside(typeset(source)), source).toBe(true);
  });

  test('a space at either end of inline code is code: it keeps its place, and the room at that end of the ground', () => {
    // Two characters of 8.8 and 6 of room on each side.
    for (const [source, text] of [['` c`', ' c'], ['`c `', 'c ']]) {
      const result = typeset(source);
      const [ground] = rectsOf(result);
      expect(ground.x).toBe(0);
      expect(ground.width).toBeCloseTo(2 * 8.8 + 12);
      expect(piece(result, text).x).toBe(6);
    }
    // At the start of a line, where a space of the text would be left out, and at the end of one.
    const below = typeset('aaaaaaaaaaaaaaaaaaa ` c`');
    expect(rowsOf(below)).toEqual(['aaaaaaaaaaaaaaaaaaa', ' c']);
    expect(rectsOf(below)[0]).toMatchObject({ x: 0 });
    expect(rectsOf(below)[0].width).toBeCloseTo(2 * 8.8 + 12);
    const above = typeset('`c ` aaaaaaaaaaaaaaaaaa');
    expect(rowsOf(above)).toEqual(['c ', 'aaaaaaaaaaaaaaaaaa']);
    expect(rectsOf(above)[0].width).toBeCloseTo(2 * 8.8 + 12);
    // Spaces in the middle of code are still where its line breaks, and are left out there.
    const long = typeset(`\`${'c'.repeat(12)} ${'d'.repeat(12)}\``);
    expect(rowsOf(long)).toEqual(['c'.repeat(12), 'd'.repeat(12)]);
    // Code that is nothing but a space is kept, on its ground: at the start of a line as well.
    const blank = typeset('a ` ` b');
    expect(rectsOf(blank)).toHaveLength(1);
    expect(rectsOf(blank)[0].width).toBeCloseTo(8.8 + 12);
    const dropped = typeset(`${'a'.repeat(20)} \` \` b`);
    expect(rectsOf(dropped)).toHaveLength(1);
    expect(rectsOf(dropped)[0]).toMatchObject({ x: 0 });
  });

  test('a part of inline code that is nothing but spaces stays where the code is cut across lines', () => {
    const grounds = (result: MarkdownLayout) => rectsOf(result).map((rect) => Math.round(rect.width * 10) / 10);
    // Thirty spaces: two lines of them, each on its ground.
    const blank = typeset(`\`${' '.repeat(30)}\``);
    expect(textsOf(blank).map((op) => op.text.length)).toEqual([21, 9]);
    expect(grounds(blank)).toEqual([190.8, 85.2]);
    // Spaces at the end of code that is cut: they are its last part, with the room after the code.
    const trailing = typeset(`\`${'c'.repeat(43)}  \``);
    expect(textsOf(trailing).map((op) => op.text)).toEqual(['c'.repeat(21), 'c'.repeat(22), '  ']);
    expect(grounds(trailing)).toEqual([190.8, 193.6, 23.6]);
    // Spaces at its start, in the narrowest of notes: the first line is theirs, with the room before the code.
    const leading = layout.layoutMarkdown(`\`${' '.repeat(11)}${'c'.repeat(12)}\``, 112, 20);
    expect(textsOf(leading).map((op) => op.text)).toEqual([' '.repeat(11), 'c'.repeat(12)]);
    expect(grounds(leading)).toEqual([102.8, 111.6]);
    // Two lines, and no blank one before them.
    expect(leading.height).toBe(64);
  });

  test('a word far longer than a line is measured a character at a time, not all over again at each', () => {
    layout.clearMarkdownCaches();
    const before = measured;
    const result = typeset('a'.repeat(5000));
    expect(rowsOf(result)).toHaveLength(250);
    expect(rowsOf(result).every((row) => row === 'a'.repeat(20))).toBe(true);
    // The word, a character of it, and a line of it: not five thousand beginnings of it.
    expect(measured - before).toBeLessThan(20);
  });

  test('inline code too long for a line is broken with room for its padding at both ends', () => {
    // 22 characters of 8.8px and the padding of 6px on each side are 205.6: more than the column.
    const result = typeset(`\`${'c'.repeat(22)}\``, 200);
    const grounds = rectsOf(result);
    expect(grounds.length).toBeGreaterThan(1);
    expect(grounds.every((ground) => ground.x >= 0 && ground.x + ground.width <= 200)).toBe(true);
    expect(words(result).join('')).toBe('c'.repeat(22));
  });

  test('breaks a word longer than the line by character', () => {
    expect(words(typeset('a'.repeat(45)))).toEqual(['a'.repeat(20), 'a'.repeat(20), 'a'.repeat(5)]);
  });

  test('sets headings larger and bold, and rules off the two top levels', () => {
    const result = typeset('# Top\n\n### Third\n\ntext');
    expect(piece(result, 'Top').font).toMatchObject({ size: 38, bold: true, mono: false });
    expect(piece(result, 'Third').font).toMatchObject({ size: 25, bold: true });
    expect(piece(result, 'text').font).toMatchObject({ size: 20, bold: false, italic: false });
    // One hairline, under the first heading only, across the whole column.
    expect(linesOf(result)).toHaveLength(1);
    expect(linesOf(result)[0]).toMatchObject({ x1: 0, x2: 200, ink: 'rule' });
    expect(linesOf(result)[0].y1).toBeLessThan(piece(result, 'Third').y);
  });

  test('sets bold, italic, struck and linked text each in its way', () => {
    const result = typeset('a **bold** *slant* ~~gone~~ [link](https://example.com)', 600);
    expect(piece(result, 'bold').font).toMatchObject({ bold: true, italic: false });
    expect(piece(result, 'slant').font).toMatchObject({ bold: false, italic: true });
    expect(piece(result, 'link').ink).toBe('link');
    const gone = piece(result, 'gone');
    const link = piece(result, 'link');
    const [strike, underline] = linesOf(result);
    // The stroke runs through the struck word, above its baseline; the underline under the link, below it.
    expect(strike).toMatchObject({ x1: gone.x, x2: gone.x + 40 });
    expect(strike.y1).toBeLessThan(gone.y);
    expect(underline).toMatchObject({ x1: link.x, x2: link.x + 40, ink: 'link' });
    expect(underline.y1).toBeGreaterThan(link.y);
  });

  test('sets inline code in the code font on a ground of its own, with room around it', () => {
    const result = typeset('run `npm test` now', 600);
    const code = piece(result, 'npm test');
    expect(code.font).toMatchObject({ mono: true, size: 17.6 });
    const [ground] = rectsOf(result);
    expect(ground.ink).toBe('inlineCode');
    expect(ground.x).toBeLessThan(code.x);
    expect(ground.x + ground.width).toBeGreaterThan(code.x + 8 * 8.8);
    // What follows starts after the ground, not on it.
    expect(piece(result, ' now').x).toBeCloseTo(ground.x + ground.width);
  });

  test('marks list items by their kind and depth, and indents what is nested', () => {
    const result = typeset('- one\n  - two\n    - three\n\n3. third\n4. fourth\n\n- [ ] open\n- [x] done', 600);
    const bullets = result.ops.filter((op) => op.kind === 'disc' || op.kind === 'ring' || op.kind === 'square').map((op) => op.kind);
    expect(bullets).toEqual(['disc', 'ring', 'square']);
    expect(piece(result, 'two').x).toBeGreaterThan(piece(result, 'one').x);
    expect(piece(result, 'three').x).toBeGreaterThan(piece(result, 'two').x);
    // Numbers continue from where the list starts, and end where the text begins.
    expect(piece(result, '3.').x + 20).toBeLessThan(piece(result, 'third').x);
    expect(piece(result, '4.').y).toBe(piece(result, 'fourth').y);
    const boxes = result.ops.filter((op): op is Extract<MarkdownOp, { kind: 'checkbox' }> => op.kind === 'checkbox');
    expect(boxes.map((box) => box.checked)).toEqual([false, true]);
  });

  test('sets a quote quieter, beside a bar as tall as the quote', () => {
    const result = typeset('> quoted\n> again\n\nplain');
    expect(piece(result, 'quoted').ink).toBe('muted');
    expect(piece(result, 'plain').ink).toBe('text');
    const [bar] = rectsOf(result);
    expect(bar).toMatchObject({ x: 0, y: 0, ink: 'quoteBar' });
    expect(bar.height).toBeCloseTo(64);
    expect(piece(result, 'quoted').x).toBeGreaterThan(bar.width);
  });

  test('draws a rule as a hairline across the column', () => {
    const [rule] = linesOf(typeset('above\n\n---\n\nbelow'));
    expect(rule).toMatchObject({ x1: 0, x2: 200, ink: 'rule' });
  });

  test('says where a picture is rather than fetching it', () => {
    const result = typeset('![a chart](https://example.com/chart.png)', 600);
    expect(words(result).join('')).toBe('[图片：a chart]');
    expect(textsOf(result).every((op) => op.ink === 'muted')).toBe(true);
  });

  test('shows a placeholder for a note without text', () => {
    const result = typeset('   \n');
    expect(words(result).join('')).toBe('在这里写 Markdown…');
    expect(textsOf(result)[0].ink).toBe('muted');
    expect(result.height).toBeGreaterThan(0);
  });

  test('is taller in a narrower column', () => {
    const source = 'some words that take more than one line in a narrow column';
    expect(typeset(source, 120).height).toBeGreaterThan(typeset(source, 400).height);
  });

  test('what is nested gives way in a narrow note: its text stays inside the column', () => {
    // The column of a note at its narrowest: 8 em less the padding on both sides.
    const narrow = 160 - 48;
    for (const source of ['- 一级\n  - 二级\n    - 三级\n      - 四级 内容在这里', '> > > > > 五层引用的文字', '1. a\n   1. b\n      1. c\n         1. d d d d']) {
      const result = typeset(source, narrow);
      const outside = textsOf(result).filter((op) => !/^\d+\.$/.test(op.text) && (op.x < 0 || op.x + [...op.text].length * 10 > narrow + 0.5));
      expect(outside.map((op) => op.text)).toEqual([]);
    }
  });

  test('what marks nesting keeps its room in a narrow note: a bar or a marker is never set over text', () => {
    const narrow = 160 - 48;
    const barsOf = (result: MarkdownLayout) => rectsOf(result).filter((rect) => rect.ink === 'quoteBar').sort((a, b) => a.x - b.x);
    const quotes = typeset('> > > > deep quote', narrow);
    const bars = barsOf(quotes);
    expect(bars).toHaveLength(4);
    const text = Math.min(...textsOf(quotes).map((op) => op.x));
    // Each bar ends before the next begins, and the last before the text, with a gap.
    bars.forEach((bar, i) => expect(bar.x + bar.width + 5).toBeLessThan(bars[i + 1]?.x ?? text));
    expect(textsOf(quotes).every((op) => op.x + [...op.text].length * 10 <= narrow)).toBe(true);

    // A number in two quotes starts after the inner bar and ends before its text.
    const numbered = typeset('> > 1. first', narrow);
    const number = piece(numbered, '1.');
    expect(number.x).toBeGreaterThanOrEqual(Math.max(...barsOf(numbered).map((bar) => bar.x + bar.width)));
    expect(number.x + 20).toBeLessThan(Math.min(...textsOf(numbered).filter((op) => op !== number).map((op) => op.x)));

    // A long number in a list item starts after the bullet of that item.
    const mixed = typeset('- 100. text', narrow);
    const bullet = mixed.ops.find((op): op is Extract<MarkdownOp, { kind: 'disc' | 'ring' | 'square' }> => op.kind === 'disc')!;
    expect(piece(mixed, '100.').x).toBeGreaterThanOrEqual(bullet.x + bullet.size / 2);
    // And the box of a task after its number, or after the bar of the quote it is in.
    const boxOf = (result: MarkdownLayout) => result.ops.find((op): op is Extract<MarkdownOp, { kind: 'checkbox' }> => op.kind === 'checkbox')!;
    const task = typeset('100. - [x] item', narrow);
    expect(boxOf(task).x).toBeGreaterThanOrEqual(piece(task, '100.').x + 40);
    const quoted = typeset('> > > - [x] t', narrow);
    expect(boxOf(quoted).x).toBeGreaterThanOrEqual(Math.max(...barsOf(quoted).map((bar) => bar.x + bar.width)));
    expect(boxOf(quoted).x + boxOf(quoted).size).toBeLessThan(piece(quoted, 't').x);
  });

  test('nesting too deep for the column is set without its mark, like what is around it', () => {
    const narrow = 160 - 48;
    const quotes = typeset(`${'> '.repeat(12)}deep`, narrow);
    const bars = rectsOf(quotes).filter((rect) => rect.ink === 'quoteBar');
    // Six bars have room beside at least one em of text; the other six quotes are told apart no more.
    expect(bars).toHaveLength(6);
    expect(Math.max(...bars.map((bar) => bar.x + bar.width))).toBeLessThan(Math.min(...textsOf(quotes).map((op) => op.x)));
    expect(textsOf(quotes).every((op) => op.x + [...op.text].length * 10 <= narrow)).toBe(true);
    expect(textsOf(quotes).every((op) => op.ink === 'muted')).toBe(true);

    const lists = typeset(`${'- '.repeat(8)}item`, narrow);
    const bullets = lists.ops.filter((op) => op.kind === 'disc' || op.kind === 'ring' || op.kind === 'square');
    expect(bullets.length).toBeLessThan(8);
    expect(bullets.length).toBeGreaterThan(2);
    expect(textsOf(lists).every((op) => op.x + [...op.text].length * 10 <= narrow)).toBe(true);
    // In a column with room, every level has its mark.
    expect(rectsOf(typeset(`${'> '.repeat(12)}deep`, 600)).filter((rect) => rect.ink === 'quoteBar')).toHaveLength(12);
  });

  test('a board of many notes keeps every one of them typeset', () => {
    layout.clearMarkdownCaches();
    const first = typeset('note 0');
    for (let i = 1; i < 3000; i++) typeset(`note ${i}`);
    expect(typeset('note 0')).toBe(first);
    const late = typeset('note 2999');
    expect(typeset('note 2999')).toBe(late);
  });

  test('a long note dragged to many widths is not kept at every one of them', () => {
    layout.clearMarkdownCaches();
    // A thousand paragraphs are a thousand pieces to paint: some 360 such layouts fill the memory.
    const long = Array.from({ length: 1000 }, (_, i) => `p${i}`).join('\n\n');
    const first = layout.layoutMarkdown(long, 300, 20);
    const second = layout.layoutMarkdown(long, 301, 20);
    expect(first.ops).toHaveLength(1000);
    for (let i = 2; i < 340; i++) layout.layoutMarkdown(long, 300 + i, 20);
    expect(layout.layoutMarkdown(long, 300, 20)).toBe(first);
    expect(layout.layoutMarkdown(long, 639, 20)).toBe(layout.layoutMarkdown(long, 639, 20));
    // Just used, the first outlives the widths after it: the oldest of those are given up for what they weigh,
    // long before there are as many of them as the memory would hold of short notes.
    for (let i = 340; i < 380; i++) layout.layoutMarkdown(long, 300 + i, 20);
    expect(layout.layoutMarkdown(long, 300, 20)).toBe(first);
    const again = layout.layoutMarkdown(long, 301, 20);
    expect(again).not.toBe(second);
    expect(again).toEqual(second);
    // Forgotten, the memory is empty again: it holds as much as it did.
    layout.clearMarkdownCaches();
    const fresh = layout.layoutMarkdown(long, 300, 20);
    for (let i = 1; i < 340; i++) layout.layoutMarkdown(long, 300 + i, 20);
    expect(layout.layoutMarkdown(long, 300, 20)).toBe(fresh);
    layout.clearMarkdownCaches();
  });

  test('a layout is made for the width it is kept under: a note is set the same whenever it is typeset', () => {
    // 240 holds the line exactly. A hair less is kept as the same width, so it is also set as that width.
    layout.clearMarkdownCaches();
    const hair = layout.layoutMarkdown('aaaa bbbb cccc dddd eeee', 239.97, 20);
    expect(words(hair)).toEqual(['aaaa bbbb cccc dddd eeee']);
    expect(hair.width).toBe(240);
    expect(layout.layoutMarkdown('aaaa bbbb cccc dddd eeee', 240, 20)).toBe(hair);
    // Half a tenth further off it is another width, and another line.
    expect(words(layout.layoutMarkdown('aaaa bbbb cccc dddd eeee', 239.94, 20))).toEqual(['aaaa bbbb cccc dddd', 'eeee']);
  });

  test('is kept, and typeset again once forgotten', () => {
    const first = typeset('kept');
    expect(typeset('kept')).toBe(first);
    layout.clearMarkdownCaches();
    expect(typeset('kept')).not.toBe(first);
    expect(typeset('kept')).toEqual(first);
  });
});

describe('a code block', () => {
  const block = (code: string, lang = '', width = 400): MarkdownLayout => typeset(`\`\`\`${lang}\n${code}\n\`\`\``, width);
  /** The code itself: what is set in the code font, less the line numbers. */
  const codeOf = (result: MarkdownLayout) => textsOf(result).filter((op) => op.font.mono && op.ink !== 'lineNumber');
  const numbersOf = (result: MarkdownLayout) => textsOf(result).filter((op) => op.ink === 'lineNumber');
  const dotsOf = (result: MarkdownLayout) => result.ops.filter((op): op is Extract<MarkdownOp, { kind: 'disc' | 'ring' | 'square' }> => op.kind === 'disc');
  /** Where code starts in a block of up to nine lines: the padding, the number and the gap after it. */
  const CODE_LEFT = 18 + 8.5 + 18;

  test('is a panel of its own as wide as the column, with an edge and a title bar', () => {
    const result = block('plain text');
    const [panel, bar] = rectsOf(result);
    expect(panel).toMatchObject({ x: 0, y: 0, width: 400, ink: 'codeSurface', border: 'codeBorder', radii: 10 });
    expect(panel.height).toBe(result.height);
    // The bar is rounded where the panel is, and square where it meets the code.
    expect(bar).toMatchObject({ x: 0, y: 0, width: 400, height: 34, ink: 'codeBar', radii: [10, 10, 0, 0] });
    const code = piece(result, 'plain text');
    expect(code.font).toEqual({ size: 17, mono: true, bold: false, italic: false });
    expect(code.x).toBeCloseTo(CODE_LEFT);
    expect(code.y).toBeGreaterThan(bar.height);
  });

  test('has three dots in its title bar, as a window has', () => {
    const result = block('x');
    const dots = dotsOf(result);
    expect(dots.map((dot) => dot.ink)).toEqual(['dotRed', 'dotYellow', 'dotGreen']);
    expect(dots.every((dot) => dot.y === 17 && dot.size === 10)).toBe(true);
    expect(dots[0].x).toBeCloseTo(18 + 5);
    expect(dots[1].x - dots[0].x).toBeCloseTo(17);
  });

  test('names its language at the other end of the bar, and colours the syntax', () => {
    const result = block('const answer = 42; // why', 'ts');
    const label = piece(result, 'TypeScript');
    expect(label).toMatchObject({ ink: 'codeLabel' });
    expect(label.font.mono).toBe(false);
    expect(label.font.size).toBeCloseTo(14.4);
    // Ten characters of 7.2px, ending where the padding begins.
    expect(label.x + 72).toBeCloseTo(400 - 18);
    expect(label.y).toBeLessThan(34);
    expect(piece(result, 'const').ink).toBe('keyword');
    expect(piece(result, '42').ink).toBe('number');
    expect(piece(result, '// why').ink).toBe('comment');
    expect(piece(result, 'const').y).toBeGreaterThan(34);
  });

  test('in a block too narrow for the dots and the name, the name is left out rather than set over the dots', () => {
    const labels = (result: MarkdownLayout) => textsOf(result).filter((op) => op.ink === 'codeLabel').map((op) => op.text);
    // The dots end at 62; the name is 72 wide and ends 18 from the right edge; 12 is kept between them.
    expect(labels(block('x', 'ts', 164))).toEqual(['TypeScript']);
    expect(labels(block('x', 'ts', 163))).toEqual([]);
    expect(dotsOf(block('x', 'ts', 112))).toHaveLength(3);
  });

  test('has its bar with or without a language, and names only one it knows', () => {
    const plain = block('x = 1');
    const unknown = block('x = 1', 'nosuchlanguage');
    const known = block('x = 1', 'py');
    expect(unknown.height).toBe(plain.height);
    expect(known.height).toBe(plain.height);
    const labels = (result: MarkdownLayout) => textsOf(result).filter((op) => op.ink === 'codeLabel').map((op) => op.text);
    expect([labels(plain), labels(unknown), labels(known)]).toEqual([[], [], ['Python']]);
  });

  test('numbers every line of the source, blank ones included, and keeps its indentation', () => {
    const result = block('if x:\n\n    return 1', 'py');
    const lineHeight = 17 * 1.6;
    const numbers = numbersOf(result);
    expect(numbers.map((op) => op.text)).toEqual(['1', '2', '3']);
    expect(numbers[1].y - numbers[0].y).toBeCloseTo(lineHeight);
    // A number is on the baseline of its line, and ends where the gap before the code begins.
    expect(numbers[0].y).toBe(piece(result, 'if').y);
    expect(numbers[0].x + 8.5).toBeCloseTo(18 + 8.5);
    const last = codeOf(result).find((op) => op.text.includes('return'))!;
    expect(last.y - piece(result, 'if').y).toBeCloseTo(2 * lineHeight);
    // Four spaces of indentation, at 8.5px each.
    expect(last.x - piece(result, 'if').x).toBeCloseTo(34);
  });

  test('makes room for longer numbers in a longer block', () => {
    const result = block(Array.from({ length: 12 }, (_, i) => `line${i}`).join('\n'));
    const numbers = numbersOf(result);
    expect(numbers).toHaveLength(12);
    // Right-aligned: every number ends at the same place.
    expect(new Set(numbers.map((op) => Math.round((op.x + op.text.length * 8.5) * 10))).size).toBe(1);
    expect(piece(result, 'line0').x).toBeCloseTo(18 + 17 + 18);
  });

  test('breaks a line too long for the block, indenting what runs over like the line itself, without a number of its own', () => {
    // Room for the code: 200 less the padding (36), the number (8.5) and the gap (18), at 8.5px a character.
    const result = block(`    ${'x'.repeat(30)}`, '', 200);
    const runs = codeOf(result);
    expect(runs.map((run) => run.text)).toEqual(['x'.repeat(12), 'x'.repeat(12), 'x'.repeat(6)]);
    expect(runs[1].y).toBeGreaterThan(runs[0].y);
    // All three start after the four spaces.
    expect(runs.map((run) => run.x)).toEqual([CODE_LEFT + 34, CODE_LEFT + 34, CODE_LEFT + 34]);
    expect(numbersOf(result).map((op) => op.text)).toEqual(['1']);
  });

  test('breaks after a space or a comma rather than in the middle of a word, where that leaves the line half full', () => {
    // Room for 23 characters of code: 260 less the padding, the number and the gap.
    const result = block('let alpha = compute(one, two, three);', '', 260);
    expect(codeOf(result).map((run) => run.text)).toEqual(['let alpha = ', 'compute(one, two, ', 'three);']);
    // A space too early in the line is no reason to leave most of it empty.
    const early = block(`a ${'b'.repeat(40)}`, '', 260);
    expect(codeOf(early).map((run) => run.text)).toEqual([`a ${'b'.repeat(21)}`, 'b'.repeat(19)]);
  });

  test('shows tabs as four columns', () => {
    const result = block('\tx');
    expect(codeOf(result).map((op) => op.text)).toEqual(['x']);
    expect(codeOf(result)[0].x).toBeCloseTo(CODE_LEFT + 34);
  });

  test('indentation deeper than the block is wide goes half way across at most, and the code starts on the first line', () => {
    const deep = block(`${' '.repeat(100)}code here`, '', 300);
    expect(codeOf(deep).map((op) => op.text)).toEqual(['code here']);
    // Half of the room for code: (300 - 36 - 26.5) / 2.
    expect(codeOf(deep)[0].x).toBeCloseTo(CODE_LEFT + 118.75);
    expect(deep.height).toBeCloseTo(block('code here', '', 300).height);
  });

  test('spaces at the end of a line are not broken onto a line of their own', () => {
    // 48 characters of code fit the column of a new note.
    const line = 'const total = first + second + third + fourth;';
    expect(block(`${line}   `, '', 472).height).toBe(block(line, '', 472).height);
    expect(block(`x = 1;${' '.repeat(120)}`, '', 472).height).toBe(block('x = 1;', '', 472).height);
    // A line of nothing but spaces is still a line, with its number.
    const blank = block('a\n      \nb', '', 472);
    expect(numbersOf(blank).map((op) => op.text)).toEqual(['1', '2', '3']);
    expect(blank.height).toBe(block('a\n\nb', '', 472).height);
  });

  test('a block too narrow for them gives up its line numbers, and its dots: the code stays inside the panel', () => {
    const inside = (result: MarkdownLayout, width: number): boolean =>
      textsOf(result).every((op) => op.x >= 0 && op.x + [...op.text].length * op.font.size * 0.5 <= width) &&
      dotsOf(result).every((dot) => dot.x + dot.size / 2 <= width);
    // The column of a note at its narrowest has room for everything.
    const narrowest = block('let a = 1;', 'js', 112);
    expect(numbersOf(narrowest).map((op) => op.text)).toEqual(['1']);
    expect(dotsOf(narrowest)).toHaveLength(3);
    expect(inside(narrowest, 112)).toBe(true);
    // Two em of code are the least beside the numbers: 36 of padding, 26.5 for the number, 40 for the code.
    expect(numbersOf(block('let a = 1;', '', 102.5))).toHaveLength(1);
    expect(numbersOf(block('let a = 1;', '', 102))).toHaveLength(0);
    expect(codeOf(block('let a = 1;', '', 102))[0].x).toBe(18);
    // The dots need 80: the padding on both sides and the three of them.
    expect(dotsOf(block('x', '', 80))).toHaveLength(3);
    expect(dotsOf(block('x', '', 79))).toHaveLength(0);
    // Nested two deep in the narrowest note, a block is three em wide, and can be narrower.
    for (const width of [60, 40]) {
      const tiny = block('let a = 1;\nlet b = 2;', 'js', width);
      expect(inside(tiny, width), `${width}`).toBe(true);
      expect(codeOf(tiny).map((op) => op.text).join('').replace(/ /g, '')).toBe('leta=1;letb=2;');
      expect(rectsOf(tiny)[0]).toMatchObject({ x: 0, width, ink: 'codeSurface' });
    }
    // Deeper still it is a single em wide: the space at its sides gives way, and the code is still inside.
    const deepest = typeset('- - - - ```\n        ab\n        ```', 112);
    const [panel] = rectsOf(deepest);
    expect(panel.width).toBeLessThan(40);
    const code = codeOf(deepest);
    expect(code.map((op) => op.text).join('')).toBe('ab');
    expect(code.every((op) => op.x >= panel.x && op.x + [...op.text].length * 8.5 <= panel.x + panel.width)).toBe(true);
  });

  test('takes one line when it is empty', () => {
    const empty = typeset('```\n```', 400);
    expect(rectsOf(empty)).toHaveLength(2);
    expect(empty.height).toBeCloseTo(block('x').height);
  });
});

describe('a table', () => {
  const TABLE = '| Name | Qty |\n| :--- | ---: |\n| apple | 3 |\n| fig | 12 |';

  test('is as wide as its content when that fits, with the head and every second row on a ground of their own', () => {
    const result = typeset(TABLE, 600);
    const [head, stripe] = rectsOf(result);
    // Columns of 5 and 3 characters at 10px, each padded by 16px on both sides.
    expect(head).toMatchObject({ x: 0, y: 0, width: 50 + 32 + 30 + 32, ink: 'tableHead' });
    expect(stripe).toMatchObject({ x: 0, width: 144, ink: 'tableStripe' });
    expect(rectsOf(result)).toHaveLength(2);
    // The stripe is the second row of the body.
    expect(stripe.y).toBeLessThan(piece(result, 'fig').y);
    expect(stripe.y).toBeGreaterThan(piece(result, 'apple').y);
    expect(piece(result, 'Name').font.bold).toBe(true);
    expect(piece(result, 'apple').font.bold).toBe(false);
  });

  test('draws a line around every row and every column', () => {
    const lines = linesOf(typeset(TABLE, 600));
    expect(lines.filter((line) => line.y1 === line.y2)).toHaveLength(4);
    expect(lines.filter((line) => line.x1 === line.x2)).toHaveLength(3);
    expect(lines.every((line) => line.ink === 'border')).toBe(true);
  });

  test('places each column as its alignment says', () => {
    const result = typeset(TABLE, 600);
    expect(piece(result, 'fig').x).toBe(piece(result, 'apple').x);
    // Right-aligned: both numbers end where the head of the column ends.
    const end = (text: string) => piece(result, text).x + [...text].length * 10;
    expect(end('3')).toBe(end('12'));
    expect(end('12')).toBe(end('Qty'));
  });

  test('columns that hold a character or nothing do not push the table past a column it fits in', () => {
    const marked = '| Task | 1 | 2 | 3 |\n| --- | --- | --- | --- |\n| do it now ok | x | x | x |';
    const empty = '| Item to buy | | | | |\n| --- | --- | --- | --- | --- |\n| milk and eggs | | | | |';
    const rules = (source: string, width: number) => linesOf(typeset(source, width)).filter((line) => line.x1 === line.x2).map((line) => line.x1);
    for (const [source, widths] of [
      [marked, [90, 104, 112, 160, 190, 200, 207]],
      [empty, [130, 160, 200, 240, 259]],
    ] as const) {
      for (const width of widths) expect(Math.max(...rules(source, width)), `${width}`).toBeCloseTo(width, 6);
    }
    // The words keep their column, the single characters theirs, and the sides share what is left.
    expect(rules(marked, 160)).toEqual([0, 62.5, 95, 127.5, 160]);
    expect(rules(empty, 130)).toEqual([0, 58, 76, 94, 112, 130]);
    // With room for it, such a table is as wide as its content and the full space at the sides.
    expect(Math.max(...rules(marked, 400))).toBe(120 + 10 * 3 + 32 * 4);
  });

  test('in a column too narrow for it, the space at the sides of the cells gives way before the cells do', () => {
    const narrow = 160 - 48;
    const rightOf = (result: MarkdownLayout): number => Math.max(...linesOf(result).map((line) => line.x2));
    const inside = (result: MarkdownLayout, edge: number): boolean => textsOf(result).every((op) => op.x >= 0 && op.x + [...op.text].length * 10 <= edge + 0.01);
    // Three columns in the narrowest note: their words whole, and what is left for the space beside them.
    const three = typeset('| a | b | c |\n|---|---|---|\n| one | two | six |', narrow);
    expect(rightOf(three)).toBeCloseTo(narrow);
    expect(inside(three, narrow)).toBe(true);
    expect(rowsOf(three)).toEqual(['abc', 'onetwosix']);
    expect(piece(three, 'a').x).toBeCloseTo((narrow - 90) / 6);
    // Two lists deep the column is three em wide, and holds a table of two columns.
    const nested = typeset('- - | a | b |\n    |---|---|\n    | one | two |', narrow);
    expect(rightOf(nested)).toBeCloseTo(narrow);
    expect(inside(nested, narrow)).toBe(true);
    // Deeper, with the space down to its least, it runs over by less than the card has to spare around its text.
    const deeper = typeset('- - - | a | b |\n      |---|---|\n      | one | two |', narrow);
    expect(rightOf(deeper)).toBeLessThan(narrow + 24);
    expect(inside(deeper, narrow + 24)).toBe(true);
    expect(piece(deeper, 'a').x - Math.min(...linesOf(deeper).map((line) => line.x1))).toBeCloseTo(3);
    // Where there is room the space is what it always is.
    expect(piece(typeset(TABLE, 600), 'Name').x).toBe(16);
  });

  test('the space at the sides of the cells gives way before a word is cut in two', () => {
    const TABLE_OF_WORDS = '| name | size | note |\n|---|---|---|\n| alpha | 12 | fine |';
    // The words need 130; with the full space beside them the table would be 226 wide.
    for (const width of [150, 200, 220]) {
      const result = typeset(TABLE_OF_WORDS, width);
      expect(rowsOf(result), `${width}`).toEqual(['namesizenote', 'alpha12fine']);
      expect(piece(result, 'name').x).toBeCloseTo((width - 130) / 6);
      expect(Math.max(...linesOf(result).map((line) => line.x2))).toBeCloseTo(width);
    }
    expect(piece(typeset(TABLE_OF_WORDS, 226), 'name').x).toBe(16);
    expect(rowsOf(typeset('| abcd | efgh |\n|---|---|\n| ijkl | mnop |', 120))).toEqual(['abcdefgh', 'ijklmnop']);
    // Narrower than the words with the least space beside them, a word is broken after all.
    expect(rowsOf(typeset(TABLE_OF_WORDS, 140)).length).toBeGreaterThan(2);
  });

  test('no column is narrower than a character it has to hold, however long the words beside it', () => {
    const sources = [
      ['| 序 | description | information | explanation |\n|---|---|---|---|\n| 一 | x | y | z |', 120],
      ['| # | description | information | explanation |\n|---|---|---|---|\n| 1 | x | y | z |', 110],
    ] as [string, number][];
    for (const [source, width] of sources) {
      const result = typeset(source, width);
      const rules = [...new Set(linesOf(result).filter((line) => line.x1 === line.x2).map((line) => line.x1))].sort((a, b) => a - b);
      // The table is as wide as the column, and what is in its first column ends before the rule after it.
      expect(rules[rules.length - 1]).toBeCloseTo(width);
      const first = textsOf(result).filter((op) => op.x < rules[1]);
      expect(first.length).toBeGreaterThan(0);
      expect(first.every((op) => op.x + [...op.text].length * 10 <= rules[1] + 0.01)).toBe(true);
    }
  });

  test('shares out a column too narrow for it, wrapping inside the cells', () => {
    const wide = '| Item | Notes |\n| --- | --- |\n| one | a fairly long remark that cannot fit in one line here |';
    const result = typeset(wide, 300);
    const [head] = rectsOf(result);
    expect(head.width).toBeCloseTo(300);
    expect(textsOf(result).every((op) => op.x + [...op.text].length * 10 <= 300.5)).toBe(true);
    expect(result.height).toBeGreaterThan(typeset(wide, 2000).height);
  });
});

// ------------------------------------------------------------------ the element

describe('a note on the canvas', () => {
  test('starts a comfortable line wide, on a card as tall as its text', () => {
    const el = note('hello');
    expect(el).toMatchObject({ type: 'markdown', source: 'hello', width: 520, fontSize: 20 });
    expect(el).not.toHaveProperty('fontFamily');
    const padding = elements.markdownPadding(el);
    expect(padding).toBe(24);
    expect(el.height).toBeCloseTo(elements.markdownContent(el).height + 2 * padding);
    expect(elements.markdownContent(el).width).toBe(520 - 2 * padding);
  });

  test('is hit anywhere on its card, and arrows can attach to it', () => {
    const el = note('hello');
    expect(elements.hitTest(el, el.x + el.width / 2, el.y + el.height / 2, 4)).toBe(true);
    expect(elements.hitTest(el, el.x - 20, el.y, 4)).toBe(false);
    expect(elements.isBindable(el)).toBe(true);
  });

  test('grows downwards as text is added, also when it is rotated', () => {
    const el = note('one line');
    const taller = elements.fitMarkdownSize({ ...el, source: 'one\ntwo\nthree\nfour' });
    expect(taller.height).toBeGreaterThan(el.height);
    expect([taller.x, taller.y]).toEqual([el.x, el.y]);

    // Turned a quarter: its top edge is now its right side, and that stays where it is.
    const turned = { ...el, angle: Math.PI / 2 };
    const grown = elements.fitMarkdownSize({ ...turned, source: 'one\ntwo\nthree\nfour' });
    const topMiddle = (m: MarkdownElement) => {
      const [cx, cy] = elements.elementCenter(m);
      return [cx + m.height / 2, cy];
    };
    expect(topMiddle(grown)[0]).toBeCloseTo(topMiddle(turned)[0]);
    expect(topMiddle(grown)[1]).toBeCloseTo(topMiddle(turned)[1]);
  });

  test('is painted with its text typeset', () => {
    exporting.renderToCanvas([note('# Title\n\nbody text')], { background: null, padding: 0, scale: 1 });
    expect(painted).toContain('Title');
    expect(painted).toContain('body text');
  });
});

describe('the two looks of a note', () => {
  /** The colours a note is filled with when it is drawn as one element of a scene. */
  function fills(el: MarkdownElement, filtered: boolean): string[] {
    inks = [];
    const canvas = document.createElement('canvas');
    rendering.renderElement(canvas.getContext('2d')!, { draw: () => undefined } as never, el, { filtered });
    return inks;
  }
  const channels = (color: string): number[] => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));

  test('in the light app, and in every picture, a note wears its light look', () => {
    const el = note('# Title\n\ntext with `code`');
    const light = fills(el, false);
    expect(light[0]).toBe(theme.LIGHT_NOTE.surface);
    expect(light).toContain(theme.LIGHT_NOTE.text);
    expect(light).toContain(theme.LIGHT_NOTE.inlineCode);
    expect(theme.noteTheme(false)).toBe(theme.LIGHT_NOTE);
  });

  test('on the dark canvas it is painted so that the dark filter shows its dark look', () => {
    const el = note('# Title\n\ntext with `code`');
    const filled = fills(el, true);
    // Not the dark colours themselves: the filter the canvas is shown through would turn those light again.
    expect(filled[0]).not.toBe(theme.DARK_NOTE.surface);
    expect(filled[0]).toBe(theme.beforeDarkFilter(theme.DARK_NOTE.surface));
    expect(theme.throughDarkFilter(filled[0])).toBe(theme.DARK_NOTE.surface);
    expect(filled).toContain(theme.beforeDarkFilter(theme.DARK_NOTE.text));
  });

  test('the app paints its notes in the look that goes with its theme', async () => {
    await start([note('# Title')]);
    expect(painted).toContain('Title');
    expect(inks).toContain(theme.LIGHT_NOTE.text);
    inks = [];
    editor.store.setApp({ theme: 'dark' });
    await frame();
    expect(inks).toContain(theme.beforeDarkFilter(theme.DARK_NOTE.surface));
    expect(inks).toContain(theme.beforeDarkFilter(theme.DARK_NOTE.text));
    expect(inks).not.toContain(theme.LIGHT_NOTE.text);
    inks = [];
    editor.store.setApp({ theme: 'light' });
    await frame();
    expect(inks).toContain(theme.LIGHT_NOTE.text);
  });

  test('every colour of the dark look comes through the filter as itself, or as near as the filter can show', () => {
    for (const [ink, color] of Object.entries(theme.DARK_NOTE)) {
      const shown = channels(theme.throughDarkFilter(theme.beforeDarkFilter(color)));
      const off = Math.max(...channels(color).map((channel, i) => Math.abs(channel - shown[i])));
      expect(off, `${ink} ${color} shows as ${theme.throughDarkFilter(theme.beforeDarkFilter(color))}`).toBeLessThanOrEqual(32);
    }
    // The grounds and the text, which are most of what is seen, come through exactly.
    for (const ink of ['surface', 'codeSurface', 'codeBar', 'muted', 'keyword', 'function'] as const) {
      const color = theme.DARK_NOTE[ink];
      const shown = channels(theme.throughDarkFilter(theme.beforeDarkFilter(color)));
      expect(Math.max(...channels(color).map((channel, i) => Math.abs(channel - shown[i])))).toBeLessThanOrEqual(1);
    }
  });

  test('the filter is the one the app shows its dark canvas through', async () => {
    // styles.css and markdownTheme.ts must say the same: white comes out as the app's dark ground.
    expect(theme.throughDarkFilter('#ffffff')).toBe('#121212');
    expect(theme.throughDarkFilter('#000000')).toBe('#ededed');
    expect(theme.beforeDarkFilter('#121212')).toBe('#ffffff');
  });

  test('what runs over the card is cut off inside its edge, which stays whole', () => {
    const el = note('hello');
    const boxes: unknown[][] = [];
    let clipped: unknown[] | undefined;
    const target = fakeContext() as Record<string, unknown>;
    Object.assign(target, { roundRect: (...box: unknown[]) => boxes.push(box), clip: () => (clipped = boxes.at(-1)) });
    rendering.renderElement(target as never, { draw: () => undefined } as never, el);
    // The edge is a pixel wide, just inside the card; what is on the card stops short of it.
    expect(boxes[0]).toEqual([0.5, 0.5, el.width - 1, el.height - 1, 12]);
    expect(clipped).toEqual([1, 1, el.width - 2, el.height - 2, 11]);
  });

  test('a see-through note is see-through evenly: it is painted whole on a layer, which is copied once', () => {
    const el = { ...note('```js\nlet a = 1;\n```'), opacity: 50 };
    const copies: unknown[][] = [];
    /** How see-through the canvas was at each thing painted straight onto it. */
    const direct: number[] = [];
    const target = fakeContext() as Record<string, unknown>;
    Object.assign(target, {
      canvas: { width: 2000, height: 2000 },
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      drawImage: (...args: unknown[]) => copies.push(args),
      fill: () => direct.push(target.globalAlpha as number),
      stroke: () => direct.push(target.globalAlpha as number),
      fillText: () => direct.push(target.globalAlpha as number),
    });
    const rc = { draw: () => undefined } as never;
    // The layer, which says what is done to it.
    const layered: string[] = [];
    const layer = fakeContext() as Record<string, unknown>;
    Object.assign(layer, Object.fromEntries(['save', 'restore', 'clip', 'clearRect'].map((name) => [name, () => layered.push(name)])));
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => layer) as never;
    inks = [];
    try {
      rendering.renderElement(target as never, rc, el);
    } finally {
      HTMLCanvasElement.prototype.getContext = getContext;
    }
    // Nothing of it is blended onto the canvas piece by piece, the card under the code and the code on it.
    expect(direct).toEqual([]);
    // The layer is wiped first, and left as it was found: the next picture is not cut off at this note's card.
    expect(layered).toEqual(['clearRect', 'save', 'clip', 'restore']);
    // It is painted in full somewhere else, and arrives in one copy of the box it takes up.
    expect(inks).toContain(theme.LIGHT_NOTE.surface);
    expect(inks).toContain(theme.LIGHT_NOTE.codeSurface);
    expect(copies).toHaveLength(1);
    expect(copies[0].slice(1)).toEqual([0, 0, 520, Math.ceil(el.height), 0, 0, 520, Math.ceil(el.height)]);
    expect(target.globalAlpha).toBe(0.5);

    // A note that is not see-through goes straight onto the canvas.
    copies.length = 0;
    rendering.renderElement(target as never, rc, { ...el, opacity: 100 });
    expect(copies).toEqual([]);
    expect(direct.length).toBeGreaterThan(5);
    expect(direct.every((alpha) => alpha === 1)).toBe(true);
  });

  test('the layer is no larger than the canvas painted on, and is given up once a picture is made', () => {
    /** The size the layer had each time it was copied from. */
    let copies: { width: number; height: number }[] = [];
    /** A context like the test's others, which also knows its canvas and takes copies of the layer. */
    const contextOf = (canvas: { width: number; height: number }) => {
      const context = fakeContext() as Record<string, unknown>;
      Object.assign(context, {
        canvas,
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
        drawImage: (layer: HTMLCanvasElement) => copies.push({ width: layer.width, height: layer.height }),
      });
      return context as never;
    };
    const rc = { draw: () => undefined } as never;
    const wide = { ...elements.fitMarkdownSize({ ...note('one line'), width: 2500 }), opacity: 50 };
    const tall = { ...note(Array.from({ length: 60 }, (_, i) => `paragraph ${i}`).join('\n\n')), opacity: 50 };
    expect(tall.height).toBeGreaterThan(2000);

    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      return contextOf(this);
    } as never;
    try {
      // Starting without a layer: whatever was exported last has given it up.
      exporting.renderToCanvas([note('opaque')], { background: null, padding: 0, scale: 1 });
      // A window wider than it is tall, then a picture taller than it is wide.
      const screen = contextOf({ width: 3000, height: 300 });
      rendering.renderElement(screen, rc, wide);
      expect(copies).toEqual([{ width: 2500, height: Math.ceil(wide.height) }]);
      copies = [];
      const picture = contextOf({ width: 600, height: 5000 });
      rendering.renderElement(picture, rc, tall);
      // Not as wide as the one and as tall as the other.
      expect(copies).toEqual([{ width: 520, height: Math.ceil(tall.height) }]);
      // On one canvas it keeps the size it has grown to: a smaller picture is no reason to make it anew.
      rendering.renderElement(picture, rc, { ...note('small'), opacity: 50 });
      expect(copies[1]).toEqual(copies[0]);
      // Back in the window it is not as tall as the picture was.
      copies = [];
      rendering.renderElement(screen, rc, wide);
      expect(copies).toEqual([{ width: 2500, height: Math.ceil(wide.height) }]);

      // A picture that is exported leaves no layer behind.
      let layer: HTMLCanvasElement | undefined;
      const picked = contextOf({ width: 600, height: 5000 }) as unknown as Record<string, unknown>;
      picked.drawImage = (canvas: HTMLCanvasElement) => (layer = canvas);
      rendering.renderElement(picked as never, rc, tall);
      expect([layer!.width, layer!.height]).toEqual([520, Math.ceil(tall.height)]);
      exporting.renderToCanvas([tall], { background: null, padding: 0, scale: 1 });
      expect([layer!.width, layer!.height]).toEqual([0, 0]);
      // And the next see-through note on the screen has one again, of its own size.
      copies = [];
      rendering.renderElement(contextOf({ width: 3000, height: 300 }), rc, wide);
      expect(copies).toEqual([{ width: 2500, height: Math.ceil(wide.height) }]);
    } finally {
      HTMLCanvasElement.prototype.getContext = getContext;
    }
  });

  test('text can be read on its ground in both looks, the dark one as the dark canvas shows it', () => {
    const luminance = (color: string): number => {
      const [r, g, b] = channels(color).map((channel) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (one: string, other: string): number => {
      const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
      return (light + 0.05) / (dark + 0.05);
    };
    const syntax = ['plain', 'operator', 'punctuation', 'comment', 'string', 'number', 'constant', 'keyword', 'type', 'function', 'meta', 'tag', 'attribute', 'property', 'variable', 'inserted', 'deleted', 'heading'] as const;
    const shown = (color: string): string => theme.throughDarkFilter(theme.beforeDarkFilter(color));
    const looks: [string, (ink: keyof typeof theme.LIGHT_NOTE) => string][] = [
      ['light', (ink) => theme.LIGHT_NOTE[ink]],
      ['dark', (ink) => shown(theme.DARK_NOTE[ink])],
    ];
    for (const [look, color] of looks) {
      // Prose, on the card and on every ground prose can lie on.
      for (const ink of ['text', 'muted', 'link'] as const) {
        for (const ground of ['surface', 'inlineCode', 'tableHead', 'tableStripe'] as const) {
          expect(contrast(color(ink), color(ground)), `${look}: ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const ink of syntax) expect(contrast(color(ink), color('codeSurface')), `${look}: ${ink} in code`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('codeLabel'), color('codeBar')), `${look}: the language`).toBeGreaterThanOrEqual(4.5);
      // What is beside the text rather than the text: line numbers, and the tick of a finished task on its box.
      expect(contrast(color('lineNumber'), color('codeSurface')), `${look}: line numbers`).toBeGreaterThanOrEqual(3);
      expect(contrast(color('onAccent'), color('accent')), `${look}: the tick`).toBeGreaterThanOrEqual(3);
      expect(contrast(color('accent'), color('surface')), `${look}: the box of a finished task`).toBeGreaterThanOrEqual(3);
    }
  });

  test('both looks name a colour for everything a note is painted in', () => {
    expect(Object.keys(theme.DARK_NOTE).sort()).toEqual(Object.keys(theme.LIGHT_NOTE).sort());
    for (const look of [theme.LIGHT_NOTE, theme.DARK_NOTE]) {
      for (const color of Object.values(look)) expect(color).toMatch(/^#[0-9a-f]{6}$/);
    }
    // Every piece of a note that uses most of them is painted in an ink both looks know.
    const result = typeset('# T\n\n> q\n\n- [x] a\n- [ ] b\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\n```ts\nconst a = "s"; // c\n```\n\n[l](u) `c`\n\n---', 600);
    for (const op of result.ops) {
      if (op.kind === 'checkbox') continue;
      expect(theme.LIGHT_NOTE[op.ink], `${op.kind} in ${op.ink}`).toBeDefined();
      if (op.kind === 'rect' && op.border) expect(theme.LIGHT_NOTE[op.border]).toBeDefined();
    }
  });
});

describe('resizing a note', () => {
  const SOURCE = 'some words that take more than one line when the note is made narrow enough';
  const options = { keepAspect: false, fromCenter: false };
  const fitted = (el: MarkdownElement): number => elements.markdownContent(el).height + 2 * elements.markdownPadding(el);

  test('offers its sides and corners, but no handle for a height it does not have', () => {
    const el = note(`${SOURCE}\n\n${SOURCE}\n\n${SOURCE}`);
    const handles = transform.getHandles(transform.selectionFrame([el])!, 1).map((handle) => handle.type);
    expect(handles.sort()).toEqual(['e', 'ne', 'nw', 'rotate', 'se', 'sw', 'w']);
  });

  test('a note of one line has its side handles too, at any zoom: they are the only way to set its width', () => {
    const el = note('short');
    for (const zoom of [1, 0.5, 0.1]) {
      const handles = transform.getHandles(transform.selectionFrame([el])!, zoom).map((handle) => handle.type);
      expect(handles).toContain('e');
      expect(handles).toContain('w');
      expect(handles).not.toContain('n');
    }
  });

  test('dragging the right side sets the width; the text flows again and the left side stays', () => {
    const el = note(SOURCE);
    const narrow = transform.resizeSingle(el, 'e', el.x + 240, el.y + 10, options) as MarkdownElement;
    expect(narrow).toMatchObject({ x: el.x, y: el.y, width: 240, fontSize: 20 });
    expect(narrow.height).toBeGreaterThan(el.height);
    expect(narrow.height).toBeCloseTo(fitted(narrow));
  });

  test('dragging the left side keeps the right side where it is', () => {
    const el = note(SOURCE);
    const narrow = transform.resizeSingle(el, 'w', el.x + 200, el.y, options) as MarkdownElement;
    expect(narrow.width).toBe(320);
    expect(narrow.x + narrow.width).toBe(el.x + el.width);
    expect(narrow.y).toBe(el.y);
  });

  test('stops at the narrowest a note can be, however far the side is dragged', () => {
    const el = note(SOURCE);
    const least = transform.resizeSingle(el, 'e', el.x - 500, el.y, options) as MarkdownElement;
    expect(least.width).toBe(160);
    expect(least.width).toBe(elements.minMarkdownWidth(el));
    expect(least.x).toBe(el.x);
  });

  test('stops at the widest a note can be, which is what a file reads back', () => {
    const el = note(SOURCE);
    const most = transform.resizeSingle(el, 'e', el.x + 1e6, el.y, options) as MarkdownElement;
    expect(most.width).toBe(elements.MAX_MARKDOWN_WIDTH);
    expect(most.x).toBe(el.x);
    expect(interop.restoreElements(JSON.parse(JSON.stringify([most])))).toEqual([most]);
  });

  test('dragging a corner scales the whole note, text size included, from the opposite corner', () => {
    const el = note(SOURCE);
    const twice = transform.resizeSingle(el, 'se', el.x + el.width * 2, el.y + el.height * 2, { keepAspect: true, fromCenter: false }) as MarkdownElement;
    expect(twice).toMatchObject({ x: el.x, y: el.y, width: 1040, fontSize: 40 });
    expect(twice.height).toBeCloseTo(el.height * 2);

    const half = transform.resizeSingle(el, 'nw', el.x + el.width / 2, el.y + el.height / 2, { keepAspect: true, fromCenter: false }) as MarkdownElement;
    expect(half).toMatchObject({ width: 260, fontSize: 10 });
    expect(half.x + half.width).toBeCloseTo(el.x + el.width);
    expect(half.y + half.height).toBeCloseTo(el.y + el.height);
  });

  test('from the centre, both sides move', () => {
    const el = note(SOURCE);
    const narrow = transform.resizeSingle(el, 'e', el.x + el.width - 100, el.y, { keepAspect: false, fromCenter: true }) as MarkdownElement;
    expect(narrow.width).toBe(320);
    expect(narrow.x + narrow.width / 2).toBe(el.x + el.width / 2);
  });

  test('scaled together with other elements, a note is set as it will stay: letting go changes nothing', () => {
    const el = note(SOURCE);
    const box = { ...elements.newShape('rectangle', 700, 100, STYLE), width: 100, height: 80 };
    const bounds = elements.commonBounds([el, box]);
    for (const factor of [1.0024, 1.5, 0.2, 0.04]) {
      const [x1, y1, x2, y2] = bounds;
      const [scaled] = transform.resizeGroup([el, box], bounds, 'se', x1 + (x2 - x1) * factor, y1 + (y2 - y1) * factor, false) as MarkdownElement[];
      // Tenths of a pixel, never under the smallest size, and the width follows the size.
      expect(scaled.fontSize).toBe(Math.max(4, Math.round(20 * factor * 10) / 10));
      expect(scaled.width).toBeCloseTo(Math.max(520 * (scaled.fontSize / 20), elements.minMarkdownWidth(scaled)));
      expect(scaled.height).toBeCloseTo(fitted(scaled));
      expect(transform.settleAfterResize(scaled)).toBe(scaled);
    }
  });

  test('a handle pressed and let go without a drag leaves the note the element it was', () => {
    const el = note(SOURCE);
    expect(transform.settleAfterResize(el)).toBe(el);
  });
});

describe('styling a note', () => {
  const sectionOf = (title: string): HTMLElement | undefined =>
    [...root.querySelectorAll<HTMLElement>('.panel-section')].find((section) => section.querySelector('h3')?.textContent === title);

  test('a change of text size sets the text again, from the same corner', async () => {
    const el = note('some words that take more than one line when the text is made large enough to need it');
    await start([el]);
    editor.store.setApp({ selectedIds: new Set([el.id]) });
    editor.applyStyle({ fontSize: 36 });
    expect(get(el)).toMatchObject({ fontSize: 36, width: el.width, x: el.x, y: el.y });
    expect(get(el).height).toBeGreaterThan(el.height);
  });

  test('a larger text makes a note wider when it has to: a note is never narrower than its text can be set in', async () => {
    const el = note('some words');
    const narrow = transform.resizeSingle(el, 'e', el.x - 500, el.y, { keepAspect: false, fromCenter: false }) as MarkdownElement;
    expect(narrow.width).toBe(160);
    await start([narrow]);
    editor.store.setApp({ selectedIds: new Set([narrow.id]) });
    editor.applyStyle({ fontSize: 48 });
    expect(get(narrow)).toMatchObject({ fontSize: 48, width: 384, x: narrow.x, y: narrow.y });
    expect(get(narrow).height).toBeCloseTo(elements.markdownContent(get(narrow)).height + 2 * elements.markdownPadding(get(narrow)));
    // As large as the size field allows, the text is still on the card.
    editor.applyStyle({ fontSize: 800 });
    const card = get(narrow);
    expect(card.width).toBe(6400);
    expect(elements.markdownPadding(card) + elements.markdownContent(card).width).toBeLessThanOrEqual(card.width);
    // What a file is read back as is what was on the canvas.
    expect(interop.restoreElements(JSON.parse(JSON.stringify([card])))).toEqual([card]);
  });

  test('of the styles of a drawing, only the size of its text and its opacity are a note\'s to set', async () => {
    const { applicableStyles } = await import('../src/editor');
    expect(applicableStyles(note('hello'))).toEqual({
      strokeColor: false,
      opacity: true,
      backgroundColor: false,
      fillStyle: false,
      strokeWidth: false,
      strokeStyle: false,
      roughness: false,
      roundness: false,
      fontSize: true,
      fontFamily: false,
      textAlign: false,
      startArrowhead: false,
      endArrowhead: false,
    });
    const el = note('hello');
    await start([el]);
    editor.store.setApp({ selectedIds: new Set([el.id]) });
    editor.applyStyle({ strokeColor: '#e03131', backgroundColor: '#ffec99', roughness: 2, fontFamily: 'code', strokeWidth: 4 });
    expect(get(el)).toBe(el);
    editor.applyStyle({ opacity: 50 });
    expect(get(el).opacity).toBe(50);
  });

  test('the style panel offers just that for a selected note', async () => {
    const el = note('hello');
    await start([el]);
    editor.store.setApp({ selectedIds: new Set([el.id]) });
    await frame();
    const shown = (title: string) => {
      const section = sectionOf(title);
      expect(section, `the panel has a section called ${title}`).toBeDefined();
      return !section!.hidden;
    };
    expect(['字号', '透明度'].map(shown)).toEqual([true, true]);
    expect(['描边', '背景', '填充', '线宽', '线型', '手绘感', '边角', '字体', '对齐'].map(shown)).toEqual(new Array(9).fill(false));
    // With a shape selected as well, the shape's styles are back.
    const box = { ...elements.newShape('rectangle', 700, 100, STYLE), width: 100, height: 80 };
    await start([el, box]);
    editor.store.setApp({ selectedIds: new Set([el.id, box.id]) });
    await frame();
    expect(['描边', '背景', '手绘感', '字号'].map(shown)).toEqual([true, true, true, true]);
  });

  test('a note takes no part in the look of the board: it is neither counted nor switched', async () => {
    const clean: CurrentStyle = { ...STYLE, roughness: 0, fontFamily: 'normal' };
    // Made while the board draws sketched lines: that is in the note's data, and means nothing to it.
    const el = note('hello', STYLE);
    const box = { ...elements.newShape('rectangle', 700, 100, clean), width: 100, height: 80 };
    await start([el, box], clean);
    expect(editor.boardStyle()).toBe('clean');
    editor.setBoardStyle('sketch');
    expect(get(el)).toBe(el);
    expect(get(box).roughness).toBe(1);
    expect(toasted()).toBeNull();
    // A board of nothing but notes has the look of what would be drawn next.
    await start([el], clean);
    expect(editor.boardStyle()).toBe('clean');
  });

  test('fonts of the board that arrive later are nothing to a note', async () => {
    const el = note('hello');
    await start([el]);
    editor.refitText();
    expect(get(el)).toBe(el);
    expect(editor.history.canUndo).toBe(false);
    expect(exporting.sceneTexts([el])).toEqual([]);
  });
});

// ------------------------------------------------------------------- writing

// ----------------------------------------------------------------- travelling

describe('pasting', () => {
  test('text laid out as Markdown becomes a note', async () => {
    editor.paste('# Plan\n\n- first\n- second\n\n```js\nrun()\n```');
    expect(notes()).toHaveLength(1);
    expect(notes()[0].source).toContain('- second');
    expect([...editor.store.app.selectedIds]).toEqual([notes()[0].id]);
  });

  test('plain prose stays text, and delimited math stays a formula', async () => {
    editor.paste('just a sentence, with a - dash and a * star');
    editor.paste('$$x^2$$');
    expect(editor.store.elements.map((el) => el.type)).toEqual(['text', 'formula']);
  });
});

describe('dropping files', () => {
  /** A drag event carrying `files`, aimed at `target`. */
  function drag(type: string, target: Element, files: File[]): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: 400, clientY: 300, dataTransfer: { types: files.length ? ['Files'] : ['text/plain'], files, dropEffect: 'none' } });
    target.dispatchEvent(event);
    return event;
  }
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  test('a Markdown file dropped on the canvas becomes a note, centred where it was dropped', async () => {
    const event = drag('drop', editor.overlayCanvas, [new File(['# From a file\n\ntext'], 'notes.md', { type: 'text/markdown' })]);
    expect(event.defaultPrevented).toBe(true);
    await settled();
    expect(notes()).toHaveLength(1);
    const [el] = notes();
    expect(el.source).toBe('# From a file\n\ntext');
    const [x, y] = editor.toScene(400, 300);
    expect(el.x + el.width / 2).toBeCloseTo(x);
    expect(el.y + el.height / 2).toBeCloseTo(y);
    expect(editor.history.canUndo).toBe(true);
  });

  test('several files become several notes, set down a little apart, all selected and undone together', async () => {
    drag('drop', editor.overlayCanvas, [new File(['one'], 'a.md'), new File(['two'], 'b.MD'), new File(['three'], 'c.TXT')]);
    await settled();
    expect(notes().map((el) => el.source)).toEqual(['one', 'two', 'three']);
    expect(notes()[1].x + notes()[1].width / 2 - (notes()[0].x + notes()[0].width / 2)).toBeCloseTo(32);
    expect([...editor.store.app.selectedIds].sort()).toEqual(notes().map((el) => el.id).sort());
    editor.undo();
    expect(notes()).toHaveLength(0);
    expect(editor.history.canUndo).toBe(false);
  });

  test('a file saved with Windows line endings is as long as its text, not as its bytes', async () => {
    // Over the limit only by its carriage returns.
    await dropFiles.dropNotes(editor, [new File(['ab\r\n'.repeat(5001)], 'windows.md')], [0, 0]);
    expect(notes()[0].source).toBe('ab\n'.repeat(5001).trim());
    expect(toasted()).toBeNull();
  });

  test('a file that is not text is refused, and says so', async () => {
    const event = drag('drop', editor.overlayCanvas, [new File(['PK\x03\x04'], 'archive.zip', { type: 'application/zip' })]);
    expect(event.defaultPrevented).toBe(true);
    await settled();
    expect(editor.store.elements).toHaveLength(0);
    expect(toasted()).toContain('.md');
  });

  test('an empty file, and one too large to be a note, add nothing', async () => {
    await dropFiles.dropNotes(editor, [new File(['  \n'], 'empty.md')], [0, 0]);
    expect(toasted()).toBe('文件是空的');
    document.querySelector('.toast')?.remove();
    await dropFiles.dropNotes(editor, [new File(['x'.repeat(1024 * 1024 + 1)], 'huge.md')], [0, 0]);
    expect(toasted()).toContain('huge.md');
    expect(editor.store.elements).toHaveLength(0);
  });

  test('a file longer than a note can hold is cut, and that is said', async () => {
    await dropFiles.dropNotes(editor, [new File(['y'.repeat(30000)], 'long.md')], [0, 0]);
    expect(notes()[0].source).toHaveLength(20000);
    expect(toasted()).toContain('20000');
  });

  test('files dragged over the window are never left to the browser, wherever they are dropped', async () => {
    const elsewhere = root.querySelector('.toolbar') ?? root;
    const file = [new File(['# x'], 'x.md')];
    expect(drag('dragover', elsewhere, file).defaultPrevented).toBe(true);
    expect(drag('drop', elsewhere, file).defaultPrevented).toBe(true);
    await settled();
    expect(editor.store.elements).toHaveLength(0);
    // Dragged text is the page's own business.
    expect(drag('dragover', editor.overlayCanvas, []).defaultPrevented).toBe(false);
  });
});

describe('saving and loading', () => {
  test('a drawing with a note needs the third version of the file format', async () => {
    const formula = elements.newFormula(0, 0, STYLE, 'x^2');
    await start([formula]);
    expect(editor.sceneFile().version).toBe(2);
    await start([formula, note('hello')]);
    expect(editor.sceneFile().version).toBe(3);
    await start([]);
    expect(editor.sceneFile().version).toBe(1);
  });

  test('a note comes back from a file as it was saved', () => {
    const el = elements.fitMarkdownSize({ ...note('# Saved\n\n`code`'), angle: 0.3, width: 320, opacity: 60 });
    const [back] = interop.restoreElements(JSON.parse(JSON.stringify([el])));
    expect(back).toEqual(el);
  });

  test('a note saved before notes had a look of their own is read without what it no longer has', () => {
    const old = { ...note('hello'), fontFamily: 'hand', roughness: 1, backgroundColor: '#ffec99' };
    const [back] = interop.restoreElements(JSON.parse(JSON.stringify([old]))) as MarkdownElement[];
    expect(back).toMatchObject({ type: 'markdown', source: 'hello', fontSize: 20, width: 520 });
    expect(back).not.toHaveProperty('fontFamily');
  });

  test('what a file says of a note is checked: its text size and its width', () => {
    const raw = { type: 'markdown', id: 'n', x: 5, y: 6, width: 3, height: 9999, source: 'hi', fontSize: 9999 };
    const [back] = interop.restoreElements([raw]) as MarkdownElement[];
    expect(back).toMatchObject({ source: 'hi', fontSize: 800, x: 5, y: 6 });
    expect(back.width).toBe(elements.minMarkdownWidth(back));
    expect(back.height).toBeCloseTo(elements.markdownContent(back).height + 2 * elements.markdownPadding(back));
  });

  test('a width beyond any note is taken for a mistake', () => {
    const [wide] = interop.restoreElements([{ type: 'markdown', source: 'hi', width: 1e9 }]) as MarkdownElement[];
    expect(wide.width).toBe(50000);
    expect(wide.width).toBe(elements.MAX_MARKDOWN_WIDTH);
  });

  test('the widest note the app makes by itself comes back from a file as wide', () => {
    const large = elements.newMarkdown(0, 0, { ...STYLE, fontSize: 800 }, 'hi');
    expect(large.width).toBe(20800);
    expect(interop.restoreElements(JSON.parse(JSON.stringify([large])))).toEqual([large]);
    // A second pass changes nothing either: what a file says is what it is read as.
    const turned = elements.fitMarkdownSize({ ...large, angle: 1, width: 30000 });
    const [back] = interop.restoreElements(JSON.parse(JSON.stringify([turned])));
    expect(back).toEqual(turned);
  });

  test('a size beyond any note is a mistake in the file: the note is where the file has it, and reads the same again', () => {
    for (const angle of [0, Math.PI, 2.356]) {
      const raw = { type: 'markdown', id: 'n', x: 400, y: 300, width: 1.7e308, height: 1.7e308, angle, fontSize: 20, source: 'hello there' };
      const [back] = interop.restoreElements([raw]) as MarkdownElement[];
      expect(back.width).toBe(elements.MAX_MARKDOWN_WIDTH);
      expect(back.height).toBe(80);
      expect([back.x, back.y].every(Number.isFinite), `angle ${angle}`).toBe(true);
      // Its corner is worked out from a box as wide as a note may be and of no height: it stays within sight of the file's.
      expect(Math.hypot(back.x - 400, back.y - 300)).toBeLessThan(elements.MAX_MARKDOWN_WIDTH);
      expect(interop.restoreElements(JSON.parse(JSON.stringify([back])))).toEqual([back]);
    }
    // Upright, it stays where the file has it.
    const [upright] = interop.restoreElements([{ type: 'markdown', x: 400, y: 300, width: 1e9, height: 1e300, fontSize: 20, source: 'hi' }]) as MarkdownElement[];
    expect(upright).toMatchObject({ x: 400, y: 300, width: 50000 });
    // A size as far below nothing is the same mistake: the note is not moved by it.
    for (const [width, height] of [[-1e9, 80], [-60000, 80], [520, -2e8], [-1.7e308, -1.7e308]]) {
      for (const angle of [0, 2.356]) {
        const [back] = interop.restoreElements([{ type: 'markdown', x: 400, y: 300, width, height, angle, fontSize: 20, source: 'hello there' }]) as MarkdownElement[];
        expect(Math.hypot(back.x - 400, back.y - 300), `${width} x ${height} at ${angle}`).toBeLessThan(elements.MAX_MARKDOWN_WIDTH);
        expect(interop.restoreElements(JSON.parse(JSON.stringify([back])))).toEqual([back]);
      }
    }
    // One that a note can have is a box drawn from its other corner, as for any element.
    const [mirrored] = interop.restoreElements([{ type: 'markdown', x: 400, y: 300, width: -300, height: 80, fontSize: 20, source: 'hi' }]) as MarkdownElement[];
    expect(mirrored).toMatchObject({ x: 100, width: 300 });
    // A height a long note can have is the note's own: its corner is worked out from it.
    const turned = { type: 'markdown', x: 0, y: 0, width: 520, height: 5e6, angle: Math.PI, fontSize: 20, source: 'hi' };
    const [long] = interop.restoreElements([turned]) as MarkdownElement[];
    expect(long.y + long.height).toBeCloseTo(5e6);
  });

  test('a turned note narrower than a note may be now is widened from the corner it has', () => {
    /** Where the corner a note calls its top-left is on the canvas. */
    const corner = (el: { x: number; y: number; width: number; height: number; angle: number }): [number, number] => {
      const [cx, cy] = [el.x + el.width / 2, el.y + el.height / 2];
      const [dx, dy] = [-el.width / 2, -el.height / 2];
      return [cx + dx * Math.cos(el.angle) - dy * Math.sin(el.angle), cy + dx * Math.sin(el.angle) + dy * Math.cos(el.angle)];
    };
    for (const angle of [Math.PI / 2, Math.PI, 0.5]) {
      const saved = { type: 'markdown', id: 'n', x: 100, y: 200, width: 120, height: 400, angle, fontSize: 20, source: 'a narrow note of an earlier build' };
      const [back] = interop.restoreElements([saved]) as MarkdownElement[];
      expect(back.width).toBe(160);
      expect(corner(back)[0]).toBeCloseTo(corner(saved)[0]);
      expect(corner(back)[1]).toBeCloseTo(corner(saved)[1]);
    }
    // Upright, it stays where it is to the last digit.
    const [upright] = interop.restoreElements([{ type: 'markdown', x: 100.1, y: 200.2, width: 120, fontSize: 20, source: 'narrow' }]) as MarkdownElement[];
    expect(upright).toMatchObject({ x: 100.1, y: 200.2, width: 160 });
  });

  test('arrows attached to a note end at its card as it is measured now, in a drawing loaded or pasted', async () => {
    const el = note('# Plan\n\nfirst paragraph of the note, long enough to take more than a line of it');
    // As an earlier build saved it: on a card 40 shorter, with an arrow coming up to its bottom edge.
    const shorter = { ...el, height: el.height - 40 };
    const loose: LinearElement = {
      ...elements.newLinear('arrow', el.x + 260, el.y + 600, STYLE),
      width: 0,
      height: 300,
      points: [
        [0, 0],
        [0, -300],
      ],
      endBinding: { elementId: el.id, ax: 0.5, ay: 0.5 },
    };
    const saved = JSON.parse(JSON.stringify(bindings.rebindArrows([shorter, loose])));
    const tip = (arrow: LinearElement): number => arrow.y + arrow.points[arrow.points.length - 1][1];
    const savedTip = tip(saved[1]);
    expect(savedTip).toBeGreaterThan(shorter.y + shorter.height);
    expect(savedTip).toBeLessThan(el.y + el.height);

    editor.loadScene(interop.restoreElements(saved));
    const [loaded, arrow] = editor.store.elements as [MarkdownElement, LinearElement];
    expect(loaded.height).toBe(el.height);
    // The arrow ends below the card as it is now, not inside it; and nothing is left for a later change to put right.
    expect(tip(arrow)).toBeCloseTo(savedTip + 40);
    expect(bindings.rebindArrows(editor.store.elements)).toBe(editor.store.elements);
    expect(editor.history.canUndo).toBe(false);

    await start();
    editor.paste(interop.serializeClipboard(saved));
    const [pasted, pastedArrow] = editor.store.elements as [MarkdownElement, LinearElement];
    expect(pasted.height).toBe(el.height);
    expect(tip(pastedArrow) - (pasted.y + pasted.height)).toBeCloseTo(savedTip + 40 - (el.y + el.height));
    expect(bindings.rebindArrows(editor.store.elements)).toBe(editor.store.elements);
  });

  test('a note without a width gets that of a new one, one without text is dropped, and one too long is cut', () => {
    const [plain] = interop.restoreElements([{ type: 'markdown', source: 'hi', fontSize: 10 }]) as MarkdownElement[];
    expect(plain.width).toBe(260);
    expect(interop.restoreElements([{ type: 'markdown', source: '  \n' }, { type: 'markdown' }])).toEqual([]);
    const [long] = interop.restoreElements([{ type: 'markdown', source: 'z'.repeat(25000) }]) as MarkdownElement[];
    expect(long.source).toHaveLength(20000);
  });
});

describe('copying to Excalidraw and back', () => {
  test('a note goes as its source in a text element, and comes back as the note it was', () => {
    const el = note('# Shared\n\n- a\n- b');
    const { elements: sent } = interop.toExcalidraw([el]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'text', text: el.source, originalText: el.source, x: el.x, y: el.y });

    // Moved while it was there.
    const moved = { ...(sent[0] as object), x: 700, y: 800 };
    const { elements: back, skipped } = interop.fromExcalidraw([moved]);
    expect(skipped).toBe(0);
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ type: 'markdown', source: el.source, x: 700, y: 800, width: el.width, height: el.height, fontSize: 20 });
  });

  test('a rotated note comes back where it was, turned as it was', () => {
    const el = elements.fitMarkdownSize({ ...note('# Turned\n\nsome text under it'), angle: 0.7, width: 300 });
    const { elements: sent } = interop.toExcalidraw([el]);
    const { elements: back } = interop.fromExcalidraw(JSON.parse(JSON.stringify(sent)));
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ type: 'markdown', angle: 0.7, width: 300 });
    expect(back[0].x).toBeCloseTo(el.x);
    expect(back[0].y).toBeCloseTo(el.y);
    expect(back[0].height).toBeCloseTo(el.height);
  });

  test('text changed in Excalidraw is what the note says when it comes back', () => {
    const el = note('# Before');
    const [sent] = interop.toExcalidraw([el]).elements as Record<string, unknown>[];
    const { elements: back } = interop.fromExcalidraw([{ ...sent, text: '# After\n\nand more', originalText: '# After\n\nand more' }]);
    expect(back[0]).toMatchObject({ type: 'markdown', source: '# After\n\nand more' });
    // A text of Excalidraw's own is still a text.
    const { elements: plain } = interop.fromExcalidraw([{ ...sent, customData: undefined }]);
    expect(plain[0].type).toBe('text');
  });

  test('pasted back into this app, a copied note is the same note', () => {
    const el = note('# Copy me');
    const parsed = interop.parseClipboard(interop.serializeClipboard([el]));
    expect(parsed?.elements).toEqual([el]);
  });
});

describe('exporting pictures', () => {
  const xml = (el: MarkdownElement): Document =>
    new DOMParser().parseFromString(exporting.renderToSvg([el], { background: null, padding: 10, scale: 1 }), 'image/svg+xml');
  const textFont = (): string => layout.fontStack({ size: 1, mono: false, bold: false, italic: false });
  const codeFont = (): string => layout.fontStack({ size: 1, mono: true, bold: false, italic: false });

  test('the SVG holds the note as text, set as on the canvas, in its light look', () => {
    const texts = [...xml(note('# Title\n\nsome *slanted* text and `code`')).querySelectorAll('text')];
    const title = texts.find((text) => text.textContent === 'Title')!;
    expect(title.getAttribute('font-weight')).toBe('bold');
    expect(title.getAttribute('font-size')).toBe('38');
    expect(title.getAttribute('font-family')).toBe(textFont());
    expect(title.getAttribute('fill')).toBe(theme.LIGHT_NOTE.text);
    const slanted = texts.find((text) => text.textContent === 'slanted')!;
    expect(slanted.getAttribute('font-style')).toBe('italic');
    const code = texts.find((text) => text.textContent === 'code')!;
    expect(code.getAttribute('font-family')).toBe(codeFont());
  });

  test('the card is its own, and the note is cut off at it', () => {
    const el = note('# Title\n\n`code`');
    const doc = xml(el);
    const card = [...doc.querySelectorAll('rect')].find((rect) => rect.getAttribute('stroke') === theme.LIGHT_NOTE.border)!;
    expect(card.getAttribute('fill')).toBe(theme.LIGHT_NOTE.surface);
    expect(Number(card.getAttribute('rx'))).toBeGreaterThan(0);
    // Cut off inside the card's edge, a pixel wide, so that what runs over is not painted over it.
    const clip = doc.querySelector('clipPath rect')!;
    expect(['x', 'y', 'width', 'height'].map((name) => Number(clip.getAttribute(name)))).toEqual([1, 1, el.width - 2, el.height - 2]);
    expect(Number(clip.getAttribute('rx'))).toBe(Number(card.getAttribute('rx')) - 1);
    expect(doc.querySelector('g[clip-path]')).not.toBeNull();
    // The ground of the inline code, and the hairline under the heading.
    expect([...doc.querySelectorAll('path')].some((path) => path.getAttribute('fill') === theme.LIGHT_NOTE.inlineCode)).toBe(true);
    expect(doc.querySelector('line')!.getAttribute('stroke')).toBe(theme.LIGHT_NOTE.rule);
    // Nothing of a note is drawn by hand.
    expect(doc.querySelector('path[stroke="#1e1e1e"]')).toBeNull();
  });

  test('a code block is drawn with its bar, dots, numbers and colours', () => {
    const doc = xml(note('```ts\nconst a = 1;\n```'));
    const fills = (tag: string) => [...doc.querySelectorAll(tag)].map((node) => node.getAttribute('fill'));
    expect(fills('path')).toContain(theme.LIGHT_NOTE.codeSurface);
    expect(fills('path')).toContain(theme.LIGHT_NOTE.codeBar);
    expect(fills('circle')).toEqual([theme.LIGHT_NOTE.dotRed, theme.LIGHT_NOTE.dotYellow, theme.LIGHT_NOTE.dotGreen]);
    const texts = [...doc.querySelectorAll('text')];
    expect(texts.find((text) => text.textContent === 'const')!.getAttribute('fill')).toBe(theme.LIGHT_NOTE.keyword);
    expect(texts.find((text) => text.textContent === '1' && text.getAttribute('fill') === theme.LIGHT_NOTE.lineNumber)).toBeDefined();
    expect(texts.find((text) => text.textContent === 'TypeScript')!.getAttribute('fill')).toBe(theme.LIGHT_NOTE.codeLabel);
  });

  test('two notes in one picture are each cut off at their own card', () => {
    const one = note('one');
    const two = { ...note('two'), x: 900 };
    const doc = new DOMParser().parseFromString(exporting.renderToSvg([one, two], { background: null, padding: 0, scale: 1 }), 'image/svg+xml');
    const ids = [...doc.querySelectorAll('clipPath')].map((clip) => clip.getAttribute('id'));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    const used = [...doc.querySelectorAll('g[clip-path]')].map((group) => group.getAttribute('clip-path'));
    expect(used).toEqual(ids.map((id) => `url(#${id})`));
  });

  test('two pictures put into one page do not share the names of their clips', () => {
    const idOf = (el: MarkdownElement): string => /<clipPath id="([\w-]+)"/.exec(exporting.renderToSvg([el], { background: null, padding: 0, scale: 1 }))![1];
    expect(idOf(note('one'))).not.toBe(idOf(note('two\n\nand more')));
    expect(idOf(note('one'))).toMatch(/^note-\w+$/);
  });

  test('characters a file cannot hold are left out of the SVG, from notes and from text alike', () => {
    const source = 'page one\f page two\n\n    \u001b[31merror\u001b[0m in a log';
    const plain = elements.newText(0, 0, STYLE, 'bell\u0007 rings');
    const svg = exporting.renderToSvg([note(source), plain], { background: null, padding: 10, scale: 1 });
    expect([...svg].some((char) => char < ' ' && char !== '\n' && char !== '\t')).toBe(false);
    expect(svg).toContain('page one');
    expect(svg).toContain('[31merror');
    expect(svg).toContain('bell rings');
  });
});
