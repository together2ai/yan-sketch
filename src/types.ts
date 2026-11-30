/** A point as an `[x, y]` pair. */
export type Pt = [number, number];

/** Axis-aligned box as `[minX, minY, maxX, maxY]`. */
export type Bounds = [number, number, number, number];

export type ToolType =
  | 'hand'
  | 'selection'
  | 'rectangle'
  | 'diamond'
  | 'ellipse'
  | 'arrow'
  | 'line'
  | 'freedraw'
  | 'text'
  | 'formula'
  | 'markdown'
  | 'eraser';

export type FillStyle = 'hachure' | 'cross-hatch' | 'solid';
export type StrokeStyle = 'solid' | 'dashed' | 'dotted';
export type Roundness = 'sharp' | 'round';
export type Arrowhead = 'none' | 'arrow' | 'triangle' | 'dot' | 'bar';
export type FontFamily = 'hand' | 'normal' | 'code';
export type TextAlign = 'left' | 'center' | 'right';

/**
 * Attachment of an arrow end to a shape. `ax`/`ay` locate the point the arrow
 * aims at inside the target, as fractions of the target's unrotated box, so
 * the attachment follows the target when it moves, resizes or rotates.
 */
export interface Binding {
  elementId: string;
  ax: number;
  ay: number;
}

interface BaseElement {
  id: string;
  /** Top-left of the unrotated box, in scene coordinates. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Rotation around the box centre, in radians. */
  angle: number;
  strokeColor: string;
  /** A CSS colour, or `'transparent'` for no fill. */
  backgroundColor: string;
  fillStyle: FillStyle;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  /** 0 = clean, 1 = hand-drawn, 2 = very sketchy. */
  roughness: number;
  /** 0–100. */
  opacity: number;
  roundness: Roundness;
  /** Seeds the sketchy stroke so a shape looks the same on every redraw. */
  seed: number;
  /** Groups this element belongs to, innermost first. */
  groupIds: string[];
}

export interface TextProps {
  text: string;
  fontSize: number;
  fontFamily: FontFamily;
  textAlign: TextAlign;
}

/** A closed shape. Its `text` is a label drawn centred inside it. */
export interface ShapeElement extends BaseElement, TextProps {
  type: 'rectangle' | 'diamond' | 'ellipse';
}

export interface TextElement extends BaseElement, TextProps {
  type: 'text';
}

/**
 * A line or arrow through `points`, which are relative to `x`/`y` and
 * normalised so their bounding box starts at the origin. Always has
 * `angle === 0`: rotating one rotates its points instead.
 */
export interface LinearElement extends BaseElement {
  type: 'line' | 'arrow';
  points: Pt[];
  startArrowhead: Arrowhead;
  endArrowhead: Arrowhead;
  startBinding: Binding | null;
  endBinding: Binding | null;
}

export interface FreedrawElement extends BaseElement {
  type: 'freedraw';
  points: Pt[];
  pressures: number[];
  /** True when the input device reported no real pressure. */
  simulatePressure: boolean;
}

/**
 * A typeset math formula. Like text it has no size of its own: the box is
 * what the math engine makes of `latex` at `fontSize`. Only the source is
 * stored; the typeset form is derived from it whenever needed.
 */
export interface FormulaElement extends BaseElement {
  type: 'formula';
  /** LaTeX source, in math mode. */
  latex: string;
  /** Pixels per em of the typeset formula. */
  fontSize: number;
}

/**
 * A note written in Markdown, shown typeset on a card. It is a small
 * document rather than a drawing: its colours, lines and fonts are its
 * own (a light and a dark look, see markdownTheme.ts), not those of the
 * board, so of the style every element carries only the opacity shows.
 * The card is as wide as the user makes it and as tall as the note needs
 * at that width. Only the source is stored; the typeset form is derived
 * from it whenever needed.
 */
export interface MarkdownElement extends BaseElement {
  type: 'markdown';
  /** Markdown source. */
  source: string;
  /** Size of the body text in pixels; headings and code are set relative to it. */
  fontSize: number;
}

/** A picture. Only which one is stored here: its bytes are in the board's `files` under `fileId`. */
export interface ImageElement extends BaseElement {
  type: 'image';
  /** Key of the picture's bytes: the SHA-1 of the bytes in hex, or the id a foreign file gave it. */
  fileId: string;
}

export type SceneElement = ShapeElement | TextElement | LinearElement | FreedrawElement | FormulaElement | MarkdownElement | ImageElement;
/** Elements an arrow end can attach to. */
export type BindableElement = ShapeElement | TextElement | FormulaElement | MarkdownElement | ImageElement;
export type ElementType = SceneElement['type'];

/** Style applied to newly created elements, and edited by the side panel. */
export interface CurrentStyle {
  strokeColor: string;
  backgroundColor: string;
  fillStyle: FillStyle;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  roughness: number;
  opacity: number;
  roundness: Roundness;
  fontSize: number;
  fontFamily: FontFamily;
  textAlign: TextAlign;
  startArrowhead: Arrowhead;
  endArrowhead: Arrowhead;
}

export type Theme = 'light' | 'dark';

export interface AppState {
  tool: ToolType;
  /** Keep the current tool active after drawing instead of returning to selection. */
  toolLocked: boolean;
  /** Scene-space offset of the viewport: screen = (scene + scroll) * zoom. */
  scrollX: number;
  scrollY: number;
  zoom: number;
  selectedIds: ReadonlySet<string>;
  /** Element whose text or formula source is being edited on the canvas. */
  editingId: string | null;
  theme: Theme;
  gridEnabled: boolean;
  viewBackgroundColor: string;
  current: CurrentStyle;
  fileName: string | null;
}

/** Newest file format this build reads and writes. */
export const SCENE_VERSION = 4;

/** One picture of a board, as its file holds it. */
export interface SceneFileRecord {
  mimeType: string;
  dataURL: string;
}

/** On-disk format of a drawing. */
export interface SceneFile {
  type: 'inkboard';
  /**
   * The oldest format that can represent the drawing: 2 once it has a
   * formula, 3 once it has a Markdown note, 4 once it has a picture, so
   * that an older build refuses the file instead of silently dropping what
   * it cannot read.
   */
  version: 1 | 2 | 3 | 4;
  elements: SceneElement[];
  appState: {
    viewBackgroundColor: string;
    gridEnabled: boolean;
  };
  /** The pictures the image elements show, by `fileId`, sorted by id. Left out when there are none. */
  files?: Record<string, SceneFileRecord>;
}
