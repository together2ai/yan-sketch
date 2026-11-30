import { isFormulaEngineLoaded, measureFormula, type FormulaMetrics } from './formula';
import { highlightCode, languageLabel, type CodeToken, type TokenKind } from './highlight';
import { parseMarkdown, type Align, type Block, type Inline, type ListItem } from './markdown';
import type { Ink } from './markdownTheme';
import { breakablePieces, breaksAnywhere, lineWidth } from './text';

/**
 * Typesetting of a Markdown note: its source, a width and a text size go
 * in, a list of things to paint comes out (pieces of text, boxes,
 * hairlines, bullets), each with where it goes and the name of what it is
 * painted in. The canvas and the SVG export both paint that list, so they
 * cannot disagree; a theme gives the names their colours, so one list
 * serves the light look and the dark. Nothing here touches a drawing
 * surface: it only measures text.
 *
 * A note is set like a document, not like the rest of a drawing: in the
 * system's own text and code fonts rather than the handwriting ones, which
 * also means real bold and italic faces and nothing to wait for.
 *
 * Math is the one thing a note may have to wait for: it is typeset by the
 * formula engine, which is fetched when first needed. Until it is there,
 * math is set as its source, and the note is typeset anew once it is.
 */

/** The text font, as CSS: the system's interface font, then ones that cover Chinese where that does not. */
const TEXT_FONT =
  'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
/** The code font: the system's fixed-width font. */
const CODE_FONT = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

/** How a piece of text is set. */
export interface RunFont {
  readonly size: number;
  /** In the code font rather than the text font. */
  readonly mono: boolean;
  readonly bold: boolean;
  readonly italic: boolean;
}

/** The CSS `font-family` a piece of text is set in. */
export function fontStack(font: RunFont): string {
  return font.mono ? CODE_FONT : TEXT_FONT;
}

/** The CSS `font` a piece of text is set in. */
export function cssFont(font: RunFont): string {
  return `${font.italic ? 'italic ' : ''}${font.bold ? 'bold ' : ''}${font.size}px ${fontStack(font)}`;
}

/** Corner radii of a box: one for all four, or top-left, top-right, bottom-right, bottom-left. */
export type Radii = number | readonly [number, number, number, number];

export type MarkdownOp =
  /** Text starting at `x`, on the baseline `y`. */
  | { readonly kind: 'text'; readonly x: number; readonly y: number; readonly text: string; readonly font: RunFont; readonly ink: Ink }
  /** A filled box, with an edge one pixel wide if `border` names its ink. */
  | { readonly kind: 'rect'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly radii: Radii; readonly ink: Ink; readonly border?: Ink }
  | { readonly kind: 'line'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly thickness: number; readonly ink: Ink }
  /** A dot, a ring or a small square centred on `x`/`y`, `size` across: list bullets, and the dots of a code block's title bar. */
  | { readonly kind: 'disc' | 'ring' | 'square'; readonly x: number; readonly y: number; readonly size: number; readonly ink: Ink }
  /** The box of a task, `size` across, with its top-left corner at `x`/`y`. */
  | { readonly kind: 'checkbox'; readonly x: number; readonly y: number; readonly size: number; readonly checked: boolean }
  /** A formula, typeset to fill the box with its top-left corner at `x`/`y`: `inline` in text style, else in display style. */
  | { readonly kind: 'math'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly latex: string; readonly inline: boolean; readonly ink: Ink };

/** A typeset note. Everything is relative to the top-left corner of the text area. */
export interface MarkdownLayout {
  readonly width: number;
  readonly height: number;
  readonly ops: readonly MarkdownOp[];
}

// ------------------------------------------------------------------ measuring

/** Widths of pieces of text by font: words repeat, and a note is typeset again on every change of its width. */
const widths = new Map<string, number>();

function measure(text: string, font: string): number {
  const key = `${font}\n${text}`;
  let width = widths.get(key);
  if (width === undefined) {
    if (widths.size > 40_000) widths.clear();
    width = lineWidth(text, font);
    widths.set(key, width);
  }
  return width;
}

// -------------------------------------------------------------------- measures

/** Sizes relative to the body text. */
const HEADING_SCALE = [1.9, 1.5, 1.25, 1.05, 0.95, 0.9];
const INLINE_CODE_SCALE = 0.88;
const CODE_BLOCK_SCALE = 0.85;
/** Math that cannot be typeset is shown as its source, in the code font at the size of code inside a sentence. */
const MATH_SOURCE_SCALE = INLINE_CODE_SCALE;
/**
 * What the source of math that the engine refuses is set in. A note has no
 * ink for mistakes as such: this is the red it marks removed lines with,
 * the nearest it has.
 */
const MATH_ERROR_INK: Ink = 'deleted';
const CODE_LABEL_SCALE = 0.72;

/** Line heights, as multiples of the size of the text in the line. */
const TEXT_LINE = 1.6;
const HEADING_LINE = 1.3;
const CODE_LINE = 1.6;

/**
 * Where the baseline lies in a line `lineHeight` tall of text `size` large.
 * Worked out from the size alone rather than from the font's own figures,
 * which differ between systems: capitals and Chinese characters end up
 * centred in the line, whatever font the system sets them in.
 */
function baselineIn(lineHeight: number, size: number): number {
  return lineHeight / 2 + size * 0.36;
}

/** Punctuation that closes what came before: it stays on that line rather than starting the next. */
const CLOSING = new Set('，。、；：？！）」』】》〉”’…．％］｝〕〗.,;:!?)]}%');
/** The spaces a line may be broken at, and that are left out where one is: not the wide space that indents a Chinese paragraph. */
const SPACES = /^[ \t]+$/;
/** Spaces that keep what is on either side of them on one line. */
const NO_BREAK = new Set('\u00A0\u2007\u202F\uFEFF');

