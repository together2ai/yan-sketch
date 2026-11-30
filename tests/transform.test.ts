// @vitest-environment happy-dom
/**
 * Resizing shapes that carry a label: stretching a shape keeps the font
 * size, scaling it as a whole (Shift, or as part of a selection) scales the
 * label by the same factor as the shape.
 *
 * And resizing a picture: it has corners only and keeps its shape unless
 * Shift is held, the reverse of a shape, and it does not get smaller than
 * the smallest a picture may be.
 *
 * And what the pointer tells the editor while a gesture is under way.
 */

import { beforeAll, describe, expect, test } from 'vitest';
import type { FormulaElement, ShapeElement, TextElement } from '../src/types';
import type { ImageElement, Pt, SceneElement, ToolType } from '../src/types';
import type { Frame, HandleType } from '../src/transform';
import { imageEl } from './picture.helpers';

type Elements = typeof import('../src/elements');
type Transform = typeof import('../src/transform');
type Text = typeof import('../src/text');

let elements: Elements;
let transform: Transform;
let text: Text;

/** Canvas stand-in: every character is half as wide as the font is tall, and nothing is drawn. */
function fakeContext(): object {
  const state: Record<string | symbol, unknown> = {
    font: '10px sans-serif',
    measureText: (line: string) => {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10);
      return { width: line.length * size * 0.5 };
    },
  };
  return new Proxy(state, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
    set: (target, key, value) => {
      target[key] = value;
      return true;
    },
  });
}

beforeAll(async () => {
  HTMLCanvasElement.prototype.getContext = fakeContext as never;
  // Measuring text asks for its fonts; there are none to load here.
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  elements = await import('../src/elements');
  transform = await import('../src/transform');
  text = await import('../src/text');
});

const STYLE = {
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  roundness: 'round',
  opacity: 100,
  fontSize: 36,
  fontFamily: 'normal',
  textAlign: 'center',
} as const;

function shape(type: ShapeElement['type'], width: number, height: number, label: string, fontSize = 36): ShapeElement {
  return { ...elements.newShape(type, 100, 100, STYLE as never), width, height, text: label, fontSize };
}

const FREE = { keepAspect: false, fromCenter: false };
const WHOLE = { keepAspect: true, fromCenter: false };
const LABEL = 'the quick brown fox jumps over the lazy dog';
const TYPES = ['rectangle', 'ellipse', 'diamond'] as const;

/** `el` with its south-east corner dragged so that it is `factor` times its size, Shift held. */
function scaled(el: ShapeElement, factor: number): ShapeElement {
  return transform.resizeSingle(el, 'se', el.x + el.width * factor, el.y + el.height * factor, WHOLE) as ShapeElement;
}

/** The label fits inside the outline of its shape. */
function fits(el: ShapeElement): boolean {
  return text.minHeightForLabel(el) <= el.height + 1e-6;
}

describe('stretching a labelled shape', () => {
  test('keeps the font size and lets the label wrap to the new width', () => {
    const box = shape('rectangle', 240, 200, LABEL);
    const wider = transform.resizeSingle(box, 'se', 100 + 600, 100 + 200, FREE) as ShapeElement;
    expect(wider.width).toBe(600);
    expect(wider.fontSize).toBe(36);
    expect(text.labelLayout(wider).lines.length).toBeLessThan(text.labelLayout(box).lines.length);
  });

  test('from a side handle keeps the font size too', () => {
    const box = shape('rectangle', 240, 200, LABEL);
    expect((transform.resizeSingle(box, 'e', 100 + 480, 0, FREE) as ShapeElement).fontSize).toBe(36);
    expect((transform.resizeSingle(box, 's', 0, 100 + 400, FREE) as ShapeElement).fontSize).toBe(36);
  });
});

