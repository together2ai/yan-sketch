import rough from 'roughjs';
import { commonBounds, FORMULA_SOURCE_SCALE, hasText, isShape, markdownContent, markdownPadding } from './elements';
import { fontFamilyCss } from './fonts';
import { formulaSvg } from './formula';
import { releaseLayer } from './layer';
import { noteSvg } from './markdownPaint';
import { noteTheme } from './markdownTheme';
import type { PictureSource } from './pictures';
import { PICTURE_PLACEHOLDER, picturePlaceholderLabel, renderElement } from './render';
import { getDrawables, getFreedrawPathData } from './shapes';
import { baselineOffset, labelLayout, lineHeightPx } from './text';
import type { FontFamily, SceneElement, TextAlign, TextProps } from './types';
import { randomId, xmlSafe } from './util';

export interface ExportOptions {
  /** Background colour, or `null` for a transparent image. */
  background: string | null;
  /** Empty space around the drawing, in scene pixels. */
  padding: number;
  /** Pixel density of raster output. */
  scale: number;
  /** Where the pictures of image elements come from; without it they are shown as missing. */
  pictures?: PictureSource;
}

/** The text in `elements` with the font it is set in: what an export needs fonts for. */
export function sceneTexts(elements: readonly SceneElement[]): { fontFamily: FontFamily; text: string }[] {
  const texts: { fontFamily: FontFamily; text: string }[] = [];
  for (const el of elements) {
    if (hasText(el) && el.text) texts.push({ fontFamily: el.fontFamily, text: el.text });
  }
  return texts;
}

/** Largest canvas area browsers reliably allocate. */
const MAX_PIXELS = 48_000_000;

/** Renders elements to a new canvas cropped to their bounds. */
export function renderToCanvas(elements: readonly SceneElement[], options: ExportOptions): HTMLCanvasElement {
  const [x1, y1, x2, y2] = commonBounds(elements);
  const width = x2 - x1 + options.padding * 2;
  const height = y2 - y1 + options.padding * 2;
  const scale = Math.min(options.scale, Math.sqrt(MAX_PIXELS / (width * height)));

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const ctx = canvas.getContext('2d')!;
  if (options.background) {
    ctx.fillStyle = options.background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.setTransform(scale, 0, 0, scale, (options.padding - x1) * scale, (options.padding - y1) * scale);
  const rc = rough.canvas(canvas);
  try {
    for (const el of elements) renderElement(ctx, rc, el, { pictures: options.pictures });
  } finally {
    // What is see-through was painted by way of a layer, now as large as this picture needed it.
    releaseLayer();
  }
  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('无法生成图片'))), 'image/png');
  });
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

function appendText(
  parent: SVGElement,
  style: TextProps & { strokeColor: string },
  lines: readonly string[],
  x: number,
  y: number,
  width: number,
  align: TextAlign,
): void {
  const anchorX = align === 'left' ? x : align === 'center' ? x + width / 2 : x + width;
  const lineHeight = lineHeightPx(style.fontSize, style.fontFamily);
  const baseline = baselineOffset(style.fontSize, style.fontFamily);
  lines.forEach((line, i) => {
    const text = svgEl('text', {
      x: anchorX,
      y: y + i * lineHeight + baseline,
      'font-family': fontFamilyCss(style.fontFamily),
      'font-size': style.fontSize,
      fill: style.strokeColor,
      'text-anchor': align === 'left' ? 'start' : align === 'center' ? 'middle' : 'end',
      style: 'white-space: pre',
    });
    text.textContent = xmlSafe(line);
    parent.append(text);
  });
}

/** The box that stands in for a picture that cannot be shown, as the canvas paints it. */
function appendPicturePlaceholder(parent: SVGElement, width: number, height: number, state: 'loading' | 'missing' | 'broken'): void {
  parent.append(
    svgEl('rect', {
      x: 0.5,
      y: 0.5,
      width: Math.max(width - 1, 0),
      height: Math.max(height - 1, 0),
      fill: PICTURE_PLACEHOLDER.fill,
      stroke: PICTURE_PLACEHOLDER.border,
      'stroke-width': 1,
      'stroke-dasharray': '4 4',
      'stroke-linecap': 'butt',
    }),
  );
  const label = picturePlaceholderLabel(state, height);
  if (!label) return;
  // A nested drawing shows nothing outside its own box: the words are cut off there without a clip path, which would need a name.
  const box = svgEl('svg', { x: 0, y: 0, width, height });
  const style = { text: '', fontSize: label.fontSize, fontFamily: 'normal', textAlign: 'center', strokeColor: PICTURE_PLACEHOLDER.label } as const;
  appendText(box, style, [label.text], 0, label.y, width, 'center');
  parent.append(box);
}

