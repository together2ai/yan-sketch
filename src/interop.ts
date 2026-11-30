import {
  elementCenter,
  fitFormulaSize,
  fitMarkdownSize,
  fitTextSize,
  isBindable,
  isInsideShape,
  isLinear,
  isShape,
  lineInsideShape,
  MAX_MARKDOWN_WIDTH,
  newMarkdownWidth,
  scenePoints,
  settlePictureBox,
  toLocal,
  withScenePoints,
} from './elements';
import { anchorPoint, rebindArrows } from './bindings';
import { formulaSvg, isFormulaEngineLoaded } from './formula';
import { BINDING_GAP, DEFAULT_STYLE, MAX_FONT_SIZE, MAX_MARKDOWN_LENGTH, MIN_FONT_SIZE } from './constants';
import { excalidrawFontId, lineHeightOf } from './fonts';
import { clamp, rotatePoint } from './math';
import {
  DESKTOP_LIMITS,
  pictureIds,
  usableKind,
  validPictureId,
  type PictureCrop,
  type PictureLimits,
  type PictureMime,
  type PictureRecord,
  type UnmadePicture,
} from './pictures';
import { labelLayout, measureText } from './text';
import type {
  Arrowhead,
  BindableElement,
  Binding,
  CurrentStyle,
  FillStyle,
  FontFamily,
  FormulaElement,
  FreedrawElement,
  ImageElement,
  LinearElement,
  MarkdownElement,
  Pt,
  SceneElement,
  ShapeElement,
  StrokeStyle,
  TextAlign,
  TextElement,
} from './types';
import { randomId, randomSeed, textToBase64, truncate } from './util';

/**
 * Reading and writing drawings as data: our own saved elements, and the
 * element format used by Excalidraw's clipboard and `.excalidraw` files, so
 * drawings can be pasted between the two apps. Pictures travel beside the
 * elements that show them, in a `files` table by id.
 *
 * Everything read here is untrusted (a file, the clipboard, localStorage),
 * so every field is checked and defaulted rather than assumed.
 */

type Raw = Record<string, unknown>;

const isRaw = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const str = (value: unknown, fallback: string): string => (typeof value === 'string' ? value : fallback);

/**
 * How far from the origin anything is taken to be, and how large: beyond
 * it, the sums that coordinates go into are no numbers any more.
 */
const MAX_COORD = 1e9;
/** A length too small to tell from nothing: divided by, it would give no number either. */
const MIN_LENGTH = 1e-9;

/** A coordinate or a length from a file, within what can be worked with. */
function coord(value: unknown, fallback: number): number {
  const read = clamp(num(value, fallback), -MAX_COORD, MAX_COORD);
  return Math.abs(read) < MIN_LENGTH ? 0 : read;
}

/**
 * An element as it was read, no further out than a place may be (`coord`):
 * its corner is worked out from what was read (moved by a negative size, by
 * a text measured anew), and what is written of it is read again as it is.
 */
function inReach(el: SceneElement): SceneElement {
  const x = clamp(el.x, -MAX_COORD, MAX_COORD);
  const y = clamp(el.y, -MAX_COORD, MAX_COORD);
  return x === el.x && y === el.y ? el : { ...el, x, y };
}

/**
 * A point of a line or a stroke in the drawing. Half as far out as a place
 * may be: so the line is no longer or higher than a length may be, and what
 * is written of it here is read again as it is.
 */
function linePoint(x: number, y: number): Pt {
  return [clamp(x, -MAX_COORD / 2, MAX_COORD / 2), clamp(y, -MAX_COORD / 2, MAX_COORD / 2)];
}

/** Where along a side something lies, from nought to one. The middle, if that came out as no number. */
function along(value: number): number {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 0.5;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

const FILL_STYLES: readonly FillStyle[] = ['hachure', 'cross-hatch', 'solid'];
const STROKE_STYLES: readonly StrokeStyle[] = ['solid', 'dashed', 'dotted'];
const TEXT_ALIGNS: readonly TextAlign[] = ['left', 'center', 'right'];
const FONT_FAMILIES: readonly FontFamily[] = ['hand', 'normal', 'code'];
const ARROWHEADS: readonly Arrowhead[] = ['none', 'arrow', 'triangle', 'dot', 'bar'];
const SHAPE_TYPES = ['rectangle', 'diamond', 'ellipse'] as const;

function readPoints(value: unknown): Pt[] {
  if (!Array.isArray(value)) return [];
  const points: Pt[] = [];
  for (const p of value) {
    if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) points.push([coord(p[0], 0), coord(p[1], 0)]);
  }
  return points;
}

/** Fields every element has, with a box normalised to non-negative size. */
function readBase(raw: Raw, round: boolean) {
  const width = coord(raw.width, 0);
  const height = coord(raw.height, 0);
  return {
    id: str(raw.id, '') || randomId(),
    x: coord(raw.x, 0) + Math.min(width, 0),
    y: coord(raw.y, 0) + Math.min(height, 0),
    width: Math.abs(width),
    height: Math.abs(height),
    angle: num(raw.angle, 0),
    strokeColor: str(raw.strokeColor, '#1e1e1e'),
    backgroundColor: str(raw.backgroundColor, 'transparent'),
    fillStyle: oneOf(raw.fillStyle, FILL_STYLES, raw.fillStyle === 'zigzag' ? 'hachure' : 'solid'),
    strokeWidth: clamp(num(raw.strokeWidth, 2), 0.5, 16),
    strokeStyle: oneOf(raw.strokeStyle, STROKE_STYLES, 'solid'),
    roughness: clamp(num(raw.roughness, 1), 0, 2),
    opacity: clamp(num(raw.opacity, 100), 0, 100),
    roundness: round ? ('round' as const) : ('sharp' as const),
    seed: num(raw.seed, randomSeed()),
    groupIds: Array.isArray(raw.groupIds) ? raw.groupIds.filter((id): id is string => typeof id === 'string') : [],
  };
}