describe('scaling a labelled shape as a whole', () => {
  for (const type of TYPES) {
    test(`${type}: the label is scaled by the same factor as the shape`, () => {
      const box = shape(type, 216, 100, 'dsdsd');
      for (const factor of [0.25, 0.5, 0.8, 1, 1.5, 2, 3.7]) {
        const next = scaled(box, factor);
        expect(next.width).toBeCloseTo(216 * factor);
        expect(next.height).toBeCloseTo(100 * factor);
        expect(next.fontSize).toBeCloseTo(36 * factor);
      }
    });

    test(`${type}: a grown shape still holds its label, in no more lines`, () => {
      const box = elements.growToFitLabel(shape(type, 400, 100, LABEL));
      expect(fits(box)).toBe(true);
      const lines = text.labelLayout(box).lines.length;
      for (const factor of [1.01, 1.5, 2, 3, 10]) {
        const bigger = scaled(box, factor);
        expect(text.labelLayout(bigger).lines.length).toBeLessThanOrEqual(lines);
        expect(fits(bigger)).toBe(true);
      }
    });
  }

  test('scaling back gives the old font size back, also for a shape its label fills', () => {
    const roomy = shape('rectangle', 216, 100, 'dsdsd');
    const snug = elements.growToFitLabel(shape('rectangle', 160, 20, 'Start here', 20));
    const round = shape('ellipse', 30, 30, '1', 20);
    for (const box of [roomy, snug, round]) {
      for (const factor of [0.5, 0.8, 2, 3]) {
        const there = scaled(box, factor);
        const back = scaled(there, 1 / factor);
        expect(back.width).toBeCloseTo(box.width);
        expect(back.fontSize).toBeCloseTo(box.fontSize);
        expect(text.labelLayout(back).lines).toEqual(text.labelLayout(box).lines);
      }
    }
  });

  test('a small shape does not scale its label faster than itself', () => {
    expect(scaled(shape('ellipse', 30, 30, '1', 20), 2).fontSize).toBeCloseTo(40);
    expect(scaled(shape('diamond', 40, 40, 'A', 20), 5).fontSize).toBeCloseTo(100);
    expect(scaled(shape('rectangle', 17, 17, 'A', 20), 2).fontSize).toBeCloseTo(40);
    expect(scaled(shape('ellipse', 60, 60, '1', 20), 0.5).fontSize).toBeCloseTo(10);
  });

  test('the label only gets smaller while the shape is being made smaller', () => {
    for (const type of TYPES) {
      const box = shape(type, 300, 300, 'ok', 100);
      let last = Infinity;
      for (let factor = 1; factor > 0.01; factor -= 0.01) {
        const { fontSize } = scaled(box, factor);
        expect(fontSize).toBeLessThanOrEqual(last);
        last = fontSize;
      }
      expect(last).toBe(4);
    }
  });

  test('works from a side handle, from the centre and when the shape is rotated', () => {
    const box = shape('rectangle', 216, 100, 'dsdsd');
    const side = transform.resizeSingle(box, 'e', 100 + 432, 150, WHOLE) as ShapeElement;
    expect(side.height).toBeCloseTo(200);
    expect(side.fontSize).toBeCloseTo(72);

    const below = transform.resizeSingle(box, 's', 0, 100 + 50, WHOLE) as ShapeElement;
    expect(below.width).toBeCloseTo(108);
    expect(below.fontSize).toBeCloseTo(18);

    const centred = transform.resizeSingle(box, 'se', 100 + 216 + 108, 100 + 100 + 50, { keepAspect: true, fromCenter: true }) as ShapeElement;
    expect(centred.width).toBeCloseTo(432);
    expect(centred.fontSize).toBeCloseTo(72);

    const turned = { ...box, angle: Math.PI / 2 };
    const [cx, cy] = [100 + 108, 100 + 50];
    // The south-east corner of the unrotated frame at twice the size, turned a quarter around the centre.
    const [lx, ly] = [100 + 432, 100 + 200];
    const rotated = transform.resizeSingle(turned, 'se', cx - (ly - cy), cy + (lx - cx), WHOLE) as ShapeElement;
    expect(rotated.width).toBeCloseTo(432);
    expect(rotated.fontSize).toBeCloseTo(72);
  });

  test('dragging a corner past the opposite one scales by the size, not its sign', () => {
    const box = shape('rectangle', 216, 100, 'dsdsd');
    const flipped = transform.resizeSingle(box, 'se', 100 - 432, 100 - 200, WHOLE) as ShapeElement;
    expect(flipped.width).toBeCloseTo(432);
    expect(flipped.fontSize).toBeCloseTo(72);
  });

  test('keeps the font size within the limits', () => {
    const box = shape('rectangle', 216, 100, 'dsdsd');
    expect(scaled(box, 0.01).fontSize).toBe(4);
    expect(scaled(box, 100).fontSize).toBe(800);
  });

  test('leaves the font size of a shape without a label alone', () => {
    expect(scaled(shape('rectangle', 216, 100, ''), 2).fontSize).toBe(36);
  });

  test('leaves the font size of a shape without a width or a height alone', () => {
    const flat = shape('rectangle', 216, 0, 'dsdsd');
    expect((transform.resizeSingle(flat, 'se', 100 + 432, 100 + 50, WHOLE) as ShapeElement).fontSize).toBe(36);
    const thin = shape('rectangle', 0, 100, 'dsdsd');
    expect((transform.resizeSingle(thin, 'se', 100 + 50, 100 + 200, WHOLE) as ShapeElement).fontSize).toBe(36);
  });

  test('gives a finite font size in range for shapes, labels and factors of all kinds', () => {
    // A fixed pseudo-random sequence, so that a failure can be repeated.
    let seed = 20261124;
    const random = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const labels = ['dsdsd', LABEL, 'one\ntwo\nthree', '手绘风格的白板可以画图也可以写字', 'supercalifragilisticexpialidocious'];
    for (let i = 0; i < 3000; i++) {
      const type = TYPES[Math.floor(random() * 3)];
      const label = labels[Math.floor(random() * labels.length)];
      let box = shape(type, 1 + random() * 600, 1 + random() * 400, label, 4 + random() * 60);
      if (random() < 0.6) box = elements.growToFitLabel(box);
      const factor = random() < 0.5 ? 0.02 + random() * 0.98 : 1 + random() * 20;
      const next = scaled(box, factor);
      const context = `${type} ${box.width}x${box.height} font ${box.fontSize} "${label}" x${factor}`;
      expect(next.fontSize, context).toBeCloseTo(Math.min(Math.max(box.fontSize * factor, 4), 800));
      if (factor >= 1 && next.fontSize < 800) {
        expect(text.labelLayout(next).lines.length, context).toBeLessThanOrEqual(text.labelLayout(box).lines.length);
        if (fits(box)) expect(fits(next), context).toBe(true);
      }
    }
  });
});

