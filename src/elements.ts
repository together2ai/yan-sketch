import { clamp, distToPolyline, rotatePoint } from './math';
import { measureFormula } from './formula';
import { layoutMarkdown, type MarkdownLayout } from './markdownLayout';
import { MIN_PICTURE_SIZE } from './constants';
import { labelLayout, measureText, minHeightForLabel } from './text';
import type {
  BindableElement,
  Bounds,
  CurrentStyle,
  FormulaElement,
  FreedrawElement,
  ImageElement,
  LinearElement,
  MarkdownElement,
  Pt,
  SceneElement,
  ShapeElement,
  TextElement,
} from './types';
import { randomId, randomSeed } from './util';

// ---------------------------------------------------------------- type guards

export function isShape(el: SceneElement): el is ShapeElement {
  return el.type === 'rectangle' || el.type === 'diamond' || el.type === 'ellipse';
}

export function isLinear(el: SceneElement): el is LinearElement {
  return el.type === 'line' || el.type === 'arrow';
}

export function hasText(el: SceneElement): el is ShapeElement | TextElement {
  return el.type === 'text' || isShape(el);
}

export function hasPoints(el: SceneElement): el is LinearElement | FreedrawElement {
  return isLinear(el) || el.type === 'freedraw';
}

/** Text and formulas: the box follows the content, so it only ever scales proportionally. */
export function isAutoSized(el: SceneElement): el is TextElement | FormulaElement {
  return el.type === 'text' || el.type === 'formula';
}

/** Elements with a font size: text, formulas, Markdown notes and (for their label) shapes. */
export function hasFontSize(el: SceneElement): el is ShapeElement | TextElement | FormulaElement | MarkdownElement {
  return hasText(el) || el.type === 'formula' || el.type === 'markdown';
}

/** Shapes an arrow end can attach to; a picture is one, by its box. */
export function isBindable(el: SceneElement): el is BindableElement {
  return hasFontSize(el) || el.type === 'image';
}

/** Elements holding something that is typed: text, a shape's label, a formula's or a note's source. */
export function isTyped(el: SceneElement): el is ShapeElement | TextElement | FormulaElement | MarkdownElement {
  return hasFontSize(el);
}

/** The file format version a drawing of these elements needs: the oldest that can hold all of them. */
export function sceneVersionOf(elements: readonly SceneElement[]): 1 | 2 | 3 | 4 {
  if (elements.some((el) => el.type === 'image')) return 4;
  if (elements.some((el) => el.type === 'markdown')) return 3;
  return elements.some((el) => el.type === 'formula') ? 2 : 1;
}

// ------------------------------------------------------------------- creation

function baseProps(x: number, y: number, style: CurrentStyle) {
  return {
    id: randomId(),
    x,
    y,
    width: 0,
    height: 0,
    angle: 0,
    strokeColor: style.strokeColor,
    backgroundColor: style.backgroundColor,
    fillStyle: style.fillStyle,
    strokeWidth: style.strokeWidth,
    strokeStyle: style.strokeStyle,
    roughness: style.roughness,
    opacity: style.opacity,
    roundness: style.roundness,
    seed: randomSeed(),
    groupIds: [] as string[],
  };
}

export function newShape(type: ShapeElement['type'], x: number, y: number, style: CurrentStyle): ShapeElement {
  return {
    ...baseProps(x, y, style),
    type,
    text: '',
    fontSize: style.fontSize,
    fontFamily: style.fontFamily,
    textAlign: 'center',
  };
}

export function newLinear(type: LinearElement['type'], x: number, y: number, style: CurrentStyle): LinearElement {
  return {
    ...baseProps(x, y, style),
    type,
    backgroundColor: 'transparent',
    points: [
      [0, 0],
      [0, 0],
    ],
    startArrowhead: type === 'arrow' ? style.startArrowhead : 'none',
    endArrowhead: type === 'arrow' ? style.endArrowhead : 'none',
    startBinding: null,
    endBinding: null,
  };
}

export function newFreedraw(x: number, y: number, style: CurrentStyle, simulatePressure: boolean): FreedrawElement {
  return {
    ...baseProps(x, y, style),
    type: 'freedraw',
    backgroundColor: 'transparent',
    strokeStyle: 'solid',
    points: [[0, 0]],
    pressures: [],
    simulatePressure,
  };
}