/**
 * Longest formula source kept from a file or the clipboard. Well above what
 * the engine will typeset, so an over-long formula arrives whole and is
 * reported as such rather than cut into something else.
 */
const MAX_FORMULA_SOURCE = 20_000;

/** A formula from untrusted fields: only its source and font size are kept, its box is re-measured. */
function readFormula(base: ReturnType<typeof readBase>, latex: unknown, fontSize: unknown): FormulaElement | null {
  const source = truncate(str(latex, ''), MAX_FORMULA_SOURCE);
  if (!source.trim()) return null;
  const el: FormulaElement = {
    ...base,
    type: 'formula',
    backgroundColor: 'transparent',
    latex: source,
    fontSize: clamp(num(fontSize, 20), MIN_FONT_SIZE, MAX_FONT_SIZE),
  };
  // Until the engine has loaded, a box it produced earlier is the best size
  // there is: keeping it stops an opened drawing from reflowing twice. It is
  // measured for real as soon as the engine arrives.
  const sized = el.width > 0 && el.height > 0 && el.width < 1e5 && el.height < 1e5;
  return !isFormulaEngineLoaded() && sized ? el : fitFormulaSize(el);
}

/** Tallest a note is taken to be: taller than any source a note can hold is set, at any text size. */
const MAX_MARKDOWN_HEIGHT = 1e8;

/**
 * A Markdown note from untrusted fields: its source, text size and width
 * are kept, its height is measured. One without a usable width gets the
 * width of a new note; one narrower than a note may be is made as wide as
 * one may be from the corner it has, turned or not. A size beyond any
 * note's is a mistake in the file, not a box to work a corner out from:
 * the width is cut where it stands, and the height counts as none.
 */
function readMarkdown(base: ReturnType<typeof readBase>, source: unknown, fontSize: unknown): MarkdownElement | null {
  const text = truncate(str(source, ''), MAX_MARKDOWN_LENGTH);
  if (!text.trim()) return null;
  const el: MarkdownElement = { ...base, type: 'markdown', source: text, fontSize: clamp(num(fontSize, 20), MIN_FONT_SIZE, MAX_FONT_SIZE) };
  const width = el.width > 0 ? Math.min(el.width, MAX_MARKDOWN_WIDTH) : newMarkdownWidth(el.fontSize);
  return fitMarkdownSize({ ...el, width, height: el.height <= MAX_MARKDOWN_HEIGHT ? el.height : 0 });
}

/**
 * A picture element in the box read for it, no side under what a picture's
 * may be. Grown about its centre, its corner is a sum and no longer what
 * was read: taken as `coord` takes one, so that what is written of it here
 * is read again as it is.
 */
function readPicture(base: ReturnType<typeof readBase>, fileId: string): ImageElement {
  const el = settlePictureBox({ ...base, type: 'image' as const, fileId });
  return el.x === base.x && el.y === base.y ? el : { ...el, x: coord(el.x, 0), y: coord(el.y, 0) };
}

function uniqueIds(elements: SceneElement[]): SceneElement[] {
  const seen = new Set<string>();
  return elements.map((el) => {
    if (!seen.has(el.id)) {
      seen.add(el.id);
      return el;
    }
    const id = randomId();
    seen.add(id);
    return { ...el, id };
  });
}

/** Reads saved style preferences, replacing anything missing or invalid with the default. */
export function restoreStyle(value: unknown): CurrentStyle {
  const raw = isRaw(value) ? value : {};
  const d = DEFAULT_STYLE;
  return {
    strokeColor: str(raw.strokeColor, d.strokeColor),
    backgroundColor: str(raw.backgroundColor, d.backgroundColor),
    fillStyle: oneOf(raw.fillStyle, FILL_STYLES, d.fillStyle),
    strokeWidth: clamp(num(raw.strokeWidth, d.strokeWidth), 0.5, 16),
    strokeStyle: oneOf(raw.strokeStyle, STROKE_STYLES, d.strokeStyle),
    roughness: clamp(num(raw.roughness, d.roughness), 0, 2),
    opacity: clamp(num(raw.opacity, d.opacity), 0, 100),
    roundness: oneOf(raw.roundness, ['sharp', 'round'] as const, d.roundness),
    fontSize: clamp(num(raw.fontSize, d.fontSize), MIN_FONT_SIZE, MAX_FONT_SIZE),
    fontFamily: oneOf(raw.fontFamily, FONT_FAMILIES, d.fontFamily),
    textAlign: oneOf(raw.textAlign, TEXT_ALIGNS, d.textAlign),
    startArrowhead: oneOf(raw.startArrowhead, ARROWHEADS, d.startArrowhead),
    endArrowhead: oneOf(raw.endArrowhead, ARROWHEADS, d.endArrowhead),
  };
}

// ------------------------------------------------------------ our own format

