/**
 * Pictures on the dark canvas. In dark mode the app paints the drawing in
 * its own colours and shows the canvas through a filter that inverts them
 * (see `DARK_FILTER_INVERT`). A drawing wants that; a picture is to look
 * like itself. So what is painted there is a copy of the picture that the
 * filter turns back into the picture.
 */

import { DARK_FILTER_INVERT } from './markdownTheme';
import type { DecodedPicture } from './pictures';

/** Longest side of a dark copy, px. It is for the screen only, and making it takes its pixels twice over. */
const DARK_COPY_SIDE = 2048;

/** In place, per pixel: twoL = 2*(0.213r + 0.715g + 0.072b); c' = (255*DARK_FILTER_INVERT + c - twoL) / (2*DARK_FILTER_INVERT - 1); alpha untouched. */
export function toDarkPreimage(data: Uint8ClampedArray): void {
  const lift = 255 * DARK_FILTER_INVERT;
  const span = 2 * DARK_FILTER_INVERT - 1;
  for (let i = 0; i + 3 < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    // Twice the luminance, by the weights CSS `hue-rotate` goes by.
    const twoL = 2 * (0.213 * r + 0.715 * g + 0.072 * b);
    // The array rounds what it is given and cuts it off at 0 and 255: that is all of what the
    // filter cannot show (nothing darker than #121212 or lighter than #ededed, no vivid colour).
    data[i] = (lift + r - twoL) / span;
    data[i + 1] = (lift + g - twoL) / span;
    data[i + 2] = (lift + b - twoL) / span;
  }
}

/**
 * The picture as it must be painted to show as itself through the dark-mode filter; longest side at most 2048.
 * `null` if there is no canvas or it cannot be read back. No `ctx.filter`: not every webview has it.
 */
export function darkCopy(picture: DecodedPicture): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || !(picture.width > 0 && picture.height > 0)) return null;
  const scale = Math.min(1, DARK_COPY_SIDE / Math.max(picture.width, picture.height));
  const width = Math.max(1, Math.round(picture.width * scale));
  const height = Math.max(1, Math.round(picture.height * scale));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(picture.image, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height);
    toDarkPreimage(pixels.data);
    ctx.putImageData(pixels, 0, 0);
    return canvas;
  } catch {
    // Not to be read back, or more than there is memory for: the caller paints the picture as it is.
    return null;
  }
}
