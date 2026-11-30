import type { RoughCanvas } from 'roughjs/bin/canvas';
import { ACCENT, GRID_SIZE } from './constants';
import {
  elementBounds,
  elementCenter,
  FORMULA_SOURCE_SCALE,
  isLinear,
  linearPathPoints,
  markdownContent,
  markdownPadding,
} from './elements';
import { paintFormula } from './formula';
import { paintAsOne } from './layer';
import { clipToNoteCard, paintMarkdown, paintNoteCard } from './markdownPaint';
import { noteTheme } from './markdownTheme';
import { rotatePoint } from './math';
import type { PictureLook, PictureSource } from './pictures';
import { getDrawables, getFreedrawPath } from './shapes';
import type { Store } from './store';
import { baselineOffset, fontString, labelLayout, lineHeightPx } from './text';
import { FRAME_PADDING, getHandles, selectionFrame, type Frame } from './transform';
import type { Bounds, FormulaElement, LinearElement, Pt, SceneElement, TextAlign, TextProps } from './types';

// ------------------------------------------------------------------- elements

function drawTextLines(
  ctx: CanvasRenderingContext2D,
  style: TextProps & { strokeColor: string },
  lines: readonly string[],
  x: number,
  y: number,
  width: number,
  align: TextAlign,
): void {
  ctx.font = fontString(style.fontSize, style.fontFamily);
  ctx.fillStyle = style.strokeColor;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = align;
  const anchorX = align === 'left' ? x : align === 'center' ? x + width / 2 : x + width;
  const lineHeight = lineHeightPx(style.fontSize, style.fontFamily);
  const baseline = baselineOffset(style.fontSize, style.fontFamily);
  lines.forEach((line, i) => ctx.fillText(line, anchorX, y + i * lineHeight + baseline));
}

/**
 * Stand-in for a formula that cannot be typeset (blank, invalid, or the
 * engine is still loading): its source in a dashed box, so the element stays
 * visible and can be selected and fixed.
 */
function drawFormulaPlaceholder(ctx: CanvasRenderingContext2D, el: FormulaElement): void {
  ctx.save();
  ctx.globalAlpha *= 0.6;
  ctx.strokeStyle = el.strokeColor;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.roundRect(0.5, 0.5, Math.max(el.width - 1, 0), Math.max(el.height - 1, 0), 4);
  ctx.stroke();
  ctx.beginPath();
  ctx.rect(0, 0, el.width, el.height);
  ctx.clip();
  const style = { text: '', fontSize: el.fontSize * FORMULA_SOURCE_SCALE, fontFamily: 'code', textAlign: 'left', strokeColor: el.strokeColor } as const;
  const lines = (el.latex.trim() ? el.latex : '公式').split('\n');
  drawTextLines(ctx, style, lines, el.fontSize / 2, el.fontSize / 4, el.width, 'left');
  ctx.restore();
}

/** The colours of the box that stands in for a picture that is not shown, on the canvas and in an SVG alike. */
export const PICTURE_PLACEHOLDER = { fill: '#e9ecef', border: '#adb5bd', label: '#868e96' } as const;

/**
 * What the box that stands in for a picture says, and in what size: why
 * it is not shown. `null` for one that is only on its way: it says nothing.
 */
export function picturePlaceholderLabel(
  state: Exclude<PictureLook['state'], 'ready'>,
  height: number,
): { text: string; fontSize: number; y: number } | null {
  if (state === 'loading') return null;
  const fontSize = Math.min(14, height / 3);
  // One line, set in the middle of the box.
  return { text: state === 'missing' ? '图片丢失' : '无法显示', fontSize, y: (height - lineHeightPx(fontSize, 'normal')) / 2 };
}

/**
 * Stand-in for a picture that cannot be painted (its bytes are not here,
 * or are none this build shows) or not yet: a grey box in its place, so the
 * element stays visible and can be selected, moved and deleted.
 */
