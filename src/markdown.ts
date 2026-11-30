/**
 * Markdown for notes on the board: source text in, a tree of blocks out. The
 * tree is plain data, so painting, measuring and exporting a note all walk
 * the same thing, and none of them needs to know the syntax.
 *
 * The syntax is CommonMark with the GitHub additions (tables, task items,
 * strikethrough, bare addresses), and these differences, all on purpose:
 *
 * - A line break inside a paragraph is kept, as a soft `break`: whether a
 *   note keeps its lines is for the renderer to decide.
 * - Emphasis marks work without spaces around them, as CJK text needs:
 *   `中文**粗体**中文` and `**「引用」**后面` are bold. Only a `_` between two
 *   ASCII letters or digits stays text, so `snake_case_name` is left alone.
 * - HTML is not interpreted. Tags and comments are ordinary text, and so is
 *   `<a:b>`, which CommonMark takes for a link: one in angle brackets needs
 *   `://`, `mailto:` or `tel:`.
 * - A bare address ends where CJK text or punctuation begins, since no space
 *   is put between the two.
 * - Of the named entities only `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`
 *   and `&nbsp;` are known. Any other is text as written.
 * - A pipe inside a code span does not end a table cell.
 * - The rows of a table that are shorter than its head are filled up with
 *   empty cells, but with no more than `MAX_PADDED_CELLS` in a whole note; a
 *   row that would need more ends its table and is kept as text.
 * - Quotes, lists and emphasis nest `MAX_NESTING` deep; marks that would go
 *   deeper are kept as text.
 * - Math is read, the way GitHub, Typora and chat assistants have it: on
 *   lines of its own between `$$` and `$$` or `\[` and `\]` (or in a fence
 *   named `math`), and inside a line between `$` and `$`, `\(` and `\)` or
 *   `$$` and `$$`. What stands between is LaTeX, in which no mark means
 *   anything here. Math that is never closed is no math: its text is read
 *   as if there were no such rule.
 *
 * Nothing here throws, whatever the input, and the time taken grows in step
 * with the length of the source: a note may be pasted in from anywhere.
 */

// ----------------------------------------------------------------------- tree

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  /** Math inside a line: its LaTeX. */
  | { type: 'math'; text: string }
  | { type: 'strong' | 'em' | 'del'; children: Inline[] }
  | { type: 'link'; href: string; title: string; children: Inline[] }
  | { type: 'image'; src: string; alt: string }
  | { type: 'break'; hard: boolean };

/** `checked` is the state of a task item's box, and null for an ordinary item. */
export interface ListItem {
  checked: boolean | null;
  children: Block[];
}

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'code'; lang: string; text: string }
  /** Display math, a formula on lines of its own: its LaTeX. */
  | { type: 'math'; text: string }
  | { type: 'quote'; children: Block[] }
  | { type: 'list'; ordered: boolean; start: number; tight: boolean; items: ListItem[] }
  | { type: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' };

/** Deepest nesting of quotes and lists, and of emphasis: marks that would go deeper are kept as text. */
export const MAX_NESTING = 16;

/**
 * Most empty cells that are added, in a whole note, to table rows shorter
 * than the head of their table. A head costs a character a cell and a short
 * row next to nothing, so without a limit a few thousand characters could
 * ask for a table of millions of cells; GitHub's own parser has a limit for
 * the same reason. No table written by hand comes near it.
 */
export const MAX_PADDED_CELLS = 100_000;

/** Longest label of a reference link, as in CommonMark. A bound on it also bounds the cost of looking labels up. */
const MAX_LABEL_LENGTH = 999;
/** Deepest nesting of parentheses in a link address. Beyond it the text is not an address. */
const MAX_PARENTHESES = 32;
/** Columns of indentation that turn a line into code. */
const CODE_INDENT = 4;
/** Distance between tab stops, in columns. */
const TAB_STOP = 4;

// ----------------------------------------------------------------- characters

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const ASCII_WORD = /^[0-9A-Za-z]$/;

/** Whether `char` is a space or a tab: the only white space Markdown strips from the ends of lines. */
function isBlankChar(char: string | undefined): boolean {
  return char === ' ' || char === '\t';
}

/** Whether `text` holds nothing but spaces and tabs. */
function isBlank(text: string): boolean {
  return /^[ \t]*$/.test(text);
}

/** `text` without the spaces and tabs at its end. Other white space, a full-width space included, is content. */
function trimBlanksEnd(text: string): string {
  let end = text.length;
  while (end > 0 && isBlankChar(text[end - 1])) end--;
  return text.slice(0, end);
}

/** `text` without the spaces and tabs at either end. */
function trimBlanks(text: string): string {
  let start = 0;
  while (isBlankChar(text[start])) start++;
  return trimBlanksEnd(text.slice(start));
}

/** Index of the first character at or after `from` that is not a space or a tab. */
function skipBlanks(text: string, from: number): number {
  let index = from;
  while (isBlankChar(text[index])) index++;
  return index;
}

/** Index of the first character at or after `from` that is not a space, a tab or a newline. */
function skipWhitespace(text: string, from: number): number {
  let index = from;
  while (isBlankChar(text[index]) || text[index] === '\n') index++;
  return index;
}

/** How many times the character at `start` is repeated from there on; 0 past the end of `text`. */
function runLength(text: string, start: number): number {
  let end = start;
  while (end < text.length && text[end] === text[start]) end++;
  return end - start;
}

function last<T>(items: readonly T[]): T {
  return items[items.length - 1];
}

/** The lines of `source`, whatever its line endings. A final newline ends the last line; it does not start another. */
function splitLines(source: string): string[] {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  if (last(lines) === '') lines.pop();
  return lines;
}

// ---------------------------------------------------------------- indentation

/** The unread rest of a line, and the column it starts at: tab stops are counted from the start of the whole line. */
interface Cursor {
  text: string;
  column: number;
}

/**
 * `cursor` without up to `columns` columns of the white space it starts with.
 * A tab that reaches further is cut: what is left of it becomes spaces.
 */
function skipColumns({ text, column }: Cursor, columns: number): Cursor {
  let width = 0;
  let index = 0;
  for (; index < text.length && width < columns; index++) {
    if (text[index] === ' ') width += 1;
    else if (text[index] === '\t') width += TAB_STOP - ((column + width) % TAB_STOP);
    else break;
  }
  const uncut = Math.max(width - columns, 0);
  return { text: ' '.repeat(uncut) + text.slice(index), column: column + width - uncut };
}

/** `cursor` without its first `count` characters, none of them a tab. */
function skipChars({ text, column }: Cursor, count: number): Cursor {
  return { text: text.slice(count), column: column + count };
}

// --------------------------------------------------------------------- drafts

// Blocks as they are while the lines are read. A draft holds the source text
// of its block, not yet split into inlines, since a link may refer to a
// definition further down, and what tells whether the next line belongs to
// it. It also keeps what the finished block will not show of how it was
// written, which `looksLikeMarkdown` asks about.

/** The first line of a block, and the last one that was not blank. Whether a list is loose is read off these. */
interface Extent {
  startLine: number;
  endLine: number;
}

interface ParagraphDraft extends Extent {
  type: 'paragraph';
  /** Without leading white space; trailing white space is kept, as two spaces ask for a hard break. */
  lines: string[];
  /**
   * Whether one of the lines is in the paragraph only for want of anything
   * else to be, and starts at the margin: it has no indentation at all, and
   * so is plainly outside every list item the paragraph is in.
   */
  hasMarginLine: boolean;
}

interface HeadingDraft extends Extent {
  type: 'heading';
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  /** Whether it is a paragraph that the line under it made a heading, rather than a line of `#`s. */
  underlined: boolean;
}

/** The fence that opened a code block: the one that closes it is of the same character and no shorter. */
interface Fence {
  char: string;
  length: number;
  /** Columns the opening fence was indented by; as many are removed from each line of the code. */
  indent: number;
}

interface CodeDraft extends Extent {
  type: 'code';
  lang: string;
  /** Null for code that is indented rather than fenced. */
  fence: Fence | null;
  /** Whether a closing fence was found. Indented code has none. */
  closed: boolean;
  lines: string[];
}

/**
 * Display math. Its lines are read ahead, on the line that opens it: only
 * math that is closed is math, and only then is it known to be a block.
 */
interface MathDraft extends Extent {
  type: 'math';
  /** Its LaTeX. */
  text: string;
  /** The line that closes it. */
  lastLine: number;
}

interface TableDraft extends Extent {
  type: 'table';
  align: Align[];
  head: string[];
  /** As written: a row may have fewer cells than the head, or more. */
  rows: string[][];
}

interface RuleDraft extends Extent {
  type: 'rule';
}

interface QuoteDraft extends Extent {
  type: 'quote';
  /** Whether a line after the first one started with the marker of the quote. */
  continued: boolean;
  children: ChildDraft[];
}

interface ListDraft extends Extent {
  type: 'list';
  ordered: boolean;
  start: number;
  /** The bullet, or the delimiter after the number. An item with another one starts another list. */
  marker: string;
  items: ItemDraft[];
}

interface ItemDraft extends Extent {
  type: 'item';
  /** Columns a line is indented by, counted from where the list starts, to belong to this item. */
  contentIndent: number;
  children: ChildDraft[];
}

interface RootDraft extends Extent {
  type: 'root';
  children: ChildDraft[];
}

type ChildDraft = ParagraphDraft | HeadingDraft | CodeDraft | MathDraft | TableDraft | RuleDraft | QuoteDraft | ListDraft;
/** The blocks that more lines can be added to. Headings and rules are complete with the line they start on. */
type OpenDraft = RootDraft | QuoteDraft | ListDraft | ItemDraft | ParagraphDraft | CodeDraft | MathDraft | TableDraft;

function holdsBlocks(block: OpenDraft): block is RootDraft | QuoteDraft | ItemDraft {
  return block.type === 'root' || block.type === 'quote' || block.type === 'item';
}

/** Link reference definitions by normalised label. */
type References = Map<string, { href: string; title: string }>;

interface Reader {
  /** Every line of the source: display math is read ahead of the line being read. */
  lines: readonly string[];
  /** The blocks that are still open, outermost first: each is the last child of the one before it. */
  open: OpenDraft[];
  references: References;
  /** Number of the line being read, from 0. */
  line: number;
  /** How many of the `MAX_PADDED_CELLS` are still to be had. */
  paddingLeft: number;
  /**
   * Where the search for the end of display math last gave up, by the block
   * the math would be in and by what would close it: the line that is no
   * longer in that block, or the end of the source. Nothing closes math that
   * opens before that line, which is not looked for a second time.
   */
  unclosed: Map<OpenDraft, Map<string, number>>;
}

// ------------------------------------------------------------- block starters

/** The level and text of an ATX heading (`## Title`), or null. `text` starts at the first `#`. */
function parseHeading(text: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const level = runLength(text, 0);
  if (text[0] !== '#' || level > 6) return null;
  if (level < text.length && !isBlankChar(text[level])) return null;
  const content = trimBlanks(text.slice(level));
  // A closing run of #s is decoration, provided it is set off from the title.
  let end = content.length;
  while (end > 0 && content[end - 1] === '#') end--;
  const closed = end === 0 || (end < content.length && isBlankChar(content[end - 1]));
  return { level: level as 1 | 2 | 3 | 4 | 5 | 6, text: closed ? trimBlanksEnd(content.slice(0, end)) : content };
}

/** Whether `text` is a thematic break: three or more of the same `-`, `*` or `_` with only spaces among them. */
function isRule(text: string): boolean {
  const char = text[0];
  if (char !== '-' && char !== '*' && char !== '_') return false;
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === char) count++;
    else if (!isBlankChar(text[index])) return false;
  }
  return count >= 3;
}