export function newText(x: number, y: number, style: CurrentStyle, text = ''): TextElement {
  const el: TextElement = {
    ...baseProps(x, y, style),
    type: 'text',
    backgroundColor: 'transparent',
    text,
    fontSize: style.fontSize,
    fontFamily: style.fontFamily,
    textAlign: style.textAlign,
  };
  return fitTextSize(el);
}

/**
 * Re-measures a text element after its text or font changed. The edge the
 * text is aligned to stays where it was.
 */
export function fitTextSize(el: TextElement): TextElement {
  const { width, height } = measureText(el.text, el.fontSize, el.fontFamily);
  if (width === el.width && height === el.height) return el;
  const grow = width - el.width;
  const x = el.textAlign === 'center' ? el.x - grow / 2 : el.textAlign === 'right' ? el.x - grow : el.x;
  return { ...el, x, width, height };
}

export function newFormula(x: number, y: number, style: CurrentStyle, latex = ''): FormulaElement {
  const el: FormulaElement = {
    ...baseProps(x, y, style),
    type: 'formula',
    backgroundColor: 'transparent',
    latex,
    fontSize: style.fontSize,
  };
  return fitFormulaSize(el);
}

/** Font size at which a formula's source is shown when it cannot be typeset, relative to its own. */
export const FORMULA_SOURCE_SCALE = 0.8;

/**
 * Box for a formula that cannot be typeset right now (blank or invalid
 * source, or the engine is still loading): it fits the source text, which
 * is what gets drawn in its place.
 */
function formulaPlaceholderSize(el: FormulaElement): { width: number; height: number } {
  const source = el.latex.trim() ? el.latex : '公式';
  const text = measureText(source, el.fontSize * FORMULA_SOURCE_SCALE, 'code');
  return { width: Math.min(text.width, 640) + el.fontSize, height: text.height + el.fontSize / 2 };
}

/** Re-measures a formula after its source or font size changed. The top-left corner stays put. */
export function fitFormulaSize(el: FormulaElement): FormulaElement {
  const { width, height } = measureFormula(el.latex, el.fontSize) ?? formulaPlaceholderSize(el);
  if (width === el.width && height === el.height) return el;
  return { ...el, width, height };
}

// ------------------------------------------------------------- Markdown notes

/** Width of a new note, in characters of its body text: a comfortable line to read. */
const MARKDOWN_WIDTH_EM = 26;
/** Narrowest a note may be made, in the same unit: below it, words no longer fit a line. */
const MARKDOWN_MIN_WIDTH_EM = 8;
/** Widest a note may be made, at any text size: room for a new note of the largest text there is, twice over. */
export const MAX_MARKDOWN_WIDTH = 50_000;

/** Width of a new note with text of this size. */
export function newMarkdownWidth(fontSize: number): number {
  return fontSize * MARKDOWN_WIDTH_EM;
}

/** Space between the edge of a note's card and its text. */
export function markdownPadding(el: MarkdownElement): number {
  return el.fontSize * 1.2;
}

/** Narrowest width the note may be dragged to. */
export function minMarkdownWidth(el: MarkdownElement): number {
  return el.fontSize * MARKDOWN_MIN_WIDTH_EM;
}

/** The note typeset for the width it has now. It goes inside the card, `markdownPadding` from its edges. */
export function markdownContent(el: MarkdownElement): MarkdownLayout {
  return layoutMarkdown(el.source, el.width - markdownPadding(el) * 2, el.fontSize);
}

/**
 * `el` with another size, the corner it calls its top-left staying where it
 * is on the canvas, also when the element is rotated.
 */
function resizedFromCorner<T extends SceneElement>(el: T, width: number, height: number): T {
  // Upright, the corner is the same number as before, not one worked out again.
  if (!el.angle) return { ...el, width, height };
  // The centre moves, in the element's own frame, by half of what it grew each way.
  const dx = (width - el.width) / 2;
  const dy = (height - el.height) / 2;
  const [cx, cy] = elementCenter(el);
  const centerX = cx + dx * Math.cos(el.angle) - dy * Math.sin(el.angle);
  const centerY = cy + dx * Math.sin(el.angle) + dy * Math.cos(el.angle);
  return { ...el, x: centerX - width / 2, y: centerY - height / 2, width, height };
}

