// @vitest-environment happy-dom
/**
 * Resizing shapes that carry a label: stretching a shape keeps the font
 * size, scaling it as a whole (Shift, or as part of a selection) scales the
 * label by the same factor as the shape.
 */

import { beforeAll, describe, expect, test } from 'vitest';
import type { FormulaElement, ShapeElement, TextElement } from '../src/types';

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