/** Whether a character is a space that is neither the ordinary one, which a line is broken at, nor one that keeps its neighbours together. */
function isWideSpace(char: string): boolean {
  return /^\s$/.test(char) && !NO_BREAK.has(char);
}

/** The pieces of a text: single Chinese characters, words, runs of ordinary spaces, and every other kind of space by itself. */
function notePieces(text: string): string[] {
  return breakablePieces(text).flatMap((token) => (/^\s+$/.test(token) ? token.match(/[ \t]+|[^ \t]/g)! : [token]));
}

// --------------------------------------------------------------------- inline

interface Style {
  readonly font: RunFont;
  readonly ink: Ink;
  readonly underline: boolean;
  readonly strike: boolean;
  /** Code inside a sentence: in the code font, on a ground of its own. */
  readonly code: boolean;
}

/** A piece of a line: a word or a part of one set in its own way, one CJK character, a run of spaces, or a forced line break. */
interface Piece {
  readonly text: string;
  readonly style: Style;
  /** No line is broken between this piece and the one before it. */
  readonly joined: boolean;
  /** Advance, including `lead` and `trail`. */
  readonly width: number;
  /** Empty space before and after the text: the padding at the ends of inline code. */
  readonly lead: number;
  readonly trail: number;
  readonly space: boolean;
  readonly newline: boolean;
  /** A formula instead of text: its source, and how far its box reaches above and below the baseline. */
  readonly math?: { readonly latex: string; readonly ascent: number; readonly descent: number };
}

function piece(text: string, style: Style, lead = 0, trail = 0): Piece {
  const width = measure(text, cssFont(style.font)) + lead + trail;
  return { text, style, joined: false, width, lead, trail, space: SPACES.test(text), newline: false };
}

/**
 * Whether no line may be broken between two pieces that follow one another.
 * A line breaks at a space, and before or after a Chinese character. It does
 * not break inside a word, also where the word changes the way it is set
 * half way ("**bold**," or "un**b**el"); not before punctuation that closes
 * what came before; and not at a no-break space.
 */
function joins(before: Piece, after: Piece): boolean {
  if (before.newline || before.space || after.newline || after.space) return false;
  // A formula is a word: it keeps the comma after it, and what is written against it without a space.
  const last = before.math ? 'x' : ([...before.text].pop() ?? '');
  const [first = ''] = after.math ? 'x' : after.text;
  // A space of another kind than the ordinary one (an em space, a thin space) is a character a line may be broken beside.
  if (isWideSpace(first) || isWideSpace(last)) return false;
  if (CLOSING.has(first) || NO_BREAK.has(first) || NO_BREAK.has(last)) return true;
  return !breaksAnywhere(last) && !breaksAnywhere(first);
}

/** Adds a piece to those of a paragraph, joined to the one before it or not. */
function addPiece(out: Piece[], made: Piece): void {
  const before = out[out.length - 1];
  out.push(before && joins(before, made) ? { ...made, joined: true } : made);
}

/**
 * The source of math that is not typeset, as inlines: its lines one below
 * the other for display math, in one line for math inside a sentence.
 */
function mathSourceInlines(latex: string, display: boolean): Inline[] {
  if (!display) return [{ type: 'text', text: latex.replace(/\s+/g, ' ') }];
  const inlines: Inline[] = [];
  for (const line of latex.split('\n')) {
    if (inlines.length > 0) inlines.push({ type: 'break', hard: false });
    inlines.push({ type: 'text', text: line });
  }
  return inlines;
}

/**
 * How the source of math that is not typeset is set, among text in `font`
 * and `ink`: in the code font, and in red if the engine is there and
 * refuses it. While the engine is on its way the source keeps the ink of
 * the text around it: nothing is wrong with it.
 */
function mathSourceLook(font: RunFont, ink: Ink): { font: RunFont; ink: Ink } {
  return {
    font: { size: font.size * MATH_SOURCE_SCALE, mono: true, bold: false, italic: false },
    ink: isFormulaEngineLoaded() ? MATH_ERROR_INK : ink,
  };
}

