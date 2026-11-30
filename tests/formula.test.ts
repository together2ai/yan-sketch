import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_LATEX_LENGTH,
  cssColor,
  formulaError,
  formulaSvg,
  importUrl,
  isFormulaEngineLoaded,
  loadFormulaEngine,
  measureFormula,
  paintFormula,
  type FormulaLayout,
  type PathOp,
  type TextExtent,
  type TextOp,
} from '../src/formula';
import { createFormulaEngine } from '../src/formulaMathjax';
import {
  CORPUS_EXCLUDED,
  CORPUS_INVALID,
  CORPUS_VALID,
  EXTRA_VALID,
  FakeCanvas,
  FakePath2D,
  RecordingContext,
  allElements,
  heapUsed,
  paintedBounds,
  parseXml,
  type XmlElement,
} from './formula.helpers';

const R = String.raw;

const SUPPORTED = CORPUS_VALID.filter(([name]) => !(name in CORPUS_EXCLUDED));
const ALL_VALID = [...SUPPORTED, ...EXTRA_VALID];

/** The margin the engine adds around MathJax's box, and the least it leaves around ink, in em. */
const PADDING_EM = 0.125;
const INK_MARGIN_EM = 0.03;

function asCanvas(ctx: RecordingContext): CanvasRenderingContext2D {
  return ctx as unknown as CanvasRenderingContext2D;
}

function svgOf(latex: string, fontSize = 20, color = '#1e1e1e'): string {
  const size = measureFormula(latex, fontSize);
  if (!size) throw new Error(`does not typeset: ${latex} (${formulaError(latex)})`);
  const svg = formulaSvg(latex, size.width, size.height, color);
  if (svg === null) throw new Error(`no SVG for ${latex}`);
  return svg;
}

function paint(latex: string, fontSize = 20, color = '#1e1e1e'): RecordingContext {
  const size = measureFormula(latex, fontSize);
  if (!size) throw new Error(`does not typeset: ${latex} (${formulaError(latex)})`);
  const ctx = new RecordingContext();
  expect(paintFormula(asCanvas(ctx), latex, size.width, size.height, color)).toBe(true);
  return ctx;
}

beforeAll(async () => {
  // Node has no Path2D; the painter must only need it once it paints.
  vi.stubGlobal('Path2D', FakePath2D);
  await loadFormulaEngine();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

// --------------------------------------------------------------------- corpus

describe('corpus', () => {
  it('has the size the engine was chosen on', () => {
    expect(CORPUS_VALID).toHaveLength(51);
    expect(CORPUS_INVALID).toHaveLength(9);
    for (const name of Object.keys(CORPUS_EXCLUDED)) expect(CORPUS_VALID.map(([label]) => label)).toContain(name);
  });

  it.each(ALL_VALID)('typesets %s', (_name, latex) => {
    expect(formulaError(latex)).toBeNull();
    expect(measureFormula(latex, 20)).not.toBeNull();
  });

  it.each(CORPUS_INVALID)('reports %s as an error', (_name, latex) => {
    const error = formulaError(latex);
    expect(error).toEqual(expect.any(String));
    expect(error).not.toBe('');
    expect(measureFormula(latex, 20)).toBeNull();
    expect(formulaSvg(latex, 100, 20, '#000')).toBeNull();
    const ctx = new RecordingContext();
    expect(paintFormula(asCanvas(ctx), latex, 100, 20, '#000')).toBe(false);
    expect(ctx.calls).toHaveLength(0);
  });

  it.each(Object.keys(CORPUS_EXCLUDED))('rejects %s, whose package is left out on purpose', (name) => {
    const latex = CORPUS_VALID.find(([label]) => label === name)![1];
    expect(formulaError(latex)).toMatch(/^未定义的命令 \\(ce|dv)$/);
    expect(measureFormula(latex, 20)).toBeNull();
  });

  it('words common mistakes in Chinese and names the culprit', () => {
    expect(formulaError(R`\undefinedcmd{x}`)).toBe(R`未定义的命令 \undefinedcmd`);
    expect(formulaError(R`\begin{foo} x \end{foo}`)).toBe('未知的环境 foo');
    expect(formulaError(R`\frac{1}{`)).toBe('缺少右花括号 }');
    expect(formulaError(R`\begin{pmatrix} a \end{bmatrix}`)).toBe(R`\begin{pmatrix} 与 \end{bmatrix} 不匹配`);
    // An error without a translation keeps MathJax's wording.
    expect(formulaError(R`\begin{array}{q} 1 \end{array}`)).toBe('Illegal pream-token (q)');
  });
});

// ------------------------------------------------------------------ measuring

describe('measureFormula', () => {
  it.each(ALL_VALID)('gives %s a finite positive box that scales with the font size', (_name, latex) => {
    const small = measureFormula(latex, 20)!;
    const large = measureFormula(latex, 50)!;
    for (const value of [small.width, small.height, small.baseline]) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThan(0);
    }
    expect(small.baseline).toBeLessThan(small.height);
    expect(large.width).toBeCloseTo(small.width * 2.5, 9);
    expect(large.height).toBeCloseTo(small.height * 2.5, 9);
    expect(large.baseline).toBeCloseTo(small.baseline * 2.5, 9);
  });

  it('reports MathJax\'s box plus the margin on every side', () => {
    // MathJax sets x at 572 units wide, 442 high and 11 deep (1000 units per em).
    const box = measureFormula('x', 1000)!;
    expect(box.width).toBeCloseTo(572 + 2 * PADDING_EM * 1000, 6);
    expect(box.height).toBeCloseTo(442 + 11 + 2 * PADDING_EM * 1000, 6);
    expect(box.baseline).toBeCloseTo(442 + PADDING_EM * 1000, 6);
  });

  it('is typeset in display style', () => {
    const display = measureFormula(R`\sum_{i=1}^n i`, 20)!;
    const inline = measureFormula(R`\textstyle\sum_{i=1}^n i`, 20)!;
    expect(display.height).toBeGreaterThan(inline.height * 1.5);
  });

  it('has no box for a blank source, without calling that an error', () => {
    for (const blank of ['', ' ', '\n\t  ', ' '.repeat(MAX_LATEX_LENGTH + 10)]) {
      expect(measureFormula(blank, 20)).toBeNull();
      expect(formulaError(blank)).toBeNull();
      expect(formulaSvg(blank, 10, 10, '#000')).toBeNull();
      expect(paintFormula(asCanvas(new RecordingContext()), blank, 10, 10, '#000')).toBe(false);
    }
  });

  it('has no box for a font size that is not a positive number', () => {
    for (const size of [0, -20, NaN, Infinity, -Infinity]) expect(measureFormula('x', size)).toBeNull();
    expect(measureFormula('x', 1e-3)!.width).toBeGreaterThan(0);
  });

  it('ignores whitespace around the source', () => {
    expect(measureFormula('  x^2\n', 20)).toEqual(measureFormula('x^2', 20));
  });
});

// --------------------------------------------------------------------- errors

describe('errors', () => {
  const NASTY = [
    '\\',
    '{',
    '}',
    '$',
    '$$x$$',
    '#',
    '%',
    '&',
    '^',
    '_',
    '~',
    R`\\`,
    R`\end{align}`,
    R`\begin{align}`,
    R`\left`,
    R`\right)`,
    R`\frac`,
    R`\sqrt[`,
    R`\text{`,
    R`\color{`,
    R`\begin{array}{q} 1 \end{array}`,
    R`\def\x`,
    R`\newcommand{\x}[10]{}`,
    R`\hspace{1}`,
    R`\tag`,
    R`\label`,
    R`\mmlToken{nope}{x}`,
    R`\bbox[nonsense]{x}`,
    R`\enclose{}{x}`,
    R`\char"41`,
    R`\verb|x|`,
    R`a \hfill b`,
    String.fromCodePoint(0, 1, 2, 0x7f, 0xd800, 0xfffe, 0x10ffff),
    '\u200b\u202e\ufeff',
    '😀',
  ];

  it.each(NASTY.map((latex) => [JSON.stringify(latex), latex]))('answers %s without throwing', (_shown, latex) => {
    const error = formulaError(latex);
    const size = measureFormula(latex, 20);
    expect(error === null).toBe(size !== null);
    if (size) {
      parseXml(formulaSvg(latex, size.width, size.height, '#000')!);
      expect(paintFormula(asCanvas(new RecordingContext()), latex, size.width, size.height, '#000')).toBe(true);
    }
  });

  it('answers a source or a size of the wrong type as it does a blank source or an empty box', () => {
    for (const value of [undefined, null, 5, 5n, {}, ['x'], true]) {
      const latex = value as unknown as string;
      expect(formulaError(latex)).toBeNull();
      expect(measureFormula(latex, 20)).toBeNull();
      expect(formulaSvg(latex, 10, 10, '#000')).toBeNull();
      const ctx = new RecordingContext();
      expect(paintFormula(asCanvas(ctx), latex, 10, 10, '#000')).toBe(false);
      expect(ctx.calls).toHaveLength(0);
    }
    for (const value of [undefined, null, '20', 20n, {}, [20]]) {
      const size = value as unknown as number;
      expect(measureFormula('x', size)).toBeNull();
      expect(formulaSvg('x', size, 10, '#000')).toBeNull();
      expect(formulaSvg('x', 10, size, '#000')).toBeNull();
      expect(paintFormula(asCanvas(new RecordingContext()), 'x', size, 10, '#000')).toBe(false);
    }
  });

  it('keeps its messages short and on one line, whatever the source names', () => {
    const long = 'a'.repeat(3900);
    for (const latex of [`\\${long}`, `\\begin{${long}}`, `\\mmlToken{${long}}{x}`, `\\color[${long}]{1}{x}`]) {
      const error = formulaError(latex)!;
      expect(error.length).toBeGreaterThan(20);
      expect(error.length).toBeLessThanOrEqual(121);
      expect(error.endsWith('…')).toBe(true);
    }
    // Control characters, line separators, text-reordering marks and half a surrogate pair.
    const garbled = formulaError(`\\begin{a${String.fromCodePoint(0, 0x1b, 0x85, 0x2028, 0x202e, 0x2066, 0x200f, 0xd800)}b}`)!;
    expect(garbled).toBe(`未知的环境 a${' '.repeat(8)}b`);
    // What is short and printable is quoted as it is.
    expect(formulaError(R`\begin{速度 😀}`)).toBe('未知的环境 速度 😀');
  });

  it('survives nesting deep enough to overflow the stack, and keeps working', () => {
    const deep = [
      '{'.repeat(1900) + 'x' + '}'.repeat(1900),
      R`\frac{`.repeat(600) + 'x' + '}{y}'.repeat(600),
      R`\sqrt{`.repeat(660) + 'x' + '}'.repeat(660),
    ];
    for (const latex of deep) {
      expect(formulaError(latex) === null).toBe(measureFormula(latex, 20) !== null);
    }
    expect(measureFormula(R`\frac{a}{b}`, 20)).not.toBeNull();
  });
});

describe('random input', () => {
  const ATOMS = [
    'x', 'y', '1', '+', '=', '中', 'é', "f'", R`\alpha`, R`\int`, R`\sum_{i=1}^n`, R`\mathbb{R}`, R`\textit{V}`, R`\quad`,
    R`\kern-1em`, R`\hspace{2em}`, R`\not`, R`\dots`, R`\tag{1}`, R`\label{a}`, R`\infty`, R`\text{a 中 é}`, R`\\`, '&',
  ];
  /** Constructs with `#` wherever a sub-formula goes. */
  const SHAPES = [
    '# #', '# # #', '{#}', '#^{#}', '#_{#}', R`\frac{#}{#}`, R`\sqrt{#}`, R`\sqrt[3]{#}`, R`\left( # \right)`,
    R`\left\{ # \middle| # \right.`, R`\begin{matrix} # & # \\ # \end{matrix}`, R`\begin{cases} # & # \\ # \end{cases}`,
    R`\begin{array}{c|c} # & # \\ \hline # \end{array}`, R`\begin{aligned} # &= # \\ # \end{aligned}`, R`\color{red}{#}`,
    R`\textcolor{blue}{#}`, R`\cancel{#}`, R`\overbrace{#}^{#}`, R`\underbrace{#}_{#}`, R`\rlap{#}`, R`\llap{#}`, R`\smash{#}`,
    R`\phantom{#}`, R`\bar{#}`, R`\hat{#}`, R`\vec{#}`, R`\widehat{#}`, R`\boxed{#}`, R`\bbox[yellow, 2px]{#}`,
    R`\enclose{circle}{#}`, R`\mathcal{#}`, R`\mathrm{#}`, R`\boldsymbol{#}`, R`\bm{#}`, R`\xrightarrow{#}`, R`\overline{#}`,
    R`\underline{#}`, R`\binom{#}{#}`, R`\substack{# \\ #}`, R`\def\a{#} \a \a`, R`\mathclap{#}`, R`\raise1em{#}`,
  ];
  const PIECES = SHAPES.flatMap((shape) => shape.split('#').map((piece) => piece.trim())).filter(Boolean);
  const TOKENS = [...ATOMS, ...PIECES, '{', '}', '^', '_'];

  /** A stream of pseudo-random numbers below `bound`, the same for the same seed. */
  function random(seed: number): (bound: number) => number {
    let state = seed;
    return (bound) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) % bound;
    };
  }

  /** A formula built from nested constructs: mostly valid LaTeX. */
  function nested(next: (bound: number) => number, depth: number): string {
    if (depth === 0 || next(4) === 0) return ATOMS[next(ATOMS.length)];
    return SHAPES[next(SHAPES.length)].replace(/#/g, () => nested(next, depth - 1));
  }

  /** The pieces of those constructs in any order: mostly invalid LaTeX. */
  function soup(next: (bound: number) => number): string {
    return Array.from({ length: 1 + next(14) }, () => TOKENS[next(TOKENS.length)]).join(' ');
  }

  /** Checks everything that must hold for any input, and reports whether the input typeset. */
  function holdsInvariants(latex: string): boolean {
    const error = formulaError(latex);
    const size = measureFormula(latex, 20);
    expect(error === null, latex).toBe(size !== null);
    if (!size) {
      expect(error, latex).not.toBe('');
      return false;
    }
    expectInert(formulaSvg(latex, size.width, size.height, '#1e1e1e')!);
    const ctx = new RecordingContext();
    const before = ctx.snapshot();
    expect(paintFormula(asCanvas(ctx), latex, size.width, size.height, '#1e1e1e'), latex).toBe(true);
    expect(ctx.snapshot(), latex).toBe(before);
    const bounds = paintedBounds(ctx);
    if (bounds) {
      const inset = Math.min(bounds[0], bounds[1], size.width - bounds[2], size.height - bounds[3]);
      expect(inset, latex).toBeGreaterThanOrEqual(20 * INK_MARGIN_EM - 1e-6);
    }
    return true;
  }

  it('built from nested constructs is drawn inside its box and written as inert SVG', () => {
    let typeset = 0;
    for (let seed = 1; seed <= 500; seed++) if (holdsInvariants(nested(random(seed), 4))) typeset++;
    // Most of these have to be valid LaTeX for the checks to mean something.
    expect(typeset).toBeGreaterThan(250);
  });

  it('built from stray pieces is answered consistently, mostly with an error', () => {
    let failed = 0;
    for (let seed = 1; seed <= 500; seed++) if (!holdsInvariants(soup(random(seed)))) failed++;
    expect(failed).toBeGreaterThan(250);
  });
});

