import { BINDING_GAP, BINDING_MARGIN } from './constants';
import {
  elementCenter,
  isBindable,
  isInsideShape,
  isLinear,
  scenePoints,
  toLocal,
  translateElement,
  withScenePoints,
} from './elements';
import { clamp, rotatePoint } from './math';
import type { BindableElement, Binding, LinearElement, Pt, SceneElement } from './types';
import { mapPreserving } from './util';

/**
 * Arrow attachment. An arrow end bound to a shape aims at an anchor point
 * inside that shape and stops at the shape's outline, so the arrow stays
 * connected however the shape is moved, resized or rotated.
 */

type Target = BindableElement;

/**
 * The shape an arrow end at `(x, y)` would attach to. Where shapes nest (a
 * box inside a larger container), the smallest one wins regardless of
 * stacking order, since that is the one being pointed at.
 */
export function bindableAt(elements: readonly SceneElement[], x: number, y: number): Target | null {
  let best: Target | null = null;
  // Later elements are on top, so `<=` lets the upper of two equal shapes win.
  for (const el of elements) {
    if (!isBindable(el) || !isInsideShape(el, x, y, BINDING_MARGIN)) continue;
    if (!best || el.width * el.height <= best.width * best.height) best = el;
  }
  return best;
}

/** Binds to `target`, aiming at `(x, y)` — or at its centre when the point is close to it. */
export function makeBinding(target: Target, x: number, y: number): Binding {
  const [cx, cy] = elementCenter(target);
  // A point in the margin just outside the outline is pulled inside first.
  let px = x;
  let py = y;
  for (let i = 0; i < 20 && !isInsideShape(target, px, py); i++) {
    px = cx + (px - cx) * 0.9;
    py = cy + (py - cy) * 0.9;
  }
  const [lx, ly] = toLocal(target, px, py);
  let ax = target.width ? clamp(lx / target.width, 0, 1) : 0.5;
  let ay = target.height ? clamp(ly / target.height, 0, 1) : 0.5;
  if (Math.abs(ax - 0.5) < 0.2 && Math.abs(ay - 0.5) < 0.2) {
    ax = 0.5;
    ay = 0.5;
  }
  return { elementId: target.id, ax, ay };
}

/** Scene position of a binding's anchor. */
export function anchorPoint(target: Target, binding: Binding): Pt {
  const [cx, cy] = elementCenter(target);
  return rotatePoint(target.x + binding.ax * target.width, target.y + binding.ay * target.height, cx, cy, target.angle);
}

/**
 * Where an arrow coming from `from` and aimed at `anchor` (inside `target`)
 * should end: on the target's outline, leaving a small gap.
 */
function clipToOutline(target: Target, anchor: Pt, from: Pt): Pt {
  if (isInsideShape(target, from[0], from[1], BINDING_GAP)) return anchor;
  // `from` is outside and `anchor` inside a convex outline, so there is
  // exactly one crossing between them; bisect for it.
  let outside = 0;
  let inside = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (outside + inside) / 2;
    const x = from[0] + (anchor[0] - from[0]) * mid;
    const y = from[1] + (anchor[1] - from[1]) * mid;
    if (isInsideShape(target, x, y, BINDING_GAP)) inside = mid;
    else outside = mid;
  }
  return [from[0] + (anchor[0] - from[0]) * outside, from[1] + (anchor[1] - from[1]) * outside];
}

function rebindArrow(arrow: LinearElement, byId: ReadonlyMap<string, SceneElement>): LinearElement {
  const resolve = (binding: Binding | null): Target | null => {
    const target = binding && byId.get(binding.elementId);
    return target && isBindable(target) ? target : null;
  };
  const startTarget = resolve(arrow.startBinding);
  const endTarget = resolve(arrow.endBinding);
  const startBinding = startTarget ? arrow.startBinding : null;
  const endBinding = endTarget ? arrow.endBinding : null;

  const pts = scenePoints(arrow);
  const last = pts.length - 1;
  const startAnchor = startTarget && startBinding ? anchorPoint(startTarget, startBinding) : null;
  const endAnchor = endTarget && endBinding ? anchorPoint(endTarget, endBinding) : null;
  // A straight arrow bound at both ends runs anchor to anchor, clipped at each outline.
  const straight = pts.length === 2;
  const next = pts.slice();
  if (startTarget && startAnchor) {
    next[0] = clipToOutline(startTarget, startAnchor, straight ? (endAnchor ?? pts[1]) : pts[1]);
  }
  if (endTarget && endAnchor) {
    next[last] = clipToOutline(endTarget, endAnchor, straight ? (startAnchor ?? pts[0]) : pts[last - 1]);
  }

  const moved = (a: Pt, b: Pt) => Math.abs(a[0] - b[0]) > 1e-6 || Math.abs(a[1] - b[1]) > 1e-6;
  const pointsChanged = moved(next[0], pts[0]) || moved(next[last], pts[last]);
  if (!pointsChanged && startBinding === arrow.startBinding && endBinding === arrow.endBinding) return arrow;
  const updated = pointsChanged ? withScenePoints(arrow, next) : arrow;
  return { ...updated, startBinding, endBinding };
}

/**
 * Re-attaches every bound arrow end to its shape's current outline, and
 * drops bindings whose shape is gone. Returns the same array when nothing
 * needed to change.
 */
export function rebindArrows(elements: readonly SceneElement[]): readonly SceneElement[] {
  let byId: Map<string, SceneElement> | null = null;
  return mapPreserving(elements, (el) => {
    if (!isLinear(el) || (!el.startBinding && !el.endBinding)) return el;
    byId ??= new Map(elements.map((e) => [e.id, e]));
    return rebindArrow(el, byId);
  });
}

/**
 * Moves the elements in `originals` by `(dx, dy)` from their original
 * positions. Arrows attached to moved shapes follow; an arrow dragged away
 * from a shape that stays behind is detached from it.
 */
export function moveElements(
  elements: readonly SceneElement[],
  originals: ReadonlyMap<string, SceneElement>,
  dx: number,
  dy: number,
): readonly SceneElement[] {
  const keep = (binding: Binding | null) => (binding && originals.has(binding.elementId) ? binding : null);
  const moved = elements.map((el) => {
    const orig = originals.get(el.id);
    if (!orig) return el;
    const next = translateElement(orig, dx, dy);
    if (!isLinear(next) || (!next.startBinding && !next.endBinding)) return next;
    return { ...next, startBinding: keep(next.startBinding), endBinding: keep(next.endBinding) };
  });
  return rebindArrows(moved);
}
