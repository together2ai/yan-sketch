import { getStroke } from 'perfect-freehand';
import rough from 'roughjs';
import type { Drawable, Options } from 'roughjs/bin/core';
import { isLinear } from './elements';
import type { FreedrawElement, LinearElement, Pt, SceneElement, ShapeElement } from './types';

/**
 * Turns elements into rough.js drawables (and a filled outline for freehand
 * strokes). Both the canvas renderer and the SVG exporter consume these, so
 * a drawing looks the same on screen and in every export.
 */

const generator = rough.generator();

interface CacheEntry {
  key: string;
  points: unknown;
  drawables: Drawable[];
}

const drawableCache = new Map<string, CacheEntry>();
const freedrawCache = new Map<string, { points: unknown; strokeWidth: number; d: string; path: Path2D }>();

/** Drops cached geometry of elements that no longer exist. */
export function pruneShapeCache(liveIds: ReadonlySet<string>): void {
  for (const id of drawableCache.keys()) if (!liveIds.has(id)) drawableCache.delete(id);
  for (const id of freedrawCache.keys()) if (!liveIds.has(id)) freedrawCache.delete(id);
}

export function shapeCacheSize(): number {
  return drawableCache.size + freedrawCache.size;
}

/** Tiny shapes look scribbled at full roughness, so tone it down for them. */
function effectiveRoughness(el: SceneElement): number {
  const maxSide = Math.max(el.width, el.height);
  const minSide = Math.min(el.width, el.height);
  const linear = el.type === 'line' || el.type === 'arrow';
  if ((minSide >= 20 && maxSide >= 50) || (minSide >= 15 && el.roundness === 'round') || (linear && maxSide >= 50)) {
    return el.roughness;
  }
  return Math.min(el.roughness / (maxSide < 10 ? 3 : 2), 2.5);
}

function roughOptions(el: SceneElement, withFill: boolean): Options {
  const options: Options = {
    seed: el.seed,
    stroke: el.strokeColor,
    strokeWidth: el.strokeStyle === 'solid' ? el.strokeWidth : el.strokeWidth + 0.5,
    roughness: effectiveRoughness(el),
    // Dashes drawn twice blur into a solid line, so sketch those once.
    disableMultiStroke: el.strokeStyle !== 'solid',
    fillWeight: el.strokeWidth / 2,
    hachureGap: el.strokeWidth * 4,
    preserveVertices: el.roughness < 2,
  };
  if (el.strokeStyle === 'dashed') options.strokeLineDash = [8, 8 + el.strokeWidth];
  if (el.strokeStyle === 'dotted') options.strokeLineDash = [1.5, 6 + el.strokeWidth];
  if (withFill && el.backgroundColor !== 'transparent') {
    options.fill = el.backgroundColor;
    options.fillStyle = el.fillStyle;
  }
  return options;
}

/** Corner radius that stays proportional on small shapes and caps on large ones. */
function cornerRadius(side: number): number {
  return Math.min(side * 0.25, 32);
}

function roundedRectPath(w: number, h: number): string {
  const r = cornerRadius(Math.min(w, h));
  return (
    `M ${r} 0 L ${w - r} 0 Q ${w} 0, ${w} ${r} L ${w} ${h - r} Q ${w} ${h}, ${w - r} ${h} ` +
    `L ${r} ${h} Q 0 ${h}, 0 ${h - r} L 0 ${r} Q 0 0, ${r} 0`
  );
}

function roundedDiamondPath(w: number, h: number): string {
  const corners: Pt[] = [
    [w / 2, 0],
    [w, h / 2],
    [w / 2, h],
    [0, h / 2],
  ];
  const side = Math.hypot(w / 2, h / 2);
  const t = side ? Math.min(cornerRadius(Math.min(w, h)) / side, 0.5) : 0;
  const lerp = (a: Pt, b: Pt): string => `${a[0] + (b[0] - a[0]) * t} ${a[1] + (b[1] - a[1]) * t}`;
  let d = '';
  for (let i = 0; i < 4; i++) {
    const corner = corners[i];
    const prev = corners[(i + 3) % 4];
    const next = corners[(i + 1) % 4];
    d += `${i === 0 ? 'M' : 'L'} ${lerp(corner, prev)} Q ${corner[0]} ${corner[1]}, ${lerp(corner, next)} `;
  }
  return `${d}Z`;
}

function shapeDrawables(el: ShapeElement): Drawable[] {
  const { width: w, height: h } = el;
  const options = roughOptions(el, true);
  switch (el.type) {
    case 'rectangle':
      return [el.roundness === 'round' ? generator.path(roundedRectPath(w, h), options) : generator.rectangle(0, 0, w, h, options)];
    case 'diamond':
      return [
        el.roundness === 'round'
          ? generator.path(roundedDiamondPath(w, h), options)
          : generator.polygon(
              [
                [w / 2, 0],
                [w, h / 2],
                [w / 2, h],
                [0, h / 2],
              ],
              options,
            ),
      ];
    case 'ellipse':
      return [generator.ellipse(w / 2, h / 2, w, h, { ...options, curveFitting: 1 })];
  }
}

