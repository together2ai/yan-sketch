import { formulaSvg, paintFormula } from './formula';
import { cssFont, fontStack, type MarkdownLayout, type MarkdownOp, type Radii } from './markdownLayout';
import type { Ink, NoteTheme } from './markdownTheme';
import { xmlSafe } from './util';

/**
 * Painting a Markdown note, on a canvas and as SVG: the card it lies on,
 * and the typeset text on that. Both walk the same list of pieces and take
 * their colours from the same theme, so the picture exported is the
 * picture on screen.
 */

/** Corner radius of a note's card, for text of this size. */
function cardRadius(fontSize: number): number {
  return Math.min(fontSize * 0.6, 14);
}

function corners(radii: Radii): [number, number, number, number] {
  return typeof radii === 'number' ? [radii, radii, radii, radii] : [...radii];
}

/** The ink of a piece: a task's box is quiet while the task is open and takes the accent once it is done. */
function inkOf(op: MarkdownOp): Ink {
  return op.kind === 'checkbox' ? (op.checked ? 'accent' : 'muted') : op.ink;
}

/** The tick of a finished task, as points inside its box. */
function tick(x: number, y: number, size: number): [number, number][] {
  return [
    [x + size * 0.24, y + size * 0.53],
    [x + size * 0.43, y + size * 0.71],
    [x + size * 0.77, y + size * 0.31],
  ];
}

// --------------------------------------------------------------------- canvas

/** Paints the card of a note `width` by `height`, its top-left corner at the origin. */
export function paintNoteCard(ctx: CanvasRenderingContext2D, width: number, height: number, fontSize: number, theme: NoteTheme): void {
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.roundRect(0.5, 0.5, Math.max(width - 1, 0), Math.max(height - 1, 0), cardRadius(fontSize));
  ctx.fillStyle = theme.surface;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = theme.border;
  ctx.stroke();
}

/**
 * Keeps what is painted next inside the card: what cannot be made to fit
 * (a table of many columns) is cut off inside its edge, which stays whole.
 */
export function clipToNoteCard(ctx: CanvasRenderingContext2D, width: number, height: number, fontSize: number): void {
  ctx.beginPath();
  ctx.roundRect(1, 1, Math.max(width - 2, 0), Math.max(height - 2, 0), Math.max(cardRadius(fontSize) - 1, 0));
  ctx.clip();
}

/** Paints a typeset note with the top-left corner of its text area at the origin. */
export function paintMarkdown(ctx: CanvasRenderingContext2D, layout: MarkdownLayout, theme: NoteTheme): void {
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.setLineDash([]);
  let font = '';
  for (const op of layout.ops) {
    const color = theme[inkOf(op)];
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    switch (op.kind) {
      case 'text': {
        const next = cssFont(op.font);
        if (next !== font) ctx.font = font = next;
        ctx.fillText(op.text, op.x, op.y);
        break;
      }
      case 'rect':
        ctx.beginPath();
        ctx.roundRect(op.x, op.y, op.width, op.height, corners(op.radii));
        ctx.fill();
        if (op.border) {
          // The edge lies just inside the box, on whole pixels.
          ctx.beginPath();
          ctx.roundRect(op.x + 0.5, op.y + 0.5, Math.max(op.width - 1, 0), Math.max(op.height - 1, 0), corners(op.radii));
          ctx.lineWidth = 1;
          ctx.strokeStyle = theme[op.border];
          ctx.stroke();
        }
        break;
      case 'line':
        ctx.lineWidth = op.thickness;
        ctx.lineCap = 'butt';
        ctx.beginPath();
        ctx.moveTo(op.x1, op.y1);
        ctx.lineTo(op.x2, op.y2);
        ctx.stroke();
        break;
      case 'disc':
        ctx.beginPath();
        ctx.arc(op.x, op.y, op.size / 2, 0, Math.PI * 2);
        ctx.fill();
        break;
      case 'ring':
        ctx.lineWidth = op.size * 0.2;
        ctx.beginPath();
        ctx.arc(op.x, op.y, op.size * 0.4, 0, Math.PI * 2);
        ctx.stroke();
        break;
      case 'square':
        ctx.fillRect(op.x - op.size / 2, op.y - op.size / 2, op.size, op.size);
        break;
      case 'checkbox': {
        const edge = Math.max(1, op.size * 0.09);
        ctx.beginPath();
        ctx.roundRect(op.x + edge / 2, op.y + edge / 2, op.size - edge, op.size - edge, op.size * 0.22);
        if (op.checked) {
          ctx.fill();
          ctx.strokeStyle = theme.onAccent;
          ctx.lineWidth = Math.max(1, op.size * 0.13);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          tick(op.x, op.y, op.size).forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
          ctx.stroke();
        } else {
          ctx.lineWidth = edge;
          ctx.stroke();
        }
        break;
      }
      case 'math':
        // In the ink of the text it stands in, which is the theme's: on the dark canvas, the one made ready for its filter.
        ctx.save();
        ctx.translate(op.x, op.y);
        paintFormula(ctx, op.latex, op.width, op.height, color, op.inline ? 'inline' : 'display');
        ctx.restore();
        break;
    }
  }
}