function restoreElement(raw: Raw): SceneElement | null {
  const base = readBase(raw, raw.roundness === 'round');
  const textProps = (defaultAlign: TextAlign) => ({
    text: str(raw.text, ''),
    fontSize: clamp(num(raw.fontSize, 20), MIN_FONT_SIZE, MAX_FONT_SIZE),
    fontFamily: oneOf(raw.fontFamily, FONT_FAMILIES, 'hand'),
    textAlign: oneOf(raw.textAlign, TEXT_ALIGNS, defaultAlign),
  });
  switch (raw.type) {
    case 'rectangle':
    case 'diamond':
    case 'ellipse':
      return { ...base, type: raw.type, ...textProps('center') };
    case 'text': {
      const el: TextElement = { ...base, type: 'text', ...textProps('left') };
      return el.text.trim() ? fitTextSize(el) : null;
    }
    case 'formula':
      return readFormula(base, raw.latex, raw.fontSize);
    case 'markdown': {
      // A size beyond any note's is a mistake in the file, a negative one as much as any: the note is
      // where the file has it, not as far from there as the mistake is large.
      const x = Math.abs(num(raw.width, 0)) > MAX_MARKDOWN_WIDTH ? coord(raw.x, 0) : base.x;
      const y = Math.abs(num(raw.height, 0)) > MAX_MARKDOWN_HEIGHT ? coord(raw.y, 0) : base.y;
      return readMarkdown({ ...base, x, y }, raw.source, raw.fontSize);
    }
    case 'image':
      // Without a name for its bytes it could never show anything.
      return validPictureId(raw.fileId) ? readPicture(base, raw.fileId) : null;
    case 'line':
    case 'arrow': {
      const points = readPoints(raw.points);
      if (points.length < 2) return null;
      const binding = (value: unknown): Binding | null =>
        isRaw(value) && typeof value.elementId === 'string'
          ? { elementId: value.elementId, ax: clamp(num(value.ax, 0.5), 0, 1), ay: clamp(num(value.ay, 0.5), 0, 1) }
          : null;
      const el: LinearElement = {
        ...base,
        angle: 0,
        type: raw.type,
        points: [],
        startArrowhead: oneOf(raw.startArrowhead, ARROWHEADS, 'none'),
        endArrowhead: oneOf(raw.endArrowhead, ARROWHEADS, 'none'),
        startBinding: binding(raw.startBinding),
        endBinding: binding(raw.endBinding),
      };
      return withScenePoints(
        el,
        points.map((p) => linePoint(base.x + p[0], base.y + p[1])),
      );
    }
    case 'freedraw': {
      const points = readPoints(raw.points);
      if (points.length < 1) return null;
      const el: FreedrawElement = {
        ...base,
        type: 'freedraw',
        points,
        pressures: Array.isArray(raw.pressures) ? raw.pressures.map((p) => num(p, 0.5)) : [],
        simulatePressure: raw.simulatePressure !== false,
      };
      return el;
    }
    default:
      return null;
  }
}

/** Reads elements saved in our own format, dropping anything malformed. */
export function restoreElements(value: unknown): SceneElement[] {
  if (!Array.isArray(value)) return [];
  const elements: SceneElement[] = [];
  for (const item of value) {
    const el = isRaw(item) ? restoreElement(item) : null;
    if (el) elements.push(inReach(el));
  }
  return uniqueIds(elements);
}

// ---------------------------------------------------------- Excalidraw import

// Excalidraw numbers its fonts; these are the handwritten, sans and mono ones.
const EXCALIDRAW_FONTS: Record<number, FontFamily> = {
  1: 'hand',
  2: 'normal',
  3: 'code',
  5: 'hand',
  6: 'normal',
  7: 'hand',
  8: 'code',
  9: 'normal',
};

function importArrowhead(value: unknown): Arrowhead {
  if (typeof value !== 'string') return 'none';
  if (value.startsWith('triangle')) return 'triangle';
  if (value === 'dot' || value.startsWith('circle')) return 'dot';
  if (value === 'bar') return 'bar';
  return 'arrow';
}

function importTextProps(raw: Raw, text: string) {
  return {
    text,
    fontSize: clamp(num(raw.fontSize, 20), MIN_FONT_SIZE, MAX_FONT_SIZE),
    fontFamily: EXCALIDRAW_FONTS[num(raw.fontFamily, 5)] ?? 'hand',
    textAlign: oneOf(raw.textAlign, TEXT_ALIGNS, 'left'),
  };
}

/**
 * Converts an Excalidraw binding to ours. Newer files store the attachment
 * as a point within the shape, which maps directly where it is one. Older
 * ones store a "focus" value instead; for those we aim where the arrow already points, so
 * it keeps its direction: at the point of its line nearest to the shape's
 * centre, or, where the line passes the centre by so far that this point is
 * outside the shape, at the middle of what the line crosses of the shape.
 * Only an arrow that points past the shape altogether is aimed at its centre.
 */
function importBinding(raw: unknown, arrow: LinearElement, atStart: boolean, byId: ReadonlyMap<string, SceneElement>): Binding | null {
  if (!isRaw(raw) || typeof raw.elementId !== 'string') return null;
  const target = byId.get(raw.elementId);
  if (!target || !isBindable(target)) return null;
  if (Array.isArray(raw.fixedPoint) && Number.isFinite(raw.fixedPoint[0]) && Number.isFinite(raw.fixedPoint[1])) {
    // Where in the shape's box the end is aimed. For an end that stops short of the shape that may be
    // the end's own place, outside the shape (beyond its box, or in a corner of the box that a diamond
    // or an ellipse leaves empty): no aim at all, and the end is then aimed along its line like the older ones.
    // A shape with no width or no height has every aim on it, however far off the number: within the shape it is all the same.
    const [ax, ay] = raw.fixedPoint;
    if (isInsideShape(target, ...anchorPoint(target, { elementId: target.id, ax, ay }))) return { elementId: target.id, ax: along(ax), ay: along(ay) };
  }
  const pts = scenePoints(arrow);
  const tip = atStart ? pts[0] : pts[pts.length - 1];
  const from = atStart ? pts[1] : pts[pts.length - 2];
  const [cx, cy] = elementCenter(target);
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq > 0) {
    // Closest point to the shape's centre on the arrow's line of travel.
    const t = ((cx - from[0]) * dx + (cy - from[1]) * dy) / lengthSq;
    const fx = from[0] + dx * t;
    const fy = from[1] + dy * t;
    if (isInsideShape(target, fx, fy) && target.width && target.height) {
      const [lx, ly] = toLocal(target, fx, fy);
      return { elementId: target.id, ax: along(lx / target.width), ay: along(ly / target.height) };
    }
    const crossed = lineInsideShape(target, from, tip);
    if (crossed) {
      const [[x1, y1], [x2, y2]] = crossed;
      const [lx, ly] = toLocal(target, (x1 + x2) / 2, (y1 + y2) / 2);
      return { elementId: target.id, ax: along(lx / target.width), ay: along(ly / target.height) };
    }
  }
  return { elementId: target.id, ax: 0.5, ay: 0.5 };
}

