import {
  commonBounds,
  elementCenter,
  fitFormulaSize,
  fitTextSize,
  hasFontSize,
  hasPoints,
  isAutoSized,
  isLinear,
  isShape,
  scenePoints,
  withScenePoints,
} from './elements';
import { MAX_FONT_SIZE, MIN_FONT_SIZE } from './constants';
import { clamp, normalizeAngle, rotatePoint } from './math';
import type { Bounds, Pt, SceneElement } from './types';

/** Resize handles are named by compass direction; `rotate` sits above the top edge. */
export type HandleType = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se' | 'rotate';
export type CornerHandle = 'nw' | 'ne' | 'sw' | 'se';

export interface Handle {
  type: HandleType;
  /** Centre of the handle in scene coordinates. */
  x: number;
  y: number;
}

/** The box selection handles are laid out around. */
export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  /** Corner handles only, scaling proportionally (text and multi-selections). */
  proportional: boolean;
}

/** Screen-pixel gap between an element and its selection frame. */
export const FRAME_PADDING = 8;
const ROTATE_HANDLE_OFFSET = 22;
/** Smaller than the padding, so an element's own outline stays grabbable next to a handle. */
const HANDLE_HIT_RADIUS = 7;

/**
 * The frame for the current selection, or `null` when there is none or it is
 * a single line/arrow (those are edited through their points instead).
 */
export function selectionFrame(selected: readonly SceneElement[]): Frame | null {
  if (selected.length === 0) return null;
  if (selected.length === 1) {
    const el = selected[0];
    if (isLinear(el)) return null;
    return { x: el.x, y: el.y, width: el.width, height: el.height, angle: el.angle, proportional: isAutoSized(el) };
  }
  const [x1, y1, x2, y2] = commonBounds(selected);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1, angle: 0, proportional: true };
}

/** Position of a handle on a frame grown by `pad` on every side. */
function handlePosition(frame: Frame, type: HandleType, pad: number, rotateOffset: number): Pt {
  const x1 = frame.x - pad;
  const y1 = frame.y - pad;
  const x2 = frame.x + frame.width + pad;
  const y2 = frame.y + frame.height + pad;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  if (type === 'rotate') return rotatePoint(mx, y1 - rotateOffset, mx, my, frame.angle);
  const x = type.includes('w') ? x1 : type.includes('e') ? x2 : mx;
  const y = type.includes('n') ? y1 : type.includes('s') ? y2 : my;
  return rotatePoint(x, y, mx, my, frame.angle);
}

export function getHandles(frame: Frame, zoom: number): Handle[] {
  const types: HandleType[] = ['nw', 'ne', 'se', 'sw', 'rotate'];
  // Side handles would crowd the corners of a small element.
  if (!frame.proportional) {
    if (frame.width * zoom >= 56) types.push('n', 's');
    if (frame.height * zoom >= 56) types.push('e', 'w');
  }
  return types.map((type) => {
    const [x, y] = handlePosition(frame, type, FRAME_PADDING / zoom, ROTATE_HANDLE_OFFSET / zoom);
    return { type, x, y };
  });
}

export function handleAt(handles: readonly Handle[], x: number, y: number, zoom: number): Handle | null {
  const radius = HANDLE_HIT_RADIUS / zoom;
  let best: Handle | null = null;
  let bestDistance = radius;
  for (const handle of handles) {
    const distance = Math.hypot(handle.x - x, handle.y - y);
    if (distance <= bestDistance) {
      best = handle;
      bestDistance = distance;
    }
  }
  return best;
}

/** The point on the element's own box (no padding) that a resize handle controls. */
export function handleAnchor(frame: Frame, type: HandleType): Pt {
  return handlePosition(frame, type, 0, 0);
}

export function isPointInFrame(frame: Frame, x: number, y: number, pad: number): boolean {
  const cx = frame.x + frame.width / 2;
  const cy = frame.y + frame.height / 2;
  const [lx, ly] = rotatePoint(x, y, cx, cy, -frame.angle);
  return lx >= frame.x - pad && lx <= frame.x + frame.width + pad && ly >= frame.y - pad && ly <= frame.y + frame.height + pad;
}