/** The fence `text` opens code with, and the language named after it, or null. */
function parseFence(text: string): { char: string; length: number; lang: string } | null {
  const char = text[0];
  const length = runLength(text, 0);
  if ((char !== '`' && char !== '~') || length < 3) return null;
  const info = trimBlanks(text.slice(length));
  // With a backtick in what follows, the line is a code span that happens to start it.
  if (char === '`' && info.includes('`')) return null;
  return { char, length, lang: info.split(/[ \t]/, 1)[0].toLowerCase() };
}

/** Whether the line at `cursor` closes code opened by `fence`. */
function closesFence(fence: Fence, cursor: Cursor): boolean {
  const content = skipColumns(cursor, Infinity);
  if (content.column - cursor.column >= CODE_INDENT || content.text[0] !== fence.char) return false;
  const length = runLength(content.text, 0);
  return length >= fence.length && isBlank(content.text.slice(length));
}

/** The level of the heading that `text` makes of the paragraph above it (`===` or `---`), or null. */
function setextLevel(text: string): 1 | 2 | null {
  const char = text[0];
  if (char !== '=' && char !== '-') return null;
  if (!isBlank(text.slice(runLength(text, 0)))) return null;
  return char === '=' ? 1 : 2;
}

interface ListMarker {
  ordered: boolean;
  start: number;
  /** The bullet, or the delimiter after the number. */
  marker: string;
  /** Characters the whole marker takes. */
  width: number;
}

/** The list marker `text` starts with (`-`, `1.`, `2)` and so on), or null. White space or nothing must follow it. */
function parseListMarker(text: string): ListMarker | null {
  let found: ListMarker | null = null;
  if (text[0] === '-' || text[0] === '*' || text[0] === '+') {
    found = { ordered: false, start: 1, marker: text[0], width: 1 };
  } else {
    const number = /^(\d{1,9})([.)])/.exec(text);
    if (number) found = { ordered: true, start: Number(number[1]), marker: number[2], width: number[0].length };
  }
  if (!found || (found.width < text.length && !isBlankChar(text[found.width]))) return null;
  return found;
}

// --------------------------------------------------------------------- tables

/**
 * Finds the backticks that close a code span. The returned function gives
 * the start of the first run of exactly `length` backticks at or after
 * `from`, or -1. The runs are listed once, when first asked for, so that a
 * text full of backticks that close nothing is still read in one pass.
 */
function backtickRunFinder(source: string): (length: number, from: number) => number {
  let runs: Map<number, number[]> | null = null;
  return (length, from) => {
    if (!runs) {
      runs = new Map();
      const pattern = /`+/g;
      for (let run = pattern.exec(source); run; run = pattern.exec(source)) {
        const starts = runs.get(run[0].length);
        if (starts) starts.push(run.index);
        else runs.set(run[0].length, [run.index]);
      }
    }
    const starts = runs.get(length) ?? [];
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (starts[middle] < from) low = middle + 1;
      else high = middle;
    }
    return low < starts.length ? starts[low] : -1;
  };
}

/**
 * The cells of a table row, trimmed. Pipes at either end of the row are
 * optional. A pipe inside a code span or after a backslash is part of its
 * cell, and `\|` loses the backslash, in a code span too: there it would be
 * shown, and the row could not be written otherwise. Math is part of its
 * cell as it is written: its pipes and its backslashes are the formula's.
 */
function splitRow(text: string): string[] {
  const row = trimBlanks(text);
  const closingRun = backtickRunFinder(row);
  const mathAt = mathFinder(row, closingRun);
  const cells: string[] = [];
  let cell = '';
  let index = row[0] === '|' ? 1 : 0;
  let open = index < row.length;
  while (index < row.length) {
    const char = row[index];
    open = char !== '|';
    const math = char === '$' || (char === '\\' && row[index + 1] === '(') ? mathAt(index) : null;
    if (math) {
      cell += row.slice(index, math.end);
      index = math.end;
    } else if (char === '$') {
      // Dollars that open no math are passed over together, as they are where the cell is read.
      const length = runLength(row, index);
      cell += row.slice(index, index + length);
      index += length;
    } else if (char === '|') {
      cells.push(trimBlanks(cell));
      cell = '';
      index++;
    } else if (char === '\\' && index + 1 < row.length) {
      cell += row[index + 1] === '|' ? '|' : row.slice(index, index + 2);
      index += 2;
    } else if (char === '`') {
      const length = runLength(row, index);
      const close = closingRun(length, index + length);
      const end = close < 0 ? index + length : close + length;
      cell += close < 0 ? row.slice(index, end) : row.slice(index, end).replaceAll('\\|', '|');
      index = end;
    } else {
      cell += char;
      index++;
    }
  }
  if (open) cells.push(trimBlanks(cell));
  return cells;
}

/**
 * The alignment a delimiter row (`| :--- | ---: |`) gives each column, or
 * null when `text` is not one. A row without any pipe is not taken for one:
 * under a paragraph it would be a heading's underline, or nothing at all.
 */
function parseDelimiterRow(text: string): Align[] | null {
  if (!text.includes('|') || !/^[-:| \t]+$/.test(text)) return null;
  const align: Align[] = [];
  for (const cell of splitRow(text)) {
    const marks = /^(:?)-+(:?)$/.exec(cell);
    if (!marks) return null;
    align.push(marks[1] && marks[2] ? 'center' : marks[1] ? 'left' : marks[2] ? 'right' : null);
  }
  return align.length > 0 ? align : null;
}

// ----------------------------------------------------------------------- math

/**
 * Whether a backslash escapes the character at `index` of `text`: an odd
 * number of them stand before it, since two in a row are a backslash.
 */
function isEscaped(text: string, index: number): boolean {
  let start = index;
  while (start > 0 && text[start - 1] === '\\') start--;
  return (index - start) % 2 === 1;
}

/** Index of the first `mark` at or after `from` in `text` that is not escaped, or -1. */
function markIndex(text: string, mark: string, from: number): number {
  for (let index = text.indexOf(mark, from); index >= 0; index = text.indexOf(mark, index + 1)) {
    if (!isEscaped(text, index)) return index;
  }
  return -1;
}

/** Whether `text` ends with `mark`, not escaped. */
function endsWithMark(text: string, mark: string): boolean {
  return text.endsWith(mark) && !isEscaped(text, text.length - mark.length);
}

/** The pairs of marks that math is written between. They are tried in this order: two dollars before one. */
const MATH_MARKS: readonly (readonly [open: string, close: string])[] = [
  ['\\[', '\\]'],
  ['\\(', '\\)'],
  ['$$', '$$'],
  ['$', '$'],
];