/** Breaks inline content into pieces, each knowing how it is set. */
function inlinePieces(inlines: readonly Inline[], style: Style, out: Piece[]): void {
  for (const inline of inlines) {
    switch (inline.type) {
      case 'text':
        for (const token of notePieces(inline.text)) addPiece(out, piece(token, style));
        break;
      case 'math': {
        // As large as the text it stands in: in a heading, as the heading.
        const box = measureFormula(inline.text, style.font.size, 'inline');
        if (box) {
          const math = { latex: inline.text, ascent: box.baseline, descent: box.height - box.baseline };
          // In a style of its own: it is no part of a run of text set alike.
          addPiece(out, { text: '', style: { ...style }, joined: false, width: box.width, lead: 0, trail: 0, space: false, newline: false, math });
        } else {
          inlinePieces(mathSourceInlines(inline.text, false), { ...style, ...mathSourceLook(style.font, style.ink) }, out);
        }
        break;
      }
      case 'code': {
        const font = { ...style.font, mono: true, size: style.font.size * INLINE_CODE_SCALE };
        const code: Style = { ...style, font, code: true };
        const tokens = notePieces(inline.text);
        // A space at either end of the code is code like the rest of it, and what the room at the
        // ends of its ground goes with: it is not left out at the edge of a line. It goes with
        // the piece beside it; code that is nothing but spaces is a piece that is kept.
        if (tokens.length > 1 && SPACES.test(tokens[0])) tokens.splice(0, 2, tokens[0] + tokens[1]);
        if (tokens.length > 1 && SPACES.test(tokens[tokens.length - 1])) tokens.splice(-2, 2, tokens[tokens.length - 2] + tokens[tokens.length - 1]);
        const pad = style.font.size * 0.3;
        tokens.forEach((token, i) => {
          const made = piece(token, code, i === 0 ? pad : 0, i === tokens.length - 1 ? pad : 0);
          addPiece(out, tokens.length === 1 ? { ...made, space: false } : made);
        });
        break;
      }
      case 'strong':
        inlinePieces(inline.children, { ...style, font: { ...style.font, bold: true } }, out);
        break;
      case 'em':
        inlinePieces(inline.children, { ...style, font: { ...style.font, italic: true } }, out);
        break;
      case 'del':
        inlinePieces(inline.children, { ...style, strike: true }, out);
        break;
      case 'link':
        inlinePieces(inline.children, { ...style, ink: 'link', underline: true }, out);
        break;
      case 'image': {
        // Pictures are not fetched: the note says that there is one, and which.
        const faint: Style = { ...style, ink: 'muted' };
        for (const token of notePieces(`[图片${inline.alt ? `：${inline.alt}` : ''}]`)) addPiece(out, piece(token, faint));
        break;
      }
      case 'break':
        // A line of the source is a line of the note, as in a chat or a notes app.
        out.push({ text: '', style, joined: false, width: 0, lead: 0, trail: 0, space: false, newline: true });
        break;
    }
  }
}

/**
 * Splits a piece wider than a whole line into pieces that fit, character by
 * character. Each character is measured once, by itself, and the widths
 * are added up: measuring what there is so far again at every character
 * would cost a long word the square of its length.
 */
function splitPiece(wide: Piece, maxWidth: number): Piece[] {
  const parts: Piece[] = [];
  let text = '';
  let width = 0;
  const flush = (last: boolean) => {
    // A part is what the whole was: one of nothing but spaces, cut from code, is not a space to leave out at the end of a line.
    parts.push({ ...piece(text, wide.style, parts.length === 0 ? wide.lead : 0, last ? wide.trail : 0), space: wide.space });
    text = '';
    width = 0;
  };
  const font = cssFont(wide.style.font);
  for (const char of wide.text) {
    const advance = measure(char, font);
    // Any part may turn out to be the last, which carries the padding after the text as well.
    if (text && width + advance + (parts.length === 0 ? wide.lead : 0) + wide.trail > maxWidth + FIT_SLACK) flush(false);
    text += char;
    width += advance;
  }
  flush(true);
  return parts;
}

/**
 * How much wider than `maxWidth` a line may be taken to be. The same widths
 * added up in another order differ in their last digit: a table column made
 * as wide as its text, and a line that is exactly full, must hold it still.
 */
const FIT_SLACK = 1e-6;

/**
 * Fills lines no wider than `maxWidth` with pieces, breaking between those
 * that are not joined. What is joined goes to the next line whole when it
 * does not fit what is left of this one: so a closing mark takes what it
 * closes with it, and a word is not parted from its comma. Only what is
 * wider than a whole line is broken where the line is full: between its
 * pieces, and inside a piece by character.
 */
function fillLines(pieces: readonly Piece[], maxWidth: number): Piece[][] {
  const most = maxWidth + FIT_SLACK;
  const lines: Piece[][] = [[]];
  let line = lines[0];
  let used = 0;
  /** The line was ended by a space there was no room for: what comes next starts another. */
  let ended = false;
  const next = () => {
    line = [];
    lines.push(line);
    used = 0;
    ended = false;
  };
  const add = (item: Piece) => {
    line.push(item);
    used += item.width;
  };
  for (let i = 0; i < pieces.length; ) {
    const item = pieces[i];
    if (item.newline) {
      next();
      i++;
    } else if (item.space) {
      // A space never starts a line. One that does not fit ends the line and is left out;
      // the next line is opened by what follows it, if anything does.
      if (line.length > 0 && !ended) {
        if (used + item.width > most) ended = true;
        else add(item);
      }
      i++;
    } else {
      if (ended) next();
      // This piece and those joined to it.
      let end = i + 1;
      let width = item.width;
      while (end < pieces.length && pieces[end].joined) width += pieces[end++].width;
      if (width <= most) {
        // They fit a line: this one, or else the next, where they go whole.
        if (used + width > most) next();
        for (; i < end; i++) add(pieces[i]);
      } else {
        for (; i < end; i++) {
          const part = pieces[i];
          if (used + part.width > most && line.length > 0) next();
          if (part.width <= most) {
            add(part);
          } else if (part.math) {
            // A formula has no place to be broken at: wider than a whole line, it is made smaller as a whole.
            const scale = maxWidth / part.width;
            add({ ...part, width: maxWidth, math: { ...part.math, ascent: part.math.ascent * scale, descent: part.math.descent * scale } });
          } else {
            splitPiece(part, maxWidth).forEach((bit, k) => {
              if (k > 0) next();
              add(bit);
            });
          }
        }
      }
    }
  }
  for (const filled of lines) {
    while (filled.length > 0 && filled[filled.length - 1].space) filled.pop();
  }
  return lines;
}

function widthOf(line: readonly Piece[]): number {
  let width = 0;
  for (const item of line) width += item.width;
  return width;
}

/**
 * How much room a line needs beyond that of a line of text, which has
 * `ascent` above its baseline and `descent` below it, to hold its formulas:
 * a fraction, a sum with its limits or a matrix reaches further than text.
 * Nothing for a line without math, or with math no taller than its text.
 */
