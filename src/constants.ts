import type { CurrentStyle } from './types';

export const STROKE_COLORS = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#e8590c', '#9c36b5'];
export const BACKGROUND_COLORS = ['transparent', '#ffc9c9', '#b2f2bb', '#a5d8ff', '#ffec99', '#eebefa'];
export const CANVAS_COLORS = ['#ffffff', '#f8f9fa', '#f5faff', '#fffce8', '#fdf8f6'];

export const FONT_SIZES = [
  { label: 'S', value: 16 },
  { label: 'M', value: 20 },
  { label: 'L', value: 28 },
  { label: 'XL', value: 36 },
];

/** Sizes the font size is stepped through, in px: the presets and the usual ones around and beyond them. */
export const FONT_SIZE_STEPS = [4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 36, 48, 64, 80, 96, 128, 160, 200, 256, 320, 400, 512, 640, 800];

/** The step after `size` (`direction` 1) or before it (-1); the last step in that direction at the ends. */
export function nextFontSize(size: number, direction: 1 | -1): number {
  const steps = FONT_SIZE_STEPS;
  if (direction > 0) return steps.find((step) => step > size + 0.05) ?? steps[steps.length - 1];
  return [...steps].reverse().find((step) => step < size - 0.05) ?? steps[0];
}

/** Range of font sizes, in px, that elements may have: the same when resizing and when loading. */
export const MIN_FONT_SIZE = 4;
export const MAX_FONT_SIZE = 800;

/** Longest Markdown note, in characters: what can be typed, pasted or read from a file. */
export const MAX_MARKDOWN_LENGTH = 20_000;

export const GRID_SIZE = 20;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 30;

/** Gap left between a bound arrow tip and the shape it points at. */
export const BINDING_GAP = 6;
/** How far outside a shape an arrow end still attaches to it. */
export const BINDING_MARGIN = 10;

/** Padding between a shape's outline and its label. */
export const LABEL_PADDING = 8;

/** Smallest side of a picture, in scene pixels: under it there is nothing left to see, or to take hold of. */
export const MIN_PICTURE_SIZE = 8;

export const DEFAULT_STYLE: CurrentStyle = {
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  roundness: 'round',
  fontSize: 20,
  fontFamily: 'hand',
  textAlign: 'left',
  startArrowhead: 'none',
  endArrowhead: 'arrow',
};

/** Accent colour of selection chrome drawn on the overlay canvas. */
export const ACCENT = '#0d9488';