/**
 * The LaTeX of math that stands as `raw` between its marks: `raw` without
 * the white space around it and, where all of it is wrapped in a pair of
 * math marks once more, without that pair. A chat assistant writes
 * `\[ … \]`, and what is copied from one often has `$$ … $$` put around
 * that. Null when nothing is left: blank math is no math.
 */
export function mathSource(raw: string): string | null {
  const text = raw.trim();
  const pair = MATH_MARKS.find(
    ([open, close]) => text.length >= open.length + close.length && text.startsWith(open) && endsWithMark(text, close),
  );
  if (!pair) return text === '' ? null : text;
  const [open, close] = pair;
  const inner = text.slice(open.length, text.length - close.length);
  // One formula in one pair of marks, not two formulas with something between them.
  const wrapped = markIndex(inner, close, 0) < 0 && markIndex(inner, open, 0) < 0;
  return (wrapped ? inner.trim() : text) || null;
}

/** What a bare address begins with, tried where one may begin. */
const ADDRESS_START = /https?:\/\/|www\./iy;

/** Whether an address begins at `index` of `source`: one in angle brackets, or a bare one. */
function startsAddress(source: string, index: number): boolean {
  if (source[index] === '<') return autolinkAt(source, index) !== null;
  ADDRESS_START.lastIndex = index;
  const prefix = ADDRESS_START.exec(source);
  return prefix !== null && addressEnd(source, index, prefix[0].length) > index;
}

/**
 * Finds math inside a line. The returned function reads the math opened by
 * the mark at `at`, which is a `$`, a `$$` or the backslash of `\(`: its
 * LaTeX and the index past the mark that closes it, or null if the mark
 * opens none.
 *
 * - `$…$` wants something other than a space after the opening dollar and
 *   before the closing one, and no digit after the closing one, so that
 *   `$5 and $10` are two prices. The next dollar closes it, or nothing does.
 * - `$…$` and `$$…$$` end on the line they begin on; `\(…\)` may run over
 *   the lines of its paragraph.
 * - Whatever follows a backslash is the formula's own: `\$` closes nothing.
 * - Code wins over math, as on GitHub, and so do addresses: math does not
 *   reach past the start of a code span or of an address, nor past the `]`
 *   of a link that began before it (`endsLink` tells which `]` is one).
 * - Blank math is none.
 *
 * A search for `\)` that fails is not made again from further on, so that
 * a text full of `\(` is still read in one pass. A search for a dollar
 * ends at the next dollar and needs no such care.
 */
function mathFinder(
  source: string,
  closingRun: (length: number, from: number) => number,
  endsLink: (close: number) => boolean = () => false,
): (at: number) => Scan | null {
  /** No `\)` closes math that opens before this index. */
  let parenless = 0;

  /** Where math that began before `from` ends: the index of the `close` found, or of what the math cannot go past. */
  const mathEnd = (from: number, close: string): number => {
    let depth = 0;
    let index = from;
    for (; index < source.length; index++) {
      const char = source[index];
      if (char === '\\') {
        if (close === '\\)' && source[index + 1] === ')') break;
        // What follows a backslash is the formula's own, but for the end of the line.
        if (source[index + 1] !== '\n') index++;
      } else if (char === '$') {
        if (close === '$' || (close === '$$' && source[index + 1] === '$')) break;
      } else if (char === '\n') {
        if (close !== '\\)') break;
      } else if (char === '`') {
        const length = runLength(source, index);
        if (closingRun(length, index + length) >= 0) break;
        index += length - 1;
      } else if (char === '[') {
        depth++;
      } else if (char === ']') {
        // A bracket of the formula's own closes one of its own.
        if (depth > 0) depth--;
        else if (endsLink(index)) break;
      } else if ('<hHwW'.includes(char) && startsAddress(source, index)) {
        break;
      }
    }
    return Math.min(index, source.length);
  };

  return (at) => {
    const paren = source[at] === '\\';
    const marks = paren ? 2 : runLength(source, at);
    if (marks > 2 || (paren && at < parenless)) return null;
    const close = paren ? '\\)' : source.slice(at, at + marks);
    const from = at + marks;
    const end = mathEnd(from, close);
    if (!source.startsWith(close, end)) {
      if (paren) parenless = end;
      return null;
    }
    if (close === '$' && (/\s/.test(source[from]) || /\s/.test(source[end - 1]) || /\d/.test(source[end + 1] ?? ''))) return null;
    const text = source.slice(from, end).trim();
    return text === '' ? null : { text, end: end + close.length };
  };
}

// ------------------------------------------------------------ parts of a link

const ENTITY_SOURCE = '&(?:#(\\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));';
const ENTITY = new RegExp(ENTITY_SOURCE, 'y');
const ESCAPE_OR_ENTITY = new RegExp(`\\\\([!-/:-@[-\`{-~])|${ENTITY_SOURCE}`, 'g');
const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0' };

/** The character an entity stands for, given what `ENTITY` captured of it. A number that is none gives U+FFFD. */
function entityText(decimal: string | undefined, hex: string | undefined, name: string | undefined): string {
  if (name !== undefined) return NAMED_ENTITIES[name];
  const code = decimal !== undefined ? parseInt(decimal, 10) : parseInt(hex ?? '', 16);
  const isCharacter = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return isCharacter ? String.fromCodePoint(code) : '\uFFFD';
}

/** `raw` with its backslash escapes and entities resolved, for the parts of a link that are not parsed as inlines. */
function unescapeText(raw: string): string {
  return raw.replace(
    ESCAPE_OR_ENTITY,
    (_match, escaped?: string, decimal?: string, hex?: string, name?: string) =>
      escaped ?? entityText(decimal, hex, name),
  );
}

/** A piece read from the source: its meaning, and the index just past it. */
interface Scan {
  text: string;
  end: number;
}

/**
 * Reads a link label (`[label]`) at `start`, where the `[` is. Returns the
 * index past the `]`, or -1: a label holds no bracket that is not escaped,
 * and is no longer than `MAX_LABEL_LENGTH`.
 */
function scanLabel(source: string, start: number): number {
  const limit = Math.min(source.length, start + MAX_LABEL_LENGTH + 2);
  for (let index = start + 1; index < limit; index++) {
    if (source[index] === '\\') index++;
    else if (source[index] === '[') return -1;
    else if (source[index] === ']') return index + 1;
  }
  return -1;
}

/**
 * Reads a link address at `start`: either `<anything on one line>`, or text
 * up to the next space with its parentheses balanced. The address may be
 * empty. Null when what is there cannot be an address.
 */
function scanAddress(source: string, start: number): Scan | null {
  if (source[start] === '<') {
    for (let index = start + 1; index < source.length; index++) {
      const char = source[index];
      if (char === '>') return { text: unescapeText(source.slice(start + 1, index)), end: index + 1 };
      if (char === '<' || char === '\n') return null;
      if (char === '\\') index++;
    }
    return null;
  }
  let depth = 0;
  let end = start;
  for (; end < source.length; end++) {
    const char = source[end];
    if (char <= ' ') break;
    if (char === '\\' && ASCII_PUNCTUATION.test(source[end + 1] ?? '')) end++;
    else if (char === '(' && ++depth > MAX_PARENTHESES) return null;
    else if (char === ')' && --depth < 0) break;
  }
  if (depth > 0) return null;
  return { text: unescapeText(source.slice(start, end)), end };
}

/** Reads a link title at `start`: `"..."`, `'...'` or `(...)`. Null when there is none, or it is not closed. */
function scanTitle(source: string, start: number): Scan | null {
  const open = source[start];
  if (open !== '"' && open !== "'" && open !== '(') return null;
  const close = open === '(' ? ')' : open;
  for (let index = start + 1; index < source.length; index++) {
    const char = source[index];
    if (char === close) return { text: unescapeText(source.slice(start + 1, index)), end: index + 1 };
    if (char === '(' && open === '(') return null;
    if (char === '\\') index++;
  }
  return null;
}

/** What labels are compared by: their text without regard to case or to how its words are spaced. */
function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();
}

/**
 * Where the line after the one `from` is in starts (the end of `text`, if
 * that line is the last), provided nothing but spaces and tabs is left of
 * the line from `from` on; else -1.
 */
function nextLine(text: string, from: number): number {
  const end = skipBlanks(text, from);
  if (end === text.length) return end;
  return text[end] === '\n' ? end + 1 : -1;
}

/** A link reference definition as found in the text of a paragraph. `end` is where the line after it starts. */
interface Definition {
  label: string;
  href: string;
  title: string;
  end: number;
}

/**
 * Reads the link reference definition, `[label]: address "title"`, that
 * starts at `start` in the text of a paragraph; null if there is none. As in
 * CommonMark, the address may be on the line after the label and the title
 * on the line after the address, and the label and the title may each run
 * over several lines. A definition ends with its line. So a title with text
 * after it is no title: if it has a line of its own, that line is left to
 * the paragraph and the definition does without; if it follows the address,
 * nothing is defined.
 */