function roomForMath(line: readonly Piece[], ascent: number, descent: number): { above: number; below: number } {
  let above = 0;
  let below = 0;
  for (const { math } of line) {
    if (!math) continue;
    above = Math.max(above, math.ascent - ascent);
    below = Math.max(below, math.descent - descent);
  }
  return { above, below };
}

/** What is being typeset: where its pieces go and how its text is set. */
interface Flow {
  readonly ops: MarkdownOp[];
  /** Size of the body text. */
  readonly size: number;
  /** Ink of ordinary text: quieter inside a quote. */
  readonly ink: Ink;
  /** How deep in nested lists, which decides the bullet. */
  readonly depth: number;
}

function emitText(flow: Flow, x: number, y: number, text: string, font: RunFont, ink: Ink): void {
  if (text) flow.ops.push({ kind: 'text', x, y, text, font, ink });
}

/**
 * Sets inline content in lines from `x`/`y`, `width` wide at most, each line
 * placed in that width as `align` says. Returns the y below the last line;
 * content without any text still takes one line.
 */
function layoutInline(
  flow: Flow,
  inlines: readonly Inline[],
  x: number,
  y: number,
  width: number,
  font: RunFont,
  ink: Ink,
  align: Align = null,
  lineScale = TEXT_LINE,
): number {
  const pieces: Piece[] = [];
  inlinePieces(inlines, { font, ink, underline: false, strike: false, code: false }, pieces);
  const lines = fillLines(pieces, width);
  const lineHeight = font.size * lineScale;
  const baseline = baselineIn(lineHeight, font.size);
  const shift = align === 'center' ? 0.5 : align === 'right' ? 1 : 0;
  /** How much the lines so far have grown beyond lines of text, to hold the formulas in them. */
  let grown = 0;

  lines.forEach((line, row) => {
    const room = roomForMath(line, baseline, lineHeight - baseline);
    // Where the line would begin if it had not grown upwards: its text is set from there.
    const top = y + row * lineHeight + grown + room.above;
    grown += room.above + room.below;
    let cursor = x + Math.max(width - widthOf(line), 0) * shift;
    for (let i = 0; i < line.length; ) {
      const { style, math } = line[i];
      // Neighbours set alike are painted as one piece of text.
      let j = i;
      let text = '';
      while (j < line.length && line[j].style === style) text += line[j++].text;
      const run = math ? line[i].width : measure(text, cssFont(style.font)) + line[i].lead + line[j - 1].trail;
      // Where the text itself starts and ends, inside the padding of inline code.
      const start = cursor + line[i].lead;
      const end = cursor + run - line[j - 1].trail;
      if (style.code) {
        const height = font.size * 1.35;
        flow.ops.push({ kind: 'rect', x: cursor, y: top + (lineHeight - height) / 2, width: run, height, radii: font.size * 0.25, ink: 'inlineCode' });
      }
      // A formula stands on the baseline of its line, as a word does.
      if (math) flow.ops.push({ kind: 'math', x: cursor, y: top + baseline - math.ascent, width: run, height: math.ascent + math.descent, latex: math.latex, inline: true, ink: style.ink });
      emitText(flow, start, top + baseline, text, style.font, style.ink);
      const thickness = Math.max(1, font.size / 16);
      if (style.underline) {
        const under = top + baseline + font.size * 0.16;
        flow.ops.push({ kind: 'line', x1: start, y1: under, x2: end, y2: under, thickness, ink: style.ink });
      }
      if (style.strike) {
        const through = top + baseline - font.size * 0.3;
        flow.ops.push({ kind: 'line', x1: start, y1: through, x2: end, y2: through, thickness, ink: style.ink });
      }
      cursor += run;
      i = j;
    }
  });
  return y + lines.length * lineHeight + grown;
}

/** How wide inline content is when nothing forces a break, and the widest piece that cannot be broken. */
function inlineExtent(inlines: readonly Inline[], font: RunFont): { natural: number; minimal: number } {
  const pieces: Piece[] = [];
  inlinePieces(inlines, { font, ink: 'text', underline: false, strike: false, code: false }, pieces);
  let natural = 0;
  let minimal = 0;
  let line = 0;
  /** How wide the piece is with those it is joined to, as far as they have come by. */
  let whole = 0;
  for (const item of pieces) {
    if (item.newline) line = 0;
    else line += item.width;
    natural = Math.max(natural, line);
    whole = item.space ? 0 : item.joined ? whole + item.width : item.width;
    minimal = Math.max(minimal, whole);
  }
  return { natural, minimal };
}

// --------------------------------------------------------------------- blocks

function bodyFont(flow: Flow, bold = false): RunFont {
  return { size: flow.size, mono: false, bold, italic: false };
}

function layoutHeading(flow: Flow, block: Extract<Block, { type: 'heading' }>, x: number, y: number, width: number): number {
  const font: RunFont = { size: flow.size * HEADING_SCALE[block.level - 1], mono: false, bold: true, italic: false };
  let bottom = layoutInline(flow, block.children, x, y, width, font, block.level === 6 ? 'muted' : flow.ink, null, HEADING_LINE);
  if (block.level <= 2) {
    // The two top levels are ruled off, which keeps a long note easy to scan.
    bottom += flow.size * 0.3;
    flow.ops.push({ kind: 'line', x1: x, y1: bottom, x2: x + width, y2: bottom, thickness: 1, ink: 'rule' });
    bottom += flow.size * 0.1;
  }
  return bottom;
}

/** One line of code as it is shown: pieces of one syntax colour each, at their offsets. */
interface CodeRun {
  readonly text: string;
  readonly kind: TokenKind;
  readonly x: number;
}