function paintPicturePlaceholder(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: Exclude<PictureLook['state'], 'ready'>,
): void {
  ctx.save();
  ctx.fillStyle = PICTURE_PLACEHOLDER.fill;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = PICTURE_PLACEHOLDER.border;
  ctx.lineWidth = 1;
  // Round ends would run the dashes into one another.
  ctx.lineCap = 'butt';
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(0.5, 0.5, Math.max(width - 1, 0), Math.max(height - 1, 0));
  const label = picturePlaceholderLabel(state, height);
  if (label) {
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    const style = { text: '', fontSize: label.fontSize, fontFamily: 'normal', textAlign: 'center', strokeColor: PICTURE_PLACEHOLDER.label } as const;
    drawTextLines(ctx, style, [label.text], 0, label.y, width, 'center');
  }
  ctx.restore();
}

export interface ElementRenderOptions {
  /** Skip the element's text, e.g. while it is shown in the text box instead. */
  hideText?: boolean;
  /** Extra opacity multiplier. */
  alpha?: number;
  /** The canvas is shown through the app's dark-mode filter, which what has colours of its own allows for. */
  filtered?: boolean;
  /** Where the pictures of image elements come from; without it they are painted as missing. */
  pictures?: PictureSource;
}

/** Draws one element. The context must already map scene coordinates. */
export function renderElement(
  ctx: CanvasRenderingContext2D,
  rc: RoughCanvas,
  el: SceneElement,
  options: ElementRenderOptions = {},
): void {
  ctx.save();
  ctx.globalAlpha = (el.opacity / 100) * (options.alpha ?? 1);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const [cx, cy] = elementCenter(el);
  ctx.translate(cx, cy);
  if (el.angle) ctx.rotate(el.angle);
  ctx.translate(-el.width / 2, -el.height / 2);

  switch (el.type) {
    case 'freedraw':
      ctx.fillStyle = el.strokeColor;
      ctx.fill(getFreedrawPath(el));
      break;
    case 'text':
      if (!options.hideText) drawTextLines(ctx, el, el.text.split('\n'), 0, 0, el.width, el.textAlign);
      break;
    case 'formula':
      // Stays visible while its source is edited: the canvas is the live preview.
      if (!paintFormula(ctx, el.latex, el.width, el.height, el.strokeColor)) drawFormulaPlaceholder(ctx, el);
      break;
    case 'markdown': {
      // A note is a document of its own, in its own colours: the light look, or on the
      // app's dark canvas the dark one. Like a formula it stays visible while its source
      // is edited: the canvas is the live preview.
      const theme = noteTheme(options.filtered ?? false);
      const paint = (target: CanvasRenderingContext2D) => {
        paintNoteCard(target, el.width, el.height, el.fontSize, theme);
        clipToNoteCard(target, el.width, el.height, el.fontSize);
        const padding = markdownPadding(el);
        target.translate(padding, padding);
        paintMarkdown(target, markdownContent(el), theme);
      };
      // A see-through note is see-through evenly: its card, and what lies on it, are painted as one.
      if (!(ctx.globalAlpha < 1 && paintAsOne(ctx, el.width, el.height, paint))) paint(ctx);
      break;
    }
    case 'image': {
      const look = options.pictures?.look(el.fileId, options.filtered ?? false) ?? { state: 'missing' as const };
      if (look.state === 'ready') {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        try {
          ctx.drawImage(look.image, 0, 0, el.width, el.height);
        } catch {
          // Never unbalance save / restore: one picture that cannot be drawn would take every element after it along.
        }
      } else {
        const paint = (target: CanvasRenderingContext2D) => paintPicturePlaceholder(target, el.width, el.height, look.state);
        // A see-through stand-in is see-through evenly, its words no darker than its ground.
        if (!(ctx.globalAlpha < 1 && paintAsOne(ctx, el.width, el.height, paint))) paint(ctx);
      }
      break;
    }
    case 'line':
    case 'arrow':
      for (const drawable of getDrawables(el)) rc.draw(drawable);
      break;
    default:
      for (const drawable of getDrawables(el)) rc.draw(drawable);
      if (el.text && !options.hideText) {
        const label = labelLayout(el);
        drawTextLines(ctx, el, label.lines, label.x, label.y, label.width, 'center');
      }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------- scene

export interface SceneView {
  /** Canvas size in CSS pixels. */
  width: number;
  height: number;
  dpr: number;
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export interface SceneRenderOptions {
  background: string;
  grid: boolean;
  editingId: string | null;
  /** Elements the eraser is about to delete, drawn faded. */
  erasing: ReadonlySet<string>;
  /** The app is in dark mode: the canvas painted here is shown through its dark-mode filter. */
  dark: boolean;
  /** Where the pictures of image elements come from. */
  pictures?: PictureSource;
}

function drawGrid(ctx: CanvasRenderingContext2D, view: SceneView): void {
  const step = GRID_SIZE * view.zoom;
  // Below this the minor lines merge into a grey wash; show only major ones.
  const stride = step < 8 ? 5 : 1;
  const firstX = Math.floor(-view.scrollX / GRID_SIZE);
  const firstY = Math.floor(-view.scrollY / GRID_SIZE);
  ctx.lineWidth = 1;
  for (const major of [false, true]) {
    ctx.beginPath();
    for (let i = firstX; (i * GRID_SIZE + view.scrollX) * view.zoom <= view.width; i++) {
      if ((i % 5 === 0) !== major || i % stride !== 0) continue;
      const x = Math.round((i * GRID_SIZE + view.scrollX) * view.zoom) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, view.height);
    }
    for (let j = firstY; (j * GRID_SIZE + view.scrollY) * view.zoom <= view.height; j++) {
      if ((j % 5 === 0) !== major || j % stride !== 0) continue;
      const y = Math.round((j * GRID_SIZE + view.scrollY) * view.zoom) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(view.width, y);
    }
    ctx.strokeStyle = major ? 'rgba(0, 0, 0, 0.12)' : 'rgba(0, 0, 0, 0.055)';
    ctx.stroke();
  }
}

/** Paints the whole drawing as seen through `view`. */
export function renderScene(
  ctx: CanvasRenderingContext2D,
  rc: RoughCanvas,
  elements: readonly SceneElement[],
  view: SceneView,
  options: SceneRenderOptions,
): void {
  const { dpr, zoom, scrollX, scrollY } = view;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = options.background;
  ctx.fillRect(0, 0, view.width, view.height);
  if (options.grid) drawGrid(ctx, view);

  ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * zoom * scrollX, dpr * zoom * scrollY);
  const visible: Bounds = [-scrollX, -scrollY, view.width / zoom - scrollX, view.height / zoom - scrollY];
  for (const el of elements) {
    const [x1, y1, x2, y2] = elementBounds(el);
    // Strokes, arrowheads and curve bulges extend past the element's box.
    const margin = 40 + (isLinear(el) ? Math.max(el.width, el.height) * 0.2 : 0);
    if (x2 + margin < visible[0] || y2 + margin < visible[1] || x1 - margin > visible[2] || y1 - margin > visible[3]) {
      continue;
    }
    renderElement(ctx, rc, el, {
      hideText: el.id === options.editingId,
      alpha: options.erasing.has(el.id) ? 0.2 : 1,
      filtered: options.dark,
      pictures: options.pictures,
    });
  }
}

// -------------------------------------------------------------------- overlay

export interface LinearHandle {
  /** `point` moves an existing point; `mid` inserts a new one at `index`. */
  kind: 'point' | 'mid';
  index: number;
  x: number;
  y: number;
}

/** Edit handles of a line: one per point, plus one in the middle of each long-enough segment. */
export function linearHandles(el: LinearElement, zoom: number): LinearHandle[] {
  const handles: LinearHandle[] = el.points.map((p, index) => ({
    kind: 'point',
    index,
    x: el.x + p[0],
    y: el.y + p[1],
  }));
  const path = linearPathPoints(el);
  const samplesPerSegment = path === el.points ? 0 : (path.length - 1) / (el.points.length - 1);
  for (let i = 0; i < el.points.length - 1; i++) {
    const a = el.points[i];
    const b = el.points[i + 1];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) * zoom < 40) continue;
    const mid: Pt = samplesPerSegment
      ? path[Math.round((i + 0.5) * samplesPerSegment)]
      : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    handles.push({ kind: 'mid', index: i + 1, x: el.x + mid[0], y: el.y + mid[1] });
  }
  return handles;
}