function parseDefinition(text: string, start: number): Definition | null {
  if (text[start] !== '[') return null;
  const labelEnd = scanLabel(text, start);
  if (labelEnd < 0 || text[labelEnd] !== ':') return null;
  const label = normalizeLabel(text.slice(start + 1, labelEnd - 1));
  // No line of a paragraph is blank, so the white space skipped here and below holds one line break at most.
  const addressStart = skipWhitespace(text, labelEnd + 1);
  const address = scanAddress(text, addressStart);
  if (label === '' || !address || address.end === addressStart) return null;
  const titleStart = skipWhitespace(text, address.end);
  const quoted = titleStart > address.end ? scanTitle(text, titleStart) : null;
  const titledEnd = quoted ? nextLine(text, quoted.end) : -1;
  if (quoted && titledEnd >= 0) return { label, href: address.text, title: quoted.text, end: titledEnd };
  const untitledEnd = nextLine(text, address.end);
  return untitledEnd < 0 ? null : { label, href: address.text, title: '', end: untitledEnd };
}

/**
 * Removes the link reference definitions `paragraph` starts with, and files
 * them under `references`. Of two definitions of a label the first counts.
 *
 * Each call reads the paragraph from its top, and a line that almost is a
 * definition may be read to its end before that shows. So this is for when a
 * paragraph is over, or will be if any of it is left: called every time a
 * line is added, it would make a long paragraph slow.
 */
function takeDefinitions(references: References, paragraph: ParagraphDraft): void {
  if (paragraph.lines[0]?.[0] !== '[') return;
  const text = paragraph.lines.join('\n');
  let taken = 0;
  for (let definition = parseDefinition(text, 0); definition; definition = parseDefinition(text, taken)) {
    const { label, href, title } = definition;
    if (!references.has(label)) references.set(label, { href, title });
    taken = definition.end;
  }
  if (taken > 0) paragraph.lines = taken < text.length ? text.slice(taken).split('\n') : [];
}

// --------------------------------------------------------------------- blocks

/** Marks the line being read as the last one of every open block. */
function markLine(reader: Reader): void {
  for (const block of reader.open) block.endLine = reader.line;
}

/** Closes open blocks, innermost first, until `keep` are left. */
function closeBlocks(reader: Reader, keep: number): void {
  while (reader.open.length > keep) {
    const block = reader.open.pop();
    if (block?.type === 'paragraph') takeDefinitions(reader.references, block);
    // Blank lines after indented code separate it from what follows; they are not code.
    if (block?.type === 'code' && !block.fence) {
      while (block.lines.length > 0 && isBlank(last(block.lines))) block.lines.pop();
    }
  }
}

/** Adds `block` to the innermost open block that can hold blocks, closing those that cannot. */
function addChild(reader: Reader, block: ChildDraft): void {
  let parent = last(reader.open);
  while (!holdsBlocks(parent)) {
    closeBlocks(reader, reader.open.length - 1);
    parent = last(reader.open);
  }
  parent.children.push(block);
  // Complete with the line they start on: a heading, a rule, and math that is closed on its line.
  const complete = block.type === 'heading' || block.type === 'rule' || (block.type === 'math' && block.lastLine === reader.line);
  if (!complete) reader.open.push(block);
  markLine(reader);
}

/**
 * What is left of a line for the content of `block`, if the line continues
 * that block; null if it does not. A closing code fence is not handled here.
 */
function continueBlock(block: OpenDraft, cursor: Cursor): Cursor | null {
  const content = skipColumns(cursor, Infinity);
  const indent = content.column - cursor.column;
  const blank = content.text === '';
  switch (block.type) {
    case 'quote':
      // The marker, and one space after it if there is one.
      return indent < CODE_INDENT && content.text[0] === '>' ? skipColumns(skipChars(content, 1), 1) : null;
    case 'list':
      // Its last item decides.
      return cursor;
    case 'item':
      // A blank line stays in the item, unless nothing has been put in it yet.
      if (blank) return block.children.length > 0 ? skipColumns(cursor, block.contentIndent) : null;
      return indent >= block.contentIndent ? skipColumns(cursor, block.contentIndent) : null;
    case 'paragraph':
    case 'table':
      return blank ? null : cursor;
    case 'math':
      // Up to the line that closes it, which is known.
      return cursor;
    case 'code':
      if (block.fence) return skipColumns(cursor, block.fence.indent);
      if (indent >= CODE_INDENT) return skipColumns(cursor, CODE_INDENT);
      return blank ? content : null;
    default:
      return null;
  }
}

/** How many of the first `count` blocks of `blocks` are quotes or list items. */
function nesting(blocks: readonly OpenDraft[], count: number): number {
  let depth = 0;
  for (let index = 0; index < count; index++) {
    if (blocks[index].type === 'quote' || blocks[index].type === 'item') depth++;
  }
  return depth;
}

/**
 * Adds `text` to `table` as a row and returns true, unless the row is short
 * of more cells than the note has empty ones left to give: then nothing is
 * added.
 */
function addRow(reader: Reader, table: TableDraft, text: string): boolean {
  const cells = splitRow(text);
  const missing = Math.max(table.align.length - cells.length, 0);
  if (missing > reader.paddingLeft) return false;
  reader.paddingLeft -= missing;
  table.rows.push(cells);
  return true;
}

/**
 * What is left of a line for display math in `block`, which is a quote, a
 * list or an item of one; null if the line is not in `block`. As for any
 * block there, except that the math is in the item by then: a blank line
 * stays in an item that holds something.
 */
function continueHolder(block: OpenDraft, cursor: Cursor): Cursor | null {
  if (block.type === 'item' && isBlank(cursor.text)) return skipColumns(cursor, block.contentIndent);
  return continueBlock(block, cursor);
}

/**
 * Reads the display math that `text` opens, if it opens any: its LaTeX and
 * the line that closes it. `text` is what is left of the line being read,
 * inside the first `matched` of the open blocks. Math is written between
 * `$$` and `$$`, or between `\[` and `\]`, in one of three ways:
 *
 * - the opening mark on a line of its own, closed by the next line that is
 *   nothing but the closing mark;
 * - both marks on one line, with nothing after the closing one;
 * - the opening mark with math after it, closed by the next line that ends
 *   with the closing mark.
 *
 * Null when `text` opens none: it does not start with a mark; a closing
 * mark on its line has something after it (`$$a$$ and`, `\[1\] a note`,
 * which are lines of text); nothing would be left between the marks; or no
 * line closes it within the quote or the list item it is in. Math that is
 * not closed is not math: a note being written would otherwise turn into
 * one formula from the mark just typed to its end.
 *
 * Where no line closes it, the lines up to the end of its block were read
 * for nothing. That is remembered (`unclosed`), so that a source full of
 * marks that open nothing is still read in one pass.
 */
function readMath(reader: Reader, matched: number, text: string): { text: string; lastLine: number } | null {
  const close = text.startsWith('$$') && text[2] !== '$' ? '$$' : text.startsWith('\\[') ? '\\]' : null;
  if (close === null) return null;
  const first = trimBlanks(text.slice(2));
  const closed = markIndex(first, close, 0);
  if (closed >= 0) {
    const source = closed + close.length === first.length ? mathSource(first.slice(0, closed)) : null;
    return source === null ? null : { text: source, lastLine: reader.line };
  }

  // The math will be in the innermost block that holds blocks: what it interrupts, a paragraph, a table or a list, ends with it.
  let holders = matched;
  while (!holdsBlocks(reader.open[holders - 1])) holders--;
  const alone = first === '';
  const holder = reader.open[holders - 1];
  const kind = `${close}${alone}`;
  const gaveUp = reader.unclosed.get(holder)?.get(kind);
  if (gaveUp !== undefined && reader.line < gaveUp) return null;
  const giveUp = (line: number): null => {
    const kinds = reader.unclosed.get(holder) ?? new Map<string, number>();
    reader.unclosed.set(holder, kinds.set(kind, line));
    return null;
  };

  const lines = [first];
  for (let line = reader.line + 1; line < reader.lines.length; line++) {
    let cursor: Cursor | null = { text: reader.lines[line], column: 0 };
    for (let depth = 1; cursor && depth < holders; depth++) cursor = continueHolder(reader.open[depth], cursor);
    if (!cursor) return giveUp(line);
    const content = trimBlanksEnd(cursor.text);
    if (alone ? trimBlanks(content) === close : endsWithMark(content, close)) {
      if (!alone) lines.push(content.slice(0, content.length - close.length));
      const source = mathSource(lines.join('\n'));
      return source === null ? null : { text: source, lastLine: line };
    }
    lines.push(cursor.text);
  }
  return giveUp(reader.lines.length);
}

/**
 * Reads one line into the tree, as CommonMark describes it: first find the
 * open blocks the line continues, then the blocks it starts inside the last
 * of those, then give what is left of the line to the innermost block as
 * text.
 */