/** After these a line of code may be broken without cutting a word in two. */
const CODE_BREAK_AFTER = new Set(' ,;');
/** Least room for the code itself, in em, in a block that numbers its lines. */
const NUMBERED_CODE_MIN_EM = 2;

/**
 * Breaks one line of code into lines no wider than `maxWidth`. It breaks
 * after a space, a comma or a semicolon where that leaves the line at
 * least half full, and otherwise wherever the line is full. What runs over
 * is indented like the line it belongs to, so the shape of the code stays
 * readable. The indentation is not part of what is returned: the first
 * piece starts after it.
 */
function wrapCode(tokens: readonly CodeToken[], maxWidth: number, font: string): CodeRun[][] {
  const chars: { char: string; kind: TokenKind; advance: number }[] = [];
  for (const token of tokens) {
    for (const char of token.text) chars.push({ char, kind: token.kind, advance: measure(char, font) });
  }
  // Indentation is where the line starts, at most half way across: it is never broken itself.
  let at = 0;
  let indent = 0;
  while (at < chars.length && chars[at].char === ' ') indent = Math.min(indent + chars[at++].advance, maxWidth / 2);
  // Spaces at the end of a line paint nothing: they are not worth a line of their own.
  while (chars.length > at && chars[chars.length - 1].char === ' ') chars.pop();

  const lines: CodeRun[][] = [];
  do {
    // As much as fits, and the last place in it where the line may be broken cleanly.
    let end = at;
    let x = indent;
    let clean = -1;
    while (end < chars.length && (end === at || x + chars[end].advance <= maxWidth)) {
      x += chars[end].advance;
      if (CODE_BREAK_AFTER.has(chars[end].char) && x - indent >= (maxWidth - indent) / 2) clean = end + 1;
      end++;
    }
    if (end < chars.length && clean > at) end = clean;

    const line: CodeRun[] = [];
    let run: { text: string; kind: TokenKind; x: number } | null = null;
    x = indent;
    for (let i = at; i < end; i++) {
      if (!run || run.kind !== chars[i].kind) {
        run = { text: '', kind: chars[i].kind, x };
        line.push(run);
      }
      run.text += chars[i].char;
      x += chars[i].advance;
    }
    lines.push(line);
    at = end;
  } while (at < chars.length);
  return lines;
}

/**
 * A code block: a panel of its own, with a title bar that names the
 * language, numbered lines, and the syntax in colour.
 */
function layoutCode(flow: Flow, block: Extract<Block, { type: 'code' }>, x: number, y: number, width: number): number {
  const em = flow.size;
  const font: RunFont = { size: em * CODE_BLOCK_SCALE, mono: true, bold: false, italic: false };
  const css = cssFont(font);
  const lineHeight = font.size * CODE_LINE;
  const padY = em * 0.7;
  const bar = em * 1.7;
  const radius = em * 0.5;

  // The code font has no tab; four columns is what most code is written for.
  const source = block.text.replace(/\t/g, '    ');
  const lines = highlightCode(source, block.lang);
  const count = Math.max(lines.length, 1);
  // Room for the longest line number, and a gap between the numbers and the code:
  // in a panel wide enough for both. A narrow one gives its room to the code.
  const numbers = measure(String(count), css);
  const numbered = width - em * 1.8 - (numbers + em * 0.9) >= em * NUMBERED_CODE_MIN_EM;
  const gutter = numbered ? numbers + em * 0.9 : 0;
  // Narrower still, the space at its sides gives way too: the code stays inside the panel.
  const padX = Math.max(Math.min(em * 0.9, (width - gutter - font.size) / 2), 0);
  const inner = Math.max(width - padX * 2 - gutter, font.size);
  const rows = lines.map((tokens) => wrapCode(tokens, inner, css));
  const shown = rows.reduce((sum, wrapped) => sum + wrapped.length, 0);
  const height = bar + padY * 2 + Math.max(shown, 1) * lineHeight;

  flow.ops.push({ kind: 'rect', x, y, width, height, radii: radius, ink: 'codeSurface', border: 'codeBorder' });
  // The title bar: three dots, as on a window, and the language at its other end.
  flow.ops.push({ kind: 'rect', x, y, width, height: bar, radii: [radius, radius, 0, 0], ink: 'codeBar', border: 'codeBorder' });
  const dot = em * 0.5;
  const step = dot + em * 0.35;
  const dotsEnd = x + padX + dot + 2 * step;
  // All three or none: a bar too narrow for them stays empty.
  const dotted = dotsEnd + padX <= x + width;
  if (dotted) {
    (['dotRed', 'dotYellow', 'dotGreen'] as const).forEach((ink, i) => {
      flow.ops.push({ kind: 'disc', x: x + padX + dot / 2 + i * step, y: y + bar / 2, size: dot, ink });
    });
  }
  const label = languageLabel(block.lang);
  if (label) {
    const labelFont: RunFont = { size: em * CODE_LABEL_SCALE, mono: false, bold: false, italic: false };
    const left = x + width - padX - measure(label, cssFont(labelFont));
    // In a block too narrow for both, the dots stay and the name goes: it must not be set over them.
    if (left >= dotsEnd + em * 0.6) emitText(flow, left, y + baselineIn(bar, labelFont.size), label, labelFont, 'codeLabel');
  }

  const baseline = baselineIn(lineHeight, font.size);
  let top = y + bar + padY;
  rows.forEach((wrapped, index) => {
    // The number goes with the line of the source, not with each line it is broken into.
    const number = String(index + 1);
    if (numbered) emitText(flow, x + padX + numbers - measure(number, css), top + baseline, number, font, 'lineNumber');
    for (const line of wrapped) {
      for (const run of line) {
        // Indentation is where the next piece starts, not something to paint.
        if (run.text.trim()) emitText(flow, x + padX + gutter + run.x, top + baseline, run.text, font, run.kind);
      }
      top += lineHeight;
    }
  });
  return y + height;
}