/** How far an end of an imported arrow may come to lie from the line it was drawn on once it is attached our way. */
const END_DRIFT = 3;
/** How far along that line it may go from where it was drawn, to the outline of a shape that is the size it was drawn. */
const END_SLIDE = 40;

/**
 * The binding of an arrow's end to the very point `at` of a shape, or to
 * the nearest the shape has to it: a point outside is drawn towards the
 * centre until it is in.
 */
function bindingAt(target: BindableElement, at: Pt): Binding {
  const [cx, cy] = elementCenter(target);
  let [px, py] = at;
  for (let i = 0; i < 40 && !isInsideShape(target, px, py); i++) {
    px = cx + (px - cx) * 0.97;
    py = cy + (py - cy) * 0.97;
  }
  const [lx, ly] = toLocal(target, px, py);
  return { elementId: target.id, ax: along(lx / target.width), ay: along(ly / target.height) };
}

/**
 * An imported arrow, attached to its shapes our way and ending where our
 * arrows end, as near as that comes to how it was drawn. An end is aimed
 * the way its binding says (`importBinding`). Attached like that, it ends
 * on the line it was drawn on, where that line first meets the outline of
 * its shape: a few pixels from where it was drawn, or as far as the
 * outline has moved if what it is attached to is measured anew here (a
 * text). That is not so where the shape also holds the arrow's other end
 * (a box inside the box the arrow comes from), or the arrow was drawn
 * through its shape or to a point well inside it: there the end would go
 * across the drawing, to where it is aimed at or back to the outline. Nor
 * is it so between two shapes so close that the ends, each stopped short of
 * its own, would pass each other. Such an end is attached at the very point
 * it was drawn at instead, and if it will not stay there either, it is left
 * where it was drawn, unattached.
 */
function attachImported(arrow: LinearElement, raw: Raw, byId: ReadonlyMap<string, SceneElement>): LinearElement {
  const drawn = scenePoints(arrow);
  const last = drawn.length - 1;
  /** Where the two ends were drawn, and the points they were drawn from. */
  const tips = [drawn[0], drawn[last]];
  const before = [drawn[1], drawn[last - 1]];
  const bindings = [importBinding(raw.startBinding, arrow, true, byId), importBinding(raw.endBinding, arrow, false, byId)];
  const targets = bindings.map((binding) => (binding ? (byId.get(binding.elementId) as BindableElement) : null));

  /** The arrow as it is once it is attached by the bindings there are now. */
  const attached = (): LinearElement => {
    const bound = { ...arrow, startBinding: bindings[0], endBinding: bindings[1] };
    const shapes = targets.filter((target, i): target is BindableElement => target !== null && bindings[i] !== null);
    return rebindArrows([...shapes, bound]).at(-1) as LinearElement;
  };
  /** Whether an end has left where it was drawn: off its line, too far along it, or round to the other side of its neighbour. */
  const strays = (line: LinearElement, end: number): boolean => {
    const target = targets[end];
    if (!target || !bindings[end]) return false;
    const points = scenePoints(line);
    const now = end === 0 ? points[0] : points[points.length - 1];
    const beside = end === 0 ? points[1] : points[points.length - 2];
    const [dx, dy] = [now[0] - tips[end][0], now[1] - tips[end][1]];
    const [lineX, lineY] = [tips[end][0] - before[end][0], tips[end][1] - before[end][1]];
    const length = Math.hypot(lineX, lineY);
    const moved = Math.hypot(dx, dy);
    const aside = length > 0 ? Math.abs(dx * lineY - dy * lineX) / length : moved;
    if (aside > END_DRIFT) return true;
    // Between shapes so close that its two ends pass each other, an arrow comes out pointing the other way;
    // hardly further apart, squeezed to a fraction of what was drawn.
    if ((now[0] - beside[0]) * lineX + (now[1] - beside[1]) * lineY < 0) return true;
    // A picture is the size it was drawn, as a shape is.
    const asDrawn = isShape(target) || target.type === 'image';
    if (asDrawn && Math.hypot(now[0] - beside[0], now[1] - beside[1]) < length / 3) return true;
    // An end that lies inside its shape was not stopped at the outline: it is where it is aimed at,
    // which is right only if that is where it was drawn.
    if (isInsideShape(target, now[0], now[1], BINDING_GAP - 1)) return moved > END_DRIFT;
    // To a shape, which is the size it was drawn, an end has only the gap to make up. To what is measured
    // anew here it goes along its line as far as the outline has gone.
    return moved > END_SLIDE && asDrawn;
  };

  /** How far an end is from where it was drawn, if it has left it: nothing if it is in place. */
  const astray = (line: LinearElement, end: number): number => {
    if (!strays(line, end)) return 0;
    const points = scenePoints(line);
    const now = end === 0 ? points[0] : points[points.length - 1];
    return Math.max(Math.hypot(now[0] - tips[end][0], now[1] - tips[end][1]), Number.MIN_VALUE);
  };

  /** How each end is attached: as its binding says, at the point it was drawn at, or not at all. */
  const aimed = [...bindings];
  const tried = [0, 0];
  const again = [false, false];
  for (;;) {
    const line = attached();
    const off = [astray(line, 0), astray(line, 1)];
    // One end at a time, the one further off: a straight arrow runs from aim to aim, and an
    // end that is aimed wrongly takes the other off its line with it.
    const end = off[0] >= off[1] ? 0 : 1;
    if (off[end] === 0) return line;
    tried[end]++;
    bindings[end] = tried[end] === 1 ? bindingAt(targets[end]!, tips[end]) : null;
    // With this end given up, the other is no longer drawn to where it was aimed: it starts over, once.
    const other = 1 - end;
    if (bindings[end] === null && tried[other] > 0 && !again[other]) {
      again[other] = true;
      tried[other] = 0;
      bindings[other] = aimed[other];
    }
  }
}