/**
 * Renders elements to an SVG document, drawn with the same strokes as the
 * canvas. `fontCss` (see `embeddedFontCss`) makes the file carry its fonts.
 */
export function renderToSvg(elements: readonly SceneElement[], options: ExportOptions, fontCss = ''): string {
  const [x1, y1, x2, y2] = commonBounds(elements);
  const width = x2 - x1 + options.padding * 2;
  const height = y2 - y1 + options.padding * 2;
  const svg = svgEl('svg', { width, height, viewBox: `0 0 ${width} ${height}` }) as SVGSVGElement;
  if (fontCss) {
    const style = svgEl('style', {});
    style.textContent = fontCss;
    const defs = svgEl('defs', {});
    defs.append(style);
    svg.append(defs);
  }
  if (options.background) svg.append(svgEl('rect', { width, height, fill: options.background }));
  const rs = rough.svg(svg);

  for (const el of elements) {
    const cx = el.x + el.width / 2 - x1 + options.padding;
    const cy = el.y + el.height / 2 - y1 + options.padding;
    const group = svgEl('g', {
      transform: `translate(${cx} ${cy}) rotate(${(el.angle * 180) / Math.PI}) translate(${-el.width / 2} ${-el.height / 2})`,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    if (el.opacity < 100) group.setAttribute('opacity', String(el.opacity / 100));

    if (el.type === 'freedraw') {
      group.append(svgEl('path', { d: getFreedrawPathData(el), fill: el.strokeColor }));
    } else if (el.type === 'text') {
      appendText(group, el, el.text.split('\n'), 0, 0, el.width, el.textAlign);
    } else if (el.type === 'formula') {
      const markup = formulaSvg(el.latex, el.width, el.height, el.strokeColor);
      if (markup) {
        // The formula is its own small SVG document; nest it at the element's origin.
        group.append(document.importNode(new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement, true));
      } else {
        // Not typesettable: keep its source, as the canvas does.
        const style = { text: '', fontSize: el.fontSize * FORMULA_SOURCE_SCALE, fontFamily: 'code', textAlign: 'left', strokeColor: el.strokeColor } as const;
        appendText(group, style, el.latex.split('\n'), el.fontSize / 2, el.fontSize / 4, el.width, 'left');
      }
    } else if (el.type === 'markdown') {
      // A picture shows a note in its light look, as it shows the rest of a drawing in its own colours.
      // Named like no other, in this picture or another: pictures put into one page share their names.
      const id = `note-${randomId()}`;
      group.append(noteSvg(markdownContent(el), el.width, el.height, el.fontSize, markdownPadding(el), noteTheme(false), id));
    } else if (el.type === 'image') {
      const record = options.pictures?.record(el.fileId);
      const state = options.pictures?.look(el.fileId).state ?? 'missing';
      if (record && state !== 'broken') {
        // The bytes as they are stored, stretched over the element's box as the canvas stretches them.
        const image = svgEl('image', { x: 0, y: 0, width: el.width, height: el.height, preserveAspectRatio: 'none' });
        // The old name, which every viewer reads; not `href` as well: that would be the bytes twice.
        // A decoder skips a stray form feed among the bytes; an XML reader refuses the whole file for it.
        image.setAttributeNS(XLINK_NS, 'xlink:href', xmlSafe(record.dataURL));
        // Said once, at the top: not every serialiser says it of its own accord, and a strict reader refuses the file without.
        svg.setAttributeNS(XMLNS_NS, 'xmlns:xlink', XLINK_NS);
        group.append(image);
      } else {
        appendPicturePlaceholder(group, el.width, el.height, state === 'ready' ? 'broken' : state);
      }
    } else {
      for (const drawable of getDrawables(el)) group.append(rs.draw(drawable));
      if (isShape(el) && el.text) {
        const label = labelLayout(el);
        appendText(group, el, label.lines, label.x, label.y, label.width, 'center');
      }
    }
    svg.append(group);
  }
  return new XMLSerializer().serializeToString(svg);
}