/** Narrowest that what is nested (in a list, in a quote) is set, in em: nesting gives way before text does. */
const NESTED_MIN_EM = 3;
/** Narrowest that it is set for the sake of what marks it as nested: a quote's bar, the markers of a list. */
const MARKED_MIN_EM = 1;

/**
 * How far to indent nested content that would like `wanted`, in a column
 * `width` wide: less in a narrow column, though not less than `least`,
 * the room of what marks it. Null where even that leaves no room for
 * text: the content is then set like what is around it, without its mark.
 */
function indentWithin(flow: Flow, wanted: number, least: number, width: number): number | null {
  const indent = Math.min(wanted, width - flow.size * NESTED_MIN_EM);
  if (indent >= least) return indent;
  return least <= width - flow.size * MARKED_MIN_EM ? least : null;
}

function layoutQuote(flow: Flow, block: Extract<Block, { type: 'quote' }>, x: number, y: number, width: number): number {
  const bar = Math.max(2, flow.size * 0.22);
  const indent = indentWithin(flow, flow.size * 1.1, bar + flow.size * 0.3, width);
  const bottom = layoutBlocks({ ...flow, ink: 'muted' }, block.children, x + (indent ?? 0), y, width - (indent ?? 0), false);
  if (indent !== null) flow.ops.push({ kind: 'rect', x, y, width: bar, height: bottom - y, radii: bar / 2, ink: 'quoteBar' });
  return bottom;
}

/** Whether inline content holds math, at any depth. */
function holdsMath(inlines: readonly Inline[]): boolean {
  return inlines.some((inline) => inline.type === 'math' || ('children' in inline && holdsMath(inline.children)));
}

/**
 * Size and line height of the first line of an item, which its marker lines
 * up with, and how much lower its baseline lies than that of a line of
 * nothing but text (higher, where negative) when the item is set `width`
 * wide: an item may begin with display math, or with a formula taller than
 * its line.
 */
function firstLine(flow: Flow, item: ListItem, width: number): { size: number; lineHeight: number; drop: number } {
  const first = item.children[0];
  const heading = first?.type === 'heading' ? first : null;
  const size = heading ? flow.size * HEADING_SCALE[heading.level - 1] : flow.size;
  const lineHeight = heading ? size * HEADING_LINE : flow.size * TEXT_LINE;
  const baseline = baselineIn(lineHeight, size);
  if (first?.type === 'math') {
    const box = displayBox(flow, first.text, width);
    const source = mathSourceLook(bodyFont(flow), flow.ink).font.size;
    return { size, lineHeight, drop: (box ? box.baseline : baselineIn(source * TEXT_LINE, source)) - baseline };
  }
  if ((first?.type !== 'paragraph' && first?.type !== 'heading') || !holdsMath(first.children)) return { size, lineHeight, drop: 0 };
  const pieces: Piece[] = [];
  const font: RunFont = { size, mono: false, bold: heading !== null, italic: false };
  inlinePieces(first.children, { font, ink: flow.ink, underline: false, strike: false, code: false }, pieces);
  return { size, lineHeight, drop: roomForMath(fillLines(pieces, width)[0], baseline, lineHeight - baseline).above };
}

function layoutList(flow: Flow, block: Extract<Block, { type: 'list' }>, x: number, y: number, width: number): number {
  const font = bodyFont(flow);
  const css = cssFont(font);
  const label = (index: number) => `${block.start + index}.`;
  // The widest marker and the gap after it: what the items are indented by at the very least.
  const gap = flow.size * 0.45;
  const box = flow.size * 0.85;
  let least = 0;
  block.items.forEach((item, i) => {
    const marker = item.checked !== null ? box : block.ordered ? measure(label(i), css) : flow.size * 0.51;
    least = Math.max(least, marker + gap);
  });
  const indent = indentWithin(flow, Math.max(flow.size * 1.6, least + flow.size * 0.05), least, width);
  const gutter = indent ?? 0;
  const between = block.tight ? flow.size * 0.15 : flow.size * 0.6;
  const inner: Flow = { ...flow, depth: flow.depth + 1 };

  let top = y;
  block.items.forEach((item, i) => {
    if (i > 0) top += between;
    const { size, lineHeight, drop } = firstLine(flow, item, width - gutter);
    // Where the marker's line begins: that of the item, moved with the baseline of its first line.
    const line = top + drop;
    const baseline = line + baselineIn(lineHeight, size);
    if (indent === null) {
      // No room for markers: the items are set one below the other.
    } else if (item.checked !== null) {
      flow.ops.push({ kind: 'checkbox', x: x + gutter - gap - box, y: line + (lineHeight - box) / 2, size: box, checked: item.checked });
    } else if (block.ordered) {
      const text = label(i);
      emitText(flow, x + gutter - gap - measure(text, css), baseline, text, font, flow.ink);
    } else {
      const kind = (['disc', 'ring', 'square'] as const)[flow.depth % 3];
      flow.ops.push({ kind, x: x + gutter - flow.size * 0.8, y: line + lineHeight / 2, size: flow.size * 0.32, ink: flow.ink });
    }
    const bottom = layoutBlocks(inner, item.children, x + gutter, top, width - gutter, block.tight);
    top = Math.max(bottom, top + lineHeight);
  });
  return top;
}