/**
 * The formula an Excalidraw element stands for, if it is one of ours: we
 * send formulas there as pictures (or text) carrying their source in
 * `customData`, which Excalidraw keeps.
 */
function ownFormula(raw: Raw, box: ReturnType<typeof readBase>): FormulaElement | null {
  const data = isRaw(raw.customData) && isRaw(raw.customData.inkboard) ? raw.customData.inkboard : null;
  if (data?.type !== 'formula') return null;
  return readFormula({ ...box, strokeColor: str(data.strokeColor, '#1e1e1e') }, data.latex, data.fontSize);
}

/**
 * The Markdown note an Excalidraw text stands for, if it is one of ours: a
 * note goes there as its source, carrying in `customData` what it takes to
 * be a note again. It comes back where the text was moved to there, saying
 * what the text was changed to there.
 */
function ownMarkdown(raw: Raw, box: ReturnType<typeof readBase>): MarkdownElement | null {
  const data = isRaw(raw.customData) && isRaw(raw.customData.inkboard) ? raw.customData.inkboard : null;
  if (data?.type !== 'markdown') return null;
  // Sized upright from the corner the text has there, then turned: the corner is the unrotated one, as it was sent.
  const card = { ...box, backgroundColor: 'transparent', width: Math.abs(coord(data.width, 0)), height: 0, angle: 0 };
  // Text edited over there is what the note says now.
  const edited = str(raw.originalText, '') || str(raw.text, '');
  const note = readMarkdown(card, edited.trim() ? edited : data.source, data.fontSize);
  return note && { ...note, angle: box.angle };
}

export interface ImportResult {
  elements: SceneElement[];
  /** Elements of kinds we cannot represent (frames, embeds…). */
  skipped: number;
  /** Pictures that came along and can be stored as they are, by `fileId`. */
  files: Map<string, PictureRecord>;
  /** Pictures that must be made first (SVG, cropped, mirrored, too large); their elements carry the temporary `id`. */
  unmade: UnmadePicture[];
  /** Image elements left out because what came along for them is no picture. */
  dropped: number;
}

// ---------------------------------------------------- pictures that come along

/** Longest data URL taken from a foreign file: beyond it the picture is larger than any file read at all. */
const MAX_FOREIGN_URL_CHARS = 44_000_000;
/** Most pictures taken from one foreign drawing. */
const MAX_FOREIGN_PICTURES = 1000;
/** The kinds taken from a foreign file: those stored as they are, and those a picture of such a kind can be made of. */
const FOREIGN_PICTURE_URL = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml|bmp|avif);base64,/;

/**
 * How many base64 digits a text holds from `start` on, if it holds nothing
 * else there but the one or two `=` that fill up the last group, as `atob`
 * takes it; `null` for anything else. The text may be tens of millions of
 * characters from a file: it is gone over once, by a pattern of a single
 * character that has nothing to go back over.
 */
function base64Digits(text: string, start: number): number | null {
  const other = /[^A-Za-z0-9+\/]/g;
  other.lastIndex = start;
  const end = other.exec(text)?.index ?? text.length;
  const digits = end - start;
  const padding = text.length - end;
  if (digits === 0 || padding > 2) return null;
  for (let i = end; i < text.length; i++) if (text[i] !== '=') return null;
  // Padded, it is whole groups of four; not padded, never one digit over.
  if (padding > 0 ? (digits + padding) % 4 !== 0 : digits % 4 === 1) return null;
  return digits;
}

/** A picture as a file or the clipboard gives it, checked. */
interface ForeignPicture {
  dataURL: string;
  /** How many bytes it is. */
  bytes: number;
  /** What it is stored as, as it is; `null`: a picture has to be made of it first. */
  kind: PictureMime | null;
}

/**
 * The picture of a record of a `files` table (`{ dataURL, … }`, as
 * Excalidraw and our own clipboard write them), or `null` when it holds
 * none: only a base64 data URL of a kind of picture is one.
 */
function readForeignPicture(record: unknown): ForeignPicture | null {
  if (!isRaw(record) || typeof record.dataURL !== 'string') return null;
  const { dataURL } = record;
  if (dataURL.length > MAX_FOREIGN_URL_CHARS) return null;
  // Its head only: no pattern with a choice in it is tried on a long text.
  const head = FOREIGN_PICTURE_URL.exec(dataURL.slice(0, 40));
  const digits = head && base64Digits(dataURL, head[0].length);
  if (!digits) return null;
  return { dataURL, bytes: Math.floor((digits * 3) / 4), kind: usableKind(dataURL) };
}

/** The record a `files` table has under `id` itself: never what every object has (`constructor`, `toString`). */
function ownRecord(files: Raw, id: string): unknown {
  return Object.prototype.hasOwnProperty.call(files, id) ? files[id] : undefined;
}

/** Records of an Excalidraw-style `files` object that are pictures we store as they are, for `ids`. */
export function readPictureRecords(files: unknown, ids: readonly string[]): Map<string, PictureRecord> {
  const records = new Map<string, PictureRecord>();
  if (!isRaw(files)) return records;
  for (const id of ids) {
    if (!validPictureId(id)) continue;
    const picture = readForeignPicture(ownRecord(files, id));
    // By what its bytes are, whatever the record says it is.
    if (picture?.kind) records.set(id, { mimeType: picture.kind, dataURL: picture.dataURL });
  }
  return records;
}

/** The part of its picture an Excalidraw image shows, where it says one in numbers. */
function readCrop(value: unknown): PictureCrop | null {
  if (!isRaw(value)) return null;
  const finite = (side: unknown): side is number => typeof side === 'number' && Number.isFinite(side);
  const { x, y, width, height, naturalWidth, naturalHeight } = value;
  return finite(x) && finite(y) && finite(width) && finite(height) && finite(naturalWidth) && finite(naturalHeight)
    ? { x, y, width, height, naturalWidth, naturalHeight }
    : null;
}

