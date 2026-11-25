/**
 * Math formulas: LaTeX source in, a typeset picture out. One layout per
 * formula serves every use: painting on a canvas, an SVG for exports, and
 * measuring.
 *
 * The typesetter (MathJax) is large, so it lives in `formulaMathjax.ts` and
 * is fetched on first use. Until `loadFormulaEngine()` resolves, every
 * formula reports as unavailable; afterwards everything here is synchronous.
 * This file defines the layout data the engine produces, and consumes it.
 */

/** Longest LaTeX source accepted; longer input is reported as an error. */
export const MAX_LATEX_LENGTH = 4000;

/** Size of a typeset formula in px. `baseline` is measured from the top of the box. */
export interface FormulaMetrics {
  width: number;
  height: number;
  baseline: number;
}

// --------------------------------------------------------------------- layout

/** Display-list units per em of the formula's font size. */
export const UNITS_PER_EM = 1000;

/** Affine transform `[a, b, c, d, e, f]`, as taken by `ctx.transform()` and SVG `matrix()`. */
export type Matrix = readonly [number, number, number, number, number, number];

/** A CSS colour, `NO_PAINT`, or `OWN_PAINT` for the colour the formula is painted in. */
export type Paint = string;
export const NO_PAINT = 'none';
export const OWN_PAINT = 'currentColor';

/** An outline, filled and then stroked. */
export interface PathOp {
  kind: 'path';
  /** Index into `FormulaLayout.paths`. */
  path: number;
  /** Maps the outline's coordinates to the layout box. The stroke is laid out before it applies. */
  matrix: Matrix;
  fill: Paint;
  stroke: Paint;
  /** 0 for no stroke. */
  strokeWidth: number;
  lineCap: 'butt' | 'round' | 'square';
  lineJoin: 'miter' | 'round';
  dash: readonly number[] | null;
}

export type TextFamily = 'serif' | 'sans' | 'mono';

export interface TextStyle {
  family: TextFamily;
  bold: boolean;
  italic: boolean;
}

/**
 * Characters the math font has no outlines for, drawn with a system font.
 * The baseline starts at the origin of `matrix`. The run is stretched or
 * squeezed to `width`, so the layout holds whatever font ends up drawing it.
 * A `width` of 0 is a mark set over its neighbour, which takes no room of its
 * own and is drawn as the font has it.
 */
export interface TextOp extends TextStyle {
  kind: 'text';
  text: string;
  matrix: Matrix;
  fill: Paint;
  /** Font size and advance width, in the units `matrix` maps from. */
  size: number;
  width: number;
}

