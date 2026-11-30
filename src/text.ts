import { LABEL_PADDING } from './constants';
import { baselineOffset, fontString, lineHeightPx, requestFonts } from './fonts';
import type { FontFamily, ShapeElement } from './types';

export { baselineOffset, fontString, lineHeightPx };

const measureCtx = document.createElement('canvas').getContext('2d')!;

/** Width of one line of text set in a CSS `font`. */
export function lineWidth(line: string, font: string): number {
  measureCtx.font = font;
  return measureCtx.measureText(line).width;
}

/** Size of unwrapped text: its widest line and the height of all its lines. */
export function measureText(text: string, fontSize: number, family: FontFamily): { width: number; height: number } {
  requestFonts(family, text);
  const font = fontString(fontSize, family);
  const lines = text.split('\n');
  let width = 0;
  for (const line of lines) width = Math.max(width, lineWidth(line, font));
  return { width, height: lines.length * lineHeightPx(fontSize, family) };
}

/**
 * Forgets cached line breaks. They depend on which fonts were available when
 * the text was measured, so this is called when more fonts arrive.
 */
export function clearTextCaches(): void {
  wrapCache.clear();
}

// CJK and full-width characters may break anywhere; everything else breaks at spaces.
const CJK = '\\u2E80-\\u9FFF\\uF900-\\uFAFF\\uFF00-\\uFFEF';
const TOKEN = new RegExp(`[${CJK}]|[^\\s${CJK}]+|\\s+`, 'g');

const BREAKS_ANYWHERE = new RegExp(`^[${CJK}]$`);

/** Whether a line may be broken before and after this character whatever stands next to it, as at a Chinese one. */
export function breaksAnywhere(char: string): boolean {
  return BREAKS_ANYWHERE.test(char);
}

/** The pieces of `text` a line may be broken between: single CJK characters, words, and runs of spaces. */
export function breakablePieces(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

const wrapCache = new Map<string, string[]>();

/** Breaks `text` into lines no wider than `maxWidth`, keeping explicit newlines. */
export function wrapText(text: string, fontSize: number, family: FontFamily, maxWidth: number): string[] {
  requestFonts(family, text);
  const font = fontString(fontSize, family);
  const key = `${font}|${Math.round(maxWidth * 10)}|${text}`;
  const cached = wrapCache.get(key);
  if (cached) return cached;

  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    const push = () => {
      lines.push(line.trimEnd());
      line = '';
    };
    for (const token of paragraph.match(TOKEN) ?? []) {
      if (lineWidth(line + token, font) <= maxWidth) {
        line += token;
        continue;
      }
      if (/^\s+$/.test(token)) {
        // A space that overflows ends the line and is dropped.
        if (line) push();
        continue;
      }
      if (line.trim()) push();
      else line = '';
      if (lineWidth(token, font) <= maxWidth) {
        line = token;
        continue;
      }
      // A single word wider than the line: break it by character.
      for (const char of token) {
        if (line && lineWidth(line + char, font) > maxWidth) push();
        line += char;
      }
    }
    lines.push(line.trimEnd());
  }

  if (wrapCache.size > 2000) wrapCache.clear();
  wrapCache.set(key, lines);
  return lines;
}

/** Widest label line a shape can hold, given its outline. */
export function labelMaxWidth(el: ShapeElement): number {
  const inner =
    el.type === 'rectangle' ? el.width : el.type === 'ellipse' ? el.width * Math.SQRT1_2 : el.width / 2;
  return Math.max(inner - LABEL_PADDING * 2, el.fontSize);
}

export interface LabelLayout {
  lines: string[];
  /** Box of the text block, relative to the shape's top-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a shape's label goes: wrapped to fit and centred in the shape. */
export function labelLayout(el: ShapeElement): LabelLayout {
  const width = labelMaxWidth(el);
  const lines = wrapText(el.text, el.fontSize, el.fontFamily, width);
  const height = lines.length * lineHeightPx(el.fontSize, el.fontFamily);
  return { lines, x: (el.width - width) / 2, y: (el.height - height) / 2, width, height };
}

/**
 * Smallest height at which a shape's label fits inside its outline, so a
 * shape can grow to hold the text typed into it.
 */
export function minHeightForLabel(el: ShapeElement): number {
  if (!el.text) return 0;
  const textHeight = labelLayout(el).height + LABEL_PADDING * 2;
  if (el.type === 'rectangle') return textHeight;
  if (el.type === 'ellipse') return textHeight * Math.SQRT2;
  return textHeight * 2;
}