/**
 * Converts Excalidraw elements (from its clipboard or a `.excalidraw` file)
 * to ours. `files` is what came along as their pictures (Excalidraw's
 * `files`, by `fileId`): the result gives back those that can be stored as
 * they are, and lists those a picture has to be made of first (an SVG, a
 * part or a mirror image of a picture, one larger than `limits` allow). An
 * image for which nothing came along is kept: whoever takes the drawing in
 * may have its picture at hand.
 */
export function fromExcalidraw(value: unknown, files?: unknown, limits: PictureLimits = DESKTOP_LIMITS): ImportResult {
  const items = Array.isArray(value) ? value.filter((item): item is Raw => isRaw(item) && item.isDeleted !== true) : [];
  // Excalidraw keeps a shape's label as a separate text element pointing at
  // its container; we store it on the shape itself. Which text is a label and
  // whose is kept by the elements themselves: an id may be shared, or missing.
  const containers = new Map<string, Raw>();
  for (const item of items) {
    const isShape = SHAPE_TYPES.includes(item.type as (typeof SHAPE_TYPES)[number]);
    if (isShape && typeof item.id === 'string' && !containers.has(item.id)) containers.set(item.id, item);
  }
  const labels = new Map<Raw, Raw>();
  const labelItems = new Set<Raw>();
  for (const item of items) {
    if (item.type !== 'text' || typeof item.containerId !== 'string') continue;
    const container = containers.get(item.containerId);
    if (!container) continue;
    labels.set(container, item);
    labelItems.add(item);
  }

  const elements: SceneElement[] = [];
  /** The arrows that are attached to something, by their place among the elements: an id may be shared, or be made anew. */
  const pendingBindings = new Map<number, Raw>();
  let skipped = 0;

  const sources = isRaw(files) ? files : null;
  const stored = new Map<string, PictureRecord>();
  const unmade: UnmadePicture[] = [];
  let dropped = 0;
  /** What each record asked for holds, read once however many elements show it; `null`: no picture. */
  const read = new Map<string, ForeignPicture | null>();
  /** The pictures the elements taken so far name; one still to be made, by its temporary id. */
  const named = new Set<string>();
  /** The temporary id of each picture to be made, by what it is made of: elements showing the same part of the same picture share it. */
  const temporary = new Map<string, string>();
  // A temporary id is none that the drawing uses itself.
  const taken = new Set<string>();
  for (const item of items) {
    if (item.type === 'image' && typeof item.fileId === 'string' && item.fileId.startsWith('unmade-')) taken.add(item.fileId);
  }
  let made = 0;
  /** Whether a picture can still be named: it is named already, or the drawing has not as many as one is taken with. */
  const room = (id: string) => named.has(id) || named.size < MAX_FOREIGN_PICTURES;

  /**
   * The picture an Excalidraw image shows, as the id its element carries
   * here, with what came along for it noted; `null` when it can show none.
   */
  const pictureOf = (raw: Raw): string | null => {
    const { fileId } = raw;
    if (!validPictureId(fileId)) return null;
    // Nothing came along under that name: whoever takes the drawing in may have the picture at hand.
    if (!sources || !Object.prototype.hasOwnProperty.call(sources, fileId)) {
      if (!room(fileId)) return null;
      named.add(fileId);
      return fileId;
    }
    if (!read.has(fileId)) read.set(fileId, readForeignPicture(sources[fileId]));
    const source = read.get(fileId);
    if (!source) return null;
    const scale = Array.isArray(raw.scale) ? raw.scale : [];
    const upright = raw.scale === undefined || raw.scale === null || (num(scale[0], 0) > 0 && num(scale[1], 0) > 0);
    if (source.kind && source.bytes <= limits.storedBytes && !isRaw(raw.crop) && upright) {
      if (!room(fileId)) return null;
      named.add(fileId);
      stored.set(fileId, { mimeType: source.kind, dataURL: source.dataURL });
      return fileId;
    }
    const crop = readCrop(raw.crop);
    const flip = [num(scale[0], 0) < 0, num(scale[1], 0) < 0] as const;
    const key = `${fileId} ${JSON.stringify([crop, flip])}`;
    let id = temporary.get(key);
    if (id === undefined) {
      if (named.size >= MAX_FOREIGN_PICTURES) return null;
      // Counted on past any id the drawing has taken.
      do id = `unmade-${++made}`;
      while (taken.has(id));
      temporary.set(key, id);
      named.add(id);
      unmade.push({ id, dataURL: source.dataURL, crop, flip });
    }
    return id;
  };

  for (const raw of items) {
    if (labelItems.has(raw)) continue;
    switch (raw.type) {
      case 'rectangle':
      case 'diamond':
      case 'ellipse': {
        const label = labels.get(raw);
        const el: ShapeElement = {
          ...readBase(raw, !!raw.roundness),
          type: raw.type,
          ...(label
            ? importTextProps(label, str(label.originalText, str(label.text, '')))
            : { text: '', fontSize: 20, fontFamily: 'hand' as const, textAlign: 'center' as const }),
          textAlign: 'center',
        };
        elements.push(el);
        break;
      }
      case 'text': {
        const base = readBase(raw, false);
        // A formula of ours that could not travel as a picture went as its source text.
        const formula = ownFormula(raw, base);
        if (formula) {
          elements.push(formula);
          break;
        }
        const note = ownMarkdown(raw, base);
        if (note) {
          elements.push(note);
          break;
        }
        const el: TextElement = { ...base, type: 'text', backgroundColor: 'transparent', ...importTextProps(raw, str(raw.text, '')) };
        if (!el.text.trim()) break;
        // Our font has different metrics: re-measure, keeping the text
        // anchored where it was horizontally and centred vertically.
        const fitted = fitTextSize(el);
        elements.push({ ...fitted, y: fitted.y + (base.height - fitted.height) / 2 });
        break;
      }
      case 'line':
      case 'arrow': {
        const points = readPoints(raw.points);
        if (points.length < 2) break;
        const x = coord(raw.x, 0);
        const y = coord(raw.y, 0);
        let scene = points.map((p): Pt => [x + p[0], y + p[1]]);
        const angle = num(raw.angle, 0);
        if (angle) {
          const xs = scene.map((p) => p[0]);
          const ys = scene.map((p) => p[1]);
          const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
          const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
          scene = scene.map((p) => rotatePoint(p[0], p[1], cx, cy, angle));
        }
        scene = scene.map((p) => linePoint(p[0], p[1]));
        const el: LinearElement = {
          ...readBase(raw, !!raw.roundness && raw.elbowed !== true),
          angle: 0,
          backgroundColor: 'transparent',
          type: raw.type,
          points: [],
          startArrowhead: importArrowhead(raw.startArrowhead),
          endArrowhead: importArrowhead(raw.endArrowhead),
          startBinding: null,
          endBinding: null,
        };
        elements.push(withScenePoints(el, scene));
        if (raw.startBinding || raw.endBinding) pendingBindings.set(elements.length - 1, raw);
        break;
      }
      case 'freedraw': {
        const points = readPoints(raw.points);
        if (points.length < 1) break;
        const base = readBase(raw, false);
        const el: FreedrawElement = {
          ...base,
          type: 'freedraw',
          backgroundColor: 'transparent',
          points: [],
          pressures: Array.isArray(raw.pressures) ? raw.pressures.map((p) => num(p, 0.5)) : [],
          simulatePressure: raw.simulatePressure !== false,
        };
        const x = coord(raw.x, 0);
        const y = coord(raw.y, 0);
        elements.push(
          withScenePoints(
            el,
            points.map((p) => linePoint(x + p[0], y + p[1])),
          ),
        );
        break;
      }
      case 'image': {
        // A formula copied from here comes back as its picture, with the source in `customData`.
        const box = readBase(raw, false);
        const el = ownFormula(raw, box);
        if (el) {
          // The picture may have been resized over there: match its height, keep its centre.
          const scale = box.height > 0 && el.height > 0 ? box.height / el.height : 1;
          const sized = fitFormulaSize({ ...el, fontSize: clamp(el.fontSize * scale, MIN_FONT_SIZE, MAX_FONT_SIZE) });
          elements.push({ ...sized, x: box.x + (box.width - sized.width) / 2, y: box.y + (box.height - sized.height) / 2 });
          break;
        }
        const fileId = pictureOf(raw);
        if (fileId === null) dropped++;
        else elements.push(readPicture({ ...box, backgroundColor: 'transparent' }, fileId));
        break;
      }
      default:
        skipped++;
    }
  }

  const unique = uniqueIds(elements.map(inReach));
  const pictures = { files: stored, unmade, dropped };
  if (pendingBindings.size === 0) return { elements: unique, skipped, ...pictures };
  // What an arrow is attached to, by the id the file gives: the first element with that id that can
  // hold an arrow, also where an arrow before it kept the id and it was given another.
  const byId = new Map<string, SceneElement>();
  unique.forEach((el, index) => {
    if (!isBindable(el)) return;
    byId.set(el.id, el);
    const named = elements[index].id;
    if (!byId.has(named)) byId.set(named, el);
  });
  return {
    skipped,
    ...pictures,
    elements: unique.map((el, index) => {
      const raw = pendingBindings.get(index);
      // Attached as they will be when the drawing is opened: reading what is written here changes nothing again.
      return raw && isLinear(el) ? attachImported(el, raw, byId) : el;
    }),
  };
}

