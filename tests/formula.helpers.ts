import type { Matrix } from '../src/formula';

const R = String.raw;

// --------------------------------------------------------------------- corpus

/** LaTeX every engine candidate was judged on: `[label, source]`. */
export const CORPUS_VALID: readonly (readonly [string, string])[] = [
  ['quadratic', R`x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}`],
  ['sum-int', R`\sum_{i=1}^{n} i^2 = \int_0^\infty e^{-x^2}\,\mathrm{d}x \quad \lim_{x\to 0}\frac{\sin x}{x}`],
  ['align', R`\begin{align} a &= b + c \\ d &= e \end{align}`],
  ['align*', R`\begin{align*} a &= b + c \\ d &= e \end{align*}`],
  ['aligned', R`\begin{aligned} a &= b + c \\ d &= e \end{aligned}`],
  ['gather', R`\begin{gather} a = b \\ c = d \end{gather}`],
  ['split', R`\begin{equation}\begin{split} a &= b \\ &= c \end{split}\end{equation}`],
  ['multline', R`\begin{multline} a + b + c \\ + d + e \end{multline}`],
  ['cases', R`f(x) = \begin{cases} 1 & x > 0 \\ 0 & \text{otherwise} \end{cases}`],
  ['pmatrix', R`\begin{pmatrix} a & b \\ c & d \end{pmatrix}`],
  ['bmatrix', R`\begin{bmatrix} 1 & 0 \\ 0 & 1 \end{bmatrix}`],
  ['vmatrix', R`\begin{vmatrix} a & b \\ c & d \end{vmatrix}`],
  ['smallmatrix', R`\left(\begin{smallmatrix} a & b \\ c & d \end{smallmatrix}\right)`],
  ['array', R`\begin{array}{c|cc} 1 & 2 & 3 \\ \hline 4 & 5 & 6 \end{array}`],
  ['text-cjk', R`\text{速度} = \frac{\text{距离}}{\text{时间}}`],
  ['raw-cjk', R`速度 = v \cdot 时间`],
  ['mathbb', R`\mathbb{R}^n \subset \mathbb{C}`],
  ['mathcal', R`\mathcal{L} = \mathcal{O}(n)`],
  ['mathfrak', R`\mathfrak{g} \oplus \mathfrak{h}`],
  ['mathscr', R`\mathscr{F}`],
  ['boldsymbol', R`\boldsymbol{\alpha} + \mathbf{x} + \bm{y}`],
  ['operatorname', R`\operatorname{argmax}_x f(x)`],
  ['braces', R`\overbrace{a+b}^{n} + \underbrace{c+d}_{m}`],
  ['xarrow', R`A \xrightarrow{f} B \xleftarrow[g]{h} C`],
  ['binom', R`\binom{n}{k} = \frac{n!}{k!(n-k)!}`],
  ['color', R`\color{red}{x} + \textcolor{blue}{y}`],
  ['cancel', R`\cancel{x} + \bcancel{y}`],
  ['mhchem', R`\ce{2H2 + O2 -> 2H2O}`],
  ['tag', R`E = mc^2 \tag{1}`],
  ['newcommand', R`\newcommand{\R}{\mathbb{R}} \R^2`],
  ['def', R`\def\foo{x^2} \foo + \foo`],
  ['braket', R`\bra{\psi}\ket{\phi} = \braket{\psi|\phi}`],
  ['physics', R`\dv{f}{x} + \pdv{f}{y}`],
  ['substack', R`\sum_{\substack{i<n \\ j<m}} a_{ij}`],
  ['left-right', R`\left\{ \frac{a}{b} \right. \quad \left\langle x \middle| y \right\rangle`],
  ['accents', R`\hat{x} + \vec{v} + \overrightarrow{AB} + \widetilde{abc} + \bar{z} + \dot{q}`],
  ['not', R`a \not\in B, \; a \neq b, \; a \nleq b`],
  ['bigops', R`\iint_D \oint_C \prod_{i} \bigcup_{j} \bigoplus_k`],
  ['greek', R`\alpha\beta\gamma\Gamma\Delta\hbar\ell\partial\nabla\varepsilon\vartheta`],
  ['sqrt-n', R`\sqrt[3]{x^2+y^2}`],
  ['cfrac', R`\cfrac{1}{1+\cfrac{1}{1+x}}`],
  ['boxed', R`\boxed{E=mc^2}`],
  ['CD', R`\begin{CD} A @>a>> B \\ @VVbV @VVcV \\ C @>>d> D \end{CD}`],
  ['unicode', R`x ≤ y ∈ ℝ → ∞`],
  ['mathrm-text', R`\mathrm{Var}(X) = \mathsf{E}[X^2] - \mathtt{mean}^2 \textbf{ bold} \textit{ it}`],
  ['sizes', R`\Bigg( \bigg( \Big( \big( x \big) \Big) \bigg) \Bigg)`],
  ['prime', R`f'(x) + f''(x) + x^{2^{3^4}}`],
  ['phantom', R`a \phantom{b} c \hspace{1em} d \; e \! f`],
  ['stackrel', R`a \stackrel{\text{def}}{=} b \overset{!}{=} c \underset{x}{\min}`],
  ['displaystyle', R`\displaystyle\frac{a}{b} \textstyle\frac{a}{b} \dfrac{a}{b} \tfrac{a}{b}`],
  ['long', R`\zeta(s) = \sum_{n=1}^\infty \frac{1}{n^s} = \prod_{p \text{ prime}} \frac{1}{1-p^{-s}}`],
];