function arrowheadDrawables(el: LinearElement, tip: Pt, from: Pt, kind: LinearElement['endArrowhead'], length: number): Drawable[] {
  if (kind === 'none') return [];
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  if (!dx && !dy) return [];
  const angle = Math.atan2(dy, dx);
  const size = Math.min(16 + el.strokeWidth * 3, length / 2);
  const options: Options = {
    seed: el.seed,
    stroke: el.strokeColor,
    strokeWidth: el.strokeWidth,
    roughness: Math.min(1, effectiveRoughness(el)),
    preserveVertices: true,
  };
  const back = (spread: number, distance = size): Pt => [
    tip[0] - Math.cos(angle + spread) * distance,
    tip[1] - Math.sin(angle + spread) * distance,
  ];
  switch (kind) {
    case 'arrow': {
      const spread = (22 * Math.PI) / 180;
      const a = back(spread);
      const b = back(-spread);
      return [generator.line(a[0], a[1], tip[0], tip[1], options), generator.line(b[0], b[1], tip[0], tip[1], options)];
    }
    case 'triangle': {
      const spread = (25 * Math.PI) / 180;
      return [generator.polygon([tip, back(spread), back(-spread)], { ...options, fill: el.strokeColor, fillStyle: 'solid' })];
    }
    case 'dot':
      return [generator.circle(tip[0], tip[1], size * 0.6, { ...options, fill: el.strokeColor, fillStyle: 'solid' })];
    case 'bar': {
      const half = size / 2;
      const nx = -Math.sin(angle) * half;
      const ny = Math.cos(angle) * half;
      return [generator.line(tip[0] + nx, tip[1] + ny, tip[0] - nx, tip[1] - ny, options)];
    }
  }
}

function linearDrawables(el: LinearElement): Drawable[] {
  const pts = el.points;
  if (pts.length < 2) return [];
  const options = roughOptions(el, false);
  const curved = el.roundness === 'round' && pts.length > 2;
  const drawables = [curved ? generator.curve(pts, options) : generator.linearPath(pts, options)];

  let length = 0;
  for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const last = pts.length - 1;
  drawables.push(
    ...arrowheadDrawables(el, pts[0], pts[1], el.startArrowhead, length),
    ...arrowheadDrawables(el, pts[last], pts[last - 1], el.endArrowhead, length),
  );
  return drawables;
}

/** Sketchy drawables for a shape or line, in coordinates relative to the element. */
export function getDrawables(el: ShapeElement | LinearElement): Drawable[] {
  const key = [
    el.type,
    el.width,
    el.height,
    el.strokeColor,
    el.backgroundColor,
    el.fillStyle,
    el.strokeWidth,
    el.strokeStyle,
    el.roughness,
    el.roundness,
    el.seed,
    isLinear(el) ? `${el.startArrowhead}/${el.endArrowhead}` : '',
  ].join('|');
  const points = isLinear(el) ? el.points : null;
  const cached = drawableCache.get(el.id);
  if (cached && cached.key === key && cached.points === points) return cached.drawables;
  const drawables = isLinear(el) ? linearDrawables(el) : shapeDrawables(el);
  drawableCache.set(el.id, { key, points, drawables });
  return drawables;
}

/** SVG path through the outline polygon perfect-freehand produces. */
function outlineToPath(outline: number[][]): string {
  if (outline.length < 2) return '';
  const f = (n: number) => n.toFixed(2);
  let d = `M${f(outline[0][0])},${f(outline[0][1])} Q`;
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % outline.length];
    d += `${f(x0)},${f(y0)} ${f((x0 + x1) / 2)},${f((y0 + y1) / 2)} `;
  }
  return `${d}Z`;
}

function freedrawEntry(el: FreedrawElement) {
  const cached = freedrawCache.get(el.id);
  if (cached && cached.points === el.points && cached.strokeWidth === el.strokeWidth) return cached;
  const input = el.simulatePressure
    ? el.points.map((p) => [p[0], p[1]])
    : el.points.map((p, i) => [p[0], p[1], el.pressures[i] ?? 0.5]);
  const outline = getStroke(input, {
    size: el.strokeWidth * 4.25,
    thinning: 0.6,
    smoothing: 0.5,
    streamline: 0.5,
    simulatePressure: el.simulatePressure,
    easing: (t) => Math.sin((t * Math.PI) / 2),
    last: true,
  });
  const d = outlineToPath(outline);
  const entry = { points: el.points, strokeWidth: el.strokeWidth, d, path: new Path2D(d) };
  freedrawCache.set(el.id, entry);
  return entry;
}

/** Filled outline of a freehand stroke, relative to the element. */
export function getFreedrawPath(el: FreedrawElement): Path2D {
  return freedrawEntry(el).path;
}

/** The same outline as SVG path data, for export. */
export function getFreedrawPathData(el: FreedrawElement): string {
  return freedrawEntry(el).d;
}
