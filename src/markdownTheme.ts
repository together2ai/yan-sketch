import type { TokenKind } from './highlight';

/**
 * The colours of a Markdown note. A note is a small document, not a
 * drawing: it does not take the colours, the sketchy lines or the fonts of
 * the board it lies on, but has two looks of its own, a light one and a
 * dark one, and wears the one that goes with the app's theme.
 */

/** What a part of a note is painted in: a name a theme gives a colour to. */
export type Ink =
  /** The card and its edge. */
  | 'surface'
  | 'border'
  /** Prose, quieter prose (quotes, labels, the placeholder), hairlines under headings and for rules. */
  | 'text'
  | 'muted'
  | 'rule'
  | 'link'
  /** A finished task: its box, and the tick on it. */
  | 'accent'
  | 'onAccent'
  /** A code block: its ground, edge, title bar, the language named there, and line numbers. */
  | 'codeSurface'
  | 'codeBorder'
  | 'codeBar'
  | 'codeLabel'
  | 'lineNumber'
  /** The three dots in a code block's title bar. */
  | 'dotRed'
  | 'dotYellow'
  | 'dotGreen'
  /** The ground of code inside a sentence. */
  | 'inlineCode'
  | 'quoteBar'
  /** A table: the ground of its head and of every second row. */
  | 'tableHead'
  | 'tableStripe'
  /** Syntax in code. */
  | TokenKind;

export type NoteTheme = Readonly<Record<Ink, string>>;

export const LIGHT_NOTE: NoteTheme = {
  surface: '#ffffff',
  border: '#d0d7de',
  text: '#1f2328',
  muted: '#59636e',
  rule: '#d8dee4',
  link: '#0969da',
  accent: '#0969da',
  onAccent: '#ffffff',
  codeSurface: '#f6f8fa',
  codeBorder: '#d8dee4',
  codeBar: '#eaeef2',
  codeLabel: '#59636e',
  lineNumber: '#818b98',
  dotRed: '#ff5f57',
  dotYellow: '#febc2e',
  dotGreen: '#28c840',
  inlineCode: '#eff1f3',
  quoteBar: '#d0d7de',
  tableHead: '#f6f8fa',
  tableStripe: '#f9fafb',
  plain: '#1f2328',
  operator: '#1f2328',
  punctuation: '#1f2328',
  comment: '#656d76',
  string: '#0a3069',
  number: '#0550ae',
  constant: '#0550ae',
  keyword: '#cf222e',
  type: '#953800',
  function: '#8250df',
  meta: '#8250df',
  tag: '#116329',
  attribute: '#0550ae',
  property: '#0550ae',
  variable: '#953800',
  inserted: '#116329',
  deleted: '#cf222e',
  heading: '#0550ae',
};

export const DARK_NOTE: NoteTheme = {
  surface: '#1c2128',
  border: '#3d444d',
  text: '#e6edf3',
  muted: '#9aa1aa',
  rule: '#3d444d',
  link: '#58a6ff',
  // Deep enough for the tick to stand out on it: the dark canvas shows white as a light grey.
  accent: '#2a7af0',
  onAccent: '#ffffff',
  codeSurface: '#14181e',
  codeBorder: '#30363d',
  codeBar: '#22272e',
  codeLabel: '#9198a1',
  lineNumber: '#6e7681',
  // Quieter than on the light card, and such as the dark canvas can show (see below): a vivid yellow it cannot.
  dotRed: '#f47067',
  dotYellow: '#c69026',
  dotGreen: '#57ab5a',
  inlineCode: '#2d333b',
  quoteBar: '#3d444d',
  tableHead: '#22272e',
  tableStripe: '#1f242b',
  plain: '#e6edf3',
  operator: '#e6edf3',
  punctuation: '#e6edf3',
  comment: '#8b949e',
  string: '#a5d6ff',
  number: '#79c0ff',
  constant: '#79c0ff',
  keyword: '#ff7b72',
  type: '#ffa657',
  function: '#d2a8ff',
  meta: '#d2a8ff',
  tag: '#7ee787',
  attribute: '#79c0ff',
  property: '#79c0ff',
  variable: '#ffa657',
  inserted: '#7ee787',
  deleted: '#ffa198',
  heading: '#79c0ff',
};

// ---------------------------------------------------------------- dark screen

/**
 * How the app shows the drawing in dark mode: the canvas is painted in its
 * own colours and put through this filter (see `#app.dark .canvas-static`
 * in styles.css, which must say the same). A drawing wants that, a note
 * does not: its dark look has colours of its own.
 */
export const DARK_FILTER_INVERT = 0.93;

function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

function hex(rgb: readonly number[]): string {
  const byte = (channel: number) =>
    Math.round(Math.min(Math.max(channel, 0), 1) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${rgb.map(byte).join('')}`;
}

/** Turns the hue half way round, as CSS `hue-rotate(180deg)` does. Doing it twice gives the colour back. */
function hueHalfTurn(rgb: readonly number[]): number[] {
  const luminance = 0.213 * rgb[0] + 0.715 * rgb[1] + 0.072 * rgb[2];
  return rgb.map((channel) => 2 * luminance - channel);
}

/** What the dark-mode filter makes of a colour painted on the canvas. */
export function throughDarkFilter(color: string): string {
  const inverted = channels(color).map((channel) => DARK_FILTER_INVERT - channel * (2 * DARK_FILTER_INVERT - 1));
  return hex(hueHalfTurn(inverted.map((channel) => Math.min(Math.max(channel, 0), 1))));
}

/**
 * The colour to paint so that the dark-mode filter shows `color`. The
 * filter cannot show everything (nothing darker than #121212, and the most
 * vivid colours only nearly), so this is the nearest there is.
 */
export function beforeDarkFilter(color: string): string {
  const wanted = hueHalfTurn(channels(color)).map((channel) => Math.min(Math.max(channel, 0), 1));
  return hex(wanted.map((channel) => (DARK_FILTER_INVERT - channel) / (2 * DARK_FILTER_INVERT - 1)));
}

/** The dark look as it has to be painted on the app's canvas for the dark-mode filter to show it. */
const DARK_NOTE_ON_SCREEN = Object.fromEntries(
  Object.entries(DARK_NOTE).map(([ink, color]) => [ink, beforeDarkFilter(color)]),
) as NoteTheme;

/**
 * The look a note is painted in. On the app's own canvas in dark mode
 * (`filtered`) that is the dark look, made ready for the filter the canvas
 * is shown through; everywhere else (pictures that are exported, the light
 * app) it is the light look, as it is for the rest of a drawing.
 */
export function noteTheme(filtered: boolean): NoteTheme {
  return filtered ? DARK_NOTE_ON_SCREEN : LIGHT_NOTE;
}