describe('scaling a selection of several elements', () => {
  test('scales labels, text, formulas and empty shapes by the same factor', () => {
    const box = elements.growToFitLabel(shape('rectangle', 400, 100, LABEL));
    const node = shape('ellipse', 30, 30, '1', 20);
    const empty = shape('rectangle', 80, 60, '', 28);
    const flat = { ...shape('rectangle', 0, 100, 'Hello', 20), x: 700 };
    const note = elements.fitTextSize({ ...elements.newText(600, 100, STYLE as never, 'note'), fontSize: 20 } as TextElement);
    const formula = elements.fitFormulaSize(elements.newFormula(600, 300, { ...STYLE, fontSize: 28 } as never, 'x^2'));
    const all = [box, node, empty, flat, note, formula];
    const bounds = elements.commonBounds(all);
    for (const factor of [0.2, 0.5, 2, 3]) {
      const px = bounds[0] + (bounds[2] - bounds[0]) * factor;
      const py = bounds[1] + (bounds[3] - bounds[1]) * factor;
      const next = transform.resizeGroup(all, bounds, 'se', px, py, false) as (ShapeElement | TextElement | FormulaElement)[];
      expect(next[0].width).toBeCloseTo(box.width * factor);
      all.forEach((el, i) => expect(next[i].fontSize).toBeCloseTo(Math.max(el.fontSize * factor, 4)));
    }
  });
});

describe('text on its own', () => {
  test('still scales with its box', () => {
    const note = elements.fitTextSize({ ...elements.newText(100, 100, STYLE as never, 'note'), fontSize: 20 } as TextElement);
    const twice = transform.resizeSingle(note, 'se', note.x + note.width * 2, note.y + note.height * 2, WHOLE) as TextElement;
    expect(twice.fontSize).toBeCloseTo(40);
  });
});

describe('dragging a handle with the pointer', () => {
  type Editor = InstanceType<(typeof import('../src/editor'))['Editor']>;
  let editor: Editor;

  beforeAll(async () => {
    const { Editor } = await import('../src/editor');
    const { attachPointer } = await import('../src/pointer');
    const stage = document.createElement('div');
    document.body.append(stage);
    editor = new Editor(stage);
    // No pointer to capture here.
    editor.overlayCanvas.setPointerCapture = () => undefined;
    editor.overlayCanvas.releasePointerCapture = () => undefined;
    attachPointer(editor, { openContextMenu: () => undefined, closePopups: () => undefined });
  });

  /** Drags the handle `type` of the selected element by `dx`, `dy`, in steps, with or without Shift. */
  function drag(id: string, type: string, dx: number, dy: number, shiftKey: boolean): void {
    const el = editor.store.get(id)!;
    const handle = transform.getHandles(transform.selectionFrame([el])!, editor.store.app.zoom).find((h) => h.type === type)!;
    const fire = (name: string, x: number, y: number): void => {
      const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, buttons: name === 'pointerup' ? 0 : 1, isPrimary: true, shiftKey };
      editor.overlayCanvas.dispatchEvent(new PointerEvent(name, init));
    };
    fire('pointerdown', handle.x, handle.y);
    for (let step = 1; step <= 4; step++) fire('pointermove', handle.x + (dx * step) / 4, handle.y + (dy * step) / 4);
    fire('pointerup', handle.x + dx, handle.y + dy);
  }

  function place(box: ShapeElement): ShapeElement {
    editor.store.setElements([box]);
    editor.store.setApp({ zoom: 1, scrollX: 0, scrollY: 0, selectedIds: new Set([box.id]), tool: 'selection', editingId: null });
    editor.commit();
    return box;
  }

  const now = (id: string): ShapeElement => editor.store.get(id) as ShapeElement;

  test('with Shift the label is scaled with the shape, and one undo takes both back', () => {
    const box = place(shape('rectangle', 216, 100, 'dsdsd'));
    drag(box.id, 'se', 216, 100, true);
    expect(now(box.id).width).toBeCloseTo(432);
    expect(now(box.id).height).toBeCloseTo(200);
    expect(now(box.id).fontSize).toBeCloseTo(72);
    editor.undo();
    expect(now(box.id).width).toBe(216);
    expect(now(box.id).fontSize).toBe(36);
  });

  test('without Shift the shape is stretched and the label keeps its size', () => {
    const box = place(shape('rectangle', 216, 100, 'dsdsd'));
    drag(box.id, 'se', 216, 100, false);
    expect(now(box.id).width).toBeCloseTo(432);
    expect(now(box.id).height).toBeCloseTo(200);
    expect(now(box.id).fontSize).toBe(36);
  });
});