function readLine(reader: Reader, line: string): void {
  const extent: Extent = { startLine: reader.line, endLine: reader.line };
  let cursor: Cursor = { text: line, column: 0 };

  let matched = 1;
  for (; matched < reader.open.length; matched++) {
    const block = reader.open[matched];
    if (block.type === 'code' && block.fence && closesFence(block.fence, cursor)) {
      block.closed = true;
      block.endLine = reader.line;
      closeBlocks(reader, matched);
      markLine(reader);
      return;
    }
    const rest = continueBlock(block, cursor);
    if (!rest) break;
    if (block.type === 'quote') block.continued = true;
    cursor = rest;
  }

  // A line of display math was read when the math was found: it is only counted here.
  const inner = reader.open[matched - 1];
  if (inner.type === 'math') {
    markLine(reader);
    if (reader.line >= inner.lastLine) closeBlocks(reader, matched - 1);
    return;
  }

  // Until a block starts on this line, the blocks it does not continue stay
  // open: the line may yet be text for the paragraph at the end of them,
  // written without their markers ("lazy").
  let lazy = matched < reader.open.length;
  const begin = (block: ChildDraft): void => {
    closeBlocks(reader, matched);
    addChild(reader, block);
    matched = reader.open.length;
    lazy = false;
  };

  for (;;) {
    const container = reader.open[matched - 1];
    if (container.type === 'code') break;
    const content = skipColumns(cursor, Infinity);
    const indent = content.column - cursor.column;
    const text = content.text;
    const inParagraph = container.type === 'paragraph';
    const inText = inParagraph || container.type === 'table';

    if (indent >= CODE_INDENT) {
      // Indented code, unless the line can be more of a paragraph or of a table.
      if (text !== '' && container.type !== 'table' && last(reader.open).type !== 'paragraph') {
        begin({ type: 'code', lang: '', fence: null, closed: false, lines: [], ...extent });
        cursor = skipColumns(cursor, CODE_INDENT);
      }
      break;
    }

    const canNest = nesting(reader.open, matched) < MAX_NESTING;
    if (text[0] === '>' && canNest) {
      begin({ type: 'quote', continued: false, children: [], ...extent });
      cursor = skipColumns(skipChars(content, 1), 1);
      continue;
    }

    const heading = parseHeading(text);
    if (heading) {
      begin({ type: 'heading', ...heading, underlined: false, ...extent });
      return;
    }

    const fence = parseFence(text);
    if (fence) {
      const { char, length, lang } = fence;
      begin({ type: 'code', lang, fence: { char, length, indent }, closed: false, lines: [], ...extent });
      return;
    }

    // Display math stands where fenced code may.
    const math = readMath(reader, matched, text);
    if (math) {
      begin({ type: 'math', ...math, ...extent });
      return;
    }

    const level = inParagraph ? setextLevel(text) : null;
    if (container.type === 'paragraph' && level !== null) {
      // Definitions at the top of the paragraph are not part of the heading. If nothing else is, there is none.
      takeDefinitions(reader.references, container);
      const parent = reader.open[matched - 2];
      if (container.lines.length > 0 && holdsBlocks(parent)) {
        reader.open.pop();
        const title = paragraphText(container.lines);
        const underlined: HeadingDraft = { type: 'heading', level, text: title, underlined: true, ...extent };
        parent.children[parent.children.length - 1] = { ...underlined, startLine: container.startLine };
        markLine(reader);
        return;
      }
    }

    if (isRule(text)) {
      begin({ type: 'rule', ...extent });
      return;
    }

    const align = inParagraph ? parseDelimiterRow(text) : null;
    if (container.type === 'paragraph' && align && container.lines.length > 0) {
      // The line above is the head of a table, if it has a cell for every column and is not part of a definition.
      // Definitions are taken out only once the cells fit: the paragraph then ends here or is left without a line,
      // so it is not read from its top again for every row that fits no head.
      const head = splitRow(last(container.lines));
      if (head.length === align.length) {
        takeDefinitions(reader.references, container);
        if (container.lines.length > 0) {
          container.lines.pop();
          begin({ type: 'table', align, head, rows: [], startLine: reader.line - 1, endLine: reader.line });
          return;
        }
      }
    }

    const marker = canNest ? parseListMarker(text) : null;
    if (marker) {
      const afterMarker = skipChars(content, marker.width);
      const body = skipColumns(afterMarker, Infinity);
      const gap = body.column - afterMarker.column;
      const empty = body.text === '';
      // Only an item that says something, numbered 1 if numbered, may cut a paragraph short:
      // a line of prose that happens to start with "1986." or "-" would otherwise do it.
      if (!inText || (!empty && (!marker.ordered || marker.start === 1))) {
        // The content starts where the text after the marker does, unless that is empty or indented enough to be code.
        const padding = empty || gap > CODE_INDENT ? 1 : gap;
        closeBlocks(reader, matched);
        const tip = last(reader.open);
        if (tip.type !== 'list' || tip.ordered !== marker.ordered || tip.marker !== marker.marker) {
          const { ordered, start } = marker;
          addChild(reader, { type: 'list', ordered, start, marker: marker.marker, items: [], ...extent });
        }
        const list = last(reader.open);
        const contentIndent = indent + marker.width + padding;
        const item: ItemDraft = { type: 'item', contentIndent, children: [], ...extent };
        if (list.type === 'list') list.items.push(item);
        reader.open.push(item);
        markLine(reader);
        matched = reader.open.length;
        lazy = false;
        cursor = skipColumns(afterMarker, padding);
        continue;
      }
    }
    break;
  }

  const content = skipColumns(cursor, Infinity);
  const blank = content.text === '';
  const tip = last(reader.open);
  if (lazy && !blank && tip.type === 'paragraph') {
    tip.lines.push(content.text);
    const inItem = reader.open.slice(0, matched).some((block) => block.type === 'item');
    if (!inItem && content.column === cursor.column) tip.hasMarginLine = true;
  } else {
    closeBlocks(reader, matched);
    const container = last(reader.open);
    // A table that cannot take the line as a row ends here, and the line starts a paragraph.
    const isRow = container.type === 'table' && addRow(reader, container, content.text);
    if (container.type === 'code') {
      container.lines.push(cursor.text);
    } else if (container.type === 'paragraph') {
      container.lines.push(content.text);
    } else if (!isRow && !blank) {
      addChild(reader, { type: 'paragraph', lines: [content.text], hasMarginLine: false, ...extent });
    }
  }

  // A blank line is not part of the block it follows, except inside a fence, and a quote's marker makes a line the
  // quote's however little follows it.
  const innermost = last(reader.open);
  const counts = !blank || innermost.type === 'quote' || (innermost.type === 'code' && innermost.fence !== null);
  if (counts) markLine(reader);
}

/** The text of a paragraph: its lines, without the white space that ends the last one. */
function paragraphText(lines: readonly string[]): string {
  return trimBlanksEnd(lines.join('\n'));
}

// -------------------------------------------------------------------- inlines

/**
 * A run of `*`, `_` or `~~` that may open or close emphasis. Which, if any,
 * is known only once the whole text has been read: `pairRuns` decides.
 */
interface DelimiterRun {
  type: 'run';
  char: string;
  length: number;
  canOpen: boolean;
  canClose: boolean;
  /** Lengths of the marks this run closes emphasis with, innermost first. They are the leftmost of the run. */
  closes: number[];
  /** Lengths of the marks this run opens emphasis with, innermost first. They are the rightmost of the run. */
  opens: number[];
}

type Token = Inline | DelimiterRun;

/** A `[` or `![` that a later `]` may turn into a link or an image. */
interface Bracket {
  /** Index among the tokens of the text of the bracket itself. */
  token: number;
  /** Index in the source of the first character inside the bracket. */
  start: number;
  image: boolean;
  /** Whether another bracket opens inside this one. What it holds is then no label. */
  bracketAfter: boolean;
}

interface LinkTarget {
  href: string;
  title: string;
  /** Index in the source just past the link. */
  end: number;
}