/**
 * Re-measures a note after its source, width or font changed: it is as
 * tall as its text needs, and never narrower or wider than a note may be
 * (a larger font makes it wider if it has to). Its top-left corner stays where it is
 * on the canvas, also when the note is rotated, so text grows downwards as
 * it is written. Returns `el` itself when it already has the right size.
 */
export function fitMarkdownSize(el: MarkdownElement): MarkdownElement {
  const width = clamp(el.width, minMarkdownWidth(el), MAX_MARKDOWN_WIDTH);
  const height = markdownContent({ ...el, width }).height + markdownPadding(el) * 2;
  return width === el.width && height === el.height ? el : resizedFromCorner(el, width, height);
}

export function newMarkdown(x: number, y: number, style: CurrentStyle, source = ''): MarkdownElement {
  const el: MarkdownElement = {
    ...baseProps(x, y, style),
    type: 'markdown',
    backgroundColor: 'transparent',
    width: newMarkdownWidth(style.fontSize),
    source,
    fontSize: style.fontSize,
  };
  return fitMarkdownSize(el);
}

// ------------------------------------------------------------------- pictures

/** Largest side a picture's box may have: what a length read from a file may be. */
const MAX_PICTURE_SIDE = 1e9;

/** A picture element. Its style is its own, not the current one: opaque, no stroke. */
export function newImage(fileId: string, x: number, y: number, width: number, height: number): ImageElement {
  return {
    id: randomId(),
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: 'transparent',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
    roundness: 'sharp',
    seed: randomSeed(),
    groupIds: [],
    type: 'image',
    fileId,
  };
}

/**
 * A picture's box with no side under MIN_PICTURE_SIZE: both sides grown by one factor about the centre; a side
 * of 0 becomes MIN_PICTURE_SIZE; no side over 1e9. Returns `el` itself when it is fine (so it is a fixed point).
 */
export function settlePictureBox<T extends ImageElement>(el: T): T {
  const fine = (side: number) => side >= MIN_PICTURE_SIZE && side <= MAX_PICTURE_SIDE;
  if (fine(el.width) && fine(el.height)) return el;
  // A side that is no length at all (nothing, or no number) has no share in the shape there is to keep.
  let width = el.width > 0 ? el.width : 0;
  let height = el.height > 0 ? el.height : 0;
  const least = Math.min(width || Infinity, height || Infinity);
  if (least < MIN_PICTURE_SIZE) {
    // The smaller side is the smallest there may be to the digit, not that times a quotient: settled once, it is settled.
    const grow = MIN_PICTURE_SIZE / least;
    width = width === least ? MIN_PICTURE_SIZE : width * grow;
    height = height === least ? MIN_PICTURE_SIZE : height * grow;
  }
  width = clamp(width, MIN_PICTURE_SIZE, MAX_PICTURE_SIDE);
  height = clamp(height, MIN_PICTURE_SIZE, MAX_PICTURE_SIDE);
  // The centre is what a turned box turns about: with it in place, the picture stays where it is at any angle.
  const half = (side: number) => (Number.isFinite(side) ? side / 2 : 0);
  return { ...el, x: el.x + half(el.width) - width / 2, y: el.y + half(el.height) - height / 2, width, height };
}

/** Grows a shape vertically, around its centre, until its label fits inside. */
export function growToFitLabel(el: ShapeElement): ShapeElement {
  const minHeight = minHeightForLabel(el);
  if (minHeight <= el.height) return el;
  return { ...el, y: el.y - (minHeight - el.height) / 2, height: minHeight };
}

// --------------------------------------------------------------------- points

/** An element's points in scene coordinates (ignoring rotation). */
export function scenePoints(el: LinearElement | FreedrawElement): Pt[] {
  return el.points.map((p) => [el.x + p[0], el.y + p[1]]);
}

/**
 * Replaces an element's points from scene coordinates, re-deriving its
 * position and size so the points stay normalised to the box origin.
 */
export function withScenePoints<T extends LinearElement | FreedrawElement>(el: T, points: readonly Pt[]): T {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of points) {
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  }
  return {
    ...el,
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    points: points.map(([px, py]): Pt => [px - minX, py - minY]),
  };
}

/**
 * Points along the drawn path of a line, relative to the element. Straight
 * for sharp lines; for round ones, samples of the same curve the renderer
 * draws, so hit testing follows what is on screen.
 */