const HANDLE_DIRECTION: Record<Exclude<HandleType, 'rotate'>, number> = {
  n: 0,
  ne: 45,
  e: 90,
  se: 135,
  s: 180,
  sw: 225,
  w: 270,
  nw: 315,
};
const RESIZE_CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'];

/** CSS cursor for a handle, turned to match the frame's rotation. */
export function cursorForHandle(type: HandleType, angle: number): string {
  if (type === 'rotate') return 'grab';
  const degrees = HANDLE_DIRECTION[type] + (angle * 180) / Math.PI;
  return RESIZE_CURSORS[Math.round((((degrees % 180) + 180) % 180) / 45) % 4];
}

// --------------------------------------------------------------------- resize

export interface ResizeOptions {
  keepAspect: boolean;
  fromCenter: boolean;
}

/**
 * Resizes one element by dragging `handle` to the scene point `(px, py)`.
 * Works in the element's own rotated frame, so the opposite edge stays put
 * on screen. Dragging past the opposite edge flips the element.
 */
export function resizeSingle(
  orig: SceneElement,
  handle: Exclude<HandleType, 'rotate'>,
  px: number,
  py: number,
  { keepAspect, fromCenter }: ResizeOptions,
): SceneElement {
  const [cx, cy] = elementCenter(orig);
  const [lx, ly] = rotatePoint(px, py, cx, cy, -orig.angle);
  let x1 = orig.x;
  let y1 = orig.y;
  let x2 = orig.x + orig.width;
  let y2 = orig.y + orig.height;
  const west = handle.includes('w');
  const east = handle.includes('e');
  const north = handle.includes('n');
  const south = handle.includes('s');
  if (west) x1 = lx;
  if (east) x2 = lx;
  if (north) y1 = ly;
  if (south) y2 = ly;
  if (fromCenter) {
    if (west) x2 = 2 * cx - x1;
    if (east) x1 = 2 * cx - x2;
    if (north) y2 = 2 * cy - y1;
    if (south) y1 = 2 * cy - y2;
  }

  if (keepAspect && orig.width > 0 && orig.height > 0) {
    const w = x2 - x1;
    const h = y2 - y1;
    if ((west || east) && (north || south)) {
      const scale = Math.max(Math.abs(w) / orig.width, Math.abs(h) / orig.height);
      const nw = scale * orig.width * (w < 0 ? -1 : 1);
      const nh = scale * orig.height * (h < 0 ? -1 : 1);
      if (fromCenter) {
        x1 = cx - nw / 2;
        x2 = cx + nw / 2;
        y1 = cy - nh / 2;
        y2 = cy + nh / 2;
      } else {
        if (west) x1 = x2 - nw;
        else x2 = x1 + nw;
        if (north) y1 = y2 - nh;
        else y2 = y1 + nh;
      }
    } else if (west || east) {
      const nh = (Math.abs(w) * orig.height) / orig.width;
      y1 = cy - nh / 2;
      y2 = cy + nh / 2;
    } else {
      const nw = (Math.abs(h) * orig.width) / orig.height;
      x1 = cx - nw / 2;
      x2 = cx + nw / 2;
    }
  }

  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);
  // The box centre moved in the element's frame; map it back to the scene.
  const [ncx, ncy] = rotatePoint((x1 + x2) / 2, (y1 + y2) / 2, cx, cy, orig.angle);
  const next = { ...orig, x: ncx - width / 2, y: ncy - height / 2, width, height };

  if (next.type === 'freedraw' && orig.type === 'freedraw') {
    const sx = orig.width ? (x2 - x1) / orig.width : 1;
    const sy = orig.height ? (y2 - y1) / orig.height : 1;
    next.points = orig.points.map((p) => [
      (sx < 0 ? orig.width - p[0] : p[0]) * Math.abs(sx),
      (sy < 0 ? orig.height - p[1] : p[1]) * Math.abs(sy),
    ]);
  }
  if (isAutoSized(next) && isAutoSized(orig) && orig.height > 0) {
    next.fontSize = clamp(orig.fontSize * (height / orig.height), MIN_FONT_SIZE, MAX_FONT_SIZE);
  }
  // A shape scaled as a whole takes its label along, by the same factor,
  // as a selection of several elements does. One that is only stretched
  // keeps the font size, and the label wraps to the new width.
  if (keepAspect && isShape(next) && isShape(orig) && orig.text && orig.width > 0 && orig.height > 0) {
    next.fontSize = clamp(orig.fontSize * (width / orig.width), MIN_FONT_SIZE, MAX_FONT_SIZE);
  }
  return next;
}