// ------------------------------------------------------------------ isolation

describe('isolation between formulas', () => {
  it.each([
    [R`\def\foo{x^2} \foo`, R`\foo`],
    [R`\newcommand{\RR}{\mathbb{R}} \RR`, R`\RR`],
    [R`\DeclareMathOperator{\foo}{foo} \foo x`, R`\foo x`],
    [R`\let\foo\alpha \foo`, R`\foo{}`],
    [R`\newenvironment{foo}{(}{)} \begin{foo}x\end{foo}`, R`\begin{foo}y\end{foo}`],
    [R`\DeclarePairedDelimiter\abs{\lvert}{\rvert} \abs{x}`, R`\abs{y}`],
    [R`\Newextarrow{\xfoo}{5,5}{0x2192} \xfoo{a}`, R`\xfoo{b}`],
    [R`\newcolumntype{x}{c} \begin{array}{x}1\end{array}`, R`\begin{array}{x}2\end{array}`],
  ])('forgets what %s defines', (defining, using) => {
    expect(formulaError(defining)).toBeNull();
    expect(formulaError(using)).not.toBeNull();
  });

  it('does not let a redefinition of a standard command leak', () => {
    const before = svgOf(R`\alpha + 1`);
    expect(formulaError(R`\renewcommand{\alpha}{\beta} \def\frac#1#2{0} \alpha + \frac{1}{2}`)).toBeNull();
    expect(svgOf(R`\alpha  +  1`)).toBe(before);
  });

  it('forgets colours defined by another formula', () => {
    expect(svgOf(R`\definecolor{mine}{rgb}{1,0,0} \color{mine} x`)).toMatch(/fill="#ff0000"/i);
    expect(svgOf(R`\color{mine} x`)).not.toMatch(/#ff0000/i);
  });

  it('forgets package options set by another formula', () => {
    const before = measureFormula(R`\begin{multlined} a+b+c+d \\ e \end{multlined}`, 20);
    expect(formulaError(R`\mathtoolsset{multlined-width=20em} \begin{multlined} a \\ b \end{multlined}`)).toBeNull();
    expect(measureFormula(R`\begin{multlined} a+b+c+d \\ e \end{multlined} `, 20)).toEqual(before);
  });

  it('does not let a line width set by one formula squeeze the tables of the next', () => {
    const tables = [
      R`\begin{pmatrix} a & b \\ c & d \end{pmatrix}`,
      R`\begin{cases} 1 & x \\ 2 & y \end{cases}`,
      R`\begin{aligned} a &= b \\ c &= d \end{aligned}`,
      R`\begin{array}{cc} a & b \end{array}`,
    ];
    const before = tables.map((latex) => measureFormula(latex, 20));
    // \hsize breaks the formula it stands in into lines of that width ...
    const narrow = measureFormula(R`\hsize=3em a + b + c + d + e + f`, 20)!;
    expect(narrow.width).toBeLessThan(measureFormula('a + b + c + d + e + f', 20)!.width / 2);
    // ... and no other. A comment makes the same tables new formulas to the cache.
    expect(tables.map((latex) => measureFormula(`${latex}% again`, 20))).toEqual(before);
  });

  it('accepts the same label in any number of formulas, and twice in one', () => {
    expect(formulaError(R`x \label{eq:a}`)).toBeNull();
    expect(formulaError(R`y \label{eq:a}`)).toBeNull();
    expect(formulaError(R`\begin{align} a &= b \label{eq:a} \\ c &= d \label{eq:a} \end{align}`)).toBeNull();
    expect(measureFormula(R`x \label{eq:a}`, 20)).toEqual(measureFormula('x', 20));
  });
});

// ----------------------------------------------------------------------- tags

/** Where each glyph and text of a formula starts, in layout units from the left edge, in painting order. */
function inkStarts(latex: string): number[] {
  const result = createFormulaEngine().typeset(latex);
  if (!result.ok) throw new Error(`does not typeset: ${latex} (${result.error})`);
  return result.layout.ops.flatMap((op) => (op.kind === 'path' || op.kind === 'text' ? [Math.round(op.matrix[4])] : []));
}

describe('\\tag', () => {
  it('follows its equation, a quad away, instead of switching to a page-wide layout', () => {
    expect(svgOf(R`E = mc^2 \tag{1}`)).toBe(svgOf(R`E = mc^2 \qquad\text{(1)}`));
    expect(svgOf(R`E = mc^2 \tag*{$\ast$}`)).toBe(svgOf(R`E = mc^2 \qquad\text{$\ast$}`));
  });

  it('belongs to its equation wherever it stands in the source', () => {
    const tagged = svgOf(R`E = mc^2 \qquad\text{(1.1)}`);
    expect(svgOf(R`\tag{1.1} E = mc^2`)).toBe(tagged);
    expect(svgOf(R`E = \tag{1.1} mc^2`)).toBe(tagged);
    expect(svgOf(R`\begin{equation} \tag{1.1} \label{eq} E = mc^2 \end{equation}`)).toBe(tagged);
    expect(svgOf(R`\frac{a \tag{2}}{b} + c`)).toBe(svgOf(R`\frac{a}{b} + c \qquad\text{(2)}`));
    expect(svgOf(R`\tag{3} a \\ b`)).toBe(svgOf(R`a \\ b \qquad\text{(3)}`));
  });

  it('belongs to its row in an alignment, whichever cell it stands in', () => {
    const atEnd = R`\begin{align} a &= b \tag{1} \\ c &= d \tag{22} \\ eeee &= ffff \end{align}`;
    expect(svgOf(R`\begin{align} \tag{1} a &= b \\ c \tag{22} &= d \\ eeee &= ffff \end{align}`)).toBe(svgOf(atEnd));

    // Three glyphs and a tag of three, three glyphs and a tag of four, nine glyphs.
    const starts = inkStarts(atEnd);
    expect(starts).toHaveLength(22);
    const [first, second] = [starts.slice(3, 6), starts.slice(9, 13)];
    // The tags make a column to the right of every row, a quad from the widest, and end at the same place.
    expect(Math.min(...first, ...second)).toBeGreaterThan(Math.max(...starts.slice(0, 3), ...starts.slice(6, 9), ...starts.slice(13)) + 2000);
    expect(first.at(-1)).toBe(second.at(-1));
    expect(second[0]).toBeLessThan(first[0]);
  });

  it('follows the last line of a multline and the rows of the other alignments', () => {
    const plain = inkStarts(R`\begin{multline} a + b \\ + c \end{multline}`);
    const tagged = inkStarts(R`\begin{multline} a + b \tag{9} \\ + c \end{multline}`);
    expect(tagged.slice(0, 5)).toEqual(plain);
    expect(tagged[5]).toBeGreaterThan(Math.max(...plain) + 2000);
    for (const latex of [
      R`\begin{gather} a \tag{1} \\ b \end{gather}`,
      R`\begin{eqnarray} a &=& b \tag{1} \\ c &=& d \end{eqnarray}`,
      R`\begin{alignat}{2} a &= b & c &= d \tag{1} \\ e &= f & g &= h \end{alignat}`,
      R`\begin{flalign} a &= b \tag{1} \\ c &= d \end{flalign}`,
      R`\begin{xalignat}{1} a &= b \tag{1} \\ c &= d \end{xalignat}`,
    ]) {
      const starts = inkStarts(latex);
      const untagged = inkStarts(latex.replace(R`\tag{1}`, ''));
      // The tag follows the first row; nothing else moves.
      expect(starts.filter((_, i) => i < untagged.length / 2 || i >= untagged.length / 2 + 3), latex).toEqual(untagged);
      expect(Math.min(...starts.slice(untagged.length / 2, untagged.length / 2 + 3)), latex).toBeGreaterThan(Math.max(...untagged) + 2000);
    }
  });

  it('is an error where LaTeX has no place for one: a second tag, or an alignment inside an equation', () => {
    expect(formulaError(R`a \tag{1} b \tag{2}`)).toBe(R`重复的 \tag`);
    expect(formulaError(R`\begin{align} a &= b \tag{1} \tag{2} \end{align}`)).toBe(R`重复的 \tag`);
    expect(formulaError(R`\begin{equation}\begin{split} a &= b \tag{1} \end{split}\end{equation}`)).toBe(R`split 环境里不能用 \tag`);
    expect(formulaError(R`\begin{aligned} a &= b \tag{1} \end{aligned}`)).toBe(R`aligned 环境里不能用 \tag`);
    // One per row is what an alignment is for.
    expect(formulaError(R`\begin{align} a &= b \tag{1} \\ c &= d \tag{1} \end{align}`)).toBeNull();
  });

  it('works inside alignments, any number of times', () => {
    const tagged = measureFormula(R`\begin{align} a &= b \tag{1} \\ c &= d \tag{2} \end{align}`, 20)!;
    const plain = measureFormula(R`\begin{align} a &= b \\ c &= d \end{align}`, 20)!;
    expect(tagged.height).toBeCloseTo(plain.height, 6);
    expect(tagged.width).toBeGreaterThan(plain.width + 2 * 20);
    expect(tagged.width).toBeLessThan(plain.width + 6 * 20);
  });

  it('treats \\notag and \\nonumber as nothing', () => {
    const plain = measureFormula(R`a = b`, 20);
    expect(measureFormula(R`a = b \notag`, 20)).toEqual(plain);
    expect(measureFormula(R`a = b \nonumber`, 20)).toEqual(plain);
    expect(measureFormula(R`\begin{equation} a = b \nonumber \end{equation}`, 20)).toEqual(plain);
  });

  it('never yields a size that depends on a page', () => {
    for (const latex of [
      R`\begin{equation} x \tag{3.1} \label{a} \end{equation}`,
      R`\begin{gather} a \tag{1} \\ b \end{gather}`,
      R`\begin{multline} a + b \\ + c \tag{9} \end{multline}`,
      R`x \tag{1} \eqref{a} \ref{b}`,
    ]) {
      const size = measureFormula(latex, 20)!;
      expect(size.width).toBeLessThan(20 * 20);
      expect(svgOf(latex)).not.toContain('%');
    }
  });
});

describe('alignments that spread over a page', () => {
  const rows = R`a &= b & c &= d \\ e &= f & g &= h`;

  it.each(['flalign', 'flalign*', 'xalignat}{2', 'xalignat*}{2', 'xxalignat}{2'])('sets %s like align, there being no page', (begin) => {
    const latex = `\\begin{${begin}} ${rows} \\end{${begin.replace(/\}.*/, '')}}`;
    expect(svgOf(latex)).toBe(svgOf(`\\begin{align} ${rows} \\end{align}`));
    // Wider than its content by the margin and nothing else: 2em between the two pairs of columns.
    expect(measureFormula(latex, 1)!.width).toBeLessThan(8);
  });

  it('still wants the number of column pairs where LaTeX does', () => {
    expect(formulaError(R`\begin{xalignat} a &= b \end{xalignat}`)).toMatch(/positive integer/);
    expect(formulaError(R`\begin{xxalignat}{x} a &= b \end{xxalignat}`)).toMatch(/positive integer/);
  });
});

describe('\\bm', () => {
  it('sets bold symbols like \\boldsymbol', () => {
    expect(svgOf(R`\bm{y} + \bm{\alpha}`)).toBe(svgOf(R`\boldsymbol{y} + \boldsymbol{\alpha}`));
    expect(svgOf(R`\bm{y}`)).not.toBe(svgOf('y'));
  });
});

// ---------------------------------------------------------------------- limits

/** `inner` wrapped `depth` times in `open` ... `close`. */
function wrapped(open: string, depth: number, inner: string, close = '}'): string {
  return open.repeat(depth) + inner + close.repeat(depth);
}

describe('limits', () => {
  it(`accepts ${MAX_LATEX_LENGTH} characters and rejects one more`, () => {
    expect(MAX_LATEX_LENGTH).toBe(4000);
    const longest = 'x'.repeat(MAX_LATEX_LENGTH);
    expect(formulaError(longest)).toBeNull();
    expect(measureFormula(longest, 20)!.width).toBeGreaterThan(1000 * 20);

    const tooLong = `${longest}x`;
    expect(formulaError(tooLong)).toContain(String(MAX_LATEX_LENGTH));
    expect(measureFormula(tooLong, 20)).toBeNull();
    expect(formulaSvg(tooLong, 10, 10, '#000')).toBeNull();
    expect(paintFormula(asCanvas(new RecordingContext()), tooLong, 10, 10, '#000')).toBe(false);
  });

  it('counts the length before trimming', () => {
    expect(formulaError(`x${' '.repeat(MAX_LATEX_LENGTH)}`)).not.toBeNull();
  });

  it.each([
    ['nested macros', R`\def\a{xxxxxxxxxx}\def\b{\a\a\a\a\a\a\a\a\a\a}\def\c{\b\b\b\b\b\b\b\b\b\b}\def\d{\c\c\c\c\c\c\c\c\c\c}\d\d\d\d`],
    ['a long macro used often', `${R`\def\a{`}${'x'.repeat(3000)}}${R`\a`.repeat(300)}`],
    ['long text used often', `${R`\def\a{\text{`}${'x'.repeat(3000)}}}${R`\a`.repeat(300)}`],
    ['a recursive macro', R`\def\a{\a\a}\a`],
    ['a self-feeding macro', R`\def\a#1{\a{#1#1}}\a{x}`],
    ['a column repeated without end', R`\begin{array}{*{99999999}{c}} 1 \end{array}`],
    ['columns repeated in a new column type', R`\newcolumntype{x}{*{99999999}{c}} \begin{array}{x} 1 \end{array}`],
    ['nested column repeats', R`\begin{array}{*{90}{*{90}{*{90}{*{90}{c}}}}} 1 \end{array}`],
    ['alignat with endless columns', R`\begin{alignat}{99999999} a &= b \end{alignat}`],
    ['alignedat with endless columns', R`\begin{alignedat}[t]{99999999} a &= b \end{alignedat}`],
    ['alignat fed through a macro', R`\def\a#1{\begin{alignat*}{#1#1#1#1} a \end{alignat*}} \a{99}`],
    ['xalignat with endless columns', R`\begin{xalignat}{99999999} a &= b \end{xalignat}`],
    ['nothing repeated without end', R`\begin{array}{*{99999999}{}} x \end{array}`],
    ['nothing repeated without end in a subarray', R`\begin{subarray}{*{99999999}{}} x \end{subarray}`],
    ['nothing repeated without end in the alignment of a matrix', R`\begin{matrix*}[*{99999999}{}] x \end{matrix*}`],
    ['nothing repeated without end in a new column type', R`\newcolumntype{Z}{*{99999999}{}} \begin{array}{Z} x \end{array}`],
    // Each \mathrm argument is parsed on its own, with MathJax's cap on macro expansions starting afresh.
    [
      'macros that double the brace groups they stand in',
      `${R`\def\e#1{}\def\x#1{#1#1}\def\w{`}${wrapped(R`\x{`, 8, `\\e{${'a'.repeat(500)}}`)}${R`}\def\s#1{\mathrm{\w#1}\mathrm{\w#1}}`}${wrapped(R`\s{`, 12, '')}`,
    ],
    [
      'commands that leave nothing behind, a hundred thousand to a brace group',
      `${R`\def\l{`}${R`\label{}`.repeat(200)}${R`}\def\w{`}${R`\l`.repeat(900)}${R`}\def\s#1{\mathrm{\w#1}\mathrm{\w#1}}`}${wrapped(R`\s{`, 7, '')}`,
    ],
    ['boxes nested six hundred deep by a macro', R`\def\n#1{\bbox[1px]{#1}}` + wrapped(R`\n{`, 600, 'x')],
    ['empty boxes nested six hundred deep by a macro', R`\def\n#1{\mathmbox{#1}}` + wrapped(R`\n{`, 600, 'x')],
    ['colours nested six hundred deep by a macro', R`\def\n#1{\textcolor{red}{#1}}` + wrapped(R`\n{`, 600, 'x')],
    // This enclosure builds its content twice, so every level doubles the work.
    ['radical enclosures nested sixteen deep', wrapped(R`\enclose{radical}{`, 16, 'x')],
    ['megabytes of outlines from a short source', `${R`\def\a{`}${R`\boldsymbol{\mathfrak{W}}`.repeat(60)}}${R`\a`.repeat(50)}`],
  ])('rejects %s quickly instead of typesetting a monster', (_name, latex) => {
    const started = performance.now();
    expect(formulaError(latex)).toEqual(expect.any(String));
    expect(performance.now() - started).toBeLessThan(3000);
    expect(measureFormula(latex, 20)).toBeNull();
  });

  it.each([
    R`\hspace{99999999999999999999999999999999em} x`,
    R`\rule{20000em}{1em}`,
    R`x \\[20000em] y`,
    R`\kern1e9em x`,
  ])('rejects the absurd size of %s', (latex) => {
    expect(formulaError(latex)).toEqual(expect.any(String));
    expect(measureFormula(latex, 20)).toBeNull();
  });

  it('still typesets what stays within reason', () => {
    expect(formulaError(`${R`\def\a{xxxxxxxxxx}`}${R`\a`.repeat(200)}`)).toBeNull();
    expect(formulaError(R`\begin{array}{*{12}{c|}} 1 & 2 \end{array}`)).toBeNull();
    expect(formulaError(R`\begin{alignat}{2} a &= b & c &= d \end{alignat}`)).toBeNull();
    expect(formulaError(R`\begin{alignedat}[t]{2} a &= b & c &= d \end{alignedat}`)).toBeNull();
    // Malformed counts are MathJax's to report.
    expect(formulaError(R`\begin{array}{*{x}{c}} 1 \end{array}`)).toMatch(/must be a number/);
    expect(formulaError(R`\begin{alignat}{x} a \end{alignat}`)).toMatch(/positive integer/);
    expect(formulaError(R`\begin{array}{c*{3}{}c} 1 & 2 \end{array}`)).toBeNull();
    expect(formulaError(wrapped(R`\enclose{radical}{`, 3, 'x'))).toBeNull();
    expect(formulaError(`${R`\def\l{\label{a}\notag\,}`}${R`\l`.repeat(900)} x`)).toBeNull();
    // The letter with the longest outline, as often as the length limit allows.
    expect(formulaError('H'.repeat(MAX_LATEX_LENGTH))).toBeNull();
  });

  it('typesets nesting as deep as anyone writes by hand, and calls the rest too deep', () => {
    const TOO_DEEP = '公式嵌套过深';
    for (const [open, close, fine, tooDeep] of [
      [R`\frac{1}{1+`, '}', 40, 200],
      [R`\sqrt{1+`, '}', 60, 200],
      [R`\left(`, R`\right)`, 80, 305],
      ['x^{', '}', 60, 150],
      [R`\boxed{`, '}', 20, 60],
      [R`\begin{pmatrix}`, R`\end{pmatrix}`, 20, 60],
    ] as const) {
      expect(formulaError(wrapped(open, fine, 'x', close)), open).toBeNull();
      expect(formulaError(wrapped(open, tooDeep, 'x', close)), open).toBe(TOO_DEEP);
    }
    // Whether the parser's own stack gives in first or the limit on the tree, the answer is the same.
    expect(formulaError(wrapped('{', 1900, 'x'))).toBe(TOO_DEEP);
    // A switch like \color wraps the rest of its group, so a row of them nests as well.
    expect(formulaError(R`\color{red} a + \color{blue} b + `.repeat(60))).toBeNull();
  });
});

// ------------------------------------------------------------------------ svg

const NUMBER = String.raw`-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`;
const COLOR = String.raw`#[0-9a-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([-0-9.,%/ ]*\)`;
const TEXT_FONT_STACKS = /^[A-Za-z ]+(, [A-Za-z ]+)*, (serif|sans-serif|monospace)$/;

/** The properties a formula SVG pins to their initial values, so that it does not take them from where it is embedded. */
const INHERITED: Record<string, RegExp> = {
  'fill-rule': /^nonzero$/,
  'fill-opacity': /^1$/,
  'stroke-opacity': /^1$/,
  'stroke-linecap': /^butt$/,
  'stroke-linejoin': /^miter$/,
  'stroke-miterlimit': /^4$/,
  'stroke-dasharray': /^none$/,
  'stroke-dashoffset': /^0$/,
  'font-style': /^normal$/,
  'font-variant': /^normal$/,
  'font-weight': /^normal$/,
  'letter-spacing': /^normal$/,
  'word-spacing': /^normal$/,
  'text-anchor': /^start$/,
  direction: /^ltr$/,
};

/** Every attribute an inert formula SVG may carry, with the only shape its value may have. */
const ALLOWED: Record<string, Record<string, RegExp>> = {
  'svg:root': {
    xmlns: /^http:\/\/www\.w3\.org\/2000\/svg$/,
    width: new RegExp(`^${NUMBER}$`),
    height: new RegExp(`^${NUMBER}$`),
    viewBox: new RegExp(`^0 0 ${NUMBER} ${NUMBER}$`),
    preserveAspectRatio: /^none$/,
  },
  svg: {
    x: new RegExp(`^${NUMBER}$`),
    y: new RegExp(`^${NUMBER}$`),
    width: new RegExp(`^${NUMBER}$`),
    height: new RegExp(`^${NUMBER}$`),
    viewBox: new RegExp(`^${NUMBER}( ${NUMBER}){3}$`),
  },
  g: {
    fill: new RegExp(`^(${COLOR})$`, 'i'),
    stroke: new RegExp(`^(${COLOR})$`, 'i'),
    'stroke-width': /^0$/,
    ...INHERITED,
  },
  path: {
    transform: new RegExp(`^matrix\\(${NUMBER}( ${NUMBER}){5}\\)$`),
    fill: new RegExp(`^(${COLOR})$`, 'i'),
    stroke: new RegExp(`^(${COLOR})$`, 'i'),
    'stroke-width': new RegExp(`^${NUMBER}$`),
    'stroke-linecap': /^(round|square)$/,
    'stroke-linejoin': /^round$/,
    'stroke-dasharray': new RegExp(`^${NUMBER}( ${NUMBER})*$`),
    d: /^[MLHVCAZmlhvcaz0-9 .,-]+$/,
  },
  text: {
    transform: new RegExp(`^matrix\\(${NUMBER}( ${NUMBER}){5}\\)$`),
    fill: new RegExp(`^(${COLOR})$`, 'i'),
    'font-family': TEXT_FONT_STACKS,
    'font-size': new RegExp(`^${NUMBER}$`),
    'font-style': /^italic$/,
    'font-weight': /^bold$/,
    textLength: new RegExp(`^${NUMBER}$`),
    lengthAdjust: /^spacingAndGlyphs$/,
  },
};

/** Parses a formula SVG and fails unless it is well formed and made of the allowed vocabulary only. */
function expectInert(svg: string): XmlElement {
  const root = parseXml(svg);
  expect(root.name).toBe('svg');
  for (const element of allElements(root)) {
    const allowed = ALLOWED[element === root ? 'svg:root' : element.name];
    expect(allowed, `element <${element.name}>`).toBeDefined();
    for (const [name, value] of element.attributes) {
      expect(allowed[name], `attribute ${name} on <${element.name}>`).toBeDefined();
      expect(value, `value of ${name} on <${element.name}>`).toMatch(allowed[name]);
    }
    const text = element.children.filter((child) => typeof child === 'string');
    if (element.name !== 'text') expect(text, `text inside <${element.name}>`).toEqual([]);
  }
  expect([...root.attributes.keys()]).toEqual(['xmlns', 'width', 'height', 'viewBox', 'preserveAspectRatio']);
  expect(root.children).toHaveLength(1);
  expect((root.children[0] as XmlElement).name).toBe('g');
  // Belt and braces on the raw text: every tag is one of the four, and nothing is spelt as markup or a URL.
  for (const tag of svg.match(/<[^>]*>?/g) ?? []) expect(tag).toMatch(/^<\/?(svg|g|path|text)[ >/]/);
  expect(svg).not.toMatch(/<!|<\?|\]\]>|url\(|[a-z]:\/\/(?!www\.w3\.org\/2000\/svg")|\bon[a-z]+\s*=/i);
  return root;
}

function elementsNamed(root: XmlElement, name: string): XmlElement[] {
  return allElements(root).filter((element) => element.name === name);
}

describe('formulaSvg', () => {
  it.each(ALL_VALID)('writes %s as well-formed SVG from the fixed vocabulary', (_name, latex) => {
    const size = measureFormula(latex, 20)!;
    const root = expectInert(formulaSvg(latex, size.width, size.height, '#1e1e1e')!);
    expect(Number(root.attributes.get('width'))).toBeCloseTo(size.width, 4);
    expect(Number(root.attributes.get('height'))).toBeCloseTo(size.height, 4);
    const [, , width, height] = root.attributes.get('viewBox')!.split(' ').map(Number);
    expect(width / height).toBeCloseTo(size.width / size.height, 3);
    expect(elementsNamed(root, 'path').length + elementsNamed(root, 'text').length).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    for (const [, latex] of ALL_VALID) expect(svgOf(latex)).toBe(svgOf(latex));
  });

  it('takes the given size and colour', () => {
    const root = expectInert(formulaSvg('x+y', 123.5, 45.25, 'rgb(25, 113, 194)')!);
    expect(root.attributes.get('width')).toBe('123.5');
    expect(root.attributes.get('height')).toBe('45.25');
    const group = root.children[0] as XmlElement;
    expect(group.attributes.get('fill')).toBe('rgb(25, 113, 194)');
    expect(group.attributes.get('stroke')).toBe('rgb(25, 113, 194)');
    // Glyphs inherit the colour instead of repeating it.
    for (const path of elementsNamed(root, 'path')) expect(path.attributes.has('fill')).toBe(false);
  });

  it('has no SVG for an empty box', () => {
    for (const [width, height] of [[0, 10], [10, 0], [-5, 10], [NaN, 10], [10, Infinity]]) {
      expect(formulaSvg('x', width, height, '#000')).toBeNull();
    }
  });

  it('writes any size a box can have as a number', () => {
    for (const size of [1e306, 1e21, 4e-6, 1e-300]) {
      const root = expectInert(formulaSvg('x', size, size, '#000')!);
      expect(Number(root.attributes.get('width'))).toBe(size);
      expect(Number(root.attributes.get('height'))).toBe(size);
    }
    // Five decimals are plenty for everything in between.
    expect(expectInert(formulaSvg('x', 12.3456789, 10, '#000')!).attributes.get('width')).toBe('12.34568');
  });

  it('pins every inherited property it relies on, so that it looks the same wherever it is embedded', () => {
    // Dashed rules, round dots, a strike-through, a frame and text: between them they rely on all of these.
    const root = expectInert(svgOf(R`\begin{array}{c:c} a & b \\ \hdashline c & d \end{array} \cancel{x} \bbox[2px, border: 2px dotted green]{y} \text{速度}`));
    const group = root.children[0] as XmlElement;
    expect([...group.attributes.keys()]).toEqual(['fill', 'stroke', 'stroke-width', ...Object.keys(INHERITED)]);
    // The dashed rule draws with flat line ends because the group says so, not because nothing said otherwise.
    const dashed = elementsNamed(root, 'path').find((path) => path.attributes.has('stroke-dasharray'))!;
    expect(dashed.attributes.has('stroke-linecap')).toBe(false);
    expect(group.attributes.get('stroke-linecap')).toBe('butt');
  });

  it('lets \\color override the colour of what it covers', () => {
    const root = expectInert(svgOf(R`a \color{red}{x} + \textcolor{blue}{y}`));
    const fills = elementsNamed(root, 'path').map((path) => path.attributes.get('fill'));
    expect(fills).toEqual([undefined, 'red', 'red', 'blue']);
  });

  it('keeps the colour around it where \\color names none', () => {
    const fillsOf = (latex: string): (string | undefined)[] =>
      elementsNamed(expectInert(svgOf(latex)), 'path').map((path) => path.attributes.get('fill'));
    // A browser showing MathJax's own SVG ignores the misspelt colour, and so does this.
    expect(fillsOf(R`\color{red}{a \color{foo}{b} \textcolor{#12345}{c} d}`)).toEqual(['red', 'red', 'red', 'red']);
    expect(fillsOf(R`a \textcolor{foo}{b} \textcolor{currentColor}{c} \textcolor{inherit}{d}`)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('draws \\rule in the colour of the formula, or the one \\color sets', () => {
    const root = expectInert(svgOf(R`\rule{2em}{1pt} \Rule{1em}{2pt}{1pt} \textcolor{red}{\rule{1em}{1em}} \color{blue} \rule[-2pt]{1em}{1em}`, 20, '#e03131'));
    const rules = elementsNamed(root, 'path');
    expect(rules.map((rule) => rule.attributes.get('fill'))).toEqual([undefined, undefined, 'red', 'blue']);
    const fills = paint(R`\rule{2em}{1pt} \textcolor{red}{\rule{1em}{1em}}`, 20, '#e03131').calls.map((call) => call.state.fillStyle);
    expect(fills).toEqual(['#e03131', 'red']);
  });

  it('carries the rules and the glyph stroke MathJax leaves to its stylesheet', () => {
    const root = expectInert(svgOf(R`\begin{array}{|c:c|} \hline 1 & 2 \\ \hdashline 3 & 4 \end{array}`));
    const paths = elementsNamed(root, 'path');
    const withWidth = (width: string): XmlElement[] => paths.filter((path) => path.attributes.get('stroke-width') === width);
    expect(withWidth('3')).toHaveLength(4);
    // The dashed rules between the cells get their width and dashes from the stylesheet ...
    expect(withWidth('70').map((rule) => rule.attributes.get('stroke-dasharray'))).toEqual(['140 140', '140 140']);
    // ... while the three solid sides of the frame state their own width.
    expect(withWidth('67').map((rule) => rule.attributes.has('stroke-dasharray'))).toEqual([false, false, false]);
    for (const rule of [...withWidth('70'), ...withWidth('67')]) expect(rule.attributes.get('fill')).toBe('none');
    expect(paths).toHaveLength(9);

    const framed = elementsNamed(expectInert(svgOf(R`\begin{array}{|c|} \hline 1 \\ \hline \end{array}`)), 'path');
    expect(framed.filter((path) => path.attributes.get('stroke-width') === '70' && path.attributes.get('fill') === 'none')).toHaveLength(1);
  });

  it('carries frames, strike-throughs and borders as strokes, and backgrounds as fills', () => {
    const boxed = elementsNamed(expectInert(svgOf(R`\boxed{x}`)), 'path');
    expect(boxed.filter((path) => path.attributes.get('fill') === 'none' && Number(path.attributes.get('stroke-width')) > 10)).toHaveLength(1);

    const cancelled = elementsNamed(expectInert(svgOf(R`\cancel{x}`)), 'path');
    expect(cancelled.some((path) => /^M[^A-Z]+L[^A-Z]+$/.test(path.attributes.get('d')!))).toBe(true);

    const bordered = elementsNamed(expectInert(svgOf(R`\bbox[yellow, 2px, border: 2px dotted green]{x}`)), 'path');
    expect(bordered[0].attributes.get('fill')).toBe('yellow');
    const dotted = bordered.filter((path) => path.attributes.get('stroke') === 'green');
    expect(dotted).toHaveLength(4);
    for (const side of dotted) {
      expect(side.attributes.get('stroke-linecap')).toBe('round');
      expect(side.attributes.has('stroke-dasharray')).toBe(true);
    }
  });

  it('keeps the viewports that cut stretched delimiters to length', () => {
    const root = expectInert(svgOf(R`\left\| \begin{matrix} a\\b\\c\\d\\e \end{matrix} \right\|`));
    const viewports = elementsNamed(root, 'svg').slice(1);
    expect(viewports).toHaveLength(2);
    for (const viewport of viewports) {
      const get = (name: string): string => viewport.attributes.get(name)!;
      expect(get('viewBox')).toBe(`${get('x')} ${get('y')} ${get('width')} ${get('height')}`);
      expect(elementsNamed(viewport, 'path')).toHaveLength(1);
    }
  });

  it('draws characters outside the math font as text in a CJK-capable font stack', () => {
    const root = expectInert(svgOf(R`\text{速度} = v \textbf{时} \texttt{间}`));
    const texts = elementsNamed(root, 'text');
    expect(texts.map((text) => text.children.join(''))).toEqual(['速度', '时', '间']);
    expect(texts[0].attributes.get('font-family')).toMatch(/^Songti SC, .*, serif$/);
    expect(texts[0].attributes.get('textLength')).toBe('2000');
    expect(texts[0].attributes.get('font-size')).toBe('1000');
    expect(texts[1].attributes.get('font-weight')).toBe('bold');
    expect(texts[2].attributes.get('font-family')).toMatch(/monospace$/);
  });

  const HOSTILE_LATEX = [
    R`\mmlToken{mtext}[fontfamily="Arial"]{<script>alert(1)</script>&"'}`,
    R`\mmlToken{mi}[href="javascript:alert(1)" id="x" class="y" style="fill:url(http://evil.example/x); color: red"]{x}`,
    R`\mmlToken{mi}[onclick="alert(1)"]{x}`,
    R`\color{red" onload="alert(1)}{x}`,
    R`\color{url(http://evil.example/a.svg#b)}{x}`,
    R`\color{expression(alert(1))}{x}`,
    R`\colorbox{</svg><script>alert(1)</script>}{x}`,
    R`\fcolorbox{url(#a)}{javascript:alert(1)}{x}`,
    R`\bbox[border: 1px solid url(http://evil.example/); background: url(javascript:alert(1))]{x}`,
    R`\definecolor{evil}{named}{url(#x)} \color{evil} x`,
    R`\href{javascript:alert(1)}{x}`,
    R`\style{background:url(http://evil.example/)}{x}`,
    R`\class{evil}{x}`,
    R`\cssId{evil}{x}`,
    R`\unicode{x3C}script\unicode{x3E}`,
    R`\unicode[Arial" onload="alert(1)]{x41}`,
    R`\require{html} \href{https://evil.example}{x}`,
    R`\html{<img src=x onerror=alert(1)>}`,
    R`\text{<img src=x onerror=alert(1)> &amp; &lt; ]]> <!-- --> <?xml ?>}`,
    R`<svg onload="alert(1)"> & "quotes" 'apostrophes' < >`,
    R`\text{"><script>alert(1)</script>}`,
    R`\texttt{</text></svg><script>alert(1)</script>}`,
    R`\mathrm{<a href="x">}`,
    `\\text{${String.fromCodePoint(0, 1, 0x1f, 0xd800, 0xdfff, 0xfffe, 0xffff)}<&>"' 中 ${String.fromCodePoint(0x2028, 0x1f600)}}`,
    `x ${String.fromCodePoint(0xb, 0xc, 0x85, 0xfeff)} y`,
  ];

  it.each(HOSTILE_LATEX.map((latex) => [JSON.stringify(latex).slice(0, 70), latex]))('stays inert for %s', (_shown, latex) => {
    const size = measureFormula(latex, 20);
    if (!size) return expect(formulaError(latex)).toEqual(expect.any(String));
    expectInert(formulaSvg(latex, size.width, size.height, '#1e1e1e')!);
  });

  it('never lets LaTeX produce a link, an id, a class, a style or an external reference', () => {
    for (const command of ['href', 'style', 'class', 'cssId', 'unicode', 'require', 'html', 'verb', 'char', 'toggle', 'texttip', 'mathtip', 'ce', 'includegraphics', 'data', 'setOptions']) {
      expect(formulaError(`\\${command}{x}{y}`), command).toMatch(/未定义的命令/);
    }
    for (const environment of ['htmlblock', 'tabular', 'verbatim']) {
      expect(formulaError(`\\begin{${environment}}x\\end{${environment}}`), environment).toMatch(/未知的环境/);
    }
  });

  it('writes what cannot be drawn as outlines as escaped text', () => {
    const root = expectInert(svgOf(R`\mmlToken{mtext}[fontfamily="Arial"]{<b>&"'}`));
    expect(elementsNamed(root, 'text')[0].children).toEqual([`<b>&"'`]);
    expect(svgOf(R`\mmlToken{mtext}[fontfamily="Arial"]{<b>&"'}`)).toContain('>&lt;b&gt;&amp;&quot;&#39;</text>');
  });

  const HOSTILE_COLORS = [
    'red" onload="alert(1)',
    '"><script>alert(1)</script>',
    "red' onload='alert(1)",
    'url(http://evil.example/x.svg#p)',
    'url(#a)',
    'javascript:alert(1)',
    'red;fill:url(x)',
    'rgb(0,0,0);background:url(x)',
    'rgb(url(x))',
    'expression(alert(1))',
    'var(--x)',
    'attr(x)',
    '&lt;',
    '&#x3c;script&#x3e;',
    '<![CDATA[x]]>',
    'none',
    'inherit',
    '',
    ' ',
    'x'.repeat(10_000),
    String.fromCodePoint(0, 0xd800, 0xffff),
    'red\n" x="',
  ];

  it.each(HOSTILE_COLORS.map((color) => [JSON.stringify(color).slice(0, 50), color]))('falls back to black for the colour %s', (_shown, color) => {
    const root = expectInert(formulaSvg(R`\frac{a}{b} \text{中}`, 60, 40, color)!);
    const group = root.children[0] as XmlElement;
    expect(group.attributes.get('fill')).toBe('#000000');
    expect(group.attributes.get('stroke')).toBe('#000000');
  });

  it.each(['#1e1e1e', '#abc', '#11223344', 'red', 'transparent', 'rgb(1, 2, 3)', 'rgba(1,2,3,0.5)', 'hsl(120 50% 50% / 0.5)', ' #fff '])(
    'keeps the colour %s',
    (color) => {
      const root = expectInert(formulaSvg('x', 60, 40, color)!);
      expect((root.children[0] as XmlElement).attributes.get('fill')).toBe(color.trim());
    },
  );
});

describe('cssColor', () => {
  it('accepts colours and nothing that could reach outside the document', () => {
    for (const color of ['#000', '#1e1e1e', 'RED', 'rgb(0 0 0 / 50%)', 'oklch(0.7 0.1 200)', 'color(display-p3 1 0 0)']) {
      expect(cssColor(color)).toBe(color);
    }
    for (const color of ['', 'none', 'inherit', 'url(#a)', 'url(http://x)', '#12', 'a b', 'rgb(', 'red;', 'r"ed', 'image-set(x)', 'calc(1)']) {
      expect(cssColor(color)).toBeNull();
    }
  });

  it('accepts the names and the hexadecimal lengths that are colours, and no others', () => {
    for (const color of ['rebeccapurple', 'DarkSlateGrey', 'transparent', '#abcd', '#aabbccdd']) expect(cssColor(color)).toBe(color);
    for (const color of ['foo', 'reed', 'currentColor', 'CanvasText', 'constructor', '#12345', '#1234567', '#123456789']) {
      expect(cssColor(color)).toBeNull();
    }
    for (const color of [undefined, null, 5, {}, ['red']]) expect(cssColor(color as unknown as string)).toBeNull();
  });
});

// ---------------------------------------------------------------------- paint

describe('paintFormula', () => {
  it.each(ALL_VALID)('paints %s inside its box and leaves the context alone', (_name, latex) => {
    const size = measureFormula(latex, 20)!;
    const ctx = new RecordingContext();
    // A caller mid-drawing: transformed, styled, dashed.
    ctx.transform(2, 0, 0, 2, 30, 40);
    ctx.fillStyle = '#abcdef';
    ctx.strokeStyle = '#fedcba';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([5, 5]);
    ctx.lineDashOffset = 3;
    ctx.font = '12px serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.direction = 'rtl';
    const before = ctx.snapshot();

    expect(paintFormula(asCanvas(ctx), latex, size.width, size.height, '#1e1e1e')).toBe(true);

    expect(ctx.snapshot()).toBe(before);
    expect(ctx.calls.length).toBeGreaterThan(0);
    const bounds = paintedBounds(ctx)!;
    expect(bounds).not.toBeNull();
    const slack = 1e-6;
    expect(bounds[0]).toBeGreaterThanOrEqual(30 - slack);
    expect(bounds[1]).toBeGreaterThanOrEqual(40 - slack);
    expect(bounds[2]).toBeLessThanOrEqual(30 + 2 * size.width + slack);
    expect(bounds[3]).toBeLessThanOrEqual(40 + 2 * size.height + slack);
    // The ink fills its box: it is not a speck in a corner.
    expect(bounds[2] - bounds[0]).toBeGreaterThan(2 * (size.width - 2 * 20 * PADDING_EM) * 0.6);
  });

  it('paints nothing for an empty box', () => {
    for (const [width, height] of [[0, 10], [10, 0], [-5, 10], [NaN, 10], [10, Infinity]]) {
      const ctx = new RecordingContext();
      const before = ctx.snapshot();
      expect(paintFormula(asCanvas(ctx), 'x', width, height, '#000')).toBe(false);
      expect(ctx.calls).toHaveLength(0);
      expect(ctx.snapshot()).toBe(before);
    }
  });

  it('fills exactly the box it is given, margin included', () => {
    // The frame of \boxed sits on the edge of MathJax's box, so its outer edge shows where the margin starts.
    const size = measureFormula(R`\boxed{x}`, 40)!;
    const frame = paint(R`\boxed{x}`, 40).calls.find((call) => call.kind === 'stroke' && call.state.lineWidth > 10)!;
    const margin = PADDING_EM * 40;
    expect(frame.bounds![0]).toBeCloseTo(margin, 6);
    expect(frame.bounds![1]).toBeCloseTo(margin, 6);
    expect(frame.bounds![2]).toBeCloseTo(size.width - margin, 6);
    expect(frame.bounds![3]).toBeCloseTo(size.height - margin, 6);

    // A box of another shape stretches the picture to fit.
    const ctx = new RecordingContext();
    paintFormula(asCanvas(ctx), R`\boxed{x}`, size.width * 3, size.height / 2, '#000');
    const stretched = ctx.calls.find((call) => call.kind === 'stroke' && call.state.lineWidth > 10)!;
    expect(stretched.bounds![2]).toBeCloseTo((size.width - margin) * 3, 6);
    expect(stretched.bounds![3]).toBeCloseTo((size.height - margin) / 2, 6);
  });

  /** Smallest distance between the painted ink and an edge of the box, in em. */
  function inkInset(latex: string): number {
    const size = measureFormula(latex, 1)!;
    const [x1, y1, x2, y2] = paintedBounds(paint(latex, 1))!;
    return Math.min(x1, y1, size.width - x2, size.height - y2);
  }

  it('needs its margin: ink leaves the box MathJax reports, but stays clear of the edge it is painted into', () => {
    const insets = ALL_VALID.map(([, latex]) => inkInset(latex));
    expect(Math.min(...insets)).toBeLessThan(PADDING_EM - 0.02);
    expect(Math.min(...insets)).toBeGreaterThanOrEqual(INK_MARGIN_EM - 1e-9);
  });

  it.each([
    R`\rlap{abc}`,
    R`x\llap{abcdef}`,
    R`\mathclap{abcdefgh}`,
    R`\smash{\int_0^1} x`,
    R`x \kern-3em y`,
    R`\widehat{f}`,
    R`\textit{V}`,
    R`\ddddot{j}`,
    R`\not`,
  ])('grows the box around the ink %s puts outside it', (latex) => {
    expect(inkInset(latex)).toBeCloseTo(INK_MARGIN_EM, 6);
  });

  it('grows the box only where the ink is', () => {
    // A zero-width box whose content hangs out to the right.
    const lapped = measureFormula(R`\rlap{abc}`, 1)!;
    const plain = measureFormula('abc', 1)!;
    expect(lapped.width).toBeGreaterThan(plain.width - 2 * PADDING_EM);
    expect(lapped.width).toBeLessThan(plain.width);
    expect(lapped.height).toBeCloseTo(plain.height, 6);
    expect(lapped.baseline).toBeCloseTo(plain.baseline, 6);
  });

  it('keeps the baseline right when the box grows upwards', () => {
    // The smashed integral towers over the fraction that sets MathJax's box.
    const latex = R`\smash{\int_0^1} \frac{a}{b}`;
    const size = measureFormula(latex, 100)!;
    expect(size.baseline).toBeGreaterThan(measureFormula(R`\frac{a}{b}`, 100)!.baseline + 10);
    const bar = paint(latex, 100).calls.find((call) => call.kind === 'fill' && /^M[^C]*$/.test(call.subject))!;
    expect((bar.bounds![1] + bar.bounds![3]) / 2).toBeCloseTo(size.baseline - 25, 6);
  });

  it('puts the baseline where measureFormula says it is', () => {
    // The fraction bar of a display fraction lies on the math axis, 0.25em above the baseline.
    const size = measureFormula(R`\frac{a}{b}`, 100)!;
    const bar = paint(R`\frac{a}{b}`, 100).calls.find((call) => call.kind === 'fill' && /^M[^C]*$/.test(call.subject))!;
    expect((bar.bounds![1] + bar.bounds![3]) / 2).toBeCloseTo(size.baseline - 25, 6);
  });

  it('fills and strokes glyphs in the given colour, as MathJax does', () => {
    const { calls } = paint('x', 20, '#e03131');
    expect(calls.map((call) => call.kind)).toEqual(['fill', 'stroke']);
    expect(calls[0].state.fillStyle).toBe('#e03131');
    expect(calls[1].state.strokeStyle).toBe('#e03131');
    expect(calls[1].state.lineWidth).toBe(3);
    expect(calls[1].state.lineCap).toBe('butt');
    expect(calls[1].state.lineJoin).toBe('miter');
    expect(calls[1].state.miterLimit).toBe(4);
    expect(calls[1].state.lineDash).toEqual([]);
    // 1000 units per em at 20px, y flipped: the stroke is 3/1000 em wide on screen.
    const [a, b, c, d] = calls[1].state.transform;
    expect([b, c]).toEqual([0, 0]);
    expect(a).toBeCloseTo(0.02, 12);
    expect(d).toBeCloseTo(-0.02, 12);
  });

  it('paints black when the colour is not a colour', () => {
    for (const color of ['url(#a)', 'red" x="', '', 'none']) {
      expect(paint('x', 20, color).calls[0].state.fillStyle).toBe('#000000');
    }
  });

  it('lets \\color override the colour of what it covers', () => {
    const fills = paint(R`a \color{red}{x} + \textcolor{blue}{y}`).calls.filter((call) => call.kind === 'fill');
    expect(fills.map((call) => call.state.fillStyle)).toEqual(['#1e1e1e', 'red', 'red', 'blue']);
    const strokes = paint(R`a \color{red}{x}`).calls.filter((call) => call.kind === 'stroke');
    expect(strokes.map((call) => call.state.strokeStyle)).toEqual(['#1e1e1e', 'red']);
  });

  it('strokes rules, frames and dashes the way MathJax\'s stylesheet would', () => {
    const { calls } = paint(R`\begin{array}{|c:c|} \hline 1 & 2 \\ \hdashline 3 & 4 \end{array}`);
    const strokes = calls.filter((call) => call.kind === 'stroke');
    expect(strokes.filter((call) => call.state.lineWidth === 70).map((call) => call.state.lineDash)).toEqual([
      [140, 140],
      [140, 140],
    ]);
    expect(strokes.filter((call) => call.state.lineWidth === 67).map((call) => call.state.lineDash)).toEqual([[], [], []]);
    // Rules are not filled, and the dash pattern does not leak into the glyph strokes.
    expect(calls.filter((call) => call.kind === 'fill')).toHaveLength(4);
    for (const call of calls) if (call.state.lineWidth === 3) expect(call.state.lineDash).toEqual([]);
  });

  it('clips stretched delimiters to their viewports', () => {
    const latex = R`\left\| \begin{matrix} a\\b\\c\\d\\e \end{matrix} \right\|`;
    const size = measureFormula(latex, 20)!;
    const clipped = paint(latex).calls.filter((call) => call.state.clip !== null);
    expect(clipped.length).toBeGreaterThanOrEqual(4);
    for (const call of clipped) {
      const [x1, y1, x2, y2] = call.state.clip!;
      expect(x2 - x1).toBeLessThan(size.width / 2);
      expect(y2 - y1).toBeGreaterThan(size.height / 3);
      expect(y1).toBeGreaterThanOrEqual(0);
      expect(y2).toBeLessThanOrEqual(size.height);
    }
  });

  it('draws fallback text in a CJK-capable font, fitted to the width the layout reserved', () => {
    const texts = paint(R`\text{速度} + \textit{é}`).calls.filter((call) => call.kind === 'text');
    expect(texts.map((call) => call.subject)).toEqual(['速度', 'é']);
    expect(texts[0].state.font).toBe('1000px Songti SC, STSong, SimSun, Noto Serif CJK SC, STIX Two Math, Cambria Math, serif');
    expect(texts[0].state.textAlign).toBe('left');
    expect(texts[0].state.textBaseline).toBe('alphabetic');
    // 2em of CJK at 20px.
    expect(texts[0].bounds![2] - texts[0].bounds![0]).toBeCloseTo(40, 6);
    expect(texts[1].state.font).toMatch(/^italic 1000px Songti SC/);
    // The fake canvas font is 0.5em wide here; the layout reserved 0.6em.
    expect(texts[1].bounds![2] - texts[1].bounds![0]).toBeCloseTo(0.6 * 20, 6);
  });

  describe('on a translucent canvas', () => {
    const latex = R`\left( \begin{matrix} a \\ b \\ c \\ d \\ e \end{matrix} \right) \cancel{x} \text{中}`;
    /** Every canvas the painter has asked the document for. It keeps the one it paints through. */
    const layers: FakeCanvas[] = [];

    beforeEach(() => {
      vi.stubGlobal('document', {
        createElement: (name: string) => {
          expect(name).toBe('canvas');
          layers.push(new FakeCanvas());
          return layers.at(-1);
        },
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.stubGlobal('Path2D', FakePath2D);
    });

    /** A canvas of 800 x 600 px whose context is scaled, moved and half transparent. */
    function translucent(): RecordingContext {
      const ctx = new FakeCanvas(800, 600).context;
      ctx.setTransform(2, 0, 0, 2, 30.5, 40.25);
      ctx.globalAlpha = 0.5;
      return ctx;
    }

    it('paints the formula opaque on a canvas of its own and copies that over in one piece', () => {
      const size = measureFormula(latex, 20)!;
      const direct = new RecordingContext();
      direct.setTransform(2, 0, 0, 2, 30.5, 40.25);
      paintFormula(asCanvas(direct), latex, size.width, size.height, '#1e1e1e');

      const ctx = translucent();
      const before = ctx.snapshot();
      expect(paintFormula(asCanvas(ctx), latex, size.width, size.height, '#1e1e1e')).toBe(true);
      expect(ctx.snapshot()).toBe(before);

      // All the canvas sees is one picture: overlapping pieces cannot add up under its opacity.
      expect(ctx.calls.map((call) => call.kind)).toEqual(['image']);
      const [copy] = ctx.calls;
      expect(copy.state.globalAlpha).toBe(0.5);
      // The picture covers the box, widened to whole pixels, and lands where it was taken from.
      const [left, top, right, bottom] = [30, 40, Math.ceil(30.5 + 2 * size.width), Math.ceil(40.25 + 2 * size.height)];
      expect(copy.bounds).toEqual([left, top, right, bottom]);
      expect(copy.source!.box).toEqual([0, 0, right - left, bottom - top]);

      // On its own canvas the formula is painted as it would be directly, opaque, at the same place on the pixel grid.
      expect(layers).toHaveLength(1);
      expect(copy.source!.canvas).toBe(layers[0]);
      const layer = layers[0].context;
      expect(layer.calls.length).toBeGreaterThan(10);
      expect(layer.calls.map((call) => [call.kind, call.subject])).toEqual(direct.calls.map((call) => [call.kind, call.subject]));
      for (const [i, call] of layer.calls.entries()) {
        expect(call.state.globalAlpha).toBe(1);
        const there = direct.calls[i].bounds!;
        call.bounds!.forEach((value, k) => expect(value).toBeCloseTo(there[k] - (k % 2 ? top : left), 9));
      }
      expect(layers[0].width).toBeGreaterThanOrEqual(right - left);
      expect(layers[0].height).toBeGreaterThanOrEqual(bottom - top);
    });

    it('uses the same scratch canvas again, wiped, and only as much of it as the formula covers', () => {
      const size = measureFormula(latex, 20)!;
      paintFormula(asCanvas(translucent()), latex, size.width, size.height, '#000');
      expect(layers).toHaveLength(1);
      const [width, height] = [layers[0].width, layers[0].height];
      expect(layers[0].context.cleared.at(-1)).toEqual([0, 0, Math.ceil(30.5 + 2 * size.width) - 30, Math.ceil(40.25 + 2 * size.height) - 40]);

      const ctx = translucent();
      paintFormula(asCanvas(ctx), 'x', 10, 8, '#000');
      expect(layers).toHaveLength(1);
      expect([layers[0].width, layers[0].height]).toEqual([width, height]);
      // The corner the x is painted in was wiped first, and that corner is all that is copied.
      expect(layers[0].context.cleared.at(-1)).toEqual([0, 0, 21, 17]);
      expect(ctx.calls[0].source!.box).toEqual([0, 0, 21, 17]);
      expect(ctx.calls[0].bounds).toEqual([30, 40, 51, 57]);
    });

    it('copies no more than the canvas shows', () => {
      const size = measureFormula(latex, 20)!;
      const ctx = translucent();
      ctx.setTransform(100, 0, 0, 100, -500, -300);
      expect(paintFormula(asCanvas(ctx), latex, size.width, size.height, '#000')).toBe(true);
      expect(ctx.calls[0].bounds).toEqual([0, 0, 800, 600]);
      expect([layers[0].width, layers[0].height]).toEqual([800, 600]);

      // A formula off the canvas is painted by painting nothing.
      const off = translucent();
      off.setTransform(1, 0, 0, 1, 900, 0);
      expect(paintFormula(asCanvas(off), latex, size.width, size.height, '#000')).toBe(true);
      expect(off.calls).toHaveLength(0);
    });

    it('paints straight onto an opaque canvas, and onto a context that is no canvas', () => {
      const size = measureFormula(latex, 20)!;
      const opaque = new FakeCanvas(800, 600).context;
      const wiped = layers[0]?.context.cleared.length;
      paintFormula(asCanvas(opaque), latex, size.width, size.height, '#000');
      expect(opaque.calls.length).toBeGreaterThan(10);
      expect(opaque.calls.every((call) => call.kind !== 'image')).toBe(true);
      expect(layers[0]?.context.cleared.length).toBe(wiped);

      const bare = new RecordingContext();
      bare.globalAlpha = 0.5;
      const before = bare.snapshot();
      expect(paintFormula(asCanvas(bare), latex, size.width, size.height, '#000')).toBe(true);
      expect(bare.calls.length).toBeGreaterThan(10);
      expect(bare.calls.every((call) => call.kind !== 'image' && call.state.globalAlpha === 0.5)).toBe(true);
      expect(bare.snapshot()).toBe(before);
    });
  });

  it('builds each outline once and reuses it on every repaint', () => {
    const made = vi.fn();
    vi.stubGlobal(
      'Path2D',
      class extends FakePath2D {
        constructor(data?: string) {
          super(data);
          made(data);
        }
      },
    );
    try {
      const latex = R`x + x + x + \frac{x}{x}`;
      const size = measureFormula(latex, 20)!;
      for (let i = 0; i < 3; i++) paintFormula(asCanvas(new RecordingContext()), latex, size.width, size.height, '#000');
      // x, + and the fraction bar.
      expect(made).toHaveBeenCalledTimes(3);
    } finally {
      vi.stubGlobal('Path2D', FakePath2D);
    }
  });
});

// --------------------------------------------------------------------- engine

describe('engine', () => {
  it('lays text out at the width a measurer reports, and estimates without one', () => {
    const widthOf = (layout: FormulaLayout): number => (layout.ops.find((op) => op.kind === 'text') as TextOp).width;
    const estimated = createFormulaEngine().typeset(R`\text{é中} x`);
    const measure = vi.fn(() => ({ width: 0.45, left: 0, top: -0.7, right: 0.45, bottom: 0.1 }));
    const measured = createFormulaEngine(measure).typeset(R`\textbf{é中} x`);
    if (!estimated.ok || !measured.ok) throw new Error('did not typeset');

    expect(widthOf(estimated.layout)).toBeCloseTo(1600, 6);
    expect(widthOf(measured.layout)).toBeCloseTo(450, 6);
    expect(measure).toHaveBeenCalledWith('é中', { family: 'serif', bold: true, italic: false });
    expect(measured.layout.width).toBeCloseTo(estimated.layout.width - 1.15, 6);
    expect(measured.layout.height).toBeCloseTo(estimated.layout.height, 6);

    // A measurer that cannot tell leaves the estimate in place.
    const blind = createFormulaEngine(() => null).typeset(R`\text{é中} x`);
    expect(blind.ok && widthOf(blind.layout)).toBeCloseTo(1600, 6);
  });

  it('grows the box around text whose measured ink reaches out of it', () => {
    const plain = createFormulaEngine(() => ({ width: 1, left: 0, top: -0.7, right: 1, bottom: 0.1 })).typeset(R`\text{中}`);
    // A font with a tall accent and a swash to the left.
    const tall = createFormulaEngine(() => ({ width: 1, left: -0.5, top: -1.3, right: 1, bottom: 0.1 })).typeset(R`\text{中}`);
    if (!plain.ok || !tall.ok) throw new Error('did not typeset');
    expect(plain.layout.width).toBeCloseTo(1 + 2 * PADDING_EM, 6);
    expect(plain.layout.height).toBeCloseTo(0.75 + 0.2 + 2 * PADDING_EM, 6);
    expect(tall.layout.width).toBeCloseTo(plain.layout.width + 0.5 + INK_MARGIN_EM - PADDING_EM, 6);
    expect(tall.layout.height).toBeCloseTo(plain.layout.height + 1.3 + INK_MARGIN_EM - 0.75 - PADDING_EM, 6);
    expect(tall.layout.baseline).toBeCloseTo(1.3 + INK_MARGIN_EM, 6);
    // The text moved with the box.
    const text = tall.layout.ops[0] as TextOp;
    expect(text.matrix[4]).toBeCloseTo((0.5 + INK_MARGIN_EM) * 1000, 6);
    expect(text.matrix[5]).toBeCloseTo((1.3 + INK_MARGIN_EM) * 1000, 6);
  });

  it('gives characters that take no room none, and draws those among them that have ink', () => {
    const INVISIBLE = /^[\u00ad\u200e\u200f\ufe0f\ufeff]+$/;
    // A font in which direction marks and the like are nothing at all, and a dot below hangs under the letter before it.
    const measure = (text: string): TextExtent => {
      if (INVISIBLE.test(text)) return { width: 0, left: 0, top: 0, right: 0, bottom: 0 };
      if (text === '\u0323') return { width: 0, left: -0.4, top: 0.3, right: -0.2, bottom: 0.5 };
      return { width: 0.5 * text.length, left: 0, top: -0.7, right: 0.5 * text.length, bottom: 0.1 };
    };
    const engine = createFormulaEngine(measure);
    const layoutOf = (latex: string): FormulaLayout => {
      const result = engine.typeset(latex);
      if (!result.ok) throw new Error(result.error);
      return result.layout;
    };

    const plain = layoutOf('a=b');
    for (const mark of ['\u00ad', '\u200e', '\u200f', '\ufe0f', '\ufeff', '\u200e\ufe0f']) {
      expect(layoutOf(`a${mark}=b`), JSON.stringify(mark)).toEqual(plain);
    }

    const dotted = layoutOf(`\\text{Vie\u0323t}`);
    const undotted = layoutOf(R`\text{Viet}`);
    expect(dotted.width).toBe(undotted.width);
    const mark = dotted.ops.find((op) => op.kind === 'text') as TextOp;
    expect(mark).toMatchObject({ text: '\u0323', width: 0, size: 1000 });
    // It sits where the t starts, which is where the e ends.
    const [, , , t] = undotted.ops as PathOp[];
    expect(mark.matrix[4]).toBeCloseTo(t.matrix[4], 6);
    // The box holds its ink, half an em below the baseline, with the usual margin.
    expect(dotted.height - dotted.baseline).toBeCloseTo(0.5 + INK_MARGIN_EM, 6);

    // Without a font to ask, a character it cannot draw keeps the room MathJax guesses for it.
    expect((createFormulaEngine().typeset('a\u200e=b') as { layout: FormulaLayout }).layout.width).toBeCloseTo(plain.width + 0.6, 6);
  });

  it('rounds the corners of a frame narrower than its radius the way SVG does', () => {
    // MathJax asks for a rectangle 200 by 467 with corners of radius 267: more than half of either side.
    const result = createFormulaEngine().typeset(R`\enclose{roundedbox}{\kern-1em}`);
    if (!result.ok) throw new Error(result.error);
    expect(result.layout.paths).toHaveLength(1);
    const radii = [...result.layout.paths[0].matchAll(/A(\S+) (\S+) 0 0 1/g)].map((arc) => [Number(arc[1]), Number(arc[2])]);
    expect(radii).toEqual(new Array(4).fill([100, 233.5]));
  });

  it('sets the whole of a formula in text style when it is to stand inside a line', () => {
    const engine = createFormulaEngine();
    const typeset = (latex: string, inline?: boolean): FormulaLayout => {
      const result = engine.typeset(latex, inline);
      if (!result.ok) throw new Error(`${latex}: ${result.error}`);
      return result.layout;
    };
    const box = ({ width, height, baseline }: FormulaLayout): number[] => [width, height, baseline];
    // Limits beside their operator and small fractions: what \textstyle at the start of the source asks for.
    for (const latex of [R`\sum_{i=1}^n i`, R`\frac{a}{b}`, R`\lim_{x\to 0} x`, R`\int_0^1 x`, R`\sqrt{\frac{a}{b}}`]) {
      expect(box(typeset(latex, true)), latex).toEqual(box(typeset(R`\textstyle ` + latex)));
      expect(typeset(latex, true).height, latex).toBeLessThan(typeset(latex).height * 0.8);
    }
    // And what \textstyle would not reach: a fraction that takes all before it for its numerator.
    expect(box(typeset(R`a \over b`, true))).toEqual(box(typeset(R`\frac{a}{b}`, true)));
    expect(box(typeset(R`\textstyle a \over b`))).toEqual(box(typeset(R`\frac{a}{b}`)));
    // Display style can still be asked for inside it, and what has one style only is the same formula either way.
    expect(box(typeset(R`\displaystyle\frac{a}{b}`, true))).toEqual(box(typeset(R`\frac{a}{b}`)));
    expect(typeset('x_1 + y', true)).toEqual(typeset('x_1 + y'));
    // Rows and alignments are set as they are by themselves, not against the width of a page.
    for (const latex of [R`a \\ b`, R`\begin{aligned} a &= b \\ c &= d \end{aligned}`, R`\begin{align} a &= b \tag{1} \end{align}`]) {
      expect(box(typeset(latex, true)), latex).toEqual(box(typeset(latex)));
    }
    // A mistake is the same mistake, and a formula set by itself is what it was before there was a choice.
    expect(engine.typeset(R`\frac{`, true)).toEqual(engine.typeset(R`\frac{`));
    expect(typeset(R`\sum_{i=1}^n \frac{1}{i}`, false)).toEqual(typeset(R`\sum_{i=1}^n \frac{1}{i}`));
  });

  it.skipIf(heapUsed() === null)('keeps nothing of a formula once it is typeset', () => {
    const engine = createFormulaEngine();
    const typeset = (i: number): void => {
      // Macros, a matrix, a tag and a text MathJax has to measure: everything that leaves something behind in MathJax.
      const latex = `\\def\\v{x_{${i}}} \\begin{pmatrix} \\v & b \\\\ c & \\text{${String.fromCodePoint(0x4e00 + i)}数} \\end{pmatrix} \\tag{${i}}`;
      expect(engine.typeset(latex).ok).toBe(true);
      expect(engine.typeset(`\\frac{${i}}{`).ok).toBe(false);
    };
    for (let i = 0; i < 100; i++) typeset(i);
    const before = heapUsed()!;
    for (let i = 100; i < 600; i++) typeset(i);
    // A formula's parser and its results weigh 50 to 100 kB.
    expect((heapUsed()! - before) / 500).toBeLessThan(5000);
  });

  it('produces plain data that only references what it contains', () => {
    for (const [, latex] of ALL_VALID) {
      const result = createFormulaEngine().typeset(latex);
      if (!result.ok) throw new Error(result.error);
      const { layout } = result;
      expect(JSON.parse(JSON.stringify(layout))).toEqual(layout);
      let depth = 0;
      for (const op of layout.ops) {
        if (op.kind === 'clip') depth++;
        else if (op.kind === 'unclip') depth--;
        else expect(op.matrix.every(Number.isFinite)).toBe(true);
        if (op.kind === 'path') expect(layout.paths[op.path]).toEqual(expect.any(String));
        expect(depth).toBeGreaterThanOrEqual(0);
      }
      expect(depth).toBe(0);
      expect(new Set(layout.paths).size).toBe(layout.paths.length);
    }
  });
});

// ---------------------------------------------------------------------- facade

const STUB_LAYOUT: FormulaLayout = {
  width: 2,
  height: 1,
  baseline: 0.75,
  paths: ['M0 0H2000V1000H0Z'],
  ops: [
    {
      kind: 'path',
      path: 0,
      matrix: [1, 0, 0, 1, 0, 0],
      fill: 'currentColor',
      stroke: 'none',
      strokeWidth: 0,
      lineCap: 'butt',
      lineJoin: 'miter',
      dash: null,
    },
  ],
};

/** A fresh copy of the facade whose engine chunk is replaced by `createEngine`. */
async function facadeWith(createEngine: () => { typeset: (latex: string) => unknown }): Promise<typeof import('../src/formula')> {
  vi.resetModules();
  vi.doMock('../src/formulaMathjax', () => ({ createFormulaEngine: createEngine }));
  return import('../src/formula');
}

describe('facade', () => {
  afterEach(() => {
    vi.doUnmock('../src/formulaMathjax');
    vi.resetModules();
  });

  it('reports every formula as unavailable until the engine is loaded', async () => {
    const typeset = vi.fn(() => ({ ok: true, layout: STUB_LAYOUT }));
    const formula = await facadeWith(() => ({ typeset }));

    expect(formula.isFormulaEngineLoaded()).toBe(false);
    expect(formula.measureFormula('x', 20)).toBeNull();
    expect(formula.formulaError(R`\frac{`)).toBeNull();
    expect(formula.formulaError('x'.repeat(MAX_LATEX_LENGTH + 1))).toBeNull();
    expect(formula.formulaSvg('x', 10, 10, '#000')).toBeNull();
    const ctx = new RecordingContext();
    expect(formula.paintFormula(asCanvas(ctx), 'x', 10, 10, '#000')).toBe(false);
    expect(ctx.calls).toHaveLength(0);

    await formula.loadFormulaEngine();
    expect(formula.isFormulaEngineLoaded()).toBe(true);
    expect(formula.measureFormula('x', 20)).toEqual({ width: 40, height: 20, baseline: 15 });
    expect(typeset).toHaveBeenCalledTimes(1);
  });

  it('loads the engine once, however often it is asked', async () => {
    const create = vi.fn(() => ({ typeset: () => ({ ok: true, layout: STUB_LAYOUT }) }));
    const formula = await facadeWith(create);
    const first = formula.loadFormulaEngine();
    expect(formula.loadFormulaEngine()).toBe(first);
    await first;
    await formula.loadFormulaEngine();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('can retry a load that failed', async () => {
    let attempts = 0;
    const formula = await facadeWith(() => {
      if (++attempts === 1) throw new Error('chunk failed to load');
      return { typeset: () => ({ ok: true, layout: STUB_LAYOUT }) };
    });
    await expect(formula.loadFormulaEngine()).rejects.toThrow('chunk failed to load');
    expect(formula.isFormulaEngineLoaded()).toBe(false);
    expect(formula.measureFormula('x', 20)).toBeNull();
    await formula.loadFormulaEngine();
    expect(formula.isFormulaEngineLoaded()).toBe(true);
    expect(formula.measureFormula('x', 20)).not.toBeNull();
  });

  it('can retry when the chunk itself did not arrive', async () => {
    let attempts = 0;
    vi.resetModules();
    vi.doMock('../src/formulaMathjax', () => {
      if (++attempts === 1) throw new Error('chunk failed to load');
      return { createFormulaEngine: () => ({ typeset: () => ({ ok: true, layout: STUB_LAYOUT }) }) };
    });
    const formula = await import('../src/formula');
    // The import fails as it stands: these tests give the chunk no address under which to ask for it afresh.
    await expect(formula.loadFormulaEngine()).rejects.toThrow();
    expect(formula.isFormulaEngineLoaded()).toBe(false);
    await formula.loadFormulaEngine();
    expect(formula.measureFormula('x', 20)).not.toBeNull();
    expect(attempts).toBe(2);
  });

  it('typesets a formula once, whatever asks for it and however often', async () => {
    const typeset = vi.fn((latex: string) => (latex.includes('bad') ? { ok: false, error: 'no' } : { ok: true, layout: STUB_LAYOUT }));
    const formula = await facadeWith(() => ({ typeset }));
    await formula.loadFormulaEngine();

    for (let i = 0; i < 5; i++) {
      formula.measureFormula('x', 10 + i);
      formula.formulaError('x');
      formula.formulaSvg('x', 10, 10, '#000');
      formula.paintFormula(asCanvas(new RecordingContext()), ' x ', 10, 10, '#000');
      expect(formula.formulaError('bad')).toBe('no');
      expect(formula.measureFormula('bad\n', 20)).toBeNull();
    }
    expect(typeset.mock.calls).toEqual([['x'], ['bad']]);
  });

  it('keeps a formula set inside a line apart from the same source set by itself', async () => {
    const inline: FormulaLayout = { ...STUB_LAYOUT, width: 1, height: 0.5, baseline: 0.25 };
    const typeset = vi.fn((_latex: string, textStyle?: boolean) => ({ ok: true, layout: textStyle ? inline : STUB_LAYOUT }));
    const formula = await facadeWith(() => ({ typeset }));
    await formula.loadFormulaEngine();

    for (let i = 0; i < 3; i++) {
      expect(formula.measureFormula('x', 20, 'inline')).toEqual({ width: 20, height: 10, baseline: 5 });
      expect(formula.measureFormula(' x ', 20)).toEqual({ width: 40, height: 20, baseline: 15 });
      expect(formula.measureFormula('x', 20, 'display')).toEqual({ width: 40, height: 20, baseline: 15 });
      expect(formula.formulaError('x', 'inline')).toBeNull();
      expect(formula.formulaSvg('x', 10, 10, '#000', 'inline')).toContain('viewBox="0 0 1000 500"');
      expect(formula.formulaSvg('x', 10, 10, '#000')).toContain('viewBox="0 0 2000 1000"');
      expect(formula.paintFormula(asCanvas(new RecordingContext()), 'x', 10, 10, '#000', 'inline')).toBe(true);
    }
    // Each once. By itself a formula is asked of the engine as it always was, with nothing but its source.
    expect(typeset.mock.calls).toEqual([['x', true], ['x']]);
    // A source that begins with a line break is not taken for one set inside a line.
    formula.measureFormula('\nx', 20);
    expect(typeset).toHaveBeenCalledTimes(2);
  });

  it('never hands blank or over-long sources to the engine', async () => {
    const typeset = vi.fn(() => ({ ok: true, layout: STUB_LAYOUT }));
    const formula = await facadeWith(() => ({ typeset }));
    await formula.loadFormulaEngine();
    formula.measureFormula('   ', 20);
    formula.formulaError('x'.repeat(MAX_LATEX_LENGTH + 1));
    formula.measureFormula(` ${'x'.repeat(MAX_LATEX_LENGTH)}`, 20);
    expect(typeset).not.toHaveBeenCalled();
  });

  describe('cache', () => {
    const LIMIT = 300;
    /** What the cache takes for `performance.now()`, in ms. */
    let now = 0;

    beforeEach(() => {
      now = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    type Facade = typeof import('../src/formula');

    /** Asks for `sources` over and over for `seconds`, a frame every 50 ms: a board being repainted. */
    function repaint(formula: Facade, sources: readonly string[], seconds: number): void {
      for (let frame = 0; frame < seconds * 20; frame++) {
        now += 50;
        for (const latex of sources) formula.measureFormula(latex, 20);
      }
    }

    it('keeps a bounded number of formulas beyond those in use, dropping the least recently used', async () => {
      const typeset = vi.fn(() => ({ ok: true, layout: STUB_LAYOUT }));
      const formula = await facadeWith(() => ({ typeset }));
      await formula.loadFormulaEngine();

      for (let i = 0; i < LIMIT; i++) formula.measureFormula(`x_{${i}}`, 20);
      expect(typeset).toHaveBeenCalledTimes(LIMIT);
      // Six seconds on, only x_{0} is still in use, and using it made it the newest.
      repaint(formula, ['x_{0}'], 6);
      expect(typeset).toHaveBeenCalledTimes(LIMIT);

      formula.measureFormula('y', 20);
      expect(typeset).toHaveBeenCalledTimes(LIMIT + 1);
      // x_{1} was the least recently used and is gone; x_{0} and x_{2} are still there.
      formula.measureFormula('x_{0}', 20);
      formula.measureFormula('x_{2}', 20);
      expect(typeset).toHaveBeenCalledTimes(LIMIT + 1);
      formula.measureFormula('x_{1}', 20);
      expect(typeset).toHaveBeenCalledTimes(LIMIT + 2);
    });

    it('bounds the drawing operations it keeps as well, so huge formulas cannot pile up', async () => {
      const huge: FormulaLayout = { ...STUB_LAYOUT, ops: new Array<PathOp>(40_000).fill(STUB_LAYOUT.ops[0] as PathOp) };
      const typeset = vi.fn(() => ({ ok: true, layout: huge }));
      const formula = await facadeWith(() => ({ typeset }));
      await formula.loadFormulaEngine();

      for (const latex of ['a', 'b', 'c']) formula.measureFormula(latex, 20);
      expect(typeset).toHaveBeenCalledTimes(3);
      // Three of them exceed the budget of 100000 operations: once it is out of use, the oldest goes.
      repaint(formula, ['c', 'b'], 6);
      expect(typeset).toHaveBeenCalledTimes(3);
      formula.measureFormula('a', 20);
      expect(typeset).toHaveBeenCalledTimes(4);

      // One formula over the budget on its own is still kept while it is the newest.
      const monster: FormulaLayout = { ...STUB_LAYOUT, ops: new Array<PathOp>(150_000).fill(STUB_LAYOUT.ops[0] as PathOp) };
      typeset.mockReturnValueOnce({ ok: true, layout: monster });
      formula.measureFormula('m', 20);
      repaint(formula, ['m'], 6);
      expect(typeset).toHaveBeenCalledTimes(5);
    });

    it('typesets a board once, however many formulas it shows and however large they are', async () => {
      const large: FormulaLayout = { ...STUB_LAYOUT, ops: new Array<PathOp>(4000).fill(STUB_LAYOUT.ops[0] as PathOp) };
      const typeset = vi.fn((latex: string) => ({ ok: true, layout: latex.startsWith('big') ? large : STUB_LAYOUT }));
      const formula = await facadeWith(() => ({ typeset }));
      await formula.loadFormulaEngine();
      // Three times as many formulas as the cache keeps of those out of use, and twice the operations.
      const board = [
        ...Array.from({ length: 3 * LIMIT }, (_, i) => `x_{${i}}`),
        ...Array.from({ length: 50 }, (_, i) => `big_{${i}}`),
      ];

      repaint(formula, board, 20);
      expect(typeset).toHaveBeenCalledTimes(board.length);

      // Half of it scrolls out of view. What is left is not typeset again, whatever comes and goes meanwhile.
      const inView = board.filter((_, i) => i % 2 === 0);
      for (let second = 0; second < 20; second++) {
        repaint(formula, inView, 1);
        formula.formulaError(`draft ${second}`);
      }
      expect(typeset).toHaveBeenCalledTimes(board.length + 20);
      // What scrolled out was dropped, down to the limits.
      typeset.mockClear();
      repaint(formula, board, 1);
      expect(typeset.mock.calls.length).toBeGreaterThan(board.length / 2 - LIMIT);
      expect(typeset.mock.calls.length).toBeLessThanOrEqual(board.length / 2);
    });

    it('does not age a board that is left alone', async () => {
      const typeset = vi.fn(() => ({ ok: true, layout: STUB_LAYOUT }));
      const formula = await facadeWith(() => ({ typeset }));
      await formula.loadFormulaEngine();
      const board = Array.from({ length: LIMIT + 50 }, (_, i) => `x_{${i}}`);
      repaint(formula, board, 1);
      expect(typeset).toHaveBeenCalledTimes(board.length);

      // After an hour's break, two formulas are pasted and the board is painted again. Then the same after a night.
      for (const [pause, pasted] of [[3_600_000, ['p', 'q']], [36_000_000, ['r', 's']]] as const) {
        now += pause;
        for (const latex of pasted) formula.measureFormula(latex, 20);
        repaint(formula, [...board, ...pasted], 0.05);
      }
      expect(typeset).toHaveBeenCalledTimes(board.length + 4);
    });
  });

  it('paints text, clips and unbalanced clip lists without disturbing the context', async () => {
    const layout: FormulaLayout = {
      width: 2,
      height: 1,
      baseline: 0.75,
      paths: ['M0 0H2000V1000H0Z'],
      ops: [
        { kind: 'unclip' },
        { kind: 'clip', x: 0, y: 0, width: 1000, height: 1000 },
        { ...(STUB_LAYOUT.ops[0] as PathOp), fill: 'red' },
        { kind: 'clip', x: 500, y: 0, width: 1000, height: 500 },
        { ...(STUB_LAYOUT.ops[0] as PathOp), fill: 'none', stroke: 'currentColor', strokeWidth: 10, dash: [5, 5], lineCap: 'round', lineJoin: 'round' },
        { kind: 'unclip' },
        { kind: 'text', text: 'ab', matrix: [1, 0, 0, 1, 100, 800], fill: 'currentColor', size: 500, width: 700, family: 'sans', bold: true, italic: true },
        { kind: 'text', text: 'unpainted', matrix: [1, 0, 0, 1, 0, 0], fill: 'none', size: 500, width: 700, family: 'serif', bold: false, italic: false },
      ],
    };
    const formula = await facadeWith(() => ({ typeset: () => ({ ok: true, layout }) }));
    await formula.loadFormulaEngine();

    const ctx = new RecordingContext();
    const before = ctx.snapshot();
    expect(formula.paintFormula(asCanvas(ctx), 'x', 200, 100, 'blue')).toBe(true);
    expect(ctx.snapshot()).toBe(before);

    expect(ctx.calls).toHaveLength(3);
    const [fill, stroke, text] = ctx.calls;
    expect(fill.state.fillStyle).toBe('red');
    expect(fill.bounds).toEqual([0, 0, 100, 100]);
    expect(stroke.kind).toBe('stroke');
    expect(stroke.state.strokeStyle).toBe('blue');
    expect(stroke.state.lineDash).toEqual([5, 5]);
    expect(stroke.state.lineCap).toBe('round');
    expect(stroke.state.lineJoin).toBe('round');
    expect(stroke.bounds).toEqual([50, 0, 100, 50]);
    expect(text.state.font).toBe('italic bold 500px PingFang SC, Hiragino Sans GB, Microsoft YaHei, Noto Sans CJK SC, sans-serif');
    expect(text.state.fillStyle).toBe('blue');
    expect(text.state.clip).toEqual([0, 0, 100, 100]);
    // Two fake glyphs of 250 units, stretched to the 700 the layout reserved.
    expect(text.bounds![0]).toBeCloseTo(10, 9);
    expect(text.bounds![2]).toBeCloseTo(80, 9);

    const svg = formula.formulaSvg('x', 200, 100, 'blue')!;
    const root = parseXml(svg);
    expect(svg.match(/<svg/g)).toHaveLength(3);
    expect(svg).toContain(' fill="none" font-family=');
    expect(svg).toContain('<svg x="500" y="0" width="1000" height="500" viewBox="500 0 1000 500">');
    expect(svg).toContain('stroke-width="10" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="5 5"');
    expect(svg).toContain('font-style="italic" font-weight="bold" textLength="700" lengthAdjust="spacingAndGlyphs">ab</text>');
    expect(allElements(root).map((element) => element.name)).toEqual(['svg', 'g', 'svg', 'path', 'svg', 'path', 'text', 'text']);
  });

  it('draws a mark that takes no room as the font has it, not squeezed to nothing', async () => {
    const mark: TextOp = { kind: 'text', text: '\u0323', matrix: [1, 0, 0, 1, 500, 800], fill: 'currentColor', size: 500, width: 0, family: 'serif', bold: false, italic: false };
    const formula = await facadeWith(() => ({ typeset: () => ({ ok: true, layout: { ...STUB_LAYOUT, ops: [mark, { ...mark, text: 'ab', width: 700 }] } }) }));
    await formula.loadFormulaEngine();

    const ctx = new RecordingContext();
    expect(formula.paintFormula(asCanvas(ctx), 'x', 200, 100, 'blue')).toBe(true);
    const [dot, stretched] = ctx.calls;
    // Fake glyphs are 250 units wide. The mark keeps that; the two letters are stretched from 500 to 700.
    expect(dot.bounds![2] - dot.bounds![0]).toBeCloseTo(25, 9);
    expect(stretched.bounds![2] - stretched.bounds![0]).toBeCloseTo(70, 9);

    const texts = allElements(parseXml(formula.formulaSvg('x', 200, 100, 'blue')!)).filter((element) => element.name === 'text');
    expect(texts.map((text) => [text.attributes.get('textLength'), text.attributes.get('lengthAdjust')])).toEqual([
      [undefined, undefined],
      ['700', 'spacingAndGlyphs'],
    ]);
  });

  it('finds the address a bundler wrote into the import of a chunk', () => {
    // As Vite builds it, as its dev server serves it, and as it runs under these tests.
    expect(importUrl('()=>et(()=>import(`./formulaMathjax-DgYvg6zW.js`),[])', 'tauri://localhost/assets/index-B_RJJfL_.js')).toBe(
      'tauri://localhost/assets/formulaMathjax-DgYvg6zW.js',
    );
    expect(importUrl('() => import("/src/formulaMathjax.ts?t=1")', 'http://localhost:1420/src/formula.ts')).toBe(
      'http://localhost:1420/src/formulaMathjax.ts?t=1',
    );
    expect(importUrl("()=>__vite_ssr_dynamic_import__('/src/formulaMathjax.ts')", 'file:///src/formula.ts')).toBeNull();
    // Nothing that is not plainly one address.
    for (const source of ['()=>load()', '()=>import(name)', '()=>import(`./${name}.js`)', '()=>import("a"+b)', '()=>reimport("./a.js")']) {
      expect(importUrl(source, 'http://localhost/')).toBeNull();
    }
    expect(importUrl('()=>import("./a.js")', 'not an address')).toBeNull();
  });
});

it('reports the engine as loaded once loadFormulaEngine has resolved', () => {
  expect(isFormulaEngineLoaded()).toBe(true);
});