export function linearPathPoints(el: LinearElement): Pt[] {
  const pts = el.points;
  if (el.roundness === 'sharp' || pts.length < 3) return pts;
  const out: Pt[] = [pts[0]];
  const at = (i: number) => pts[Math.min(Math.max(i, 0), pts.length - 1)];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    // Catmull-Rom segment expressed as a cubic Bézier.
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    for (let step = 1; step <= 12; step++) {
      const t = step / 12;
      const u = 1 - t;
      out.push([
        u * u * u * p1[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p2[0],
        u * u * u * p1[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p2[1],
      ]);
    }
  }
  return out;
}

// --------------------------------------------------------------------- bounds

export function elementCenter(el: SceneElement): Pt {
  return [el.x + el.width / 2, el.y + el.height / 2];
}

/** The four corners of an element's box after rotation, clockwise from top-left. */
export function elementCorners(el: SceneElement): Pt[] {
  const [cx, cy] = elementCenter(el);
  const x2 = el.x + el.width;
  const y2 = el.y + el.height;
  return [
    rotatePoint(el.x, el.y, cx, cy, el.angle),
    rotatePoint(x2, el.y, cx, cy, el.angle),
    rotatePoint(x2, y2, cx, cy, el.angle),
    rotatePoint(el.x, y2, cx, cy, el.angle),
  ];
}

/** Axis-aligned bounds of an element, accounting for rotation. */
export function elementBounds(el: SceneElement): Bounds {
  if (!el.angle) return [el.x, el.y, el.x + el.width, el.y + el.height];
  const corners = elementCorners(el);
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Bounds enclosing all `elements`; a zero box at the origin if there are none. */
export function commonBounds(elements: readonly SceneElement[]): Bounds {
  if (elements.length === 0) return [0, 0, 0, 0];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of elements) {
    const [x1, y1, x2, y2] = elementBounds(el);
    minX = Math.min(minX, x1);
    minY = Math.min(minY, y1);
    maxX = Math.max(maxX, x2);
    maxY = Math.max(maxY, y2);
  }
  return [minX, minY, maxX, maxY];
}

// ---------------------------------------------------------------- hit testing

/** Converts a scene point to coordinates relative to the element's unrotated top-left. */
export function toLocal(el: SceneElement, x: number, y: number): Pt {
  const [cx, cy] = elementCenter(el);
  const [lx, ly] = rotatePoint(x, y, cx, cy, -el.angle);
  return [lx - el.x, ly - el.y];
}

/**
 * Signed distance-like measure from a local point to a closed shape's
 * outline: negative inside, positive outside, roughly in pixels.
 */
function outlineDistance(el: BindableElement, px: number, py: number): number {
  const hw = Math.max(el.width / 2, 0.001);
  const hh = Math.max(el.height / 2, 0.001);
  const dx = Math.abs(px - el.width / 2);
  const dy = Math.abs(py - el.height / 2);
  if (el.type === 'ellipse') {
    const r = Math.hypot(dx / hw, dy / hh);
    if (r === 0) return -Math.min(hw, hh);
    // Scale the normalised overshoot back to pixels along the ray from the centre.
    return (r - 1) * (Math.hypot(dx, dy) / r);
  }
  if (el.type === 'diamond') {
    return (dx / hw + dy / hh - 1) / Math.hypot(1 / hw, 1 / hh);
  }
  return Math.max(dx - hw, dy - hh);
}

/**
 * The stretch of the line through the scene points `a` and `b` that lies
 * inside a shape's outline: where the line, followed from `a` towards `b`,
 * enters the shape and where it leaves it. Null if the line misses the
 * shape, or only touches it.
 */
export function lineInsideShape(el: BindableElement, a: Pt, b: Pt): [Pt, Pt] | null {
  const hw = el.width / 2;
  const hh = el.height / 2;
  if (!(hw > 0 && hh > 0)) return null;
  // In the shape's own frame, with its centre at the origin and its sides at -1 and 1.
  const [ax, ay] = toLocal(el, a[0], a[1]);
  const [bx, by] = toLocal(el, b[0], b[1]);
  const x = (ax - hw) / hw;
  const y = (ay - hh) / hh;
  const dx = (bx - ax) / hw;
  const dy = (by - ay) / hh;
  // Two points that are one, or so near that they are one in this frame, are no line.
  if (dx === 0 && dy === 0) return null;
  let enter = -Infinity;
  let leave = Infinity;
  if (el.type === 'ellipse') {
    // Where the line meets the unit circle.
    const lengthSq = dx * dx + dy * dy;
    const along = x * dx + y * dy;
    const inside = along * along - lengthSq * (x * x + y * y - 1);
    if (!(lengthSq > 0 && inside > 0)) return null;
    enter = (-along - Math.sqrt(inside)) / lengthSq;
    leave = (-along + Math.sqrt(inside)) / lengthSq;
  } else {
    // A box or a diamond is what lies on the near side of each of its four sides.
    const sides = el.type === 'diamond' ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [nx, ny] of sides) {
      const beyond = nx * x + ny * y - 1;
      const towards = nx * dx + ny * dy;
      if (towards > 0) leave = Math.min(leave, -beyond / towards);
      else if (towards < 0) enter = Math.max(enter, -beyond / towards);
      else if (beyond >= 0) return null;
    }
    if (!(enter < leave)) return null;
  }
  const at = (t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return [at(enter), at(leave)];
}

/** Whether a scene point is inside a shape's outline grown by `margin`. */
export function isInsideShape(el: BindableElement, x: number, y: number, margin = 0): boolean {
  const [px, py] = toLocal(el, x, y);
  return outlineDistance(el, px, py) <= margin;
}

/**
 * Whether a scene point hits an element. Unfilled shapes are hit only on
 * their outline or label, so shapes behind them stay reachable.
 */
export function hitTest(el: SceneElement, x: number, y: number, tolerance: number): boolean {
  const [px, py] = toLocal(el, x, y);
  // Curved lines can bulge slightly outside the box of their points.
  const slack = tolerance + (isLinear(el) ? Math.max(el.width, el.height) * 0.2 : el.strokeWidth);
  if (px < -slack || py < -slack || px > el.width + slack || py > el.height + slack) return false;

  switch (el.type) {
    case 'text':
    case 'formula':
    case 'markdown':
    case 'image':
      return px >= -tolerance && py >= -tolerance && px <= el.width + tolerance && py <= el.height + tolerance;
    case 'rectangle':
    case 'diamond':
    case 'ellipse': {
      const distance = outlineDistance(el, px, py);
      if (distance > tolerance) return false;
      if (el.backgroundColor !== 'transparent') return true;
      if (distance >= -tolerance) return true;
      if (!el.text) return false;
      const label = labelLayout(el);
      return px >= label.x && px <= label.x + label.width && py >= label.y && py <= label.y + label.height;
    }
    case 'line':
    case 'arrow':
      return distToPolyline(px, py, linearPathPoints(el)) <= tolerance + el.strokeWidth / 2;
    case 'freedraw':
      return distToPolyline(px, py, el.points) <= tolerance + el.strokeWidth * 2;
  }
}

/** Whether an element lies entirely within `bounds`. */
export function isWithin(el: SceneElement, bounds: Bounds): boolean {
  const [x1, y1, x2, y2] = elementBounds(el);
  return x1 >= bounds[0] && y1 >= bounds[1] && x2 <= bounds[2] && y2 <= bounds[3];
}

// ----------------------------------------------------------------- transforms

export function translateElement<T extends SceneElement>(el: T, dx: number, dy: number): T {
  return dx || dy ? { ...el, x: el.x + dx, y: el.y + dy } : el;
}

/**
 * Copies `elements` with fresh ids. Group membership and arrow attachments
 * between copied elements carry over to the copies; attachments to elements
 * that were not copied are dropped.
 */
export function cloneElements(elements: readonly SceneElement[]): SceneElement[] {
  const ids = new Map(elements.map((el) => [el.id, randomId()]));
  const groups = new Map<string, string>();
  const groupId = (id: string) => {
    let mapped = groups.get(id);
    if (!mapped) groups.set(id, (mapped = randomId()));
    return mapped;
  };
  return elements.map((el) => {
    const copy = { ...el, id: ids.get(el.id)!, seed: randomSeed(), groupIds: el.groupIds.map(groupId) };
    if (isLinear(copy)) {
      const remap = (binding: LinearElement['startBinding']) => {
        const target = binding && ids.get(binding.elementId);
        return binding && target ? { ...binding, elementId: target } : null;
      };
      copy.startBinding = remap(copy.startBinding);
      copy.endBinding = remap(copy.endBinding);
    }
    return copy;
  });
}