describe('a picture', () => {
  type Editor = InstanceType<(typeof import('../src/editor'))['Editor']>;
  type Keys = { shiftKey?: boolean; altKey?: boolean };
  let editor: Editor;

  beforeAll(async () => {
    const { Editor } = await import('../src/editor');
    const { attachPointer } = await import('../src/pointer');
    const stage = document.createElement('div');
    document.body.append(stage);
    editor = new Editor(stage);
    // No pointer to capture here.
    editor.overlayCanvas.setPointerCapture = () => undefined;
    editor.overlayCanvas.releasePointerCapture = () => undefined;
    attachPointer(editor, { openContextMenu: () => undefined, closePopups: () => undefined });
  });

  /** A picture with its top left corner at 100, 100. */
  const picture = (width: number, height: number, more: Partial<ImageElement> = {}): ImageElement =>
    imageEl('a', { x: 100, y: 100, width, height, ...more });

  /** The drawing is these elements, all of them selected, and that is a step to undo back to. */
  function place<T extends SceneElement>(...all: T[]): T[] {
    editor.store.setElements(all);
    editor.store.setApp({
      zoom: 1,
      scrollX: 0,
      scrollY: 0,
      selectedIds: new Set(all.map((el) => el.id)),
      tool: 'selection',
      editingId: null,
      gridEnabled: false,
    });
    editor.commit();
    return all;
  }

  const now = (id: string): SceneElement => editor.store.get(id)!;

  function fire(name: string, x: number, y: number, keys: Keys = {}): void {
    const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, buttons: name === 'pointerup' ? 0 : 1, isPrimary: true, ...keys };
    editor.overlayCanvas.dispatchEvent(new PointerEvent(name, init));
  }

  /**
   * Presses the handle `type` of the selection, moves it by each of `steps`
   * in turn (counted from where it was pressed) and lets go at the last.
   * `during` runs after every move, the button still down.
   */
  function pull(type: HandleType, steps: readonly Pt[], keys: Keys = {}, during: () => void = () => undefined): void {
    const frame = transform.selectionFrame(editor.store.selected())!;
    const handle = transform.getHandles(frame, editor.store.app.zoom).find((h) => h.type === type)!;
    fire('pointerdown', handle.x, handle.y, keys);
    for (const [dx, dy] of steps) {
      fire('pointermove', handle.x + dx, handle.y + dy, keys);
      during();
    }
    const [dx, dy] = steps[steps.length - 1];
    fire('pointerup', handle.x + dx, handle.y + dy, keys);
  }

  const handleTypes = (frame: Frame, zoom = 1): string[] =>
    transform
      .getHandles(frame, zoom)
      .map((handle) => handle.type)
      .sort();

  const CORNERS = ['ne', 'nw', 'rotate', 'se', 'sw'];

  describe('selected', () => {
    test('has its corners to resize it by and no sides, however large it shows', () => {
      const frame = transform.selectionFrame([picture(200, 100)])!;
      expect(frame).toEqual({ x: 100, y: 100, width: 200, height: 100, angle: 0, proportional: true, flows: false });
      for (const zoom of [0.1, 1, 8]) expect(handleTypes(frame, zoom)).toEqual(CORNERS);
      expect(handleTypes(transform.selectionFrame([picture(4000, 3000, { angle: 1 })])!)).toEqual(CORNERS);
      // A shape in the same box has its sides as well.
      const box = shape('rectangle', 200, 100, '');
      expect(handleTypes(transform.selectionFrame([box])!)).toEqual(['e', 'n', 'ne', 'nw', 'rotate', 's', 'se', 'sw', 'w']);
    });

    test('a drag from the middle of a side moves it, where it widens a shape', () => {
      // Just outside the right edge, half way down: the east handle of a shape.
      const [el] = place(picture(200, 100));
      fire('pointerdown', 308, 150);
      fire('pointermove', 358, 150);
      fire('pointerup', 358, 150);
      expect(now(el.id)).toMatchObject({ x: 150, y: 100, width: 200, height: 100 });

      const [box] = place(shape('rectangle', 200, 100, ''));
      fire('pointerdown', 308, 150);
      fire('pointermove', 358, 150);
      fire('pointerup', 358, 150);
      expect(now(box.id)).toMatchObject({ x: 100, y: 100, width: 250, height: 100 });
    });
  });

  describe('dragged by a corner', () => {
    const corners = [
      ['se', 1, 1],
      ['sw', -1, 1],
      ['ne', 1, -1],
      ['nw', -1, -1],
    ] as const;

    for (const [corner, sx, sy] of corners) {
      test(`${corner}: keeps its shape, the opposite corner where it was`, () => {
        // Outwards the width asks for more than the height, inwards the height for less: the larger of the two is taken.
        for (const [dx, dy, width, height] of [
          [100, 10, 300, 150],
          [-100, -10, 180, 90],
        ]) {
          const [el] = place(picture(200, 100));
          pull(corner, [[sx * dx, sy * dy]]);
          const next = now(el.id);
          expect(next.type).toBe('image');
          expect(next.width).toBeCloseTo(width);
          expect(next.height).toBeCloseTo(height);
          expect(sx > 0 ? next.x : next.x + next.width).toBeCloseTo(sx > 0 ? 100 : 300);
          expect(sy > 0 ? next.y : next.y + next.height).toBeCloseTo(sy > 0 ? 100 : 200);
          expect(next.angle).toBe(0);
        }
      });
    }

    test('is one step to undo', () => {
      const [el] = place(picture(200, 100));
      pull('se', [[20, 10], [60, 30], [100, 50]]);
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 300, height: 150 });
      editor.undo();
      expect(now(el.id)).toEqual(el);
      editor.redo();
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 300, height: 150 });
    });

    test('with Shift it is stretched, as a shape is without', () => {
      const [el] = place(picture(200, 100));
      pull('se', [[100, 10]], { shiftKey: true });
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 300, height: 110 });

      const [other] = place(picture(200, 100));
      pull('nw', [[-40, 60]], { shiftKey: true });
      expect(now(other.id)).toMatchObject({ x: 60, y: 160, width: 240, height: 40 });

      // The same two drags of a shape, the other way about.
      const [free] = place(shape('rectangle', 200, 100, ''));
      pull('se', [[100, 10]]);
      expect(now(free.id)).toMatchObject({ width: 300, height: 110 });
      const [whole] = place(shape('rectangle', 200, 100, ''));
      pull('se', [[100, 10]], { shiftKey: true });
      expect(now(whole.id).width).toBeCloseTo(300);
      expect(now(whole.id).height).toBeCloseTo(150);
    });

    test('with Alt it is resized about its centre', () => {
      const [el] = place(picture(200, 100));
      pull('se', [[50, 5]], { altKey: true });
      const next = now(el.id);
      expect(next.width).toBeCloseTo(300);
      expect(next.height).toBeCloseTo(150);
      expect(next.x).toBeCloseTo(50);
      expect(next.y).toBeCloseTo(75);

      const [other] = place(picture(200, 100));
      pull('nw', [[50, 5]], { altKey: true });
      expect(now(other.id).width).toBeCloseTo(180);
      expect(now(other.id).height).toBeCloseTo(90);
      expect(now(other.id).x + now(other.id).width / 2).toBeCloseTo(200);
      expect(now(other.id).y + now(other.id).height / 2).toBeCloseTo(150);
    });

    test('with Alt and Shift it is stretched about its centre', () => {
      const [el] = place(picture(200, 100));
      pull('se', [[50, 5]], { altKey: true, shiftKey: true });
      expect(now(el.id)).toMatchObject({ x: 50, y: 95, width: 300, height: 110 });
    });

    test('Shift pressed or let go in the middle of a drag counts from then on', () => {
      const [el] = place(picture(200, 100));
      const frame = transform.selectionFrame([el])!;
      const handle = transform.getHandles(frame, 1).find((h) => h.type === 'se')!;
      fire('pointerdown', handle.x, handle.y);
      fire('pointermove', handle.x + 100, handle.y + 10);
      expect(now(el.id)).toMatchObject({ width: 300, height: 150 });
      fire('pointermove', handle.x + 100, handle.y + 10, { shiftKey: true });
      expect(now(el.id)).toMatchObject({ width: 300, height: 110 });
      fire('pointermove', handle.x + 100, handle.y + 10);
      expect(now(el.id)).toMatchObject({ width: 300, height: 150 });
      fire('pointerup', handle.x + 100, handle.y + 10);
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 300, height: 150 });
    });
  });

  describe('made small', () => {
    // 256 by 128, and steps of one pixel across and half a one down: every size on the way is exact.
    const inwards = (from: number, to: number): Pt[] =>
      Array.from({ length: Math.abs(to - from) + 1 }, (_, i): Pt => {
        const k = from + (to > from ? i : -i);
        return [-k, -k / 2];
      });

    test('the corner stops where the shorter side is the smallest a picture has', () => {
      const [el] = place(picture(256, 128));
      const sizes: number[] = [];
      // All the way to the opposite corner, where the box would be nothing at all.
      pull('se', inwards(1, 256), {}, () => {
        const { width, height } = now(el.id);
        sizes.push(height);
        expect(width / height).toBeCloseTo(2);
      });
      expect(Math.min(...sizes)).toBe(8);
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 16, height: 8 });
      editor.undo();
      expect(now(el.id)).toEqual(el);
    });

    test('and follows again when the pointer comes back out, or goes on past the opposite corner', () => {
      const [el] = place(picture(256, 128));
      pull('se', [...inwards(1, 256), ...inwards(255, 128)]);
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 128, height: 64 });

      const [other] = place(picture(256, 128));
      pull('se', inwards(1, 512), {}, () => {
        const { width, height } = now(other.id);
        expect(height).toBeGreaterThanOrEqual(8);
        expect(width / height).toBeCloseTo(2);
      });
      // As far beyond the corner that stays put as it was from it: the same size, on the other side of it.
      expect(now(other.id)).toMatchObject({ x: 100 - 256, y: 100 - 128, width: 256, height: 128 });
    });

    test('stretched, neither side gets under it', () => {
      const [el] = place(picture(256, 128));
      const narrower = Array.from({ length: 256 }, (_, i): Pt => [-(i + 1), 0]);
      pull('se', narrower, { shiftKey: true }, () => expect(now(el.id).width).toBeGreaterThanOrEqual(8));
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 8, height: 128 });

      const [other] = place(picture(256, 128));
      const flatter = Array.from({ length: 128 }, (_, i): Pt => [0, i + 1]);
      pull('nw', flatter, { shiftKey: true }, () => expect(now(other.id).height).toBeGreaterThanOrEqual(8));
      expect(now(other.id)).toMatchObject({ x: 100, y: 220, width: 256, height: 8 });
    });

    test('about its centre it stops there as well', () => {
      const [el] = place(picture(256, 128));
      // Each step takes two pixels off the width, one from either side.
      pull('se', inwards(1, 128), { altKey: true }, () => {
        const { x, y, width, height } = now(el.id);
        expect(height).toBeGreaterThanOrEqual(8);
        expect(width / height).toBeCloseTo(2);
        expect(x + width / 2).toBeCloseTo(228);
        expect(y + height / 2).toBeCloseTo(164);
      });
      expect(now(el.id)).toMatchObject({ x: 220, y: 160, width: 16, height: 8 });
    });

    test('a quick drag ends at the smallest too, however far the pointer went in one move', () => {
      // Onto the corner that stays put in two moves: the first leaves 192 by 96.
      const [el] = place(picture(256, 128));
      pull('se', [[-64, -32], [-256, -128]]);
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 16, height: 8 });
      editor.undo();
      expect(now(el.id)).toEqual(el);

      // In one move to just short of that corner, and about there after it.
      const [other] = place(picture(256, 128));
      pull('se', [[-250, -125], [-252, -126], [-250, -125]], {}, () => {
        expect(now(other.id)).toMatchObject({ x: 100, y: 100, width: 16, height: 8 });
      });
      expect(now(other.id)).toMatchObject({ x: 100, y: 100, width: 16, height: 8 });
    });

    test('from any corner the smallest box is at the opposite one, which stays where it was', () => {
      for (const [corner, sx, sy] of [
        ['se', 1, 1],
        ['sw', -1, 1],
        ['ne', 1, -1],
        ['nw', -1, -1],
      ] as const) {
        const [el] = place(picture(256, 128));
        // In one move onto the opposite corner.
        pull(corner, [[-sx * 256, -sy * 128]]);
        const next = now(el.id);
        expect(next).toMatchObject({ width: 16, height: 8 });
        expect(sx > 0 ? next.x : next.x + next.width).toBe(sx > 0 ? 100 : 356);
        expect(sy > 0 ? next.y : next.y + next.height).toBe(sy > 0 ? 100 : 228);
      }
    });

    test('just past the opposite corner the smallest box is where it stopped, and flips once the pointer is as far past as it is large', () => {
      const [el] = place(picture(256, 128));
      pull('se', [[-260, -130]]);
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 16, height: 8 });

      // Past it across and not yet up.
      const [other] = place(picture(256, 128));
      pull('se', [[-260, -126]]);
      expect(now(other.id)).toMatchObject({ x: 100, y: 100, width: 16, height: 8 });

      // In one move from the far side of the corner to 16 by 8 beyond it, by way of the corner.
      const [third] = place(picture(256, 128));
      const seen: number[][] = [];
      pull('se', [[-200, -100], [-256, -128], [-271, -135.5], [-272, -136]], {}, () => {
        const { x, y, width, height } = now(third.id);
        seen.push([x, y, width, height]);
      });
      expect(seen).toEqual([
        [100, 100, 56, 28],
        [100, 100, 16, 8],
        [100, 100, 16, 8],
        [84, 92, 16, 8],
      ]);
    });

    test('about its centre a quick drag ends at the smallest, the centre where it was', () => {
      const [el] = place(picture(256, 128));
      pull('se', [[-32, -16], [-128, -64]], { altKey: true });
      expect(now(el.id)).toMatchObject({ x: 220, y: 160, width: 16, height: 8 });
    });

    test('stretched in a quick drag, each side stops on its own', () => {
      const [el] = place(picture(256, 128));
      pull('se', [[-254, -20]], { shiftKey: true });
      expect(now(el.id)).toMatchObject({ x: 100, y: 100, width: 8, height: 108 });

      const [other] = place(picture(256, 128));
      pull('nw', [[250, 125]], { shiftKey: true });
      expect(now(other.id)).toMatchObject({ x: 348, y: 220, width: 8, height: 8 });

      // About the centre: two pixels wide where the pointer is, and taller by ten at either end.
      const [third] = place(picture(256, 128));
      pull('se', [[-127, 10]], { altKey: true, shiftKey: true });
      expect(now(third.id)).toMatchObject({ x: 224, y: 90, width: 8, height: 148 });
    });

    test('a turned picture stops there as well, its opposite corner or its centre where it was', () => {
      const [el] = place(picture(256, 128, { angle: Math.PI / 3 }));
      const frame = transform.selectionFrame([el])!;
      const [ax, ay] = transform.handleAnchor(frame, 'nw');
      const [bx, by] = transform.handleAnchor(frame, 'se');
      // The far corner brought almost onto the near one in one move: 4 by 2 is left between them.
      pull('se', [[((ax - bx) * 63) / 64, ((ay - by) * 63) / 64]]);
      const next = now(el.id);
      expect(next.width).toBeCloseTo(16);
      expect(next.height).toBeCloseTo(8);
      expect(next.angle).toBe(Math.PI / 3);
      const [nx, ny] = transform.handleAnchor(transform.selectionFrame([next])!, 'nw');
      expect(nx).toBeCloseTo(ax);
      expect(ny).toBeCloseTo(ay);

      // With Alt, the far corner almost at the centre.
      const [other] = place(picture(256, 128, { angle: Math.PI / 3 }));
      pull('se', [[((ax - bx) * 63) / 128, ((ay - by) * 63) / 128]], { altKey: true });
      const small = now(other.id);
      expect(small.width).toBeCloseTo(16);
      expect(small.height).toBeCloseTo(8);
      expect(small.angle).toBe(Math.PI / 3);
      expect(small.x + small.width / 2).toBeCloseTo(228);
      expect(small.y + small.height / 2).toBeCloseTo(164);
    });

    test('the smallest side is asked of the resize itself, and nothing is changed for a box that has it', () => {
      const el = picture(256, 128);
      const whole = { keepAspect: true, fromCenter: false, minSide: 8 };
      expect(transform.resizeSingle(el, 'se', 100, 100, whole)).toMatchObject({ x: 100, y: 100, width: 16, height: 8 });
      expect(transform.resizeSingle(el, 'nw', 356, 228, whole)).toMatchObject({ x: 340, y: 220, width: 16, height: 8 });
      expect(transform.resizeSingle(el, 'se', 110, 228, { ...whole, keepAspect: false })).toMatchObject({ x: 100, y: 100, width: 10, height: 128 });
      for (const [px, py] of [[228, 164], [116, 108], [612, 356], [-28, 36]]) {
        expect(transform.resizeSingle(el, 'se', px, py, whole)).toEqual(transform.resizeSingle(el, 'se', px, py, WHOLE));
      }
    });

    test('a shape has no such stop', () => {
      const [box] = place(shape('rectangle', 256, 128, ''));
      pull('se', [[-256, -128]]);
      expect(now(box.id)).toMatchObject({ width: 0, height: 0 });
    });

    test('settling leaves a picture that is large enough as it is, and raises one that is not about its centre', () => {
      const fine = picture(16, 8);
      expect(transform.settleAfterResize(fine)).toBe(fine);
      const tiny = picture(4, 2);
      expect(transform.settleAfterResize(tiny)).toEqual({ ...tiny, x: 94, y: 97, width: 16, height: 8 });
      expect(transform.settleAfterResize(picture(100, 0))).toMatchObject({ x: 100, y: 96, width: 100, height: 8 });
    });
  });

  describe('in a selection of several', () => {
    test('is scaled with the others, and on release no side of it is under the smallest', () => {
      const small = picture(40, 20);
      const box = { ...shape('rectangle', 400, 300, ''), x: 200, y: 200 };
      place<SceneElement>(small, box);
      expect(handleTypes(transform.selectionFrame(editor.store.selected())!)).toEqual(CORNERS);

      // The selection spans 100, 100 to 600, 500; its far corner goes to a tenth of the way along the diagonal.
      let during: SceneElement | null = null;
      pull('se', [[-200, -160], [-450, -360]], {}, () => (during = now(small.id)));
      expect(during!.width).toBeCloseTo(4);
      expect(during!.height).toBeCloseTo(2);

      const picked = now(small.id);
      expect(picked.width).toBeCloseTo(16);
      expect(picked.height).toBeCloseTo(8);
      expect(Math.min(picked.width, picked.height)).toBeGreaterThanOrEqual(8);
      // Where its centre was scaled to: a tenth of the way from the corner that stayed.
      expect(picked.x + picked.width / 2).toBeCloseTo(102);
      expect(picked.y + picked.height / 2).toBeCloseTo(101);
      const scaledBox = now(box.id);
      expect(scaledBox.width).toBeCloseTo(40);
      expect(scaledBox.height).toBeCloseTo(30);
      expect(scaledBox.x).toBeCloseTo(110);
      expect(scaledBox.y).toBeCloseTo(110);

      editor.undo();
      expect(now(small.id)).toEqual(small);
      expect(now(box.id)).toEqual(box);
    });

    test('scaled down as far as a selection goes, it is still a box of its own shape', () => {
      const wide = picture(300, 100);
      const tall = picture(50, 200, { x: 500, y: 300, angle: 0.5 });
      place(wide, tall);
      pull('se', [[-5000, -5000]]);
      for (const [el, ratio] of [
        [wide, 3],
        [tall, 0.25],
      ] as const) {
        const next = now(el.id);
        expect(Math.min(next.width, next.height)).toBe(8);
        expect(next.width / next.height).toBeCloseTo(ratio);
        expect(next.angle).toBe(el.angle);
      }
    });

    test('a picture that stays large enough is scaled like anything else', () => {
      const one = picture(200, 100);
      const two = picture(100, 100, { x: 400, y: 300 });
      place(one, two);
      // 100, 100 to 500, 400, halved.
      pull('se', [[-200, -150]]);
      expect(now(one.id)).toMatchObject({ x: 100, y: 100, width: 100, height: 50 });
      expect(now(two.id)).toMatchObject({ x: 250, y: 200, width: 50, height: 50 });
    });
  });

  describe('turned', () => {
    test('turns about its centre as a shape in the same box does, in steps with Shift', () => {
      for (const [keys, dx, dy, angle] of [
        [{}, 80, 80, Math.PI / 2],
        [{}, 80, 60, Math.PI / 2 - Math.atan2(20, 80)],
        [{ shiftKey: true }, 80, 60, (5 * Math.PI) / 12],
      ] as const) {
        const [el] = place(picture(200, 100));
        pull('rotate', [[dx / 2, dy / 2], [dx, dy]], keys);
        const turned = now(el.id);
        const [box] = place(shape('rectangle', 200, 100, ''));
        pull('rotate', [[dx / 2, dy / 2], [dx, dy]], keys);

        expect(turned.angle).toBeCloseTo(angle);
        expect(turned).toMatchObject({ type: 'image', fileId: 'a', width: 200, height: 100 });
        expect(turned.x).toBeCloseTo(100);
        expect(turned.y).toBeCloseTo(100);
        expect(turned.angle).toBe(now(box.id).angle);
        expect([turned.x, turned.y]).toEqual([now(box.id).x, now(box.id).y]);
      }
    });

    test('with others it goes around the middle of the selection', () => {
      const el = picture(200, 100);
      const box = { ...shape('rectangle', 200, 100, ''), x: 400, y: 300 };
      const [a, b] = transform.rotateElements([el, box], 350, 250, Math.PI);
      expect(a).toMatchObject({ type: 'image', width: 200, height: 100 });
      expect([a.x, a.y, b.x, b.y].map(Math.round)).toEqual([400, 300, 100, 100]);
      expect(a.angle).toBeCloseTo(Math.PI);
      expect(a.angle).toBe(b.angle);
    });

    test('a turned picture keeps its shape and its opposite corner when resized', () => {
      const [el] = place(picture(200, 100, { angle: Math.PI / 3 }));
      const frame = transform.selectionFrame([el])!;
      const [ax, ay] = transform.handleAnchor(frame, 'nw');
      const [bx, by] = transform.handleAnchor(frame, 'se');
      // The far corner twice as far from the near one, along the diagonal.
      pull('se', [[bx - ax, by - ay]]);
      const next = now(el.id);
      expect(next.width).toBeCloseTo(400);
      expect(next.height).toBeCloseTo(200);
      expect(next.angle).toBe(Math.PI / 3);
      const [nx, ny] = transform.handleAnchor(transform.selectionFrame([next])!, 'nw');
      expect(nx).toBeCloseTo(ax);
      expect(ny).toBeCloseTo(ay);
    });
  });
});