export interface OverlayState {
  /** Rubber-band selection rectangle in scene coordinates. */
  marquee: Bounds | null;
  /** Shape an arrow end being dragged would attach to. */
  bindTargetId: string | null;
}

function framePolygon(frame: Frame, pad: number): Pt[] {
  const x1 = frame.x - pad;
  const y1 = frame.y - pad;
  const x2 = frame.x + frame.width + pad;
  const y2 = frame.y + frame.height + pad;
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  return [
    rotatePoint(x1, y1, cx, cy, frame.angle),
    rotatePoint(x2, y1, cx, cy, frame.angle),
    rotatePoint(x2, y2, cx, cy, frame.angle),
    rotatePoint(x1, y2, cx, cy, frame.angle),
  ];
}

/** Paints selection outlines, handles and other transient editing chrome. */
export function renderOverlay(ctx: CanvasRenderingContext2D, store: Store, view: SceneView, state: OverlayState): void {
  const { dpr, zoom, scrollX, scrollY } = view;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, view.width, view.height);
  const toScreen = (p: Pt): Pt => [(p[0] + scrollX) * zoom, (p[1] + scrollY) * zoom];

  const strokePolygon = (points: Pt[]) => {
    ctx.beginPath();
    points.map(toScreen).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.stroke();
  };
  const drawSquareHandle = (p: Pt, angle: number) => {
    const [x, y] = toScreen(p);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.roundRect(-4, -4, 8, 8, 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };
  const drawRoundHandle = (p: Pt, radius: number) => {
    const [x, y] = toScreen(p);
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  ctx.lineJoin = 'round';

  const bindTarget = state.bindTargetId ? store.get(state.bindTargetId) : undefined;
  if (bindTarget) {
    const [cx, cy] = toScreen(elementCenter(bindTarget));
    const w = bindTarget.width * zoom + 10;
    const h = bindTarget.height * zoom + 10;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(bindTarget.angle);
    ctx.beginPath();
    if (bindTarget.type === 'ellipse') {
      ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
    } else if (bindTarget.type === 'diamond') {
      ctx.moveTo(0, -h / 2);
      ctx.lineTo(w / 2, 0);
      ctx.lineTo(0, h / 2);
      ctx.lineTo(-w / 2, 0);
      ctx.closePath();
    } else {
      ctx.roundRect(-w / 2, -h / 2, w, h, 8);
    }
    ctx.strokeStyle = ACCENT;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
  }

  if (!store.app.editingId) {
    const selected = store.selected();
    const pad = FRAME_PADDING / zoom;
    ctx.strokeStyle = ACCENT;
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 1;

    if (selected.length > 1) {
      // Each member gets its own outline inside the shared frame.
      ctx.globalAlpha = 0.7;
      for (const el of selected) {
        strokePolygon(framePolygon({ ...el, proportional: false, flows: false }, isLinear(el) ? pad : pad / 2));
      }
      ctx.globalAlpha = 1;
    }

    const frame = selectionFrame(selected);
    if (frame) {
      if (selected.length > 1) ctx.setLineDash([4, 4]);
      strokePolygon(framePolygon(frame, pad));
      ctx.setLineDash([]);
      ctx.lineWidth = 1.25;
      for (const handle of getHandles(frame, zoom)) {
        if (handle.type === 'rotate') drawRoundHandle([handle.x, handle.y], 4.5);
        else drawSquareHandle([handle.x, handle.y], frame.angle);
      }
    } else if (selected.length === 1 && isLinear(selected[0])) {
      ctx.lineWidth = 1.25;
      for (const handle of linearHandles(selected[0], zoom)) {
        ctx.globalAlpha = handle.kind === 'mid' ? 0.55 : 1;
        drawRoundHandle([handle.x, handle.y], handle.kind === 'mid' ? 3.5 : 5);
      }
      ctx.globalAlpha = 1;
    }
  }

  if (state.marquee) {
    const [x1, y1] = toScreen([state.marquee[0], state.marquee[1]]);
    const [x2, y2] = toScreen([state.marquee[2], state.marquee[3]]);
    ctx.fillStyle = 'rgba(13, 148, 136, 0.08)';
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1;
    ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    ctx.strokeRect(x1 + 0.5, y1 + 0.5, x2 - x1, y2 - y1);
  }
}