/** Where plain text ends: at a character that may mean something, or at the start of a bare address. */
const SPECIAL = /[\n\\`*_~[\]&<$]|!\[|https?:\/\/|www\./gi;
/**
 * An address in angle brackets. CommonMark takes any `<word:...>` for one,
 * `<xs:element>` and `<std::string>` included, which here are text to be
 * shown as written; so the scheme must be followed by `//`, or be for mail
 * or a telephone.
 */
const URI_AUTOLINK = /<((?:[a-z][a-z0-9+.-]{1,31}:\/\/|mailto:|tel:)[^\s<>]+)>/iy;
/** A mail address in angle brackets. */
const EMAIL_AUTOLINK = /<([A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8})>/y;
/** White space beyond ASCII, and CJK text and punctuation, which follow an address without a space in between. */
const ADDRESS_END = /[\s\u2010-\u2027\u2E80-\u9FFF\uAC00-\uD7AF\uD840-\uD87F\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;
/** Punctuation that belongs to the sentence when it ends a bare address, and marks that may be emphasis around it. */
const ADDRESS_TRAILING = '.,;:!?*_~\'"';

/** Whether a bare address stops before `char`: at white space, at `<`, and at CJK text or punctuation. */
function endsAddress(char: string): boolean {
  return char <= ' ' || char === '<' || (char > '~' && ADDRESS_END.test(char));
}

/**
 * Where the bare address starting at `start` with a prefix (`https://`,
 * `www.`) of `prefixLength` characters ends; `start` if it is no address.
 * A `)` or `]` that nothing in the address opens is not part of it, so an
 * address can be put in parentheses or used as the text of a link.
 */
function addressEnd(source: string, start: number, prefixLength: number): number {
  // Not in the middle of a word, of a longer address or of a mail address.
  const before = source[start - 1];
  if (before !== undefined && /[0-9A-Za-z/.@-]/.test(before)) return start;
  if (!/[0-9A-Za-z\u0080-\uFFFF]/.test(source[start + prefixLength] ?? '')) return start;
  let end = start;
  let unclosed = 0;
  let squareDepth = 0;
  for (; end < source.length && !endsAddress(source[end]); end++) {
    const char = source[end];
    if (char === '(') unclosed++;
    else if (char === ')') unclosed--;
    else if (char === '[') squareDepth++;
    else if (char === ']' && --squareDepth < 0) break;
  }
  for (; end > start; end--) {
    const char = source[end - 1];
    if (char === ')' && unclosed < 0) unclosed++;
    else if (!ADDRESS_TRAILING.includes(char)) break;
  }
  return end > start + prefixLength ? end : start;
}

/** The link that `<address>` at `start` makes, and the index past it; null if it is not one. */
function autolinkAt(source: string, start: number): { link: Inline; end: number } | null {
  URI_AUTOLINK.lastIndex = start;
  EMAIL_AUTOLINK.lastIndex = start;
  const uri = URI_AUTOLINK.exec(source);
  const email = uri ? null : EMAIL_AUTOLINK.exec(source);
  const found = uri ?? email;
  if (!found) return null;
  const href = uri ? found[1] : `mailto:${found[1]}`;
  return {
    link: { type: 'link', href, title: '', children: [{ type: 'text', text: found[1] }] },
    end: start + found[0].length,
  };
}

/**
 * The run of emphasis marks of `length` at `start`, or null if it can
 * neither open nor close emphasis. A run opens when text follows it and
 * closes when text precedes it. CommonMark also asks what kind of character
 * is on either side, which fails text written without spaces; here only `_`
 * inside an ASCII word is held back. Of `~`, only pairs count.
 */
function delimiterRun(source: string, start: number, length: number): DelimiterRun | null {
  const char = source[start];
  const before = source[start - 1];
  const after = source[start + length];
  const insideWord = char === '_' && ASCII_WORD.test(before ?? '') && ASCII_WORD.test(after ?? '');
  const canOpen = !insideWord && after !== undefined && !/\s/.test(after);
  const canClose = !insideWord && before !== undefined && !/\s/.test(before);
  if ((!canOpen && !canClose) || (char === '~' && length !== 2)) return null;
  return { type: 'run', char, length, canOpen, canClose, closes: [], opens: [] };
}

/**
 * Whether `opener` and `closer` make a pair. CommonMark's "rule of three"
 * is what lets `*a**b*` be read as one emphasis: when either run could do
 * both jobs, the two lengths must not add up to a multiple of three, unless
 * each is one.
 */
function pairs(opener: DelimiterRun, closer: DelimiterRun): boolean {
  if (opener.char !== closer.char || !opener.canOpen) return false;
  const ambiguous = closer.canOpen || opener.canClose;
  return !(ambiguous && closer.length % 3 !== 0 && (opener.length + closer.length) % 3 === 0);
}

/**
 * Decides which of `runs` open and close emphasis, the way CommonMark does:
 * going left to right, each run that can close takes the nearest run before
 * it that can open, two marks at a time if both have them (strong), else
 * one. Runs between the two are then out of the game. The results are
 * written into `opens` and `closes` of the runs.
 *
 * A failed search is not repeated: `bottoms` remembers, per kind of closer,
 * how far back there is nothing to find. That keeps the work linear.
 */
function pairRuns(runs: readonly DelimiterRun[]): void {
  const count = runs.length;
  // The runs still in the game form a chain; a run leaves by being unlinked.
  const previous = runs.map((_, index) => index - 1);
  const next = runs.map((_, index) => index + 1);
  const unused = runs.map((run) => run.length);
  const unlink = (index: number): void => {
    if (previous[index] >= 0) next[previous[index]] = next[index];
    if (next[index] < count) previous[next[index]] = previous[index];
  };
  const bottoms = new Map<string, number>();

  let closer = 0;
  while (closer < count) {
    const run = runs[closer];
    if (!run.canClose) {
      closer = next[closer];
      continue;
    }
    const kind = `${run.char}${run.canOpen}${run.length % 3}`;
    const bottom = bottoms.get(kind) ?? -1;
    let opener = previous[closer];
    while (opener > bottom && !pairs(runs[opener], run)) opener = previous[opener];

    if (opener <= bottom) {
      bottoms.set(kind, previous[closer]);
      const following = next[closer];
      // It may still open emphasis for a later run. If it cannot, it is text.
      if (!run.canOpen) unlink(closer);
      closer = following;
      continue;
    }

    const length = run.char === '~' || (unused[opener] >= 2 && unused[closer] >= 2) ? 2 : 1;
    runs[opener].opens.push(length);
    run.closes.push(length);
    unused[opener] -= length;
    unused[closer] -= length;
    next[opener] = closer;
    previous[closer] = opener;
    if (unused[opener] === 0) unlink(opener);
    if (unused[closer] === 0) {
      const following = next[closer];
      unlink(closer);
      closer = following;
    }
  }
}

/** `inlines` in their final form: neighbouring texts joined into one, and no break at either end. */
function tidy(inlines: readonly Inline[]): Inline[] {
  const tidied: Inline[] = [];
  let texts: string[] = [];
  const joinTexts = (): void => {
    if (texts.length > 0) tidied.push({ type: 'text', text: texts.join('') });
    texts = [];
  };
  for (const inline of inlines) {
    if (inline.type === 'text') {
      texts.push(inline.text);
    } else {
      joinTexts();
      if (inline.type !== 'break' || tidied.length > 0) tidied.push(inline);
    }
  }
  joinTexts();
  while (tidied.length > 0 && last(tidied).type === 'break') tidied.pop();
  return tidied;
}

/**
 * Emphasis being filled: its kind, the marks that opened it, and what it
 * holds so far. `flat` emphasis is too deep to be kept: its marks go back
 * into the text, and what it would hold goes to whatever is around it.
 */
interface Frame {
  type: 'strong' | 'em' | 'del';
  marks: string;
  flat: boolean;
  children: Inline[];
}

/**
 * Builds the tree that `tokens` describe once `pairRuns` has been over their
 * runs. Emphasis is nested no deeper than `MAX_NESTING`, so that no tree is
 * too deep to be walked by recursion.
 */
function nest(tokens: readonly Token[]): Inline[] {
  const root: Inline[] = [];
  const frames: Frame[] = [];
  let children = root;
  let depth = 0;
  for (const token of tokens) {
    if (token.type !== 'run') {
      children.push(token);
      continue;
    }
    let unused = token.length;
    for (const length of token.closes) {
      const frame = frames.pop();
      if (!frame) break;
      unused -= length;
      children = frames.length > 0 ? last(frames).children : root;
      if (frame.flat) {
        children.push({ type: 'text', text: frame.marks });
      } else {
        children.push({ type: frame.type, children: tidy(frame.children) });
        depth--;
      }
    }
    for (const length of token.opens) unused -= length;
    if (unused > 0) children.push({ type: 'text', text: token.char.repeat(unused) });
    for (let index = token.opens.length - 1; index >= 0; index--) {
      const length = token.opens[index];
      const marks = token.char.repeat(length);
      const flat = depth >= MAX_NESTING;
      if (flat) children.push({ type: 'text', text: marks });
      else depth++;
      const type = token.char === '~' ? 'del' : length === 2 ? 'strong' : 'em';
      frames.push({ type, marks, flat, children: flat ? children : [] });
      children = last(frames).children;
    }
  }
  return root;
}

/** The inlines that `tokens` come to, with the emphasis among them worked out. */
function resolve(tokens: readonly Token[]): Inline[] {
  pairRuns(tokens.filter((token): token is DelimiterRun => token.type === 'run'));
  return tidy(nest(tokens));
}

/** `inlines` with every link replaced by what it holds: the text of a link cannot hold another link. */
function withoutLinks(inlines: readonly Inline[]): Inline[] {
  return inlines.flatMap((inline): Inline[] => {
    if (inline.type === 'link') return withoutLinks(inline.children);
    if (inline.type === 'strong' || inline.type === 'em' || inline.type === 'del') {
      return [{ type: inline.type, children: tidy(withoutLinks(inline.children)) }];
    }
    return [inline];
  });
}

/** The text of `inlines` with all formatting dropped: what an image shows when its picture cannot be. */
export function inlineText(inlines: readonly Inline[]): string {
  return inlines
    .map((inline) => {
      switch (inline.type) {
        case 'text':
        case 'code':
        case 'math':
          return inline.text;
        case 'image':
          return inline.alt;
        case 'break':
          return inline.hard ? '\n' : ' ';
        default:
          return inlineText(inline.children);
      }
    })
    .join('');
}

/** What is inside a code span: a line break counts as a space, and one space of padding at either end is dropped. */
function codeSpanText(raw: string): string {
  const text = raw.replace(/\n/g, ' ');
  const padded = text.startsWith(' ') && text.endsWith(' ') && /[^ ]/.test(text);
  return padded ? text.slice(1, -1) : text;
}

/** Reads `(address "title")` at `start`: the target of an inline link. */
function inlineTarget(source: string, start: number): LinkTarget | null {
  if (source[start] !== '(') return null;
  const address = scanAddress(source, skipWhitespace(source, start + 1));
  if (!address) return null;
  let end = skipWhitespace(source, address.end);
  const quoted = end > address.end ? scanTitle(source, end) : null;
  if (quoted) end = skipWhitespace(source, quoted.end);
  return source[end] === ')' ? { href: address.text, title: quoted?.text ?? '', end: end + 1 } : null;
}

/**
 * The target of a reference link whose text ends at `close`, the index of
 * its `]`: the definition named by the label that follows (`[text][label]`)
 * or, if there is none or it is empty (`[text][]`), by the text itself.
 */
function referenceTarget(source: string, close: number, bracket: Bracket, references: References): LinkTarget | null {
  if (references.size === 0) return null;
  const labelEnd = source[close + 1] === '[' ? scanLabel(source, close + 1) : -1;
  const hasLabel = labelEnd > close + 3;
  if (!hasLabel && (bracket.bracketAfter || close - bracket.start > MAX_LABEL_LENGTH)) return null;
  const label = hasLabel ? source.slice(close + 2, labelEnd - 1) : source.slice(bracket.start, close);
  const reference = references.get(normalizeLabel(label));
  if (!reference) return null;
  return { href: reference.href, title: reference.title, end: labelEnd >= close + 3 ? labelEnd : close + 1 };
}

/** What is noted of the math met while inlines are read, for `looksLikeMarkdown`. */
interface MathSeen {
  /** Whether some of it was written between `\(` and `\)`. */
  parens: boolean;
}

/**
 * Splits the text of a paragraph, a heading or a table cell into inlines.
 *
 * The text is read once, left to right, into a flat list of tokens. Emphasis
 * cannot be told while reading, so its marks are kept as runs and paired up
 * afterwards. A `]` that closes a link does this at once for what the link
 * holds, and replaces those tokens by the link. Math is one token from mark
 * to mark (see `mathFinder`): nothing in it is read here.
 */
function parseInline(source: string, references: References, seen?: MathSeen): Inline[] {
  const tokens: Token[] = [];
  const brackets: Bracket[] = [];
  // Brackets lower than this in the stack hold a link already and cannot become one, images apart.
  let spentBelow = 0;
  const closingRun = backtickRunFinder(source);
  // Math ends before the `]` that makes a link of the innermost open bracket: the link began before the math.
  const mathAt = mathFinder(source, closingRun, (close) => {
    if (brackets.length === 0) return false;
    const bracket = last(brackets);
    const usable = bracket.image || brackets.length - 1 >= spentBelow;
    return usable && (inlineTarget(source, close + 1) ?? referenceTarget(source, close, bracket, references)) !== null;
  });
  const addText = (text: string): void => {
    if (text !== '') tokens.push({ type: 'text', text });
  };

  let position = 0;
  while (position < source.length) {
    SPECIAL.lastIndex = position;
    const found = SPECIAL.exec(source);
    const at = found ? found.index : source.length;
    const plain = source.slice(position, at);
    // White space that ends a line is not content, with or without a backslash after it.
    const endsLine = at === source.length || source[at] === '\n' || source.startsWith('\\\n', at);
    addText(endsLine ? trimBlanksEnd(plain) : plain);
    if (!found) break;
    const mark = found[0];

    switch (source[at]) {
      case '\n':
        tokens.push({ type: 'break', hard: source.endsWith('  ', at) });
        position = skipBlanks(source, at + 1);
        break;

      case '\\': {
        const escaped = source[at + 1];
        const math = escaped === '(' ? mathAt(at) : null;
        if (math) {
          tokens.push({ type: 'math', text: math.text });
          if (seen) seen.parens = true;
          position = math.end;
        } else if (escaped === '\n') {
          tokens.push({ type: 'break', hard: true });
          position = skipBlanks(source, at + 2);
        } else {
          const isEscape = escaped !== undefined && ASCII_PUNCTUATION.test(escaped);
          addText(isEscape ? escaped : '\\');
          position = at + (isEscape ? 2 : 1);
        }
        break;
      }

      case '`': {
        const length = runLength(source, at);
        const close = closingRun(length, at + length);
        if (close < 0) addText(source.slice(at, at + length));
        else tokens.push({ type: 'code', text: codeSpanText(source.slice(at + length, close)) });
        position = (close < 0 ? at : close) + length;
        break;
      }

      case '$': {
        // Dollars that open no math are text, all that stand together.
        const math = mathAt(at);
        const length = runLength(source, at);
        if (math) tokens.push({ type: 'math', text: math.text });
        else addText(source.slice(at, at + length));
        position = math ? math.end : at + length;
        break;
      }

      case '*':
      case '_':
      case '~': {
        const length = runLength(source, at);
        const run = delimiterRun(source, at, length);
        if (run) tokens.push(run);
        else addText(source.slice(at, at + length));
        position = at + length;
        break;
      }

      case '!':
      case '[':
        if (brackets.length > 0) last(brackets).bracketAfter = true;
        brackets.push({ token: tokens.length, start: at + mark.length, image: mark === '![', bracketAfter: false });
        addText(mark);
        position = at + mark.length;
        break;

      case ']': {
        const bracket = brackets.pop();
        const usable = bracket !== undefined && (bracket.image || brackets.length >= spentBelow);
        spentBelow = Math.min(spentBelow, brackets.length);
        const target = usable
          ? (inlineTarget(source, at + 1) ?? referenceTarget(source, at, bracket, references))
          : null;
        if (!bracket || !target) {
          addText(']');
          position = at + 1;
          break;
        }
        const children = resolve(tokens.splice(bracket.token + 1));
        tokens.pop();
        if (bracket.image) {
          tokens.push({ type: 'image', src: target.href, alt: inlineText(children) });
        } else {
          tokens.push({ type: 'link', href: target.href, title: target.title, children: tidy(withoutLinks(children)) });
          spentBelow = brackets.length;
        }
        position = target.end;
        break;
      }

      case '&': {
        ENTITY.lastIndex = at;
        const entity = ENTITY.exec(source);
        addText(entity ? entityText(entity[1], entity[2], entity[3]) : '&');
        position = at + (entity ? entity[0].length : 1);
        break;
      }

      case '<': {
        const autolink = autolinkAt(source, at);
        if (autolink) tokens.push(autolink.link);
        else addText('<');
        position = autolink ? autolink.end : at + 1;
        break;
      }

      default: {
        // A bare address: http://, https:// or www.
        const end = addressEnd(source, at, mark.length);
        if (end > at) {
          const address = source.slice(at, end);
          const href = /^www\./i.test(address) ? `http://${address}` : address;
          tokens.push({ type: 'link', href, title: '', children: [{ type: 'text', text: address }] });
        } else {
          addText(mark);
        }
        position = end > at ? end : at + mark.length;
      }
    }
  }
  return resolve(tokens);
}

// ----------------------------------------------------------------- conversion

/**
 * Whether no item of `list` is set apart by a blank line, from the next item
 * or within itself. Such a list is "tight": its items are lines, not
 * paragraphs.
 */
function isTight(list: ListDraft): boolean {
  const follows = (block: Extent, next: Extent | undefined): boolean => !next || next.startLine <= block.endLine + 1;
  return list.items.every(
    (item, index) =>
      follows(item, list.items[index + 1]) &&
      item.children.every((child, childIndex) => follows(child, item.children[childIndex + 1])),
  );
}

/** The box a task item starts with: `[ ]`, `[x]` or `[X]`, then white space or the end of the line. */
const TASK_BOX = /^\[([ xX])\](?:[ \t]+|$)/;

/** The box `item` starts with, as `TASK_BOX` finds it at the top of its first paragraph; null if it is no task. */
function taskBox(item: ItemDraft): RegExpExecArray | null {
  const first = item.children[0];
  return first?.type === 'paragraph' ? TASK_BOX.exec(first.lines[0] ?? '') : null;
}

function toItem(item: ItemDraft, references: References, seen?: MathSeen): ListItem {
  const first = item.children[0];
  const box = taskBox(item);
  if (!box || first?.type !== 'paragraph') return { checked: null, children: toBlocks(item.children, references, seen) };
  const rest = first.lines[0].slice(box[0].length);
  const lines = rest === '' ? first.lines.slice(1) : [rest, ...first.lines.slice(1)];
  const children: ChildDraft[] = [{ ...first, lines }, ...item.children.slice(1)];
  return { checked: box[1] !== ' ', children: toBlocks(children, references, seen) };
}

/** The finished block for `draft`, or null if nothing of it is left to show. What its text holds of math is noted in `seen`. */
function toBlock(draft: ChildDraft, references: References, seen?: MathSeen): Block | null {
  switch (draft.type) {
    case 'paragraph': {
      // Empty once its definitions, or the box of a task, are taken out.
      const children = draft.lines.length > 0 ? parseInline(paragraphText(draft.lines), references, seen) : [];
      return children.length > 0 ? { type: 'paragraph', children } : null;
    }
    case 'heading':
      return { type: 'heading', level: draft.level, children: parseInline(draft.text, references, seen) };
    case 'code': {
      const text = draft.lines.join('\n');
      // A fence named `math` holds a formula, once it is closed and not blank: until then it is code, as it always was.
      const math = draft.lang === 'math' && draft.closed ? mathSource(text) : null;
      return math === null ? { type: 'code', lang: draft.lang, text } : { type: 'math', text: math };
    }
    case 'math':
      return { type: 'math', text: draft.text };
    case 'quote':
      return { type: 'quote', children: toBlocks(draft.children, references, seen) };
    case 'list':
      return {
        type: 'list',
        ordered: draft.ordered,
        start: draft.start,
        tight: isTight(draft),
        items: draft.items.map((item) => toItem(item, references, seen)),
      };
    case 'table':
      return {
        type: 'table',
        align: draft.align,
        head: draft.head.map((cell) => parseInline(cell, references, seen)),
        // Every row gets a cell for every column of the head: missing ones are empty, extra ones are dropped.
        rows: draft.rows.map((row) =>
          draft.align.map((_, column) => (column < row.length ? parseInline(row[column], references, seen) : [])),
        ),
      };
    case 'rule':
      return { type: 'rule' };
  }
}

function toBlocks(drafts: readonly ChildDraft[], references: References, seen?: MathSeen): Block[] {
  const blocks: Block[] = [];
  for (const draft of drafts) {
    const block = toBlock(draft, references, seen);
    if (block) blocks.push(block);
  }
  return blocks;
}

/** Reads the lines of `source` into drafts of its blocks, and collects the definitions among them. */
function readBlocks(source: string): { drafts: ChildDraft[]; references: References } {
  const root: RootDraft = { type: 'root', children: [], startLine: 0, endLine: 0 };
  const lines = splitLines(source);
  const reader: Reader = { lines, open: [root], references: new Map(), line: 0, paddingLeft: MAX_PADDED_CELLS, unclosed: new Map() };
  for (const line of lines) {
    readLine(reader, line);
    reader.line++;
  }
  closeBlocks(reader, 0);
  return { drafts: root.children, references: reader.references };
}

/** Parses Markdown `source` into blocks. Anything that is not a string gives no blocks. */
export function parseMarkdown(source: string): Block[] {
  if (typeof source !== 'string') return [];
  const { drafts, references } = readBlocks(source);
  return toBlocks(drafts, references);
}

// ------------------------------------------------------------------ detection

// Whether a text is Markdown is asked of the parser, and read off the drafts
// it leaves. No line is judged by its looks: whether "3. Deploy" is a list
// item, or "--- | ---" the second row of a table, depends on the lines
// around it, in ways that only the parser knows.

/**
 * Whether `code` is clearly meant as code: it has a fence, which is closed
 * or has at least one line of code after it. A row of tildes that is never
 * closed, right under the block `above`, is more likely to underline it.
 */
function isClearFence(code: CodeDraft, above: ChildDraft | undefined): boolean {
  if (!code.fence) return false;
  if (code.closed) return true;
  const underline = code.fence.char === '~' && above !== undefined && above.endLine + 1 === code.startLine;
  return !underline && code.lines.some((line) => !isBlank(line));
}

/**
 * Whether one of `blocks`, or a block inside one, is Markdown beyond doubt
 * all by itself: fenced code, an ATX heading with a title, display math, a
 * table or a task item. `markerLine` is the line of the list marker that `blocks` follow, or
 * -1 if there is none. A heading on that very line does not count:
 * `- # of items: 3` is an item that gives a number.
 */
function hasClearMarkdown(blocks: readonly ChildDraft[], markerLine: number): boolean {
  return blocks.some((block, index) => {
    switch (block.type) {
      case 'code':
        return isClearFence(block, blocks[index - 1]);
      case 'heading':
        return !block.underlined && block.text !== '' && block.startLine !== markerLine;
      case 'math':
      case 'table':
        return true;
      case 'quote':
        return hasClearMarkdown(block.children, markerLine);
      case 'list':
        return block.items.some((item) => taskBox(item) !== null || hasClearMarkdown(item.children, item.startLine));
      default:
        return false;
    }
  });
}

/** Whether something follows the marker of `item` on its line. A definition, which is not shown, is nothing. */
function saysSomething(item: ItemDraft): boolean {
  const first = item.children[0];
  if (!first || first.startLine !== item.startLine) return false;
  return first.type !== 'paragraph' || first.lines.length > 0;
}

/**
 * The lines that the list items of `blocks` start on, in the order of the
 * text, with a null for whatever keeps two items apart: an item with nothing
 * after its marker, a block that is in no item, and a paragraph with a line
 * at the margin, since two dashes with a sentence between them are no list.
 * `inItem` tells whether `blocks` are in a list item.
 */
function itemLines(blocks: readonly ChildDraft[], inItem: boolean): (number | null)[] {
  return blocks.flatMap((block): (number | null)[] => {
    if (block.type === 'quote') return itemLines(block.children, inItem);
    if (block.type !== 'list') return inItem && !(block.type === 'paragraph' && block.hasMarginLine) ? [] : [null];
    return block.items.flatMap((item) => [
      saysSomething(item) ? item.startLine : null,
      ...itemLines(item.children, true),
    ]);
  });
}

/**
 * Whether `blocks` hold two list items in a row: each with something after
 * its marker, the second on a later line than the first, and nothing
 * between them that is not part of the first. Items nested in the first
 * are part of it, and count.
 */
function hasItemsInARow(blocks: readonly ChildDraft[]): boolean {
  const lines = itemLines(blocks, false);
  return lines.some((line, index) => {
    const before = index > 0 ? lines[index - 1] : null;
    return line !== null && before !== null && line > before;
  });
}

/**
 * Whether a line of `blocks` starts with the marker of a quote. The line of
 * a list marker, `markerLine`, does not, whatever follows the marker:
 * `- > 100 users` is an item that gives a number.
 */
function hasQuoteLine(blocks: readonly ChildDraft[], markerLine: number): boolean {
  return blocks.some((block) => {
    if (block.type === 'list') return block.items.some((item) => hasQuoteLine(item.children, item.startLine));
    if (block.type !== 'quote') return false;
    return block.startLine !== markerLine || block.continued || hasQuoteLine(block.children, markerLine);
  });
}

/** Whether `inline` is formatting that plain text would lose. An address that is a link only by being one is not. */
function isFormatted(inline: Inline): boolean {
  if (inline.type === 'text' || inline.type === 'break') return false;
  if (inline.type !== 'link') return true;
  const text = inlineText(inline.children);
  return inline.href !== text && inline.href !== `http://${text}` && inline.href !== `mailto:${text}`;
}

/** Whether `blocks` hold anything but quotes and paragraphs of plain text. */
function hasFormatting(blocks: readonly Block[]): boolean {
  return blocks.some((block) => {
    if (block.type === 'paragraph') return block.children.some(isFormatted);
    return block.type === 'quote' ? hasFormatting(block.children) : true;
  });
}

/**
 * Whether `text`, pasted onto the board, is better off as a Markdown note
 * than as plain text. It has to be clearly so: a sentence with a `*`, a `_`
 * or an address in it is still a sentence, and a note that turns out to be
 * Markdown by accident is worse than text that stays text.
 *
 * The answer is read off what the parser makes of `text`, so that nothing
 * counts here that would not show in the note: a line that looks like a list
 * item, a table row or a fence, but that the parser takes for more of a
 * paragraph or for indented code, is no evidence. `text` must come to at
 * least one of these, be it inside a quote or a list item:
 *
 * - a fenced code block (``` or ~~~) that is closed, or has at least one
 *   line of code that is not blank. A row of tildes that closes nothing,
 *   right under another block, does not count: it is more likely an
 *   underline;
 * - an ATX heading with a title: `# Title`, but not `#hashtag` or `C# is`,
 *   and not `- # of items` either, where the `#` follows a list marker;
 * - a table: a row directly above a delimiter row (`--- | ---`) with as
 *   many cells;
 * - two list items in a row (`- a`, `1. a`), each with something after its
 *   marker and on a line of its own, with nothing between them but blank
 *   lines and what belongs to the first: its indented lines, and the items
 *   nested in it, which count as well. A single `- item` is not enough, and
 *   neither are two with a line at the margin between them;
 * - a task item: `- [ ] a`;
 * - display math, on lines of its own between `$$` and `$$` or `\[` and
 *   `\]`, or math inside a line between `\(` and `\)`: what an answer
 *   copied from a chat assistant has. Dollars inside a line are not enough,
 *   whether they hold math or a price;
 * - a line that starts with the marker of a block quote (`> a`, but not
 *   `- > a`), together with any other Markdown at all: one of the above, a
 *   single list item, a rule, bold, inline code, a link written with
 *   brackets, and so on. Quoted lines alone are how replies quote mail.
 */
export function looksLikeMarkdown(text: string): boolean {
  if (typeof text !== 'string') return false;
  const { drafts, references } = readBlocks(text);
  if (hasClearMarkdown(drafts, -1) || hasItemsInARow(drafts)) return true;
  // The inlines are read only where the answer may lie in them.
  const quoted = hasQuoteLine(drafts, -1);
  if (!quoted && !text.includes('\\(')) return false;
  const seen: MathSeen = { parens: false };
  const blocks = toBlocks(drafts, references, seen);
  return seen.parens || (quoted && hasFormatting(blocks));
}