function layoutTable(flow: Flow, block: Extract<Block, { type: 'table' }>, x: number, y: number, width: number): number {
  const columns = block.align.length;
  if (columns === 0) return y;
  const padY = flow.size * 0.35;
  const head = bodyFont(flow, true);
  const body = bodyFont(flow);
  const rows = [block.head, ...block.rows];

  // Columns are as wide as their content when that fits; otherwise the room
  // is shared out by how much each column would like, none going below what
  // its longest word needs (or a few characters, for one that needs less).
  const natural = new Array<number>(columns).fill(0);
  const least = new Array<number>(columns).fill(0);
  rows.forEach((row, r) => {
    for (let c = 0; c < columns; c++) {
      const extent = inlineExtent(row[c] ?? [], r === 0 ? head : body);
      natural[c] = Math.max(natural[c], extent.natural);
      least[c] = Math.max(least[c], Math.min(extent.minimal, flow.size * 6));
    }
  });
  const floor = natural.map((value, c) => Math.min(value, Math.max(least[c], flow.size * 2)));
  const base = floor.reduce((sum, value) => sum + value, 0);
  // The space at the sides of a cell gives way in a column too narrow for it, before a word is cut in two.
  const padX = Math.min(Math.max((width - base) / (columns * 2), flow.size * 0.15), flow.size * 0.8);
  // What each column keeps at the very least: what a character needs, or less where it holds less.
  const bare = floor.map((value) => Math.min(value, flow.size));
  const kept = bare.reduce((sum, value) => sum + value, 0);
  const available = Math.max(width - columns * padX * 2, kept);
  const wanted = natural.reduce((sum, value) => sum + value, 0);
  let columnWidths = natural;
  if (wanted > available) {
    if (base >= available) {
      // Too many for the column. Each keeps what a character needs at the least, and what
      // is left is shared out by how much more each would have: none is narrower than its text.
      columnWidths = base > kept ? floor.map((value, c) => bare[c] + ((value - bare[c]) * (available - kept)) / (base - kept)) : floor;
    } else {
      const spare = available - base;
      const want = wanted - base;
      columnWidths = natural.map((value, c) => floor[c] + ((value - floor[c]) * spare) / want);
    }
  }
  const lefts: number[] = [];
  let edge = x;
  for (const column of columnWidths) {
    lefts.push(edge);
    edge += column + padX * 2;
  }
  const right = edge;

  const tops: number[] = [];
  let top = y;
  rows.forEach((row, r) => {
    tops.push(top);
    const start = flow.ops.length;
    let bottom = top;
    for (let c = 0; c < columns; c++) {
      const below = layoutInline(flow, row[c] ?? [], lefts[c] + padX, top + padY, columnWidths[c], r === 0 ? head : body, flow.ink, block.align[c]);
      bottom = Math.max(bottom, below + padY);
    }
    // The head and every second row stand on a ground of their own, which goes under their text: it is placed before it.
    const ground: Ink | null = r === 0 ? 'tableHead' : r % 2 === 0 ? 'tableStripe' : null;
    if (ground) flow.ops.splice(start, 0, { kind: 'rect', x, y: top, width: right - x, height: bottom - top, radii: 0, ink: ground });
    top = bottom;
  });
  for (const line of [...tops, top]) flow.ops.push({ kind: 'line', x1: x, y1: line, x2: right, y2: line, thickness: 1, ink: 'border' });
  for (const line of [...lefts, right]) flow.ops.push({ kind: 'line', x1: line, y1: y, x2: line, y2: top, thickness: 1, ink: 'border' });
  return top;
}

/**
 * The box of display math in a column `width` wide, or null if it cannot be
 * typeset. Math wider than the column is made smaller as a whole: it is
 * neither cut off nor does it make the note wider.
 */
function displayBox(flow: Flow, latex: string, width: number): FormulaMetrics | null {
  const box = measureFormula(latex, flow.size);
  if (!box || box.width <= width) return box;
  const scale = width / box.width;
  return { width, height: box.height * scale, baseline: box.baseline * scale };
}

/**
 * Display math: the formula in the middle of the column, as large as the
 * body text and in its ink. What cannot be typeset is its source, line for
 * line.
 */
function layoutMath(flow: Flow, block: Extract<Block, { type: 'math' }>, x: number, y: number, width: number): number {
  const box = displayBox(flow, block.text, width);
  if (!box) {
    const { font, ink } = mathSourceLook(bodyFont(flow), flow.ink);
    return layoutInline(flow, mathSourceInlines(block.text, true), x, y, width, font, ink);
  }
  flow.ops.push({ kind: 'math', x: x + (width - box.width) / 2, y, width: box.width, height: box.height, latex: block.text, inline: false, ink: flow.ink });
  return y + box.height;
}

function layoutBlock(flow: Flow, block: Block, x: number, y: number, width: number): number {
  switch (block.type) {
    case 'heading':
      return layoutHeading(flow, block, x, y, width);
    case 'paragraph':
      return layoutInline(flow, block.children, x, y, width, bodyFont(flow), flow.ink);
    case 'code':
      return layoutCode(flow, block, x, y, width);
    case 'math':
      return layoutMath(flow, block, x, y, width);
    case 'quote':
      return layoutQuote(flow, block, x, y, width);
    case 'list':
      return layoutList(flow, block, x, y, width);
    case 'table':
      return layoutTable(flow, block, x, y, width);
    case 'rule': {
      const middle = y + flow.size * 0.5;
      flow.ops.push({ kind: 'line', x1: x, y1: middle, x2: x + width, y2: middle, thickness: Math.max(1, flow.size / 10), ink: 'rule' });
      return y + flow.size;
    }
  }
}