// ---------------------------------------------------------- Excalidraw export

const EXPORT_ARROWHEADS: Record<Arrowhead, string | null> = {
  none: null,
  arrow: 'arrow',
  triangle: 'triangle',
  dot: 'circle',
  bar: 'bar',
};

function exportBase(el: SceneElement) {
  return {
    id: el.id,
    type: el.type,
    x: el.x,
    y: el.y,
    width: el.width,
    height: el.height,
    angle: el.angle,
    strokeColor: el.strokeColor,
    backgroundColor: el.backgroundColor,
    fillStyle: el.fillStyle,
    strokeWidth: el.strokeWidth,
    strokeStyle: el.strokeStyle,
    roughness: el.roughness,
    opacity: el.opacity,
    groupIds: el.groupIds,
    frameId: null,
    index: null,
    roundness: el.roundness === 'round' ? { type: isLinear(el) ? 2 : 3 } : null,
    seed: el.seed,
    version: 1,
    versionNonce: randomSeed(),
    isDeleted: false,
    boundElements: null as { type: string; id: string }[] | null,
    updated: Date.now(),
    link: null,
    locked: false,
  };
}

function exportText(el: TextElement | ShapeElement, text: string, containerId: string | null) {
  return {
    text,
    fontSize: el.fontSize,
    fontFamily: excalidrawFontId(el.fontFamily),
    textAlign: el.textAlign,
    verticalAlign: containerId ? 'middle' : 'top',
    containerId,
    originalText: el.text,
    autoResize: true,
    lineHeight: lineHeightOf(el.fontFamily),
  };
}

/**
 * The formula as an SVG picture, for apps that have no formula element.
 * Drawn at four times the element's size so it stays sharp if the receiver
 * turns it into a bitmap; `null` when the formula cannot be typeset.
 */
function formulaDataUrl(el: FormulaElement): string | null {
  const scale = 4;
  const svg = formulaSvg(el.latex, Math.ceil(el.width * scale), Math.ceil(el.height * scale), el.strokeColor);
  return svg && `data:image/svg+xml;base64,${textToBase64(svg)}`;
}

/**
 * Converts our elements to Excalidraw's format so a copied selection can be
 * pasted there. Arrow attachments are not carried over. Formulas, which
 * Excalidraw has no element for, go as SVG pictures listed in `files`.
 * A picture goes with its bytes in `files` where `pictures` has them, and
 * as an image that says it has none where not.
 */