// ------------------------------------------------------------------------ SVG

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

/** Outline of a box with rounded corners, as SVG path data. */
function boxPath(x: number, y: number, width: number, height: number, radii: Radii): string {
  const limit = Math.min(width, height) / 2;
  const [tl, tr, br, bl] = corners(radii).map((radius) => Math.max(Math.min(radius, limit), 0));
  const right = x + width;
  const bottom = y + height;
  return (
    `M${x + tl},${y} H${right - tr} A${tr},${tr} 0 0 1 ${right},${y + tr} V${bottom - br} A${br},${br} 0 0 1 ${right - br},${bottom} ` +
    `H${x + bl} A${bl},${bl} 0 0 1 ${x},${bottom - bl} V${y + tl} A${tl},${tl} 0 0 1 ${x + tl},${y} Z`
  );
}

function svgNodes(op: MarkdownOp, theme: NoteTheme): SVGElement[] {
  const color = theme[inkOf(op)];
  switch (op.kind) {
    case 'text': {
      const attrs: Record<string, string | number> = {
        x: op.x,
        y: op.y,
        'font-family': fontStack(op.font),
        'font-size': op.font.size,
        fill: color,
        style: 'white-space: pre',
      };
      if (op.font.bold) attrs['font-weight'] = 'bold';
      if (op.font.italic) attrs['font-style'] = 'italic';
      const text = svgEl('text', attrs);
      // A dropped file can hold anything, form feeds and terminal escapes included.
      text.textContent = xmlSafe(op.text);
      return [text];
    }
    case 'rect': {
      const nodes = [svgEl('path', { d: boxPath(op.x, op.y, op.width, op.height, op.radii), fill: color })];
      if (op.border) {
        const d = boxPath(op.x + 0.5, op.y + 0.5, Math.max(op.width - 1, 0), Math.max(op.height - 1, 0), op.radii);
        nodes.push(svgEl('path', { d, fill: 'none', stroke: theme[op.border], 'stroke-width': 1 }));
      }
      return nodes;
    }
    case 'line':
      return [svgEl('line', { x1: op.x1, y1: op.y1, x2: op.x2, y2: op.y2, stroke: color, 'stroke-width': op.thickness, 'stroke-linecap': 'butt' })];
    case 'disc':
      return [svgEl('circle', { cx: op.x, cy: op.y, r: op.size / 2, fill: color })];
    case 'ring':
      return [svgEl('circle', { cx: op.x, cy: op.y, r: op.size * 0.4, fill: 'none', stroke: color, 'stroke-width': op.size * 0.2 })];
    case 'square':
      return [svgEl('rect', { x: op.x - op.size / 2, y: op.y - op.size / 2, width: op.size, height: op.size, fill: color })];
    case 'checkbox': {
      const edge = Math.max(1, op.size * 0.09);
      const box = { x: op.x + edge / 2, y: op.y + edge / 2, width: op.size - edge, height: op.size - edge, rx: op.size * 0.22 };
      if (!op.checked) return [svgEl('rect', { ...box, fill: 'none', stroke: color, 'stroke-width': edge })];
      const points = tick(op.x, op.y, op.size)
        .map(([x, y]) => `${x},${y}`)
        .join(' ');
      const mark = { points, fill: 'none', stroke: theme.onAccent, 'stroke-width': Math.max(1, op.size * 0.13), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
      return [svgEl('rect', { ...box, fill: color }), svgEl('polyline', mark)];
    }
    case 'math': {
      // Outlines, as a formula element is exported: a small picture of its own, set down where the formula goes.
      const markup = formulaSvg(op.latex, op.width, op.height, color, op.inline ? 'inline' : 'display');
      if (!markup) return [];
      const formula = document.importNode(new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement, true) as unknown as SVGElement;
      formula.setAttribute('x', String(op.x));
      formula.setAttribute('y', String(op.y));
      return [formula];
    }
  }
}

/**
 * A note as an SVG group, its top-left corner at the group's origin: the
 * card, and on it the typeset text, `padding` in from the card's edges and
 * cut off inside them. `id` must be unique in the document: it names the clip.
 */
export function noteSvg(layout: MarkdownLayout, width: number, height: number, fontSize: number, padding: number, theme: NoteTheme, id: string): SVGElement {
  const radius = cardRadius(fontSize);
  const group = svgEl('g', {});
  const card = { x: 0.5, y: 0.5, width: Math.max(width - 1, 0), height: Math.max(height - 1, 0), rx: radius };
  group.append(svgEl('rect', { ...card, fill: theme.surface, stroke: theme.border, 'stroke-width': 1 }));
  const clip = svgEl('clipPath', { id });
  clip.append(svgEl('rect', { x: 1, y: 1, width: Math.max(width - 2, 0), height: Math.max(height - 2, 0), rx: Math.max(radius - 1, 0) }));
  const text = svgEl('g', { transform: `translate(${padding} ${padding})` });
  for (const op of layout.ops) text.append(...svgNodes(op, theme));
  const clipped = svgEl('g', { 'clip-path': `url(#${id})` });
  clipped.append(text);
  group.append(clip, clipped);
  return group;
}