describe('a gesture of the pointer', () => {
  type Editor = InstanceType<(typeof import('../src/editor'))['Editor']>;
  let editor: Editor;

  beforeAll(async () => {
    const { Editor } = await import('../src/editor');
    const { attachPointer } = await import('../src/pointer');
    const stage = document.createElement('div');
    document.body.append(stage);
    editor = new Editor(stage);
    // No pointer to capture here.
    editor.overlayCanvas.setPointerCapture = () => undefined;
    editor.overlayCanvas.releasePointerCapture = () => undefined;
    attachPointer(editor, { openContextMenu: () => undefined, closePopups: () => undefined });
  });

  function fire(name: string, x: number, y: number, more: PointerEventInit = {}): void {
    const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, buttons: name === 'pointerup' ? 0 : 1, isPrimary: true, ...more };
    editor.overlayCanvas.dispatchEvent(new PointerEvent(name, init));
  }

  /** The drawing is these elements, all of them selected, with `tool` in hand and nothing being edited. */
  function place(tool: ToolType, ...all: SceneElement[]): void {
    editor.store.setElements(all);
    editor.store.setApp({
      zoom: 1,
      scrollX: 0,
      scrollY: 0,
      selectedIds: new Set(all.map((el) => el.id)),
      tool,
      toolLocked: false,
      editingId: null,
      gridEnabled: false,
    });
    editor.commit();
  }

  test('is under way from the press that starts a move to the release', () => {
    const box = shape('rectangle', 200, 100, '');
    place('selection', box);
    // Inside the frame of the selected box.
    fire('pointerdown', 200, 150);
    expect(editor.gesture).toBe(true);
    fire('pointermove', 260, 170);
    expect(editor.gesture).toBe(true);
    expect(editor.store.get(box.id)).toMatchObject({ x: 160, y: 120 });
    fire('pointerup', 260, 170);
    expect(editor.gesture).toBe(false);
    expect(editor.store.get(box.id)).toMatchObject({ x: 160, y: 120 });
  });

  test('and from the press that starts a shape to the release that ends it', () => {
    place('rectangle');
    fire('pointerdown', 300, 300);
    expect(editor.gesture).toBe(true);
    fire('pointermove', 420, 380);
    expect(editor.gesture).toBe(true);
    fire('pointerup', 420, 380);
    expect(editor.gesture).toBe(false);
    expect(editor.store.elements).toHaveLength(1);
    expect(editor.store.elements[0]).toMatchObject({ type: 'rectangle', x: 300, y: 300, width: 120, height: 80 });
  });

  test('so it is for a stroke, an arrow, a marquee, a pan and the eraser', () => {
    for (const tool of ['freedraw', 'arrow', 'selection', 'hand', 'eraser'] as const) {
      place(tool);
      fire('pointerdown', 300, 300);
      expect(editor.gesture, tool).toBe(true);
      fire('pointermove', 360, 340);
      expect(editor.gesture, tool).toBe(true);
      fire('pointerup', 360, 340);
      expect(editor.gesture, tool).toBe(false);
    }
  });

  test('is over when the gesture is called off', () => {
    const box = shape('rectangle', 200, 100, '');
    for (const tool of ['selection', 'rectangle', 'freedraw', 'hand', 'eraser'] as const) {
      // With the selection tool the press is on the selected box: a move.
      place(tool, ...(tool === 'selection' ? [box] : []));
      fire('pointerdown', 200, 150);
      fire('pointermove', 260, 170);
      expect(editor.gesture, tool).toBe(true);
      fire('pointercancel', 260, 170);
      expect(editor.gesture, tool).toBe(false);
    }
  });

  test('a press that begins nothing is none, and one in the middle of a gesture does not end it', () => {
    place('selection');
    fire('pointerdown', 300, 300);
    fire('pointerup', 300, 300);
    // The right button opens the menu.
    fire('pointerdown', 300, 300, { button: 2, buttons: 2 });
    expect(editor.gesture).toBe(false);
    fire('pointerup', 300, 300, { button: 2 });
    expect(editor.gesture).toBe(false);

    place('freedraw');
    fire('pointerdown', 300, 300);
    fire('pointerdown', 320, 300, { button: 2, buttons: 3 });
    expect(editor.gesture).toBe(true);
    fire('pointerup', 340, 320);
    expect(editor.gesture).toBe(false);
  });
});