export function toExcalidraw(
  elements: readonly SceneElement[],
  pictures?: (id: string) => PictureRecord | undefined,
): { elements: object[]; files: Record<string, object> } {
  const out: object[] = [];
  const files: Record<string, object> = {};
  for (const el of elements) {
    if (isShape(el)) {
      const shape = exportBase(el);
      out.push(shape);
      if (el.text) {
        const layout = labelLayout(el);
        const text = layout.lines.join('\n');
        const { width } = measureText(text, el.fontSize, el.fontFamily);
        const labelId = randomId();
        shape.boundElements = [{ type: 'text', id: labelId }];
        out.push({
          ...exportBase(el),
          id: labelId,
          type: 'text',
          x: el.x + (el.width - width) / 2,
          y: el.y + layout.y,
          width,
          height: layout.height,
          backgroundColor: 'transparent',
          roundness: null,
          ...exportText(el, text, el.id),
        });
      }
    } else if (el.type === 'text') {
      out.push({ ...exportBase(el), ...exportText(el, el.text, null) });
    } else if (el.type === 'formula') {
      // Either way the source travels along, so pasting back here restores the formula.
      const customData = { inkboard: { type: 'formula', latex: el.latex, fontSize: el.fontSize, strokeColor: el.strokeColor } };
      const dataURL = formulaDataUrl(el);
      if (dataURL) {
        // A fresh id per copy: Excalidraw never replaces a file whose id it already has.
        const fileId = randomId();
        files[fileId] = { id: fileId, mimeType: 'image/svg+xml', dataURL, created: Date.now() };
        out.push({ ...exportBase(el), type: 'image', strokeColor: 'transparent', roundness: null, fileId, status: 'saved', scale: [1, 1], crop: null, customData });
      } else {
        // No picture to offer (the formula does not typeset): send the source as text.
        out.push({
          ...exportBase(el),
          type: 'text',
          roundness: null,
          text: el.latex,
          fontSize: el.fontSize,
          fontFamily: excalidrawFontId('code'),
          textAlign: 'left',
          verticalAlign: 'top',
          containerId: null,
          originalText: el.latex,
          autoResize: true,
          lineHeight: lineHeightOf('code'),
          customData,
        });
      }
    } else if (el.type === 'markdown') {
      // Excalidraw has no such element: the note goes as its source, with what makes it a note again when pasted back here.
      const { source, fontSize, width } = el;
      const customData = { inkboard: { type: 'markdown', source, fontSize, width } };
      out.push({
        ...exportBase(el),
        ...measureText(source, fontSize, 'code'),
        type: 'text',
        backgroundColor: 'transparent',
        roundness: null,
        text: source,
        fontSize,
        fontFamily: excalidrawFontId('code'),
        textAlign: 'left',
        verticalAlign: 'top',
        containerId: null,
        originalText: source,
        autoResize: true,
        lineHeight: lineHeightOf('code'),
        customData,
      });
    } else if (el.type === 'image') {
      // Only a name that can be a key of `files` without being anything else of it.
      const record = validPictureId(el.fileId) ? pictures?.(el.fileId) : undefined;
      // Under the id it has here, once however many elements show it: Excalidraw names the same bytes the same,
      // and takes them for a picture it already has.
      if (record && !Object.prototype.hasOwnProperty.call(files, el.fileId)) {
        files[el.fileId] = { id: el.fileId, mimeType: record.mimeType, dataURL: record.dataURL, created: Date.now() };
      }
      out.push({
        ...exportBase(el),
        type: 'image',
        strokeColor: 'transparent',
        backgroundColor: 'transparent',
        roundness: null,
        fileId: el.fileId,
        status: record ? 'saved' : 'error',
        scale: [1, 1],
        crop: null,
      });
    } else {
      // Excalidraw expects points relative to the first one.
      const [ox, oy] = el.points[0];
      const shared = {
        ...exportBase(el),
        x: el.x + ox,
        y: el.y + oy,
        points: el.points.map((p) => [p[0] - ox, p[1] - oy]),
        lastCommittedPoint: null,
      };
      if (el.type === 'freedraw') {
        out.push({ ...shared, pressures: el.pressures, simulatePressure: el.simulatePressure });
      } else {
        out.push({
          ...shared,
          startBinding: null,
          endBinding: null,
          startArrowhead: EXPORT_ARROWHEADS[el.startArrowhead],
          endArrowhead: EXPORT_ARROWHEADS[el.endArrowhead],
          elbowed: false,
        });
      }
    }
  }
  return { elements: out, files };
}

// ------------------------------------------------------------------ clipboard

export const CLIPBOARD_TYPE = 'excalidraw/clipboard';

/**
 * Serialises a selection for the clipboard. The payload is a valid
 * Excalidraw clipboard, with our own lossless copy alongside for pasting
 * back into this app. The bytes of the pictures `pictures` has go along
 * once, in `files`: our own copy names them by the same ids.
 */
export function serializeClipboard(elements: readonly SceneElement[], pictures?: (id: string) => PictureRecord | undefined): string {
  return JSON.stringify({ type: CLIPBOARD_TYPE, ...toExcalidraw(elements, pictures), inkboard: elements });
}

/**
 * Elements carried by pasted text, with the pictures that came along for
 * them, or `null` if the text is not a drawing. `limits` say which
 * pictures of a foreign drawing can be stored as they are.
 */
export function parseClipboard(text: string, limits?: PictureLimits): ImportResult | null {
  if (!text.includes('"elements"')) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRaw(data)) return null;
  const { files } = data;
  // Pictures of ours were stored here once already: they are taken as they are.
  const ours = (elements: SceneElement[]): ImportResult => ({
    elements,
    skipped: 0,
    files: readPictureRecords(files, pictureIds(elements)),
    unmade: [],
    dropped: 0,
  });
  if (Array.isArray(data.inkboard)) return ours(restoreElements(data.inkboard));
  if (data.type === 'inkboard') return ours(restoreElements(data.elements));
  if (data.type === CLIPBOARD_TYPE || data.type === 'excalidraw') return fromExcalidraw(data.elements, files, limits);
  return null;
}