function scaleElement(el: SceneElement, ax: number, ay: number, scale: number): SceneElement {
  const [cx, cy] = elementCenter(el);
  const width = el.width * scale;
  const height = el.height * scale;
  const next = {
    ...el,
    x: ax + (cx - ax) * scale - width / 2,
    y: ay + (cy - ay) * scale - height / 2,
    width,
    height,
  };
  if (hasPoints(next) && hasPoints(el)) next.points = el.points.map((p) => [p[0] * scale, p[1] * scale]);
  if (hasFontSize(next) && hasFontSize(el)) next.fontSize = clamp(el.fontSize * scale, MIN_FONT_SIZE, MAX_FONT_SIZE);
  return next;
}

/**
 * Scales a multi-selection proportionally by dragging a corner of its
 * bounds to `(px, py)`. Rotated members keep their angle, which is why the
 * scale has to be uniform.
 */
export function resizeGroup(
  originals: readonly SceneElement[],
  bounds: Bounds,
  handle: CornerHandle,
  px: number,
  py: number,
  fromCenter: boolean,
): SceneElement[] {
  const [x1, y1, x2, y2] = bounds;
  const west = handle.includes('w');
  const north = handle.includes('n');
  const ax = fromCenter ? (x1 + x2) / 2 : west ? x2 : x1;
  const ay = fromCenter ? (y1 + y2) / 2 : north ? y2 : y1;
  const dx = (west ? x1 : x2) - ax;
  const dy = (north ? y1 : y2) - ay;
  const lengthSq = dx * dx + dy * dy;
  // Project the pointer onto the diagonal through the dragged corner.
  const scale = lengthSq ? Math.max(((px - ax) * dx + (py - ay) * dy) / lengthSq, 0.02) : 1;
  return originals.map((el) => scaleElement(el, ax, ay, scale));
}

/** After a resize, text boxes are re-measured at their final font size. */
export function settleAfterResize(el: SceneElement): SceneElement {
  if (!isAutoSized(el)) return el;
  const fontSize = Math.round(el.fontSize * 10) / 10;
  const [cx, cy] = elementCenter(el);
  const fitted =
    el.type === 'text' ? fitTextSize({ ...el, fontSize, width: 0, height: 0 }) : fitFormulaSize({ ...el, fontSize });
  return { ...fitted, x: cx - fitted.width / 2, y: cy - fitted.height / 2 };
}

// --------------------------------------------------------------------- rotate

/** Rotates elements by `delta` radians around `(cx, cy)`. */
export function rotateElements(originals: readonly SceneElement[], cx: number, cy: number, delta: number): SceneElement[] {
  return originals.map((el) => {
    if (isLinear(el)) {
      // Lines have no angle of their own: turn their points instead.
      return withScenePoints(
        el,
        scenePoints(el).map((p) => rotatePoint(p[0], p[1], cx, cy, delta)),
      );
    }
    const [ecx, ecy] = elementCenter(el);
    const [ncx, ncy] = rotatePoint(ecx, ecy, cx, cy, delta);
    return { ...el, x: ncx - el.width / 2, y: ncy - el.height / 2, angle: normalizeAngle(el.angle + delta) };
  });
}