/** Corpus entries that must come back as an error. */
export const CORPUS_INVALID: readonly (readonly [string, string])[] = [
  ['unclosed-brace', R`\frac{1}{`],
  ['undefined-cmd', R`\undefinedcmd{x}`],
  ['unknown-env', R`\begin{foo} x \end{foo}`],
  ['dangling-sup', R`x^`],
  ['extra-brace', R`x } y`],
  ['misplaced-amp', R`a & b`],
  ['left-no-right', R`\left( x`],
  ['double-sup', R`x^2^3`],
  ['env-mismatch', R`\begin{pmatrix} a \end{bmatrix}`],
];

/**
 * Valid corpus entries this engine rejects on purpose, with the reason.
 * Both report "undefined command" instead of typesetting.
 */
export const CORPUS_EXCLUDED: Readonly<Record<string, string>> = {
  mhchem: 'the mhchem package draws its arrows from a font extension the TeX font does not have',
  physics: 'the physics package redefines standard commands such as \\div, so it is not enabled',
};

/** Constructs the corpus does not reach but the display list must carry. */
export const EXTRA_VALID: readonly (readonly [string, string])[] = [
  ['dashed-rules', R`\begin{array}{|c:c|} \hline 1 & 2 \\ \hdashline 3 & 4 \\ \hline \end{array}`],
  ['cancelto', R`\cancel{abc} \xcancel{def} \cancelto{0}{x}`],
  ['enclose', R`\enclose{circle}{x} \enclose{roundedbox}{y} \enclose{radical}{z} \enclose{longdiv}{w} \enclose{updiagonalarrow}{q}`],
  ['bbox', R`\bbox[5px, border: 2px solid red]{x} \bbox[yellow]{y} \bbox[2px, border: 1px dashed blue]{z} \bbox[2px, border: 2px dotted green]{w}`],
  ['boxes', R`\fbox{abc} \colorbox{yellow}{x} \fcolorbox{red}{blue}{y}`],
  ['rules', R`\underline{x} \overline{y} \rule{1em}{2pt} \widehat{xyz} \overleftrightarrow{AB}`],
  ['tall-delimiters', R`\left\lceil \frac{\frac{a}{b}}{\frac{c}{d}} \right\rfloor \left\| \begin{matrix} a\\b\\c\\d\\e \end{matrix} \right\|`],
  ['long-arrows', R`\xleftrightarrow{abcdefghijk} \xRightarrow[below]{above} \xtwoheadrightarrow{abc}`],
  ['wide-brace', R`\overbrace{aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}^{n} \sqrt[n]{\sum_{i=1}^{\infty} x_i}`],
  ['text-fonts', R`\textbf{速度} \textit{速度} \mathsf{速} \texttt{速} \text{é Привет €}`],
  ['line-breaks', R`a \\ b \\ c`],
  ['tags-in-align', R`\begin{align} a &= b \tag{1} \\ c &= d \tag*{x} \label{eq} \\ e &= f \notag \end{align}`],
  ['packages', R`\celsius \ohm \upalpha \Upgamma \centernot\implies \xlongequal{a} \underbracket{x} \prescript{a}{b}{X} \coloneqq`],
];