/** Clips everything up to the matching `unclip` to a rectangle of the layout box. Clips nest. */
export interface ClipOp {
  kind: 'clip';
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UnclipOp {
  kind: 'unclip';
}

export type FormulaOp = PathOp | TextOp | ClipOp | UnclipOp;

/**
 * A typeset formula as plain data. Sizes are in em. The drawing operations
 * use a box of `width * UNITS_PER_EM` by `height * UNITS_PER_EM` with the
 * origin at its top-left corner and y pointing down. All ink lies inside the
 * box, with a margin: nothing is lost when the box is used as a clip.
 */
export interface FormulaLayout {
  width: number;
  height: number;
  /** Distance of the baseline from the top of the box. */
  baseline: number;
  /** Distinct outlines as SVG path data. */
  paths: readonly string[];
  /** In painting order. */
  ops: readonly FormulaOp[];
}

/**
 * How a font sets a run of text, in em: its advance width, and the bounds of
 * its ink relative to the start of the baseline (y pointing down).
 */
export interface TextExtent {
  width: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Measures `text` set in `style`, or returns null if it cannot tell. */
export type TextMeasurer = (text: string, style: TextStyle) => TextExtent | null;

/** The colour names of CSS, apart from those that stand for a colour of the system or the surroundings. */
const CSS_COLOR_NAMES = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
    'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
    'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
    'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue ' +
    'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew ' +
    'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
    'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
    'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue ' +
    'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred ' +
    'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
    'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
    'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
    'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato transparent turquoise violet wheat ' +
    'white whitesmoke yellow yellowgreen'
  ).split(' '),
);
const CSS_COLOR_NOTATION =
  /^(#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([-+0-9a-z.,%/\s]*\))$/i;

/**
 * `value` if it is a colour name, or shaped like a colour in hexadecimal or
 * functional notation; otherwise null. Nothing that passes can reference
 * anything outside the document (no `url()`) or needs escaping, so it is safe
 * to draw with. Anything else, a misspelt name included, would be ignored by
 * canvas and SVG alike, each falling back on something else.
 */
export function cssColor(value: string): string | null {
  if (typeof value !== 'string') return null;
  const color = value.trim();
  const known = CSS_COLOR_NAMES.has(color.toLowerCase()) || (color.length <= 64 && CSS_COLOR_NOTATION.test(color));
  return known ? color : null;
}

// --------------------------------------------------------------------- engine

type EngineModule = typeof import('./formulaMathjax');

let engine: ReturnType<EngineModule['createFormulaEngine']> | null = null;
let loading: Promise<void> | null = null;

/**
 * System fonts for text runs. A CJK font leads each stack, because some SVG
 * viewers take the first font for the whole run instead of falling back per
 * character. Names are bare words, so the stacks need no quoting anywhere.
 */
const TEXT_FONTS: Record<TextFamily, string> = {
  serif: 'Songti SC, STSong, SimSun, Noto Serif CJK SC, STIX Two Math, Cambria Math, serif',
  sans: 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, Noto Sans CJK SC, sans-serif',
  mono: 'Menlo, Consolas, PingFang SC, Microsoft YaHei, monospace',
};

function canvasFont(style: TextStyle, size: number): string {
  return `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${size}px ${TEXT_FONTS[style.family]}`;
}

/** Measures with the fonts of this machine. Absent outside a browser, where the engine estimates instead. */
function createTextMeasurer(): TextMeasurer | undefined {
  if (typeof document === 'undefined') return undefined;
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return undefined;
  return (text, style) => {
    ctx.font = canvasFont(style, UNITS_PER_EM);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const metrics = ctx.measureText(text);
    const extent: TextExtent = {
      width: metrics.width / UNITS_PER_EM,
      left: -metrics.actualBoundingBoxLeft / UNITS_PER_EM,
      top: -metrics.actualBoundingBoxAscent / UNITS_PER_EM,
      right: metrics.actualBoundingBoxRight / UNITS_PER_EM,
      bottom: metrics.actualBoundingBoxDescent / UNITS_PER_EM,
    };
    return Object.values(extent).every(Number.isFinite) && extent.width >= 0 ? extent : null;
  };
}

/** The import of the engine chunk. A function of its own, because its text is where the chunk's address is. */
const importChunk = (): Promise<EngineModule> => import('./formulaMathjax');

/**
 * The address that the dynamic import in `source`, the text of a function,
 * loads from, resolved against `base`; null if the text does not show one.
 * A bundler writes the final address of a chunk into the import of it, and
 * nowhere else.
 */
export function importUrl(source: string, base: string): string | null {
  const specifier = /\bimport\(\s*(["'`])([^"'`\\$]+)\1\s*\)/.exec(source)?.[2];
  if (specifier === undefined) return null;
  try {
    return new URL(specifier, base).href;
  } catch {
    return null;
  }
}

/** Imports of the chunk under an address of its own, so far. */
let freshImports = 0;

/**
 * Imports the engine chunk. WebKit remembers a module whose fetch failed, and
 * fails every later import of the same address without asking for it again.
 * So an import that fails is repeated under an address not tried before: the
 * chunk's own with a fragment, which the request leaves out. Where the
 * address cannot be told, or that import fails too, the first failure stands.
 */
function importEngine(): Promise<EngineModule> {
  return importChunk().catch((err: unknown) => {
    const url = importUrl(String(importChunk), import.meta.url);
    if (url === null) throw err;
    const fresh: Promise<EngineModule> = import(/* @vite-ignore */ `${url}#${++freshImports}`);
    return fresh.catch(() => {
      throw err;
    });
  });
}

/** Loads the engine chunk. Idempotent; a failed load may be retried by calling again. */
export function loadFormulaEngine(): Promise<void> {
  loading ??= importEngine()
    .then((module) => {
      engine = module.createFormulaEngine(createTextMeasurer());
    })
    .catch((err: unknown) => {
      loading = null;
      throw err;
    });
  return loading;
}

export function isFormulaEngineLoaded(): boolean {
  return engine !== null;
}

// ---------------------------------------------------------------------- cache

interface CacheEntry {
  layout: FormulaLayout | null;
  error: string | null;
  /** Canvas counterparts of `layout.paths`, each built when first painted. */
  canvasPaths: (Path2D | undefined)[];
  /** `cacheTime` when the entry was last asked for. */
  usedAt: number;
}

/**
 * Most formulas kept, and most drawing operations kept across them
 * (operations are what the memory goes by), beyond those in use: an entry
 * asked for within the last `CACHE_KEEP_MS` stays whatever the limits say. A
 * board that shows more formulas than the limits allow would otherwise
 * typeset every one of them again on each repaint.
 */
const CACHE_LIMIT = 300;
const CACHE_OPS_LIMIT = 100_000;
const CACHE_KEEP_MS = 5000;
/**
 * Longest pause between two lookups that counts as time passed. A board left
 * alone must not age: the first new formula after a break would find every
 * other one unused for longer than `CACHE_KEEP_MS`, and push them out.
 */
const CACHE_PAUSE_MS = 100;

/** Keyed by trimmed source. Insertion order doubles as recency: a hit moves to the end. */
const cache = new Map<string, CacheEntry>();
let cachedOps = 0;
/** The time entries age by, in ms: it passes while formulas are being asked for, and stands still in between. */
let cacheTime = 0;
let lastLookup = -Infinity;

const TOO_LONG: CacheEntry = {
  layout: null,
  error: `公式过长（最多 ${MAX_LATEX_LENGTH} 个字符）`,
  canvasPaths: [],
  usedAt: 0,
};

/** Drops the least recently used entries until the cache is within its limits, or only entries in use are left. */
function trimCache(): void {
  for (const [source, entry] of cache) {
    const withinLimits = cache.size <= CACHE_LIMIT && cachedOps <= CACHE_OPS_LIMIT;
    if (withinLimits || cacheTime - entry.usedAt < CACHE_KEEP_MS) return;
    cache.delete(source);
    cachedOps -= entry.layout?.ops.length ?? 0;
  }
}

/** The typeset result for `latex`, or null while the engine is not loaded or when `latex` is blank. */
function lookup(latex: string): CacheEntry | null {
  if (!engine || typeof latex !== 'string' || !/\S/.test(latex)) return null;
  if (latex.length > MAX_LATEX_LENGTH) return TOO_LONG;

  const now = performance.now();
  cacheTime += Math.min(now - lastLookup, CACHE_PAUSE_MS);
  lastLookup = now;

  const source = latex.trim();
  let entry = cache.get(source);
  if (entry) {
    cache.delete(source);
    entry.usedAt = cacheTime;
  } else {
    const result = engine.typeset(source);
    entry = result.ok
      ? { layout: result.layout, error: null, canvasPaths: [], usedAt: cacheTime }
      : { layout: null, error: result.error, canvasPaths: [], usedAt: cacheTime };
    cachedOps += entry.layout?.ops.length ?? 0;
  }
  cache.set(source, entry);
  trimCache();
  return entry;
}

/** Why `latex` cannot be typeset, or null if it typesets, is blank, or the engine is not loaded yet. */
export function formulaError(latex: string): string | null {
  return lookup(latex)?.error ?? null;
}

function isPositive(value: number): boolean {
  return typeof value === 'number' && value > 0 && value < Infinity;
}

/**
 * Box of the typeset formula at `fontSize` px per em, always finite and
 * positive. Null when the engine is not loaded, `latex` is blank or has an
 * error, or `fontSize` is not a positive number.
 */
export function measureFormula(latex: string, fontSize: number): FormulaMetrics | null {
  const layout = lookup(latex)?.layout;
  if (!layout || !isPositive(fontSize)) return null;
  const metrics = {
    width: layout.width * fontSize,
    height: layout.height * fontSize,
    baseline: layout.baseline * fontSize,
  };
  return isPositive(metrics.width) && isPositive(metrics.height) ? metrics : null;
}

// ---------------------------------------------------------------------- paint

/** Colour used when the caller's colour is not one (see `cssColor`). */
const FALLBACK_COLOR = '#000000';
/** SVG's default miter limit; a canvas starts at 10. */
const MITER_LIMIT = 4;

function paintPath(ctx: CanvasRenderingContext2D, op: PathOp, path: Path2D): void {
  // An explicit colour the canvas rejects leaves the formula's own colour in
  // place, which is also what SVG does with an invalid attribute.
  if (op.fill !== NO_PAINT) {
    if (op.fill !== OWN_PAINT) ctx.fillStyle = op.fill;
    ctx.fill(path);
  }
  if (op.strokeWidth > 0 && op.stroke !== NO_PAINT) {
    if (op.stroke !== OWN_PAINT) ctx.strokeStyle = op.stroke;
    ctx.lineWidth = op.strokeWidth;
    ctx.lineCap = op.lineCap;
    ctx.lineJoin = op.lineJoin;
    if (op.dash) ctx.setLineDash(op.dash as number[]);
    ctx.stroke(path);
  }
}

function paintText(ctx: CanvasRenderingContext2D, op: TextOp): void {
  if (op.fill === NO_PAINT) return;
  if (op.fill !== OWN_PAINT) ctx.fillStyle = op.fill;
  ctx.font = canvasFont(op, op.size);
  const natural = ctx.measureText(op.text).width;
  if (op.width > 0 && natural > 0) ctx.scale(op.width / natural, 1);
  ctx.fillText(op.text, 0, 0);
}

/** A formula about to be painted: its layout, the canvas outlines built for it so far, the box to fill and its colour. */
interface Picture {
  layout: FormulaLayout;
  canvasPaths: (Path2D | undefined)[];
  width: number;
  height: number;
  color: string;
}

/**
 * Paints `picture` into the box (0,0)-(width,height) of `ctx`, one operation
 * after the other. Leaves the context as it found it.
 */
function paintOps(ctx: CanvasRenderingContext2D, { layout, canvasPaths, width, height, color }: Picture): void {
  ctx.save();
  ctx.scale(width / (layout.width * UNITS_PER_EM), height / (layout.height * UNITS_PER_EM));
  ctx.fillStyle = FALLBACK_COLOR;
  ctx.fillStyle = color;
  ctx.strokeStyle = FALLBACK_COLOR;
  ctx.strokeStyle = color;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.miterLimit = MITER_LIMIT;
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.direction = 'ltr';

  let clips = 0;
  for (const op of layout.ops) {
    if (op.kind === 'clip') {
      const region = new Path2D();
      region.rect(op.x, op.y, op.width, op.height);
      ctx.save();
      ctx.clip(region);
      clips++;
    } else if (op.kind === 'unclip') {
      if (clips > 0) {
        ctx.restore();
        clips--;
      }
    } else {
      ctx.save();
      ctx.transform(...op.matrix);
      if (op.kind === 'path') paintPath(ctx, op, (canvasPaths[op.path] ??= new Path2D(layout.paths[op.path])));
      else paintText(ctx, op);
      ctx.restore();
    }
  }
  for (; clips > 0; clips--) ctx.restore();
  ctx.restore();
}

/**
 * Canvas that translucent formulas are painted on before they go to their
 * own. Kept between formulas; it grows to the largest area one of them
 * covered, which is never more than the canvas it was painted on.
 */
let layerCanvas: HTMLCanvasElement | null = null;

/** A wiped 2D context of at least `width` by `height` px on `layerCanvas`, or null if there is none to be had. */
function layerContext(width: number, height: number): CanvasRenderingContext2D | null {
  layerCanvas ??= document.createElement('canvas');
  if (layerCanvas.width < width) layerCanvas.width = width;
  if (layerCanvas.height < height) layerCanvas.height = height;
  const layer = layerCanvas.getContext('2d');
  if (!layer) return null;
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.clearRect(0, 0, width, height);
  return layer;
}

/**
 * Paints like `paintOps`, but as one piece: the formula is painted opaque
 * on a canvas of its own, which is then copied to `ctx`, so that the
 * `globalAlpha` of `ctx` applies to the formula as a whole. Blended one by
 * one, operations that overlap add up, and a translucent formula comes out
 * darker where the pieces of a tall bracket meet, around every glyph (each
 * is filled and then outlined) and where a strike-through crosses what it
 * strikes. Returns false, having painted nothing, if `ctx` is not that of a
 * canvas in a document.
 */
function paintAsOne(ctx: CanvasRenderingContext2D, picture: Picture): boolean {
  if (typeof document === 'undefined' || !ctx.canvas || typeof ctx.getTransform !== 'function') return false;
  // The box in the pixels of the canvas, cut down to what the canvas shows of it.
  const m = ctx.getTransform();
  const corners = [0, picture.width].flatMap((x) => [0, picture.height].map((y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]));
  const left = Math.max(Math.floor(Math.min(...corners.map(([x]) => x))), 0);
  const top = Math.max(Math.floor(Math.min(...corners.map(([, y]) => y))), 0);
  const right = Math.min(Math.ceil(Math.max(...corners.map(([x]) => x))), ctx.canvas.width);
  const bottom = Math.min(Math.ceil(Math.max(...corners.map(([, y]) => y))), ctx.canvas.height);
  if (!(left < right && top < bottom)) return true;

  const layer = layerContext(right - left, bottom - top);
  if (!layer) return false;
  layer.setTransform(m.a, m.b, m.c, m.d, m.e - left, m.f - top);
  paintOps(layer, picture);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(layer.canvas, 0, 0, right - left, bottom - top, left, top, right - left, bottom - top);
  ctx.restore();
  return true;
}

/**
 * Paints the formula so that it exactly fills the box (0,0)-(width,height)
 * in the context's current coordinate system. Glyphs take `color` unless the
 * LaTeX overrides it, and the context's `globalAlpha` applies to the formula
 * as a whole. Leaves the context as it found it, the current path included.
 * Returns false and draws nothing when `measureFormula` would return null or
 * the box is empty.
 */
export function paintFormula(
  ctx: CanvasRenderingContext2D,
  latex: string,
  width: number,
  height: number,
  color: string,
): boolean {
  const entry = lookup(latex);
  if (!entry?.layout || !isPositive(width) || !isPositive(height)) return false;
  const { layout, canvasPaths } = entry;
  const picture = { layout, canvasPaths, width, height, color: cssColor(color) ?? FALLBACK_COLOR };
  if (!(ctx.globalAlpha < 1 && paintAsOne(ctx, picture))) paintOps(ctx, picture);
  return true;
}

// ------------------------------------------------------------------------ svg

const SVG_NS = 'http://www.w3.org/2000/svg';

const XML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Text or attribute value as XML. Characters XML cannot carry at all become U+FFFD. */
function xml(value: string): string {
  return value
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD')
    .replace(/[&<>"']/g, (char) => XML_ESCAPES[char]);
}

/** Decimal with at most five fractional digits. */
function num(value: number): string {
  return String(Math.round(value * 1e5) / 1e5);
}

/** A side of the picture, which must stay a positive number: `num`, or all its digits where rounding would lose it. */
function side(value: number): string {
  return isPositive(Number(num(value))) ? num(value) : String(value);
}

function attr(name: string, value: string): string {
  return ` ${name}="${xml(value)}"`;
}

function matrixAttr(matrix: Matrix): string {
  return attr('transform', `matrix(${matrix.map(num).join(' ')})`);
}

/** `fill` or `stroke`, left out where the element inherits the formula's own colour. */
function paintAttr(name: string, paint: Paint): string {
  return paint === OWN_PAINT ? '' : attr(name, paint);
}

function pathSvg(op: PathOp, data: string): string {
  let stroke = '';
  if (op.strokeWidth > 0 && op.stroke !== NO_PAINT) {
    stroke = paintAttr('stroke', op.stroke) + attr('stroke-width', num(op.strokeWidth));
    if (op.lineCap !== 'butt') stroke += attr('stroke-linecap', op.lineCap);
    if (op.lineJoin !== 'miter') stroke += attr('stroke-linejoin', op.lineJoin);
    if (op.dash) stroke += attr('stroke-dasharray', op.dash.map(num).join(' '));
  }
  return `<path${matrixAttr(op.matrix)}${paintAttr('fill', op.fill)}${stroke}${attr('d', data)}/>`;
}

function textSvg(op: TextOp): string {
  return (
    `<text${matrixAttr(op.matrix)}${paintAttr('fill', op.fill)}` +
    attr('font-family', TEXT_FONTS[op.family]) +
    attr('font-size', num(op.size)) +
    (op.italic ? attr('font-style', 'italic') : '') +
    (op.bold ? attr('font-weight', 'bold') : '') +
    (op.width > 0 ? attr('textLength', num(op.width)) + attr('lengthAdjust', 'spacingAndGlyphs') : '') +
    `>${xml(op.text)}</text>`
  );
}

/** A nested viewport clips to its box; with the view box equal to that box it does not move anything. */
function clipSvg(op: ClipOp): string {
  const [x, y, width, height] = [op.x, op.y, op.width, op.height].map(num);
  return `<svg x="${x}" y="${y}" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}">`;
}

/**
 * The properties a picture inherits, at their initial values: what the
 * operations of a layout are written against. Nested in another SVG, the
 * formula would otherwise take them from there, and get round line ends or
 * bold text.
 */
const SVG_INITIAL_STYLE =
  ' fill-rule="nonzero" fill-opacity="1" stroke-opacity="1" stroke-linecap="butt" stroke-linejoin="miter"' +
  ' stroke-miterlimit="4" stroke-dasharray="none" stroke-dashoffset="0" font-style="normal" font-variant="normal"' +
  ' font-weight="normal" letter-spacing="normal" word-spacing="normal" text-anchor="start" direction="ltr"';

/**
 * A standalone SVG document of the formula stretched to `width` x `height`
 * px and coloured with `color`. It is written from the layout with a fixed
 * vocabulary (`svg`, `g`, `path`, `text` and their geometry and paint
 * attributes) and every value is escaped, so nothing in the LaTeX or the
 * colour can add scripts, links, styles, ids or external references. It
 * looks the same wherever it is embedded. Null when `measureFormula` would
 * return null or the box is empty.
 */
export function formulaSvg(latex: string, width: number, height: number, color: string): string | null {
  const layout = lookup(latex)?.layout;
  if (!layout || !isPositive(width) || !isPositive(height)) return null;
  const own = cssColor(color) ?? FALLBACK_COLOR;

  let body = '';
  let clips = 0;
  for (const op of layout.ops) {
    if (op.kind === 'path') body += pathSvg(op, layout.paths[op.path]);
    else if (op.kind === 'text') body += textSvg(op);
    else if (op.kind === 'clip') {
      body += clipSvg(op);
      clips++;
    } else if (clips > 0) {
      body += '</svg>';
      clips--;
    }
  }
  body += '</svg>'.repeat(clips);

  // The glyph stroke is thinner than a hairline, so the group starts at width 0
  // like MathJax's own and each outline states the width it needs.
  return (
    `<svg xmlns="${SVG_NS}" width="${side(width)}" height="${side(height)}"` +
    ` viewBox="0 0 ${num(layout.width * UNITS_PER_EM)} ${num(layout.height * UNITS_PER_EM)}"` +
    ` preserveAspectRatio="none">` +
    `<g${attr('fill', own)}${attr('stroke', own)} stroke-width="0"${SVG_INITIAL_STYLE}>${body}</g></svg>`
  );
}
