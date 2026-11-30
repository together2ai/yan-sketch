/**
 * Canvas that translucent pictures (formulas, Markdown notes) are painted
 * on before they go to their own. Kept between pictures; it grows to the
 * widest and the tallest of them, and is never larger either way than the
 * canvas they are painted on.
 */
let layerCanvas: HTMLCanvasElement | null = null;

/**
 * A wiped 2D context of at least `width` by `height` px on `layerCanvas`,
 * for a picture that goes to `target`, or null if there is none to be had.
 */
function layerContext(width: number, height: number, target: HTMLCanvasElement): CanvasRenderingContext2D | null {
  layerCanvas ??= document.createElement('canvas');
  if (layerCanvas.width > target.width || layerCanvas.height > target.height) {
    // It grew for another canvas, of another shape: the window, then a tall picture being
    // exported. Grown further, it would be as wide as the one and as tall as the other.
    layerCanvas.width = width;
    layerCanvas.height = height;
  }
  if (layerCanvas.width < width) layerCanvas.width = width;
  if (layerCanvas.height < height) layerCanvas.height = height;
  const layer = layerCanvas.getContext('2d');
  if (!layer) return null;
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.clearRect(0, 0, width, height);
  return layer;
}

/**
 * Paints a picture as one piece. `paint` draws it, opaque, in the box
 * (0,0)-(width,height) of the coordinates of `ctx`, on a canvas of its
 * own, which is then copied to `ctx`, so that the `globalAlpha` of `ctx`
 * applies to the picture as a whole. Blended one by one, pieces that
 * overlap add up: a translucent formula comes out darker where the pieces
 * of a tall bracket meet and around every glyph, a translucent note less
 * see-through where a code block lies on its card. Returns false, having
 * painted nothing, if `ctx` is not that of a canvas in a document.
 */
export function paintAsOne(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  paint: (layer: CanvasRenderingContext2D) => void,
): boolean {
  if (typeof document === 'undefined' || !ctx.canvas || typeof ctx.getTransform !== 'function') return false;
  // The box in the pixels of the canvas, cut down to what the canvas shows of it.
  const m = ctx.getTransform();
  const corners = [0, width].flatMap((x) => [0, height].map((y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]));
  const left = Math.max(Math.floor(Math.min(...corners.map(([x]) => x))), 0);
  const top = Math.max(Math.floor(Math.min(...corners.map(([, y]) => y))), 0);
  const right = Math.min(Math.ceil(Math.max(...corners.map(([x]) => x))), ctx.canvas.width);
  const bottom = Math.min(Math.ceil(Math.max(...corners.map(([, y]) => y))), ctx.canvas.height);
  if (!(left < right && top < bottom)) return true;

  const layer = layerContext(right - left, bottom - top, ctx.canvas);
  if (!layer) return false;
  // What a picture sets for itself (a clip, a font) is not left behind for the next one.
  layer.save();
  layer.setTransform(m.a, m.b, m.c, m.d, m.e - left, m.f - top);
  paint(layer);
  layer.restore();
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(layer.canvas, 0, 0, right - left, bottom - top, left, top, right - left, bottom - top);
  ctx.restore();
  return true;
}

/**
 * Gives up the memory of the layer. A picture that is exported can be many
 * times the size of the window, and so is the layer once something
 * see-through was painted on it: not something to keep for the next frame.
 */
export function releaseLayer(): void {
  if (!layerCanvas) return;
  layerCanvas.width = 0;
  layerCanvas.height = 0;
}
