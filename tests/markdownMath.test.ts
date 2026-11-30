// @vitest-environment happy-dom
/**
 * Math in Markdown notes: how it is set while the formula engine is on its
 * way and once it is there, how it is painted and exported, and what it
 * changes around a note (pasting, the engine being asked for). How math is
 * written is in markdown.test.ts; the engine itself is in formula.test.ts.
 */

import { beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import type { FormulaMetrics } from '../src/formula';
import type { MarkdownLayout, MarkdownOp } from '../src/markdownLayout';
import type { CurrentStyle, FormulaElement, LinearElement, MarkdownElement, SceneElement } from '../src/types';
import { FakePath2D, RecordingContext, unionBox, type Box } from './formula.helpers';

type Elements = typeof import('../src/elements');
type Layout = typeof import('../src/markdownLayout');
type Paint = typeof import('../src/markdownPaint');
type Formula = typeof import('../src/formula');
type Interop = typeof import('../src/interop');
type ExportModule = typeof import('../src/export');
type Theme = typeof import('../src/markdownTheme');
type Bindings = typeof import('../src/bindings');
type EditorModule = typeof import('../src/editor');
type Editor = InstanceType<EditorModule['Editor']>;

const R = String.raw;

/**
 * The engine chunk as these tests have it: the real one, held back until
 * `arrive` is called, as a chunk still on its way is. How often the chunk
 * was asked for is counted, and so is everything the engine is given to
 * typeset.
 */
const chunk = vi.hoisted(() => {
  let arrive = (): void => undefined;
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { arrive, arrived, requests: 0, typeset: [] as [latex: string, inline: boolean][] };
});

vi.mock('../src/formulaMathjax', async (importOriginal) => {
  chunk.requests++;
  await chunk.arrived;
  const real = await importOriginal<typeof import('../src/formulaMathjax')>();
  return {
    ...real,
    createFormulaEngine: (...args: Parameters<typeof real.createFormulaEngine>) => {
      const made = real.createFormulaEngine(...args);
      return {
        typeset: (latex: string, inline?: boolean) => {
          chunk.typeset.push([latex, inline === true]);
          return made.typeset(latex, inline);
        },
      };
    },
  };
});

let elements: Elements;
let layout: Layout;
let paint: Paint;
let formula: Formula;
let interop: Interop;
let exporting: ExportModule;
let theme: Theme;
let bindings: Bindings;
let editor: Editor;
/** Text painted on any canvas since the test started. */
let painted: string[] = [];
/** The colour of every outline filled on a canvas since the test started: outlines are what a formula is painted with. */
let outlines: string[] = [];

/**
 * Canvas stand-in: every character is half the font size wide, whatever the
 * font, so the place of everything in a typeset note can be worked out by
 * hand. Text painted is noted, and so is the colour of every outline.
 */
function fakeContext(): object {
  const state: Record<string | symbol, unknown> = {
    font: '10px sans-serif',
    globalAlpha: 1,
    measureText: (line: string) => {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10);
      return { width: [...line].length * size * 0.5 };
    },
    fillText: (line: string) => painted.push(line),
    fill: (path?: unknown) => {
      if (path instanceof FakePath2D) outlines.push(String(state.fillStyle));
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
  // What the outlines of a formula are made of, which this DOM does not have.
  (globalThis as { Path2D?: unknown }).Path2D = FakePath2D;
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  elements = await import('../src/elements');
  layout = await import('../src/markdownLayout');
  paint = await import('../src/markdownPaint');
  formula = await import('../src/formula');
  interop = await import('../src/interop');
  exporting = await import('../src/export');
  theme = await import('../src/markdownTheme');
  bindings = await import('../src/bindings');
  const { Editor } = await import('../src/editor');
  const { mountUI } = await import('../src/ui');
  const { attachPointer } = await import('../src/pointer');
  const { attachKeyboard } = await import('../src/keyboard');

  const root = document.createElement('div');
  const stage = document.createElement('div');
  root.append(stage);
  document.body.append(root);
  Object.defineProperties(stage, { clientWidth: { value: 1600 }, clientHeight: { value: 1200 } });
  editor = new Editor(stage);
  const ui = mountUI(root, editor, () => undefined);
  attachKeyboard(editor, attachPointer(editor, ui), ui, () => undefined);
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

const note = (source: string): MarkdownElement => elements.newMarkdown(100, 100, STYLE, source);
const get = <T extends SceneElement>(el: T): T => editor.store.get(el.id) as T;
const notes = (): MarkdownElement[] => editor.store.elements.filter((el): el is MarkdownElement => el.type === 'markdown');

/** Starts a test from this drawing, with nothing selected and an empty history. */
async function start(drawing: readonly SceneElement[] = []): Promise<void> {
  editor.finishEditing();
  painted = [];
  outlines = [];
  editor.store.setElements(drawing);
  editor.store.setApp({ selectedIds: new Set(), tool: 'selection', editingId: null, current: { ...STYLE }, scrollX: 0, scrollY: 0, zoom: 1, theme: 'light' });
  editor.history.reset();
  await frame();
}

beforeEach(() => start());

type TextOp = Extract<MarkdownOp, { kind: 'text' }>;
type MathOp = Extract<MarkdownOp, { kind: 'math' }>;

/** A note typeset with text of 20px: ten pixels a character, a line 32 tall with its baseline 23.2 down. */
const typeset = (source: string, width = 400): MarkdownLayout => layout.layoutMarkdown(source, width, 20);
const LINE = 32;
const BASELINE = 23.2;
/** The room between two blocks of a note; between those of an item in a tight list it is 3. */
const GAP = 16;
const textsOf = (result: MarkdownLayout): TextOp[] => result.ops.filter((op): op is TextOp => op.kind === 'text');
const mathsOf = (result: MarkdownLayout): MathOp[] => result.ops.filter((op): op is MathOp => op.kind === 'math');
const words = (result: MarkdownLayout): string[] => textsOf(result).map((op) => op.text);
/** The piece of text reading exactly `text`. */
const piece = (result: MarkdownLayout, text: string): TextOp => {
  const found = textsOf(result).find((op) => op.text === text);
  if (!found) throw new Error(`no piece of text reads ${JSON.stringify(text)}: ${JSON.stringify(words(result))}`);
  return found;
};
/** The one formula of a note. */
const onlyMath = (result: MarkdownLayout): MathOp => {
  const maths = mathsOf(result);
  if (maths.length !== 1) throw new Error(`${maths.length} formulas, not one: ${JSON.stringify(result.ops)}`);
  return maths[0];
};
/** The box of a formula as the engine sets it by itself, and as it sets it inside a line. */
const displayed = (latex: string, size = 20): FormulaMetrics => formula.measureFormula(latex, size)!;
const inlined = (latex: string, size = 20): FormulaMetrics => formula.measureFormula(latex, size, 'inline')!;

/** A formula too wide for any column these tests set it in. */
const WIDE = Array.from({ length: 30 }, (_, i) => `x_{${i}}`).join(' + ');
/** A formula of one line of source that is several lines tall. */
const TALL = R`\begin{pmatrix}1\\2\\3\\4\\5\end{pmatrix}`;
/** A formula that reaches further above and below its baseline than a line of text has room for. */
const STACKED = R`\dfrac{\dfrac{1}{2}}{\dfrac{3}{4}}`;

// -------------------------------------------------------------- without engine

describe('while the formula engine is not there', () => {
  test('a board without math in its notes and without formulas does not ask for it; a note with math does', async () => {
    const plain = [
      note('# Prices\n\nIt costs $5, or $10 for two.\n\n`$x$` is code, \\[1\\] a footnote and \\$ a dollar.\n\n```\n$$\nx\n$$\n```'),
      note('$$\nnever closed'),
      elements.newText(0, 0, STYLE, '$x$ in a text element'),
      elements.newShape('rectangle', 0, 0, STYLE),
    ];
    await start(plain);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(chunk.requests).toBe(0);
    expect(formula.isFormulaEngineLoaded()).toBe(false);
    for (const el of plain) if (el.type === 'markdown') expect(layout.markdownHasMath(el.source)).toBe(false);

    // Written into a note, math is what the engine is fetched for: as a formula element is.
    const written = { ...plain[1], source: '$$\nnow closed\n$$' } as MarkdownElement;
    expect(layout.markdownHasMath(written.source)).toBe(true);
    editor.store.setElements([plain[0], written]);
    await vi.waitFor(() => expect(chunk.requests).toBe(1));
    expect(formula.isFormulaEngineLoaded()).toBe(false);
  });

  test('which notes have math is told from what the parser finds in them', () => {
    for (const source of ['a $x$', 'a \\(x\\)', 'a $$x$$ b', '$$ x $$', '\\[\nx\n\\]', '```math\nx\n```', '- > | a |\n  > |---|\n  > | $x$ |', '# $x$']) {
      expect(layout.markdownHasMath(source), source).toBe(true);
    }
    for (const source of ['', 'plain', '$5 and $10', '`$x$`', '\\$x\\$', 'mathematics and math', '```math\nx', '[a](/b$c$d)']) {
      expect(layout.markdownHasMath(source), source).toBe(false);
    }
  });

  test('math inside a line shows as its source in the code font, in the ink of the text around it', () => {
    const result = typeset('let $x_1$ be\n\n> quoted \\(a*b*c\\)');
    expect(mathsOf(result)).toEqual([]);
    const source = piece(result, 'x_1');
    expect(source.font).toEqual({ size: 17.6, mono: true, bold: false, italic: false });
    expect(source.ink).toBe('text');
    // In its place in the line, on the baseline of the line.
    expect(source.x).toBeCloseTo(40);
    expect(source.y).toBeCloseTo(BASELINE);
    expect(piece(result, ' be').x).toBeCloseTo(40 + 3 * 8.8);
    // No mark of Markdown in it was read, and a quote keeps its quieter ink.
    expect(piece(result, 'a*b*c')).toMatchObject({ ink: 'muted', font: { mono: true, italic: false } });
  });

  test('display math shows as its source too, line for line', () => {
    const result = typeset('before\n\n$$\na_1 = b\n  + c\n$$\n\nafter');
    expect(mathsOf(result)).toEqual([]);
    const [first, second] = [piece(result, 'a_1 = b'), piece(result, '+ c')];
    expect(first.font).toEqual({ size: 17.6, mono: true, bold: false, italic: false });
    expect(first.ink).toBe('text');
    expect(first.x).toBe(0);
    // A block of its own, a paragraph's distance below the one before it; its lines are lines of the code font.
    const lineHeight = 17.6 * 1.6;
    expect(first.y).toBeCloseTo(LINE + GAP + lineHeight / 2 + 17.6 * 0.36);
    expect(second.y - first.y).toBeCloseTo(lineHeight);
    expect(piece(result, 'after').y).toBeCloseTo(LINE + GAP + 2 * lineHeight + GAP + BASELINE);
    expect(words(result)).not.toContain('$$');
  });

  test('when the engine arrives, the notes with math are set anew: no step to undo is made, and arrows follow', async () => {
    const withMath = note(`$$\n${TALL}\n$$`);
    const without = { ...note('no math here'), x: 900 };
    const arrow: LinearElement = {
      ...elements.newLinear('arrow', withMath.x + 260, withMath.y + 700, STYLE),
      width: 0,
      height: 300,
      points: [
        [0, 0],
        [0, -300],
      ],
      endBinding: { elementId: withMath.id, ax: 0.5, ay: 0.5 },
    };
    const tip = (line: LinearElement): number => line.y + line.points[line.points.length - 1][1];
    const below = (): number => tip(get(arrow)) - (get(withMath).y + get(withMath).height);
    await start(bindings.rebindArrows([withMath, without, arrow]));
    const gap = below();
    expect(gap).toBeGreaterThan(0);
    // One line of source in the code font, for now.
    expect(get(withMath).height).toBeCloseTo(17.6 * 1.6 + 48);
    expect(mathsOf(elements.markdownContent(get(withMath)))).toEqual([]);
    // Something the user does before the engine is there: a step to undo, with the note as it is now in the drawing before it.
    editor.insert([elements.newText(0, 900, STYLE, 'later')]);
    expect(editor.history.snapshots()).toHaveLength(2);
    const sourceShown = typeset('let $x_1$ be');
    expect(words(sourceShown)).toContain('x_1');

    let untracked = 0;
    const track = editor.untracked;
    editor.untracked = (change) => {
      untracked++;
      track(change);
    };
    onTestFinished(() => {
      editor.untracked = track;
    });
    chunk.arrive();
    await formula.loadFormulaEngine();
    await frame();

    expect(formula.isFormulaEngineLoaded()).toBe(true);
    const box = displayed(TALL);
    expect(box.height).toBeGreaterThan(80);
    expect(get(withMath).height).toBeCloseTo(box.height + 48);
    expect(onlyMath(elements.markdownContent(get(withMath))).latex).toBe(TALL);
    expect([get(withMath).x, get(withMath).y]).toEqual([withMath.x, withMath.y]);
    // The arrow ends as far below the card as it did, and nothing is left for a later change to put right.
    expect(below()).toBeCloseTo(gap);
    expect(bindings.rebindArrows(editor.store.elements)).toBe(editor.store.elements);
    // Not the user's doing: no step of its own, and whoever saves is told so. A note without math is the element it was.
    expect(untracked).toBe(1);
    expect(editor.history.snapshots()).toHaveLength(2);
    expect(editor.history.latest).toBe(editor.store.elements);
    expect(get(without)).toBe(without);

    // The drawing from before the engine came holds the note as it was measured then: brought back, it is measured again.
    editor.undo();
    expect(editor.store.elements).toHaveLength(3);
    expect(get(withMath).height).toBeCloseTo(box.height + 48);
    expect(below()).toBeCloseTo(gap);
    expect(editor.history.canUndo).toBe(false);
    expect(editor.history.latest).toBe(editor.store.elements);
    expect(untracked).toBe(2);
    editor.redo();
    expect(editor.store.elements).toHaveLength(4);
    expect(get(withMath).height).toBeCloseTo(box.height + 48);

    // A note typeset before the engine came is not kept as it was, asked for with the very same source, width and size.
    const typesetNow = typeset('let $x_1$ be');
    expect(words(typesetNow)).toEqual(['let ', ' be']);
    expect(onlyMath(typesetNow).latex).toBe('x_1');
    expect(typeset('let $x_1$ be')).toBe(typesetNow);
  });
});

/** Lets the engine arrive, for what is about math that is typeset: these tests can be run without those above them. */
async function engineArrived(): Promise<void> {
  chunk.arrive();
  await formula.loadFormulaEngine();
}

// ----------------------------------------------------------------- typesetting

describe('display math', () => {
  beforeAll(engineArrived);

  test('is set in the middle of the column, as large as the text of the note and in its ink', () => {
    const result = typeset('before\n\n$$\na^2 + b^2\n$$\n\nafter');
    const box = displayed('a^2 + b^2');
    expect(onlyMath(result)).toEqual({ kind: 'math', x: (400 - box.width) / 2, y: LINE + GAP, width: box.width, height: box.height, latex: 'a^2 + b^2', inline: false, ink: 'text' });
    // As far from its neighbours as a paragraph is, and as tall as the formula.
    expect(piece(result, 'after').y).toBeCloseTo(LINE + GAP + box.height + GAP + BASELINE);
    expect(result.height).toBeCloseTo(LINE + GAP + box.height + GAP + LINE);
    expect(words(result)).toEqual(['before', 'after']);
    // In text of another size it is as much larger.
    const large = onlyMath(layout.layoutMarkdown('$$ a^2 + b^2 $$', 800, 50));
    expect(large.width).toBeCloseTo(box.width * 2.5);
    expect(large.height).toBeCloseTo(box.height * 2.5);
  });

  test('every way of writing it gives the same formula', () => {
    const expected = onlyMath(typeset('$$\na^2\n$$'));
    for (const source of ['$$ a^2 $$', '$$ a^2\n$$', '\\[\na^2\n\\]', '\\[ a^2 \\]', '```math\na^2\n```', '$$\n\\[ a^2 \\]\n$$']) {
      expect(onlyMath(typeset(source)), source).toEqual(expected);
    }
  });

  test('takes the quieter ink of a quote, and the column of a list item', () => {
    const quoted = onlyMath(typeset('> $$ a $$'));
    expect(quoted.ink).toBe('muted');
    const box = displayed('a');
    // A quote is set 22 in from its bar, an item 32 in from its marker: the formula is in the middle of what is left.
    expect(quoted.x).toBeCloseTo(22 + (400 - 22 - box.width) / 2);
    const listed = typeset('- item\n  $$ a $$\n- next');
    expect(onlyMath(listed).x).toBeCloseTo(32 + (400 - 32 - box.width) / 2);
    // In a tight list it follows its item's text as closely as any block does.
    expect(onlyMath(listed).y).toBeCloseTo(LINE + 3);
    expect(piece(listed, 'next').y).toBeCloseTo(LINE + 3 + box.height + 3 + BASELINE);
  });

  test('wider than the column, it is made smaller as a whole: never cut off, never wider than the note', () => {
    const box = displayed(WIDE);
    expect(box.width).toBeGreaterThan(800);
    for (const width of [400, 123.4, 60]) {
      const result = typeset(`$$\n${WIDE}\n$$\n\nafter`, width);
      const op = onlyMath(result);
      expect(op.x).toBeCloseTo(0);
      expect(op.width).toBeCloseTo(width);
      // The same shape, only smaller.
      expect(op.height / op.width).toBeCloseTo(box.height / box.width);
      expect(result.width).toBe(width);
      expect(piece(result, 'after').y).toBeCloseTo(op.height + GAP + BASELINE);
    }
    // One that fits is as large as its text, however narrow the column.
    const fits = onlyMath(typeset('$$ a $$', 60));
    expect(fits.width).toBeCloseTo(displayed('a').width);
    // On the card of a note it stays inside the text area.
    const el = note(`$$\n${WIDE}\n$$`);
    const inside = onlyMath(elements.markdownContent(el));
    expect(inside.width).toBeCloseTo(el.width - 48);
    expect(el.height).toBeCloseTo(inside.height + 48);
  });

  test('the marker of an item that begins with a formula stands on the baseline of the formula', () => {
    const result = typeset(`1. $$ ${TALL} $$`);
    const op = onlyMath(result);
    const box = displayed(TALL);
    expect(piece(result, '1.').y).toBeCloseTo(op.y + box.baseline);
    const bullet = typeset(`- $$ ${TALL} $$`).ops.find((mark) => mark.kind === 'disc')!;
    // As far above the baseline as beside a line of text.
    expect(bullet.kind === 'disc' && bullet.y).toBeCloseTo(op.y + box.baseline - (BASELINE - LINE / 2));
  });
});

describe('math inside a line', () => {
  beforeAll(engineArrived);

  test('is set in text style, as an unbroken piece of its line, on the baseline of the text', () => {
    const result = typeset('let $x_1$ be');
    const box = inlined('x_1');
    expect(onlyMath(result)).toEqual({ kind: 'math', x: 40, y: BASELINE - box.baseline, width: box.width, height: box.height, latex: 'x_1', inline: true, ink: 'text' });
    // The text goes on right after it.
    expect(piece(result, 'let ')).toMatchObject({ x: 0, y: BASELINE });
    expect(piece(result, ' be').x).toBeCloseTo(40 + box.width);
    expect(piece(result, ' be').y).toBe(BASELINE);
    expect(result.height).toBe(LINE);

    // Text style: a sum has its limits beside it and a fraction is small, where display math has them large.
    const sum = R`\sum_{i=1}^n \frac{1}{i}`;
    const small = onlyMath(typeset(`a $${sum}$`));
    expect(small.height).toBeCloseTo(inlined(sum).height);
    expect(small.height).toBeLessThan(displayed(sum).height * 0.6);
    expect(onlyMath(typeset(`$$ ${sum} $$`)).height).toBeCloseTo(displayed(sum).height);
    // Two dollars inside a line, and parentheses, are set the same way.
    for (const source of [`a $$${sum}$$`, `a \\(${sum}\\)`]) expect(onlyMath(typeset(source)), source).toEqual(small);
  });

  test('goes to the next line whole when it does not fit what is left of this one', () => {
    const latex = 'a+b+c+d+e';
    const box = inlined(latex);
    expect(box.width).toBeGreaterThan(60);
    // Ten characters before it, and not quite room for it after them.
    const result = typeset(`aaaa bbbb $${latex}$ cc`, 100 + box.width - 5);
    const op = onlyMath(result);
    expect(op.x).toBe(0);
    expect(op.y).toBeCloseTo(LINE + BASELINE - box.baseline);
    expect(op.width).toBe(box.width);
    expect(piece(result, ' cc').y).toBeCloseTo(LINE + BASELINE);
    // With room for it, it stays.
    expect(onlyMath(typeset(`aaaa bbbb $${latex}$ cc`, 100 + box.width + 5)).x).toBeCloseTo(100);
  });

  test('keeps the comma after it, and the word written against it, on its line', () => {
    const box = inlined('n');
    // Room for the formula after the six characters, but not for what is written against it.
    const comma = typeset('aaaaa $n$, b', 60 + box.width + 5);
    expect(onlyMath(comma).x).toBe(0);
    expect(piece(comma, ', b').y).toBeCloseTo(LINE + BASELINE);
    const suffix = typeset('aaaaa $n$-th b', 60 + box.width + 5);
    expect(onlyMath(suffix).x).toBe(0);
    // Between Chinese characters a line may be broken on either side of it.
    const chinese = typeset('中文中文中$n$文', 50 + box.width + 5);
    expect(onlyMath(chinese)).toMatchObject({ x: 50, y: BASELINE - box.baseline });
    expect(piece(chinese, '文')).toMatchObject({ x: 0, y: LINE + BASELINE });
  });

  test('a line with a formula taller than its text grows to hold it, and the lines after it move down', () => {
    const box = inlined(STACKED);
    const above = box.baseline - BASELINE;
    const under = box.height - box.baseline - (LINE - BASELINE);
    expect(above).toBeGreaterThan(5);
    expect(under).toBeGreaterThan(5);
    const result = typeset(`one\na $${STACKED}$ b\nthree`);
    const op = onlyMath(result);
    // The whole box is inside its line: from the bottom of the line before to the top of the line after.
    expect(op.y).toBeCloseTo(LINE);
    expect(op.height).toBeCloseTo(box.height);
    expect(piece(result, 'a ').y).toBeCloseTo(LINE + above + BASELINE);
    expect(piece(result, ' b').y).toBeCloseTo(LINE + above + BASELINE);
    expect(op.y + box.baseline).toBeCloseTo(piece(result, 'a ').y);
    expect(piece(result, 'three').y).toBeCloseTo(2 * LINE + above + under + BASELINE);
    expect(result.height).toBeCloseTo(3 * LINE + above + under);
    expect(piece(result, 'one').y).toBe(BASELINE);
    // A formula no taller than text leaves its line as it is.
    const flat = typeset('one\na $x$ b\nthree');
    expect(piece(flat, 'three').y).toBe(2 * LINE + BASELINE);
    expect(flat.height).toBe(3 * LINE);
    // The marker of a list item goes down with the baseline of its first line.
    const listed = typeset(`- $${STACKED}$ b`);
    const bullet = listed.ops.find((mark) => mark.kind === 'disc')!;
    expect(bullet.kind === 'disc' && bullet.y).toBeCloseTo(above + LINE / 2);
    expect(piece(listed, ' b').y).toBeCloseTo(above + BASELINE);
  });

  test('in a heading it is as large as the heading', () => {
    const result = typeset('# Area $\\pi r^2$\n\n### Area $\\pi r^2$');
    const [first, third] = mathsOf(result);
    expect(first.width).toBeCloseTo(inlined(R`\pi r^2`, 38).width);
    expect(first.height).toBeCloseTo(inlined(R`\pi r^2`, 38).height);
    expect(third.width).toBeCloseTo(inlined(R`\pi r^2`, 25).width);
    // On the baseline of the heading, after its text.
    const title = textsOf(result).find((op) => op.text === 'Area ' && op.font.size === 38)!;
    expect(first.y + inlined(R`\pi r^2`, 38).baseline).toBeCloseTo(title.y);
    expect(first.x).toBeCloseTo(5 * 19);
  });

  test('takes the ink of what it is in: a link, a quote', () => {
    expect(onlyMath(typeset('[see $x$](/u)')).ink).toBe('link');
    expect(onlyMath(typeset('> $x$')).ink).toBe('muted');
    expect(onlyMath(typeset('**$x$**')).ink).toBe('text');
  });

  test('wider than a whole line, it is made smaller as a whole', () => {
    const box = inlined(WIDE);
    const result = typeset(`see $${WIDE}$ here`, 200);
    const op = onlyMath(result);
    expect(op.x).toBe(0);
    expect(op.width).toBeCloseTo(200);
    expect(op.height / op.width).toBeCloseTo(box.height / box.width);
    // On a line of its own, between the text before it and the text after it.
    expect(piece(result, 'see').y).toBe(BASELINE);
    expect(piece(result, 'here').y).toBeGreaterThan(op.y + op.height);
    expect(result.width).toBe(200);
  });

  test('a table cell holds it, and the row is as tall as the formula needs', () => {
    const box = inlined(STACKED);
    const result = typeset(`| a | b |\n|---|---|\n| x | $${STACKED}$ |`);
    const op = onlyMath(result);
    expect(op.inline).toBe(true);
    expect(op.width).toBeCloseTo(box.width);
    // The second column begins after the first, which is a character wide between its paddings.
    expect(op.x).toBeGreaterThan(piece(result, 'x').x + 10);
    // Its row is the box of the formula tall between the space above and below every cell, where the head is a line of text.
    expect(op.y).toBeCloseTo(LINE + 14 + 7);
    expect(result.height).toBeCloseTo(LINE + 14 + box.height + 14);
  });
});

describe('LaTeX the engine refuses', () => {
  beforeAll(engineArrived);

  test('shows as its source in the code font, in the red of a note', () => {
    const result = typeset('bad $\\frac{$ and good $x$\n\n$$\n\\undefinedcmd x\n\\more\n$$');
    // The formula beside it is typeset all the same.
    expect(mathsOf(result).map((op) => op.latex)).toEqual(['x']);
    const inline = piece(result, R`\frac{`);
    expect(inline.font).toEqual({ size: 17.6, mono: true, bold: false, italic: false });
    expect(inline.ink).toBe('deleted');
    expect(inline.x).toBeCloseTo(40);
    expect(inline.y).toBeCloseTo(BASELINE);
    expect(piece(result, ' and good ').ink).toBe('text');
    const [first, second] = [piece(result, R`\undefinedcmd x`), piece(result, R`\more`)];
    expect(first).toMatchObject({ x: 0, ink: 'deleted', font: { mono: true, size: 17.6 } });
    expect(second.y - first.y).toBeCloseTo(17.6 * 1.6);
    // The red is the one a note has, in both looks, and no colour of the board.
    expect(theme.LIGHT_NOTE.deleted).toBe('#cf222e');
    expect(theme.DARK_NOTE.deleted).toBe('#ffa198');
  });

  test('is told from what the engine says of it, as for a formula element', () => {
    const tooLong = `x${'+x'.repeat(formula.MAX_LATEX_LENGTH / 2)}`;
    for (const latex of [R`\frac{`, R`\begin{foo} x \end{foo}`, R`\ce{H2O}`, tooLong]) {
      expect(formula.formulaError(latex)).not.toBeNull();
      const result = typeset(`$$\n${latex}\n$$`, 2000);
      expect(mathsOf(result), latex).toEqual([]);
      expect(textsOf(result).every((op) => op.ink === 'deleted' && op.font.mono), latex).toBe(true);
      expect(words(result).join(''), latex).toBe(latex.replace(/ /g, ' '));
    }
  });
});

describe('typesetting again', () => {
  beforeAll(engineArrived);

  const formulas = Array.from({ length: 400 }, (_, i) => `$x_{${i}}$`);
  const source = `# Many\n\n${formulas.join(' and ')}\n\n$$\n\\sum_{i=0}^{399} x_i\n$$`;

  test('a formula that did not change is not typeset again when its note is, at every key of the writer', () => {
    chunk.typeset.length = 0;
    const first = typeset(source);
    expect(mathsOf(first)).toHaveLength(401);
    // Each once: four hundred in text style, one in display style.
    expect(chunk.typeset).toHaveLength(401);
    expect(chunk.typeset.filter(([, inline]) => inline)).toHaveLength(400);
    expect(chunk.typeset.filter(([, inline]) => !inline)).toEqual([[R`\sum_{i=0}^{399} x_i`, false]]);

    // The note is written on: text is added, the note is made narrower, one formula is changed.
    chunk.typeset.length = 0;
    expect(mathsOf(typeset(`${source}\n\nmore text`))).toHaveLength(401);
    expect(mathsOf(typeset(source, 300))).toHaveLength(401);
    expect(chunk.typeset).toEqual([]);
    expect(mathsOf(typeset(source.replace('$x_{7}$', '$y_{7}$')))).toHaveLength(401);
    expect(chunk.typeset).toEqual([['y_{7}', true]]);

    // Nor when it is painted, or made a picture of.
    chunk.typeset.length = 0;
    const el = note(source);
    exporting.renderToCanvas([el], { background: null, padding: 0, scale: 1 });
    exporting.renderToSvg([el], { background: null, padding: 0, scale: 1 });
    expect(chunk.typeset).toEqual([]);
  });

  test('the same source is one formula in a line and another by itself', () => {
    chunk.typeset.length = 0;
    const result = typeset('$\\frac{p}{q}$\n\n$$ \\frac{p}{q} $$');
    const [inline, display] = mathsOf(result);
    expect(chunk.typeset).toEqual([
      [R`\frac{p}{q}`, true],
      [R`\frac{p}{q}`, false],
    ]);
    expect(inline.height).toBeLessThan(display.height * 0.8);
    // A formula element is set as it always was: in display style, asked of the engine as before.
    const el = elements.newFormula(0, 0, STYLE, R`\frac{p}{q}`);
    expect([el.width, el.height]).toEqual([display.width, display.height]);
    expect(chunk.typeset).toHaveLength(2);
  });
});

// -------------------------------------------------------------------- painting

describe('painting', () => {
  beforeAll(engineArrived);

  /** What a note paints on a canvas that records where everything goes: in its light look, or for the dark canvas. */
  function paintOn(result: MarkdownLayout, filtered = false): RecordingContext {
    const ctx = new RecordingContext();
    paint.paintMarkdown(ctx as unknown as CanvasRenderingContext2D, result, theme.noteTheme(filtered));
    return ctx;
  }
  const inside = (inner: Box, outer: Box): boolean => inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

  test('every formula is painted in its box, in the text colour of the note', () => {
    const result = typeset('let $x_1$ be\n\n$$\na^2 + b^2\n$$');
    const [inline, display] = mathsOf(result);
    const ctx = paintOn(result);
    const fills = ctx.calls.filter((call) => call.kind === 'fill');
    // Outlines of glyphs: x and 1, then a, 2, +, b, 2.
    expect(fills).toHaveLength(7);
    for (const call of fills) expect(call.state.fillStyle).toBe(theme.LIGHT_NOTE.text);
    const boxOf = (op: MathOp): Box => [op.x, op.y, op.x + op.width, op.y + op.height];
    const ink = (calls: typeof fills): Box => calls.map((call) => call.bounds!).reduce(unionBox);
    expect(inside(ink(fills.slice(0, 2)), boxOf(inline))).toBe(true);
    expect(inside(ink(fills.slice(2)), boxOf(display))).toBe(true);
    // And fills it: the formula is as large as its box, not a speck in a corner of it.
    expect(ink(fills.slice(2))[2] - ink(fills.slice(2))[0]).toBeGreaterThan(display.width * 0.8);
    // The text around it is painted as ever, and the canvas is left with nothing of the formula's.
    expect(ctx.calls.filter((call) => call.kind === 'text').map((call) => call.subject)).toEqual(['let ', ' be']);
    expect(ctx.getTransform()).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  });

  test('on the dark canvas the formula is handed the colour made ready for the filter', () => {
    // A heading of the lowest level is set in the quieter ink.
    const result = typeset('$$ a $$\n\n###### $b$');
    const light = paintOn(result).calls.filter((call) => call.kind === 'fill');
    expect(light.map((call) => call.state.fillStyle)).toEqual([theme.LIGHT_NOTE.text, theme.LIGHT_NOTE.muted]);
    const dark = paintOn(result, true).calls.filter((call) => call.kind === 'fill');
    expect(dark.map((call) => call.state.fillStyle)).toEqual([theme.beforeDarkFilter(theme.DARK_NOTE.text), theme.beforeDarkFilter(theme.DARK_NOTE.muted)]);
    // Not the colours of the dark look themselves: the filter the canvas is shown through would turn those dark again.
    expect(dark[0].state.fillStyle).not.toBe(theme.DARK_NOTE.text);
    expect(dark[1].state.fillStyle).not.toBe(theme.DARK_NOTE.muted);
  });

  test('the app paints the formulas of its notes with the note, in the look that goes with its theme', async () => {
    await start([note('let $x_1$ be')]);
    expect(painted).toContain('let ');
    expect(painted).not.toContain('x_1');
    expect(outlines).toContain(theme.LIGHT_NOTE.text);
    outlines = [];
    editor.store.setApp({ theme: 'dark' });
    await frame();
    expect(new Set(outlines)).toEqual(new Set([theme.beforeDarkFilter(theme.DARK_NOTE.text)]));
  });

  test('a colour the formula names itself is kept', () => {
    const fills = paintOn(typeset(R`$\color{red} a$ $b$`)).calls.filter((call) => call.kind === 'fill');
    expect(fills.map((call) => call.state.fillStyle)).toEqual(['red', theme.LIGHT_NOTE.text]);
  });
});

describe('exporting pictures', () => {
  beforeAll(engineArrived);

  const xml = (el: MarkdownElement): Document =>
    new DOMParser().parseFromString(exporting.renderToSvg([el], { background: null, padding: 10, scale: 1 }), 'image/svg+xml');
  const numbers = (node: Element, names: string[]): number[] => names.map((name) => Number(node.getAttribute(name)));

  test('in an SVG the formulas are outlines, set where the canvas has them, in the light look', async () => {
    const el = note('let $x_1$ be\n\n$$\na^2 + b^2\n$$');
    // Whatever the theme of the app: a picture is light.
    editor.store.setApp({ theme: 'dark' });
    const doc = xml(el);
    const [inline, display] = mathsOf(elements.markdownContent(el));
    const pictures = [...doc.querySelectorAll('g svg')].filter((node) => node.getAttribute('preserveAspectRatio') === 'none');
    expect(pictures).toHaveLength(2);
    expect(numbers(pictures[0], ['x', 'y', 'width', 'height'])).toEqual([inline.x, inline.y, inline.width, inline.height].map((value) => Number(String(Math.round(value * 1e5) / 1e5))));
    for (const [picture, op] of [[pictures[0], inline], [pictures[1], display]] as const) {
      const [x, y, width, height] = numbers(picture, ['x', 'y', 'width', 'height']);
      expect(x).toBeCloseTo(op.x, 4);
      expect(y).toBeCloseTo(op.y, 4);
      expect(width).toBeCloseTo(op.width, 4);
      expect(height).toBeCloseTo(op.height, 4);
      // Vector outlines in the text colour of the light look, and no text standing in for them.
      expect(picture.querySelector('g')!.getAttribute('fill')).toBe(theme.LIGHT_NOTE.text);
      expect(picture.querySelectorAll('path').length).toBeGreaterThan(1);
      expect(picture.querySelector('text')).toBeNull();
    }
    const texts = [...doc.querySelectorAll('text')].map((text) => text.textContent);
    expect(texts).toEqual(['let ', ' be']);
    // Inside the group that is moved to the text area and cut off at the card, like the rest of the note.
    expect(pictures[0].closest('g[clip-path]')).not.toBeNull();
    expect(pictures[0].parentElement!.getAttribute('transform')).toBe('translate(24 24)');
  });

  test('a picture made on a canvas has them painted, in the light look', () => {
    editor.store.setApp({ theme: 'dark' });
    outlines = [];
    exporting.renderToCanvas([note('$$ a $$')], { background: null, padding: 0, scale: 1 });
    expect(outlines).toEqual([theme.LIGHT_NOTE.text]);
  });

  test('math that cannot be typeset is exported as the source it shows', () => {
    const texts = [...xml(note('$$\n\\frac{\n$$')).querySelectorAll('text')];
    expect(texts.map((text) => text.textContent)).toEqual([R`\frac{`]);
    expect(texts[0].getAttribute('fill')).toBe(theme.LIGHT_NOTE.deleted);
    expect(texts[0].getAttribute('font-family')).toBe(layout.fontStack({ size: 1, mono: true, bold: false, italic: false }));
  });
});

// ------------------------------------------------------------------- around it

describe('pasting', () => {
  beforeAll(engineArrived);

  /** The formula of the note the math was first asked for, and the note itself, to the letter. */
  const BOXED = R`\boxed{ O=\mathrm{scale} \left[ \underbrace{AT_{\mathrm{inv}}BV}_{\text{MAIN 局部 Output}} + \underbrace{(Q_d-AT_{\mathrm{inv}}BK_d)S_{\mathrm{in}}}_{\text{CORRECTION 历史贡献}} \right] }`;
  const ANSWER = ['合并含入口 State 的项：', '', '$$', `\\[ ${BOXED} \\]`, '$$', '', '$$', '1 + 2', '$$'].join('\n');
  const typesOf = (): string[] => editor.store.elements.map((el) => el.type);

  test('an answer copied from a chat assistant, with display math among its text, becomes a note', async () => {
    editor.paste(ANSWER);
    expect(typesOf()).toEqual(['markdown']);
    expect(notes()[0].source).toBe(ANSWER);
    // Both formulas typeset, the first without the brackets it was wrapped in once more; nothing of them is left as text.
    const content = elements.markdownContent(notes()[0]);
    expect(mathsOf(content).map((op) => [op.latex, op.inline])).toEqual([
      [BOXED, false],
      ['1 + 2', false],
    ]);
    expect(formula.formulaError(BOXED)).toBeNull();
    expect(words(content)).toEqual(['合并含入口 State 的项：']);
    // The long one is as wide as it is set, in the middle of the card, and no wider than its text area.
    const [boxed] = mathsOf(content);
    expect(boxed.width).toBeCloseTo(Math.min(displayed(BOXED).width, notes()[0].width - 48));
    expect(boxed.x + boxed.width / 2).toBeCloseTo((notes()[0].width - 48) / 2);
  });

  test('math between \\( and \\) among text makes a note as well, and so do several formulas without any text', async () => {
    editor.paste('The roots are \\(x_1\\) and \\(x_2\\).');
    expect(typesOf()).toEqual(['markdown']);
    await start();
    editor.paste('$$ a $$\n\n$$ b $$');
    expect(typesOf()).toEqual(['markdown']);
    expect(mathsOf(elements.markdownContent(notes()[0])).map((op) => op.latex)).toEqual(['a', 'b']);
    await start();
    editor.paste('\\[\na\n\\]\nand\n\\[\nb\n\\]');
    expect(typesOf()).toEqual(['markdown']);
  });

  test('dollars alone do not make text a note', async () => {
    editor.paste('Let $x$ be the price: $5, or $10 for two, and $$y$$ the rest.');
    expect(typesOf()).toEqual(['text']);
    // But they are math in what is a note for another reason.
    editor.paste('# Prices\n\nLet $x$ be the price.');
    expect(typesOf()).toEqual(['text', 'markdown']);
    expect(mathsOf(elements.markdownContent(notes()[0])).map((op) => op.latex)).toEqual(['x']);
  });

  test('one piece of delimited math is still a formula element, without what it was wrapped in twice', async () => {
    const pasted = (text: string): FormulaElement => {
      editor.paste(text);
      return editor.store.elements[editor.store.elements.length - 1] as FormulaElement;
    };
    for (const text of ['$$x^2$$', '\\[x^2\\]', '\\(x^2\\)', '$x^2$', '$$\nx^2\n$$', '$$\n\\[ x^2 \\]\n$$', '\\[ $x^2$ \\]']) {
      expect(pasted(text), text).toMatchObject({ type: 'formula', latex: 'x^2' });
    }
    expect(formula.formulaError(pasted('$$\n\\[ \\boxed{1} \\]\n$$').latex)).toBeNull();
  });
});

describe('the file', () => {
  beforeAll(engineArrived);

  test('a note with math is stored as its source, in the format notes have always had', () => {
    const source = 'let $x_1$ be\n\n$$\na^2\n$$';
    const el = note(source);
    expect(elements.sceneVersionOf([el])).toBe(3);
    expect(Object.keys(el).sort()).toEqual(Object.keys(note('plain')).sort());
    editor.store.setElements([el]);
    const file = JSON.parse(JSON.stringify(editor.sceneFile())) as { version: number; elements: Record<string, unknown>[] };
    expect(file.version).toBe(3);
    expect(file.elements[0].source).toBe(source);
    expect(JSON.stringify(file)).not.toContain('"math"');
    // Read back, it is the note it was, formulas and all.
    const restored = interop.restoreElements(file.elements);
    expect(restored).toEqual([el]);
    expect(mathsOf(elements.markdownContent(restored[0] as MarkdownElement)).map((op) => op.latex)).toEqual(['x_1', 'a^2']);
  });
});