// ------------------------------------------------------------------------ xml

export interface XmlElement {
  name: string;
  attributes: Map<string, string>;
  children: (XmlElement | string)[];
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const XML_FORBIDDEN = /[^\t\n\r\x20-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;

/**
 * Parses the XML subset an inert SVG needs: elements, double-quoted
 * attributes and text, with predefined and numeric character references.
 * Throws on everything else (comments, CDATA, processing instructions,
 * doctypes, stray `<`, `>` or `&`, duplicate attributes, mismatched tags),
 * which makes it a well-formedness check that errs on the strict side.
 */
export function parseXml(source: string): XmlElement {
  let at = 0;
  const fail = (what: string): never => {
    throw new Error(`${what} at offset ${at}: ${JSON.stringify(source.slice(at, at + 40))}`);
  };
  const take = (pattern: RegExp): string | null => {
    pattern.lastIndex = at;
    const match = pattern.exec(source);
    if (!match) return null;
    at += match[0].length;
    return match[0];
  };
  const decode = (raw: string): string => {
    if (/[<>]/.test(raw)) fail('unescaped angle bracket');
    const text = raw.replace(/&([^;&]*);?/g, (whole, body: string) => {
      const code = /^#x([0-9a-f]+)$/i.exec(body) ?? /^#([0-9]+)$/.exec(body);
      if (!whole.endsWith(';') || !(code || body in XML_ENTITIES)) fail(`bad reference ${whole}`);
      return code ? String.fromCodePoint(parseInt(code[1], body[1] === 'x' ? 16 : 10)) : XML_ENTITIES[body];
    });
    if (XML_FORBIDDEN.test(text)) fail('character XML cannot contain');
    return text;
  };

  const element = (): XmlElement => {
    if (!take(/</y)) fail('expected an element');
    const name = take(/[A-Za-z_][\w.:-]*/y) ?? fail('expected an element name');
    const attributes = new Map<string, string>();
    for (;;) {
      const space = take(/\s+/y);
      if (take(/\/>/y)) return { name, attributes, children: [] };
      if (take(/>/y)) break;
      if (!space) fail('expected whitespace before an attribute');
      const key = take(/[A-Za-z_][\w.:-]*/y) ?? fail('expected an attribute name');
      if (attributes.has(key)) fail(`duplicate attribute ${key}`);
      const value = take(/="[^"]*"/y) ?? fail('expected ="value"');
      attributes.set(key, decode(value.slice(2, -1)));
    }
    const children: (XmlElement | string)[] = [];
    for (;;) {
      const text = take(/[^<]+/y);
      if (text) children.push(decode(text));
      if (take(/<\//y)) {
        if (take(/[A-Za-z_][\w.:-]*/y) !== name || !take(/\s*>/y)) fail(`expected </${name}>`);
        return { name, attributes, children };
      }
      if (at >= source.length) fail(`missing </${name}>`);
      children.push(element());
    }
  };

  const root = element();
  if (at !== source.length) fail('content after the root element');
  return root;
}

/** Every element of a tree, parents before children. */
export function allElements(root: XmlElement): XmlElement[] {
  return [root, ...root.children.flatMap((child) => (typeof child === 'string' ? [] : allElements(child)))];
}

// ------------------------------------------------------------------- geometry

/** `[minX, minY, maxX, maxY]`. */
export type Box = [number, number, number, number];

const EMPTY_BOX: Box = [Infinity, Infinity, -Infinity, -Infinity];

export function unionBox(a: Box, b: Box): Box {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function intersectBox(a: Box, b: Box): Box {
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

function isEmptyBox(box: Box): boolean {
  return !(box[0] <= box[2] && box[1] <= box[3]);
}

type Point = [number, number];

function applyMatrix(m: Matrix, [x, y]: Point): Point {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function multiplyMatrix(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

/** Parameters in (0, 1) where one coordinate of a cubic Bezier turns around. */
function cubicTurns(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const roots =
    Math.abs(a) < 1e-12
      ? Math.abs(b) < 1e-12
        ? []
        : [-c / b]
      : [1, -1].map((sign) => (-b + sign * Math.sqrt(Math.max(b * b - 4 * a * c, 0))) / (2 * a));
  return roots.filter((t) => t > 0 && t < 1);
}

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

const PATH_TOKEN = /[MLHVCSQTAZ]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

/** An SVG elliptical arc as cubic Bezier curves `[control, control, end]` of at most a quarter turn each. */
function arcToCubics(from: Point, rx: number, ry: number, degrees: number, large: boolean, sweep: boolean, to: Point): Point[][] {
  if (rx === 0 || ry === 0 || (from[0] === to[0] && from[1] === to[1])) return [[from, to, to]];
  const phi = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const [hx, hy] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2];
  const [x1, y1] = [cos * hx + sin * hy, -sin * hx + cos * hy];
  // Radii too small to span the end points grow until they do.
  const grow = Math.max(Math.sqrt((x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)), 1);
  const [a, b] = [Math.abs(rx) * grow, Math.abs(ry) * grow];
  const rest = Math.max(a * a * b * b - a * a * y1 * y1 - b * b * x1 * x1, 0);
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(rest / (a * a * y1 * y1 + b * b * x1 * x1));
  const [cx1, cy1] = [(factor * a * y1) / b, (-factor * b * x1) / a];
  const centre: Point = [cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2, sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2];
  const start = Math.atan2((y1 - cy1) / b, (x1 - cx1) / a);
  let turn = Math.atan2((-y1 - cy1) / b, (-x1 - cx1) / a) - start;
  if (sweep && turn < 0) turn += 2 * Math.PI;
  if (!sweep && turn > 0) turn -= 2 * Math.PI;

  const pieces = Math.max(Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-9), 1);
  const step = turn / pieces;
  const handle = (4 / 3) * Math.tan(step / 4);
  const onEllipse = (x: number, y: number): Point => [centre[0] + a * x * cos - b * y * sin, centre[1] + a * x * sin + b * y * cos];
  const cubics: Point[][] = [];
  for (let i = 0; i < pieces; i++) {
    const [t1, t2] = [start + i * step, start + (i + 1) * step];
    cubics.push([
      onEllipse(Math.cos(t1) - handle * Math.sin(t1), Math.sin(t1) + handle * Math.cos(t1)),
      onEllipse(Math.cos(t2) + handle * Math.sin(t2), Math.sin(t2) - handle * Math.cos(t2)),
      i === pieces - 1 ? to : onEllipse(Math.cos(t2), Math.sin(t2)),
    ]);
  }
  return cubics;
}

/**
 * Bounds of SVG path data after `matrix`: exact for lines and Bezier curves,
 * within a few 1e-4 of the radii for arcs. Every segment must name its
 * command, as MathJax and the engine write them. Returns null for a path
 * without segments.
 */
export function pathBounds(data: string, matrix: Matrix): Box | null {
  const tokens = data.match(PATH_TOKEN) ?? [];
  let box = EMPTY_BOX;
  let at = 0;
  let current: Point = [0, 0];
  let start: Point = [0, 0];
  /** Control point to reflect for S and T. */
  let reflect: Point | null = null;
  const number = (): number => {
    const value = Number(tokens[at++]);
    if (!Number.isFinite(value)) throw new Error(`bad path data near token ${at}: ${data.slice(0, 80)}`);
    return value;
  };
  const cover = (...points: Point[]): void => {
    for (const [x, y] of points) box = unionBox(box, [x, y, x, y]);
  };
  const cubic = (c1: Point, c2: Point, end: Point): void => {
    const [p0, p1, p2, p3] = [current, c1, c2, end].map((point) => applyMatrix(matrix, point));
    cover(p0, p3);
    for (const axis of [0, 1]) {
      for (const t of cubicTurns(p0[axis], p1[axis], p2[axis], p3[axis])) {
        cover([cubicAt(p0[0], p1[0], p2[0], p3[0], t), cubicAt(p0[1], p1[1], p2[1], p3[1], t)]);
      }
    }
  };
  const line = (end: Point): void => cover(applyMatrix(matrix, current), applyMatrix(matrix, end));

  while (at < tokens.length) {
    const command = tokens[at++];
    if (!/^[A-Za-z]$/.test(command)) throw new Error(`path data needs explicit commands: ${data.slice(0, 80)}`);
    const relative = command === command.toLowerCase();
    const point = (): Point => {
      const [x, y] = [number(), number()];
      return relative ? [current[0] + x, current[1] + y] : [x, y];
    };
    let nextReflect: Point | null = null;
    switch (command.toUpperCase()) {
      case 'M':
        current = start = point();
        break;
      case 'L': {
        const end = point();
        line(end);
        current = end;
        break;
      }
      case 'H': {
        const x = number();
        const end: Point = [relative ? current[0] + x : x, current[1]];
        line(end);
        current = end;
        break;
      }
      case 'V': {
        const y = number();
        const end: Point = [current[0], relative ? current[1] + y : y];
        line(end);
        current = end;
        break;
      }
      case 'C':
      case 'S': {
        const c1: Point =
          command.toUpperCase() === 'C' ? point() : reflect ? [2 * current[0] - reflect[0], 2 * current[1] - reflect[1]] : current;
        const c2 = point();
        const end = point();
        cubic(c1, c2, end);
        nextReflect = c2;
        current = end;
        break;
      }
      case 'Q':
      case 'T': {
        const q: Point =
          command.toUpperCase() === 'Q' ? point() : reflect ? [2 * current[0] - reflect[0], 2 * current[1] - reflect[1]] : current;
        const end = point();
        // The same curve as a cubic.
        const third = (a: Point, b: Point): Point => [a[0] + (2 * (b[0] - a[0])) / 3, a[1] + (2 * (b[1] - a[1])) / 3];
        cubic(third(current, q), third(end, q), end);
        nextReflect = q;
        current = end;
        break;
      }
      case 'A': {
        const [rx, ry, degrees, large, sweep] = [number(), number(), number(), number(), number()];
        const end = point();
        for (const [c1, c2, to] of arcToCubics(current, rx, ry, degrees, large !== 0, sweep !== 0, end)) {
          cubic(c1, c2, to);
          current = to;
        }
        current = end;
        break;
      }
      case 'Z':
        line(start);
        current = start;
        break;
    }
    reflect = nextReflect;
  }
  return isEmptyBox(box) ? null : box;
}

/** True for paths whose corners are all right angles or that have no corner at all. */
function hasOnlySquareCorners(data: string): boolean {
  return /^[MHVZ\d\s.,+-]*$/i.test(data) || /^M[^A-Za-z]*L[^A-Za-z]*$/.test(data) || /^[MAHVZ\d\s.,+-]*$/i.test(data);
}

// --------------------------------------------------------------------- canvas

/** Stand-in for the browser's `Path2D`, which node lacks: remembers what it was made from. */
export class FakePath2D {
  readonly rects: Box[] = [];
  constructor(readonly data: string = '') {}
  rect(x: number, y: number, width: number, height: number): void {
    this.rects.push([x, y, x + width, y + height]);
  }
}

interface ContextState {
  transform: Matrix;
  globalAlpha: number;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  lineDash: number[];
  lineDashOffset: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  direction: string;
  /** Device-space clip region, or null when nothing clips. */
  clip: Box | null;
}

export interface PaintCall {
  kind: 'fill' | 'stroke' | 'text' | 'image';
  state: ContextState;
  /** Path data or text; empty for an image. */
  subject: string;
  /** Device-space bounds of what reached the canvas, or null if the clip removed all of it. */
  bounds: Box | null;
  /** For an image: the canvas it was copied from, and the part of it that was copied. */
  source?: { canvas: FakeCanvas; box: Box };
}

/** Stand-in for a canvas element: a size and one recording context. Resizing wipes it, as on a real canvas. */
export class FakeCanvas {
  readonly context: RecordingContext;
  private size: [number, number];

  constructor(width = 300, height = 150) {
    this.size = [width, height];
    this.context = new RecordingContext(this);
  }

  get width(): number {
    return this.size[0];
  }
  set width(value: number) {
    this.size = [value, this.size[1]];
    this.context.reset();
  }
  get height(): number {
    return this.size[1];
  }
  set height(value: number) {
    this.size = [this.size[0], value];
    this.context.reset();
  }

  getContext(): RecordingContext {
    return this.context;
  }
}

/** Fake glyph metrics: 1em per CJK character, 0.5em for anything else. */
function fakeTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) width += /[\u{2E80}-\u{9FFF}\u{F900}-\u{FAFF}\u{FF00}-\u{FFEF}]/u.test(char) ? 1 : 0.5;
  return width * fontSize;
}

const INITIAL_STATE: ContextState = {
  transform: [1, 0, 0, 1, 0, 0],
  globalAlpha: 1,
  fillStyle: '#000000',
  strokeStyle: '#000000',
  lineWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  miterLimit: 10,
  lineDash: [],
  lineDashOffset: 0,
  font: '10px sans-serif',
  textAlign: 'start',
  textBaseline: 'alphabetic',
  direction: 'inherit',
  clip: null,
};

/**
 * A 2D context that records what is painted and where. It implements only
 * what a painter may use without disturbing its caller: no current-path
 * methods, so touching the caller's path fails loudly.
 */
export class RecordingContext {
  readonly calls: PaintCall[] = [];
  /** Device-space rectangles wiped with `clearRect`, in order. */
  readonly cleared: Box[] = [];
  private stack: ContextState[] = [];
  private state: ContextState = { ...INITIAL_STATE };

  /** `canvas` is what the context belongs to; a context made on its own has none. */
  constructor(readonly canvas?: FakeCanvas) {}

  /** What resizing the canvas does: everything painted and every setting is gone. */
  reset(): void {
    this.calls.length = 0;
    this.cleared.length = 0;
    this.stack = [];
    this.state = { ...INITIAL_STATE };
  }

  get globalAlpha(): number {
    return this.state.globalAlpha;
  }
  set globalAlpha(value: number) {
    this.state.globalAlpha = value;
  }
  get direction(): string {
    return this.state.direction;
  }
  set direction(value: string) {
    this.state.direction = value;
  }

  /** Everything `save()` covers plus the depth of the save stack, for before/after comparison. */
  snapshot(): string {
    return JSON.stringify([this.state, this.stack.length]);
  }

  get fillStyle(): string {
    return this.state.fillStyle;
  }
  set fillStyle(value: string) {
    this.state.fillStyle = value;
  }
  get strokeStyle(): string {
    return this.state.strokeStyle;
  }
  set strokeStyle(value: string) {
    this.state.strokeStyle = value;
  }
  get lineWidth(): number {
    return this.state.lineWidth;
  }
  set lineWidth(value: number) {
    this.state.lineWidth = value;
  }
  get lineCap(): string {
    return this.state.lineCap;
  }
  set lineCap(value: string) {
    this.state.lineCap = value;
  }
  get lineJoin(): string {
    return this.state.lineJoin;
  }
  set lineJoin(value: string) {
    this.state.lineJoin = value;
  }
  get miterLimit(): number {
    return this.state.miterLimit;
  }
  set miterLimit(value: number) {
    this.state.miterLimit = value;
  }
  get lineDashOffset(): number {
    return this.state.lineDashOffset;
  }
  set lineDashOffset(value: number) {
    this.state.lineDashOffset = value;
  }
  get font(): string {
    return this.state.font;
  }
  set font(value: string) {
    this.state.font = value;
  }
  get textAlign(): string {
    return this.state.textAlign;
  }
  set textAlign(value: string) {
    this.state.textAlign = value;
  }
  get textBaseline(): string {
    return this.state.textBaseline;
  }
  set textBaseline(value: string) {
    this.state.textBaseline = value;
  }

  setLineDash(segments: number[]): void {
    this.state.lineDash = [...segments];
  }
  getLineDash(): number[] {
    return [...this.state.lineDash];
  }

  save(): void {
    this.stack.push({ ...this.state, lineDash: [...this.state.lineDash] });
  }
  restore(): void {
    const state = this.stack.pop();
    if (!state) throw new Error('restore() without a matching save()');
    this.state = state;
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    if (![a, b, c, d, e, f].every(Number.isFinite)) throw new Error('non-finite transform');
    this.state.transform = multiplyMatrix(this.state.transform, [a, b, c, d, e, f]);
  }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    if (![a, b, c, d, e, f].every(Number.isFinite)) throw new Error('non-finite transform');
    this.state.transform = [a, b, c, d, e, f];
  }
  getTransform(): { a: number; b: number; c: number; d: number; e: number; f: number } {
    const [a, b, c, d, e, f] = this.state.transform;
    return { a, b, c, d, e, f };
  }
  scale(x: number, y: number): void {
    this.transform(x, 0, 0, y, 0, 0);
  }
  translate(x: number, y: number): void {
    this.transform(1, 0, 0, 1, x, y);
  }

  private record(kind: PaintCall['kind'], subject: string, bounds: Box | null): void {
    const { clip } = this.state;
    const visible = bounds && clip ? intersectBox(bounds, clip) : bounds;
    this.calls.push({
      kind,
      subject,
      state: { ...this.state, lineDash: [...this.state.lineDash] },
      bounds: visible && !isEmptyBox(visible) ? visible : null,
    });
  }

  fill(path: FakePath2D): void {
    this.record('fill', path.data, pathBounds(path.data, this.state.transform));
  }

  stroke(path: FakePath2D): void {
    const { transform: m, lineWidth, lineJoin, lineCap, miterLimit } = this.state;
    const bounds = pathBounds(path.data, m);
    if (!bounds) return this.record('stroke', path.data, null);
    // How far the stroke reaches beyond the outline, in outline units: half
    // the width, more at a sharp miter join or the corner of a square cap.
    const spread =
      lineJoin === 'miter' && !hasOnlySquareCorners(path.data) ? miterLimit : lineCap === 'square' ? Math.SQRT2 : 1;
    const reach = (lineWidth / 2) * spread;
    const [dx, dy] = [reach * Math.hypot(m[0], m[2]), reach * Math.hypot(m[1], m[3])];
    this.record('stroke', path.data, [bounds[0] - dx, bounds[1] - dy, bounds[2] + dx, bounds[3] + dy]);
  }

  clip(path: FakePath2D): void {
    let region = EMPTY_BOX;
    for (const [x1, y1, x2, y2] of path.rects) {
      for (const corner of [[x1, y1], [x2, y1], [x1, y2], [x2, y2]] as Point[]) {
        const [x, y] = applyMatrix(this.state.transform, corner);
        region = unionBox(region, [x, y, x, y]);
      }
    }
    this.state.clip = this.state.clip ? intersectBox(this.state.clip, region) : region;
  }

  /** Device-space bounds of a rectangle given in the current coordinates. */
  private deviceBox(x: number, y: number, width: number, height: number): Box {
    let box = EMPTY_BOX;
    for (const corner of [[x, y], [x + width, y], [x, y + height], [x + width, y + height]] as Point[]) {
      const [px, py] = applyMatrix(this.state.transform, corner);
      box = unionBox(box, [px, py, px, py]);
    }
    return box;
  }

  /** Forgets every call whose ink lies inside the wiped rectangle. */
  clearRect(x: number, y: number, width: number, height: number): void {
    const [x1, y1, x2, y2] = this.deviceBox(x, y, width, height);
    this.cleared.push([x1, y1, x2, y2]);
    const kept = this.calls.filter(({ bounds: b }) => b && !(b[0] >= x1 && b[1] >= y1 && b[2] <= x2 && b[3] <= y2));
    this.calls.splice(0, this.calls.length, ...kept);
  }

  /** Only the nine-argument form: a part of a canvas copied to a rectangle. */
  drawImage(image: FakeCanvas, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void {
    this.record('image', '', this.deviceBox(dx, dy, dw, dh));
    this.calls[this.calls.length - 1].source = { canvas: image, box: [sx, sy, sx + sw, sy + sh] };
  }

  private fontSize(): number {
    const size = /(\d+(?:\.\d+)?)px/.exec(this.state.font);
    if (!size) throw new Error(`font without a px size: ${this.state.font}`);
    return Number(size[1]);
  }

  measureText(text: string): { width: number } {
    return { width: fakeTextWidth(text, this.fontSize()) };
  }

  /** Text counts as the box MathJax assumes for it: 0.75em above the baseline, 0.2em below. */
  fillText(text: string, x: number, y: number): void {
    const size = this.fontSize();
    const width = fakeTextWidth(text, size);
    let bounds = EMPTY_BOX;
    for (const corner of [[x, y - 0.75 * size], [x + width, y - 0.75 * size], [x, y + 0.2 * size], [x + width, y + 0.2 * size]] as Point[]) {
      const [px, py] = applyMatrix(this.state.transform, corner);
      bounds = unionBox(bounds, [px, py, px, py]);
    }
    this.record('text', text, bounds);
  }
}

/** Union of everything a context painted, or null if it painted nothing visible. */
export function paintedBounds(ctx: RecordingContext): Box | null {
  let box = EMPTY_BOX;
  for (const call of ctx.calls) if (call.bounds) box = unionBox(box, call.bounds);
  return isEmptyBox(box) ? null : box;
}

// ----------------------------------------------------------------------- heap

/** As much of node's `process` as measuring the heap takes; the project compiles without node's typings. */
interface NodeProcess {
  memoryUsage(): { heapUsed: number };
  getBuiltinModule?(id: string): unknown;
}

/**
 * Bytes of heap in use after a full garbage collection, or null where node
 * cannot be made to run one. Collections are switched on at run time, so the
 * tests need no flag.
 */
export function heapUsed(): number | null {
  const node = (globalThis as { process?: NodeProcess }).process;
  const v8 = node?.getBuiltinModule?.('node:v8') as { setFlagsFromString(flags: string): void } | undefined;
  const vm = node?.getBuiltinModule?.('node:vm') as { runInNewContext(code: string): unknown } | undefined;
  if (!node || !v8 || !vm) return null;
  v8.setFlagsFromString('--expose-gc');
  const collect = vm.runInNewContext('gc');
  if (typeof collect !== 'function') return null;
  collect();
  collect();
  return node.memoryUsage().heapUsed;
}
