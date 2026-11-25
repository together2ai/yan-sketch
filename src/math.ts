import type { Pt } from './types';

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Rotates `(x, y)` around `(cx, cy)` by `angle` radians. */
export function rotatePoint(x: number, y: number, cx: number, cy: number, angle: number): Pt {
  if (!angle) return [x, y];
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
}

/** Distance from point `p` to the segment `a`–`b`. */
export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lengthSq, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Distance from a point to a polyline; `Infinity` for an empty one. */
export function distToPolyline(px: number, py: number, points: readonly Pt[]): number {
  if (points.length === 0) return Infinity;
  if (points.length === 1) return Math.hypot(px - points[0][0], py - points[0][1]);
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    best = Math.min(best, distToSegment(px, py, a[0], a[1], b[0], b[1]));
  }
  return best;
}

/** Wraps an angle into `[0, 2π)`. */
export function normalizeAngle(angle: number): number {
  const full = Math.PI * 2;
  return ((angle % full) + full) % full;
}

export function snap(value: number, step: number): number {
  return Math.round(value / step) * step;
}

/**
 * Moves `p` so the direction from `origin` to it is a multiple of 15°,
 * keeping its distance. Used when Shift constrains a line.
 */
export function snapAngle(origin: Pt, p: Pt): Pt {
  const dx = p[0] - origin[0];
  const dy = p[1] - origin[1];
  const length = Math.hypot(dx, dy);
  const angle = snap(Math.atan2(dy, dx), Math.PI / 12);
  return [origin[0] + Math.cos(angle) * length, origin[1] + Math.sin(angle) * length];
}