/** Sets blocks one below the other from `y`; returns the y below the last. `tight` blocks sit close, as in a compact list. */
function layoutBlocks(flow: Flow, blocks: readonly Block[], x: number, y: number, width: number, tight: boolean): number {
  let top = y;
  blocks.forEach((block, i) => {
    if (i > 0) {
      top += tight ? flow.size * 0.15 : flow.size * 0.8;
      // A heading belongs to what follows it: more room above than below.
      if (block.type === 'heading') top += flow.size * 0.5;
    }
    top = layoutBlock(flow, block, x, top, width);
  });
  return top;
}

// ------------------------------------------------------------------- the note

/** What an empty note shows, so that it can be seen and picked. */
const PLACEHOLDER = '在这里写 Markdown…';

/**
 * What was made for a key, most recently used last, within a weight of it
 * all: a full cache gives up its oldest entries rather than all of them.
 * A board of many notes asks for every one of them on every frame; a long
 * note dragged wider or narrower asks for a new layout on every move, each
 * as heavy as the note is long.
 */
class Remembered<T> {
  private readonly entries = new Map<string, { readonly value: T; readonly weight: number }>();
  private weight = 0;

  constructor(
    private readonly limit: number,
    private readonly weigh: (value: T, key: string) => number,
  ) {}

  /** What is kept for `key`, marked as just used; made by `make` when nothing is. */
  get(key: string, make: () => T): T {
    let entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
      return entry.value;
    }
    const value = make();
    entry = { value, weight: this.weigh(value, key) };
    this.entries.set(key, entry);
    this.weight += entry.weight;
    for (const [oldest, old] of this.entries) {
      if (this.weight <= this.limit) break;
      this.entries.delete(oldest);
      this.weight -= old.weight;
    }
    return value;
  }

  /** Forgets what is kept for `key`. */
  drop(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.weight -= entry.weight;
  }

  clear(): void {
    this.entries.clear();
    this.weight = 0;
  }
}

/** A note as it was parsed, and whether any of it is math: what the formula engine is needed for. */
interface ParsedNote {
  readonly blocks: readonly Block[];
  readonly math: boolean;
}

/** Whether `blocks` hold math, on lines of its own or inside a line. */
function blocksHoldMath(blocks: readonly Block[]): boolean {
  return blocks.some((block) => {
    switch (block.type) {
      case 'math':
        return true;
      case 'heading':
      case 'paragraph':
        return holdsMath(block.children);
      case 'quote':
        return blocksHoldMath(block.children);
      case 'list':
        return block.items.some((item) => blocksHoldMath(item.children));
      case 'table':
        return [block.head, ...block.rows].some((row) => row.some(holdsMath));
      default:
        return false;
    }
  });
}

/** Parsed notes by their source, weighed by its length: a note being written is another source at every key. */
const parsed = new Remembered<ParsedNote>(1_000_000, (_note, source) => source.length + 100);
/** Typeset notes, weighed by what there is to paint of them and by their source: some tens of megabytes at the most. */
const layouts = new Remembered<MarkdownLayout>(400_000, (layout, key) => layout.ops.length + key.length / 64 + 8);
/** The layouts that show math as its source because the formula engine was not there when they were made. */
const awaitingEngine = new WeakSet<MarkdownLayout>();

function parse(source: string): ParsedNote {
  return parsed.get(source, () => {
    const blocks = parseMarkdown(source);
    return { blocks, math: blocksHoldMath(blocks) };
  });
}

/** What every source with math in it holds: a dollar, a backslash before a bracket, or the name of a `math` fence. */
const MATH_HINT = /\$|\\[([]|math/i;

/**
 * Whether a note with this source has math in it, which the formula engine
 * is needed for. A note is asked at every change of the drawing: most are
 * told from their text alone, without being parsed.
 */
export function markdownHasMath(source: string): boolean {
  return MATH_HINT.test(source) && parse(source).math;
}

/** Forgets every measurement and typeset note. */
export function clearMarkdownCaches(): void {
  widths.clear();
  layouts.clear();
}

/**
 * Typesets `source` in a column `width` wide (to a tenth of a pixel), with
 * body text of `fontSize` pixels. The result is kept: painting the same
 * note again costs a lookup.
 */
export function layoutMarkdown(source: string, width: number, fontSize: number): MarkdownLayout {
  // The width a layout is kept under is the width it is set in, so that a note is the same whenever it is typeset.
  const tenths = Math.round(width * 10);
  const key = `${fontSize}|${tenths}|${source}`;
  const make = (): MarkdownLayout => typeset(source, tenths / 10, fontSize);
  const kept = layouts.get(key, make);
  if (!awaitingEngine.has(kept) || !isFormulaEngineLoaded()) return kept;
  // The engine has arrived since: the math is typeset now.
  layouts.drop(key);
  return layouts.get(key, make);
}

function typeset(source: string, width: number, fontSize: number): MarkdownLayout {
  const flow: Flow = { ops: [], size: fontSize, ink: 'text', depth: 0 };
  const column = Math.max(width, fontSize * 2);
  const { blocks, math } = parse(source);
  const height = blocks.length
    ? layoutBlocks(flow, blocks, 0, 0, column, false)
    : layoutInline(flow, [{ type: 'text', text: PLACEHOLDER }], 0, 0, column, bodyFont(flow), 'muted');
  const layout: MarkdownLayout = { width: column, height, ops: flow.ops };
  if (math && !isFormulaEngineLoaded()) awaitingEngine.add(layout);
  return layout;
}
