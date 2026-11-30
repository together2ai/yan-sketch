// @vitest-environment happy-dom
/**
 * Arrows of an Excalidraw drawing that are attached to shapes: where they
 * are aimed once they are ours, and that they stay where Excalidraw drew
 * them when the drawing is opened or pasted.
 */

import { beforeAll, describe, expect, test } from 'vitest';
import { rotatePoint } from '../src/math';
import type { BindableElement, LinearElement, Pt, SceneElement } from '../src/types';

type Elements = typeof import('../src/elements');
type Interop = typeof import('../src/interop');
type Bindings = typeof import('../src/bindings');
type EditorModule = typeof import('../src/editor');
type Editor = InstanceType<EditorModule['Editor']>;

let elements: Elements;
let interop: Interop;
let bindings: Bindings;
let editor: Editor;

beforeAll(async () => {
  // Every character is half the font size wide: nothing here depends on how text measures.
  HTMLCanvasElement.prototype.getContext = (() => {
    const state: Record<string, unknown> = { font: '10px sans-serif' };
    state.measureText = (line: string) => ({ width: [...line].length * 5 });
    return new Proxy(state, { get: (target, key: string) => (key in target ? target[key] : () => undefined) });
  }) as never;
  (globalThis as { Path2D?: unknown }).Path2D ??= class {};
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  elements = await import('../src/elements');
  interop = await import('../src/interop');
  bindings = await import('../src/bindings');
  const { Editor } = await import('../src/editor');
  const stage = document.createElement('div');
  document.body.append(stage);
  Object.defineProperties(stage, { clientWidth: { value: 1600 }, clientHeight: { value: 1200 } });
  editor = new Editor(stage);
});

/** A shape as Excalidraw writes it. */
const shape = (id: string, type: string, x: number, y: number, width: number, height: number, angle = 0) => ({ id, type, x, y, width, height, angle });

/** An arrow from one scene point to another, attached to shapes the way older Excalidraw files say it. */
function arrow(from: Pt, to: Pt, ends: { start?: string; end?: string }) {
  const binding = (elementId: string | undefined) => (elementId ? { elementId, focus: 0.6, gap: 5 } : null);
  return {
    id: 'arrow',
    type: 'arrow',
    x: from[0],
    y: from[1],
    points: [
      [0, 0],
      [to[0] - from[0], to[1] - from[1]],
    ],
    startBinding: binding(ends.start),
    endBinding: binding(ends.end),
  };
}

const ends = (line: LinearElement): [Pt, Pt] => {
  const points = elements.scenePoints(line);
  return [points[0], points[points.length - 1]];
};
const arrowOf = (drawing: readonly SceneElement[]): LinearElement => drawing.find((el): el is LinearElement => el.type === 'arrow')!;
/** How far a point is from the line through two others. */
const offLine = (point: Pt, [a, b]: [Pt, Pt]): number =>
  Math.abs((b[0] - a[0]) * (a[1] - point[1]) - (a[0] - point[0]) * (b[1] - a[1])) / Math.hypot(b[0] - a[0], b[1] - a[1]);

describe('the stretch of a line inside a shape', () => {
  const box = (type: BindableElement['type'], angle = 0): BindableElement =>
    ({ ...elements.newShape(type as 'rectangle', 0, 0, { fontSize: 20 } as never), width: 400, height: 40, angle }) as BindableElement;
  const close = (found: [Pt, Pt] | null, expected: [Pt, Pt]): void => {
    expect(found).not.toBeNull();
    found!.flat().forEach((value, i) => expect(value).toBeCloseTo(expected.flat()[i], 6));
  };

  test('is from where the line enters a box to where it leaves it, in the direction the line is given', () => {
    // Down at 45 degrees through the top edge, 150 right of the middle.
    close(elements.lineInsideShape(box('rectangle'), [250, -100], [350, 0]), [[350, 0], [390, 40]]);
    close(elements.lineInsideShape(box('rectangle'), [350, 0], [250, -100]), [[390, 40], [350, 0]]);
    // Along the middle, from one end to the other.
    close(elements.lineInsideShape(box('rectangle'), [-50, 20], [-10, 20]), [[0, 20], [400, 20]]);
  });

  test('is cut by the slanted sides of a diamond and the curve of an ellipse', () => {
    // A diamond 400 by 40 reaches its full height only in the middle.
    close(elements.lineInsideShape(box('diamond'), [200, -100], [200, -50]), [[200, 0], [200, 40]]);
    close(elements.lineInsideShape(box('diamond'), [100, -100], [100, -50]), [[100, 10], [100, 30]]);
    close(elements.lineInsideShape(box('ellipse'), [200, -100], [200, -50]), [[200, 0], [200, 40]]);
    const [[, top], [, bottom]] = elements.lineInsideShape(box('ellipse'), [100, -100], [100, -50])!;
    // Half way out, an ellipse is the square root of three quarters as tall as in the middle.
    expect(bottom - top).toBeCloseTo(40 * Math.sqrt(0.75), 6);
  });

  test('follows a shape that is turned', () => {
    // Turned a quarter about its centre (200, 20), the box stands from x 180 to 220 and from y -180 to 220.
    close(elements.lineInsideShape(box('rectangle', Math.PI / 2), [0, 0], [100, 0]), [[180, 0], [220, 0]]);
  });

  test('is nothing for a line that misses the shape, only touches it, or for a shape without a size', () => {
    expect(elements.lineInsideShape(box('rectangle'), [0, -10], [400, -10])).toBeNull();
    expect(elements.lineInsideShape(box('rectangle'), [0, 0], [400, 0])).toBeNull();
    expect(elements.lineInsideShape(box('diamond'), [0, 0], [100, 0])).toBeNull();
    expect(elements.lineInsideShape(box('ellipse'), [0, 0], [100, 0])).toBeNull();
    expect(elements.lineInsideShape(box('ellipse'), [0, -1], [100, -1])).toBeNull();
    expect(elements.lineInsideShape({ ...box('rectangle'), height: 0 }, [200, -10], [200, 10])).toBeNull();
  });

  test('is nothing for two points that are one, or as good as one: there is no line through them', () => {
    for (const kind of ['rectangle', 'diamond', 'ellipse'] as const) {
      expect(elements.lineInsideShape(box(kind), [200, 20], [200, 20]), kind).toBeNull();
      expect(elements.lineInsideShape(box(kind), [200, 20], [200 + 1e-300, 20 + 1e-300]), kind).toBeNull();
    }
    // An arrow whose last step is too small to tell where it is going is aimed at numbers all the same.
    const { elements: drawing } = interop.fromExcalidraw([
      shape('box', 'rectangle', -390, -20, 400, 40),
      { id: 'arrow', type: 'arrow', x: 0, y: 0, points: [[0, 0], [1e-20, 1e-20]], startBinding: null, endBinding: { elementId: 'box', focus: 0, gap: 1 } },
    ]);
    const { endBinding } = arrowOf(drawing);
    expect(endBinding === null || (Number.isFinite(endBinding.ax) && Number.isFinite(endBinding.ay))).toBe(true);
    expect(JSON.stringify(drawing)).not.toMatch(/"a[xy]":null/);
  });
});

describe('an arrow attached the older way', () => {
  test('that meets a wide box off its middle is aimed along its own line, not at the centre', () => {
    const { elements: drawing } = interop.fromExcalidraw([shape('box', 'rectangle', 0, 0, 400, 40), arrow([250, -105], [350, -5], { end: 'box' })]);
    const line = arrowOf(drawing);
    // The middle of what its line crosses of the box: from (355, 0) to (395, 40).
    expect(line.endBinding).toMatchObject({ elementId: 'box' });
    expect(line.endBinding!.ax).toBeCloseTo(375 / 400);
    expect(line.endBinding!.ay).toBeCloseTo(0.5);
  });

  test('keeps its direction when the drawing is opened: its tip only goes to where our arrows stop', () => {
    const { elements: drawing } = interop.fromExcalidraw([shape('box', 'rectangle', 0, 0, 400, 40), arrow([250, -105], [350, -5], { end: 'box' })]);
    const before = ends(arrowOf(drawing));
    editor.loadScene(interop.restoreElements(JSON.parse(JSON.stringify(drawing))));
    const [start, tip] = ends(arrowOf(editor.store.elements));
    expect(start).toEqual(before[0]);
    expect(offLine(tip, before)).toBeLessThan(1e-6);
    // Six pixels above the top edge, on the arrow's own line: a pixel from where Excalidraw had it.
    expect(tip[0]).toBeCloseTo(349);
    expect(tip[1]).toBeCloseTo(-6);
    expect(bindings.rebindArrows(editor.store.elements)).toBe(editor.store.elements);
  });

  test('stays on its line between two boxes it is attached to at both ends, pasted as well', () => {
    const boxes = [shape('a', 'rectangle', 0, 0, 300, 60), shape('b', 'rectangle', 500, 300, 300, 60)];
    const line = arrow([280, 66], [520, 294], { start: 'a', end: 'b' });
    const before: [Pt, Pt] = [[280, 66], [520, 294]];
    editor.loadScene([]);
    editor.paste(JSON.stringify({ type: 'excalidraw/clipboard', elements: [...boxes, line], files: {} }));
    const pasted = editor.store.elements;
    const [a] = pasted;
    // Pasted where the pointer is: the drawing as a whole has moved, by as much as its first box.
    const [dx, dy] = [a.x - 0, a.y - 0];
    const [start, tip] = ends(arrowOf(pasted));
    for (const [end, was] of [[start, before[0]], [tip, before[1]]] as [Pt, Pt][]) {
      expect(offLine([end[0] - dx, end[1] - dy], before)).toBeLessThan(0.5);
      expect(Math.hypot(end[0] - dx - was[0], end[1] - dy - was[1])).toBeLessThan(3);
    }
  });

  test('is still aimed at the point of its line nearest the centre where that is inside the shape', () => {
    // Straight down onto the top edge, 30 right of the middle: the nearest point to the centre is in the box.
    const down = interop.fromExcalidraw([shape('box', 'rectangle', 0, 0, 400, 40), arrow([230, -105], [230, -5], { end: 'box' })]);
    expect(arrowOf(down.elements).endBinding).toMatchObject({ ax: 230 / 400, ay: 0.5 });
    const [, tip] = ends(arrowOf(down.elements));
    expect(tip[0]).toBeCloseTo(230);
    expect(tip[1]).toBeCloseTo(-6);
  });

  test('that points past its shape is left as it was drawn, attached to nothing', () => {
    // Along the top of the box, three pixels above it; and far off to the side of it.
    for (const [from, to] of [[[500, -3], [104, -3]], [[500, -105], [600, -5]]] as [Pt, Pt][]) {
      const { elements: drawing } = interop.fromExcalidraw([shape('box', 'rectangle', 0, 0, 100, 100), arrow(from, to, { end: 'box' })]);
      const line = arrowOf(drawing);
      expect(line.endBinding).toBeNull();
      expect(ends(line)).toEqual([from, to]);
    }
    // Past the corner of a small box by a few pixels: attached, it would come round to the side of the box.
    const { elements: drawing } = interop.fromExcalidraw([shape('box', 'rectangle', 0, 0, 40, 40), arrow([200, -4], [44, -4], { end: 'box' })]);
    expect(arrowOf(drawing).endBinding).toBeNull();
    expect(ends(arrowOf(drawing))).toEqual([[200, -4], [44, -4]]);
  });

  test('is aimed inside a diamond and an ellipse it crosses off their middle, and inside a turned box', () => {
    for (const target of [shape('s', 'diamond', 0, 0, 400, 40), shape('s', 'ellipse', 0, 0, 400, 40), shape('s', 'rectangle', 0, 0, 400, 40, 0.4)]) {
      // Down at 45 degrees to the shape's top, well right of its middle; turned with the shape where that is turned.
      const from = rotatePoint(250, -105, 200, 20, target.angle);
      const to = rotatePoint(350, -5, 200, 20, target.angle);
      const { elements: drawing } = interop.fromExcalidraw([target, arrow(from, to, { end: 's' })]);
      const line = arrowOf(drawing);
      const box = drawing.find((el) => el.id === 's') as BindableElement;
      const aim = bindings.anchorPoint(box, line.endBinding!);
      expect(elements.isInsideShape(box, aim[0], aim[1]), `${target.type} ${target.angle}`).toBe(true);
      expect(offLine(aim, [from, to]), `${target.type} ${target.angle}`).toBeLessThan(1e-6);
      expect(line.endBinding).not.toMatchObject({ ax: 0.5, ay: 0.5 });
    }
  });
});

describe('an imported arrow whose shape holds more than its end', () => {
  /** The arrow of a drawing as it is imported, with how far its two ends are from where they were drawn. */
  function imported(scene: object[], from: Pt, to: Pt) {
    const { elements: drawing } = interop.fromExcalidraw(scene);
    const line = arrowOf(drawing);
    const [start, tip] = ends(line);
    return { drawing, line, start, tip, moved: [Math.hypot(start[0] - from[0], start[1] - from[1]), Math.hypot(tip[0] - to[0], tip[1] - to[1])] };
  }
  const container = shape('a', 'rectangle', 0, 0, 600, 400);

  test('from the edge of a box to a box in its middle: it is not folded up into the centre they share', () => {
    const { line, start, tip, moved } = imported([container, shape('b', 'rectangle', 250, 150, 100, 100), arrow([4, 200], [246, 200], { start: 'a', end: 'b' })], [4, 200], [246, 200]);
    // The end inside the container is attached at the very point it was drawn at; the other stops at the inner box.
    expect(start).toEqual([4, 200]);
    expect(line.startBinding).toMatchObject({ elementId: 'a' });
    expect(line.startBinding!.ax).toBeCloseTo(4 / 600);
    expect(tip[0]).toBeCloseTo(244);
    expect(tip[1]).toBeCloseTo(200);
    expect(line.endBinding).toMatchObject({ elementId: 'b' });
    expect(Math.max(...moved)).toBeLessThan(3);
  });

  test('to an inner box off the middle, and from an inner box out to the edge of its container', () => {
    const inwards = imported([container, shape('b', 'rectangle', 400, 250, 100, 100), arrow([4, 100], [396, 290], { start: 'a', end: 'b' })], [4, 100], [396, 290]);
    expect(Math.max(...inwards.moved)).toBeLessThan(3);
    expect([inwards.line.startBinding?.elementId, inwards.line.endBinding?.elementId]).toEqual(['a', 'b']);
    const outwards = imported([container, shape('b', 'rectangle', 100, 150, 100, 100), arrow([204, 200], [596, 200], { start: 'b', end: 'a' })], [204, 200], [596, 200]);
    expect(Math.max(...outwards.moved)).toBeLessThan(3);
    expect(outwards.tip).toEqual([596, 200]);
    expect([outwards.line.startBinding?.elementId, outwards.line.endBinding?.elementId]).toEqual(['b', 'a']);
  });

  test('an end drawn through its shape, or to its middle, stays where it was drawn rather than going back to the outline', () => {
    // Two boxes that overlap; the arrow goes a hundred pixels through the second, to its far side.
    const overlap = imported(
      [shape('a', 'rectangle', 0, 0, 200, 200), shape('b', 'rectangle', 150, 50, 200, 200), arrow([100, 204], [250, 254], { start: 'a', end: 'b' })],
      [100, 204],
      [250, 254],
    );
    expect(overlap.tip).toEqual([250, 254]);
    expect(overlap.line.endBinding).toBeNull();
    expect(overlap.line.startBinding).toMatchObject({ elementId: 'a' });
    expect(overlap.moved[0]).toBeLessThan(8);
    // Drawn from the middle of one box to the middle of another, as newer files have it.
    const centre = { fixedPoint: [0.5, 0.5] };
    const line = { ...arrow([50, 50], [350, 50], {}), startBinding: { elementId: 'a', ...centre }, endBinding: { elementId: 'b', ...centre } };
    const middles = imported([shape('a', 'rectangle', 0, 0, 100, 100), shape('b', 'rectangle', 300, 0, 100, 100), line], [50, 50], [350, 50]);
    expect([middles.start, middles.tip]).toEqual([[50, 50], [350, 50]]);
    expect([middles.line.startBinding, middles.line.endBinding]).toEqual([null, null]);
  });

  test('an arrow that takes a last small step beside its shape is not thrown into the middle of it', () => {
    // Three points; the one before the tip is four pixels above the box, the tip one pixel above it.
    const hook = { id: 'arrow', type: 'arrow', x: -100, y: -60, points: [[0, 0], [200, 56], [203, 59]], startBinding: null, endBinding: { elementId: 'box', focus: 0.3, gap: 4 } };
    const { elements: drawing } = interop.fromExcalidraw([shape('box', 'rectangle', 0, 0, 400, 200), hook]);
    const points = elements.scenePoints(arrowOf(drawing));
    expect(points).toEqual([[-100, -60], [100, -4], [103, -1]]);
    // A longer last step, from outside the gap, is stopped at the outline as ever: here six pixels above the box.
    const long = { ...hook, points: [[0, 0], [180, 36], [203, 59]] };
    const stopped = arrowOf(interop.fromExcalidraw([shape('box', 'rectangle', 0, 0, 400, 200), long]).elements);
    expect(stopped.endBinding).toMatchObject({ elementId: 'box' });
    const tip = elements.scenePoints(stopped)[2];
    expect(tip[1]).toBeCloseTo(-6);
    expect(tip[0]).toBeCloseTo(98);
  });

  test('between two shapes too close for our arrows, it is left as it was drawn rather than turned round', () => {
    const between = (gap: number) =>
      imported(
        [shape('a', 'rectangle', 0, 0, 200, 100), shape('b', 'rectangle', 0, 100 + gap, 200, 100), arrow([100, 101], [100, 99 + gap], { start: 'a', end: 'b' })],
        [100, 101],
        [100, 99 + gap],
      );
    // Eight pixels apart: stopped six short of each box, the ends would have passed each other.
    const close = between(8);
    expect([close.start, close.tip]).toEqual([[100, 101], [100, 107]]);
    expect([close.line.startBinding, close.line.endBinding]).toEqual([null, null]);
    // Twenty apart there is room: attached at both ends, and still pointing down.
    const apart = between(20);
    expect([apart.line.startBinding?.elementId, apart.line.endBinding?.elementId]).toEqual(['a', 'b']);
    expect(apart.start[1]).toBeCloseTo(106);
    expect(apart.tip[1]).toBeCloseTo(114);
  });

  test('an end that cannot be kept does not take the other end of a straight arrow with it', () => {
    // The arrow leaves the first box squarely; its line passes four pixels above the corner of the second.
    const { line, start, tip } = imported(
      [shape('a', 'rectangle', 0, 0, 100, 200), shape('b', 'rectangle', 500, 120, 100, 80), arrow([105, 140], [496, 116], { start: 'a', end: 'b' })],
      [105, 140],
      [496, 116],
    );
    expect(line.endBinding).toBeNull();
    expect(tip).toEqual([496, 116]);
    expect(line.startBinding).toMatchObject({ elementId: 'a' });
    expect(Math.hypot(start[0] - 105, start[1] - 140)).toBeLessThan(3);
    expect(offLine(start, [[105, 140], [496, 116]])).toBeLessThan(0.01);

    // To a text that is set flush right and measures narrower here: its near side is 60 further off than drawn.
    const text = { id: 't', type: 'text', x: 300, y: 40, width: 260, height: 25, text: 'x'.repeat(40), fontSize: 20, textAlign: 'right' };
    const far = imported([shape('a', 'rectangle', 0, 0, 100, 200), text, arrow([104, 150], [296, 56], { start: 'a', end: 't' })], [104, 150], [296, 56]);
    expect(far.drawing.find((el) => el.id === 't')).toMatchObject({ x: 360, width: 200 });
    // Where the good end was the further off of the two, and was given up first, it is taken up again once the other is let go.
    const from: Pt = [646.5390155187342, 124.54531013541154];
    const to: Pt = [from[0] + 70.36954969636497, from[1] - 144.11908083739624];
    const again = imported(
      [shape('a', 'rectangle', 0, 0, 642.8496430628002, 738.1870802957565), shape('b', 'rectangle', 719.8852718763832, -16.58482126715296, 90.07751585915685, 20.692260335199535), arrow(from, to, { start: 'a', end: 'b' })],
      from,
      to,
    );
    expect(again.line.endBinding).toBeNull();
    expect(again.line.startBinding).toMatchObject({ elementId: 'a' });
    expect(offLine(again.start, [from, to])).toBeLessThan(0.01);
    expect(far.line.startBinding).toMatchObject({ elementId: 'a' });
    expect(Math.hypot(far.start[0] - 104, far.start[1] - 150)).toBeLessThan(3);
    expect(offLine(far.start, [[104, 150], [296, 56]])).toBeLessThan(0.01);
  });

  test('a point of newer files that is where the end stops, outside its shape, is no aim: the end is aimed along its line', () => {
    // Eight pixels above the top of the box, arriving at a slant; the file gives the end's own place.
    const slanted = { ...arrow([-150, -160], [80, -8], {}), endBinding: { elementId: 's', fixedPoint: [80 / 400, -8 / 300] } };
    const box = imported([shape('s', 'rectangle', 0, 0, 400, 300), slanted], [-150, -160], [80, -8]);
    expect(box.line.endBinding).toMatchObject({ elementId: 's' });
    expect(offLine(box.tip, [[-150, -160], [80, -8]])).toBeLessThan(0.01);
    expect(box.tip[1]).toBeCloseTo(-6);
    // Inside the box of a diamond but outside the diamond itself, twelve pixels off its lower left side.
    const beside = { ...arrow([-250, 300], [29.5, 170.5], {}), endBinding: { elementId: 'd', fixedPoint: [0.1475, 0.8525] } };
    const diamond = imported([shape('d', 'diamond', 0, 0, 200, 200), beside], [-250, 300], [29.5, 170.5]);
    expect(diamond.line.endBinding).toMatchObject({ elementId: 'd' });
    const target = diamond.drawing.find((el) => el.id === 'd') as BindableElement;
    const aim = bindings.anchorPoint(target, diamond.line.endBinding!);
    expect(elements.isInsideShape(target, aim[0], aim[1])).toBe(true);
    expect(offLine(diamond.tip, [[-250, 300], [29.5, 170.5]])).toBeLessThan(0.01);
    // One that is in the shape is the aim the file says.
    const inside = { ...arrow([-150, 150], [-5, 150], {}), endBinding: { elementId: 's', fixedPoint: [0.25, 0.5] } };
    expect(arrowOf(interop.fromExcalidraw([shape('s', 'rectangle', 0, 0, 400, 300), inside]).elements).endBinding).toEqual({ elementId: 's', ax: 0.25, ay: 0.5 });
  });

  test('an end at the outline of a text goes with the outline when the text measures otherwise here', () => {
    // In Excalidraw the text was 400 wide; set in our font it is a few pixels. The arrow came to its right side.
    const text = { id: 't', type: 'text', x: 0, y: 0, width: 400, height: 25, text: 'hi', fontSize: 20, textAlign: 'left' };
    const { line, tip, drawing } = imported([text, arrow([600, 12], [405, 12], { end: 't' })], [600, 12], [405, 12]);
    const box = drawing.find((el) => el.id === 't')!;
    expect(box.width).toBeLessThan(50);
    expect(line.endBinding).toMatchObject({ elementId: 't' });
    // Far along its own line, to six pixels from where the text ends now.
    expect(tip[0]).toBeCloseTo(box.x + box.width + 6);
    expect(tip[1]).toBeCloseTo(12);
  });

  test('an end drawn in the middle of a long text it is attached to stays there', () => {
    // Forty letters, 200 wide here; the arrow starts 20 in and ends 120 in, attached where it starts.
    const text = { id: 't', type: 'text', x: 0, y: 0, width: 200, height: 25, text: 'x'.repeat(40), fontSize: 20, textAlign: 'left' };
    const { line, start, drawing } = imported([text, arrow([20, 12], [120, 12], { start: 't' })], [20, 12], [120, 12]);
    expect(drawing.find((el) => el.id === 't')!.width).toBe(200);
    expect(start).toEqual([20, 12]);
    expect(line.startBinding).toMatchObject({ elementId: 't' });
    expect(line.startBinding!.ax).toBeCloseTo(0.1);
  });

  test('an end drawn some way off a round shape is attached to a point of the shape, and stops where ours do', () => {
    // From a corner of the container towards the middle of the circle at its centre, ending ten pixels short of it.
    const off = 60 / Math.SQRT2;
    const to: Pt = [300 - off, 200 - off];
    const { line, start, tip, drawing } = imported([container, shape('b', 'ellipse', 250, 150, 100, 100), arrow([104, 4], to, { start: 'a', end: 'b' })], [104, 4], to);
    expect(start).toEqual([104, 4]);
    expect(line.endBinding).toMatchObject({ elementId: 'b' });
    const circle = drawing.find((el) => el.id === 'b') as BindableElement;
    const aim = bindings.anchorPoint(circle, line.endBinding!);
    expect(elements.isInsideShape(circle, aim[0], aim[1])).toBe(true);
    // Six pixels from the circle, on the line it was drawn on.
    expect(Math.hypot(tip[0] - 300, tip[1] - 200)).toBeCloseTo(56, 1);
    expect(offLine(tip, [[104, 4], to])).toBeLessThan(0.01);
  });

  test('what is imported is as it will be shown: opening it changes nothing again', () => {
    const scenes: object[][] = [
      [shape('box', 'rectangle', 0, 0, 400, 40), arrow([250, -105], [350, -5], { end: 'box' })],
      [container, shape('b', 'rectangle', 250, 150, 100, 100), arrow([4, 200], [246, 200], { start: 'a', end: 'b' })],
      [shape('a', 'rectangle', 0, 0, 200, 200), shape('b', 'rectangle', 150, 50, 200, 200), arrow([100, 204], [250, 254], { start: 'a', end: 'b' })],
      [shape('a', 'ellipse', 0, 0, 100, 100), shape('b', 'diamond', 300, 0, 100, 100), arrow([104, 50], [296, 50], { start: 'a', end: 'b' })],
    ];
    for (const scene of scenes) {
      const { elements: drawing } = interop.fromExcalidraw(scene);
      expect(bindings.rebindArrows(drawing)).toBe(drawing);
      // Written to a file and opened, as an imported drawing is.
      const written = JSON.stringify(drawing);
      editor.loadScene(interop.restoreElements(JSON.parse(written)));
      expect(JSON.stringify(editor.store.elements)).toBe(written);
    }
  });
});

describe('drawings that are not as a drawing should be', () => {
  /** Whether every number anywhere in a value is one that can be worked with: a number, and not one beyond all drawing. */
  const allFinite = (value: unknown): boolean =>
    typeof value === 'number'
      ? Number.isFinite(value) && Math.abs(value) <= 4.3e9
      : typeof value !== 'object' || value === null || Object.values(value).every(allFinite);

  test('arrows that share an id each keep their own attachments', () => {
    const { elements: drawing } = interop.fromExcalidraw([
      shape('A', 'rectangle', 0, 0, 100, 100),
      shape('B', 'rectangle', 400, 0, 100, 100),
      { ...arrow([104, 50], [300, 50], { start: 'A' }), id: 'dup' },
      { ...arrow([450, -200], [450, -4], { end: 'B' }), id: 'dup' },
    ]);
    const [first, second] = drawing.filter((el): el is LinearElement => el.type === 'arrow');
    expect(first.id).not.toBe(second.id);
    expect([first.startBinding?.elementId, first.endBinding]).toEqual(['A', null]);
    expect([second.startBinding, second.endBinding?.elementId]).toEqual([null, 'B']);
    expect(ends(second)[1][1]).toBeCloseTo(-6);

    // One that has the id of the shape it is attached to: it is given another, and stays attached.
    const { elements: shared } = interop.fromExcalidraw([shape('A', 'rectangle', 0, 0, 100, 100), { ...arrow([300, 50], [104, 50], { end: 'A' }), id: 'A' }]);
    const line = arrowOf(shared);
    expect(line.id).not.toBe('A');
    expect(line.endBinding).toMatchObject({ elementId: 'A' });
  });

  test('numbers at the far end of what a number can be come out as numbers that can be worked with', () => {
    const scenes: object[][] = [
      [{ id: 's', type: 'rectangle', x: -9e307, y: 0, width: -9e307, height: 10 }],
      [{ id: 'a', type: 'arrow', x: 9e307, y: 0, points: [[0, 0], [9e307, 10]] }],
      [
        { id: 'r', type: 'rectangle', x: 1e17, y: 68, width: -1e-320, height: -1e-320 },
        { id: 'a', type: 'arrow', x: 62, y: -83, points: [[0, 0], [-1e155, 5e-324], [-56, -1e200]], startBinding: { elementId: 'r', focus: 0, gap: 1 }, endBinding: { elementId: 'r', focus: 0, gap: 1 } },
      ],
      [{ id: 'f', type: 'freedraw', x: -1e308, y: 1e308, points: [[0, 0], [-1e308, 1e308]] }],
      // A shape of no size at all, and an arrow that ends at it.
      [{ id: 'z', type: 'rectangle', x: 100, y: 100, width: 0, height: 0 }, { ...arrow([100, 0], [100, 95], { end: 'z' }), id: 'a' }],
      [{ id: 'z', type: 'ellipse', x: 100, y: 100, width: 0, height: 40 }, { ...arrow([0, 120], [96, 120], { end: 'z' }), id: 'a' }],
    ];
    for (const scene of scenes) {
      const { elements: drawing } = interop.fromExcalidraw(scene);
      expect(drawing).toHaveLength(scene.length);
      expect(allFinite(drawing), JSON.stringify(scene)).toBe(true);
      // Read as a file of our own, with what the import made of it and with the numbers as they are.
      expect(allFinite(interop.restoreElements(JSON.parse(JSON.stringify(drawing))))).toBe(true);
      expect(allFinite(interop.restoreElements(scene))).toBe(true);
    }
    // What is too small to tell from nothing is nothing.
    const [speck] = interop.restoreElements([{ id: 'r', type: 'rectangle', x: 5, y: 6, width: 1e-320, height: -1e-320 }]);
    expect(speck).toMatchObject({ x: 5, y: 6, width: 0, height: 0 });
  });

  test('a label is told from other elements by itself, not by an id that others may share or lack', () => {
    const box = shape('c', 'rectangle', 0, 0, 100, 60);
    const label = { id: 't', type: 'text', x: 10, y: 20, width: 50, height: 25, text: 'label', fontSize: 20, containerId: 'c' };
    const kinds = (scene: object[]) => {
      const result = interop.fromExcalidraw(scene);
      return [result.elements.map((el) => `${el.type}:${'text' in el ? el.text : ''}`), result.skipped];
    };
    // An ellipse with the label's id is still an ellipse.
    expect(kinds([box, label, shape('t', 'ellipse', 300, 0, 80, 80)])).toEqual([['rectangle:label', 'ellipse:'], 0]);
    // Nothing has an id, the label neither: all of it comes through, and the label is the box's.
    const { id: _none, ...bare } = label;
    const anonymous = [
      box,
      bare,
      { type: 'ellipse', x: 300, y: 0, width: 80, height: 80 },
      { type: 'arrow', x: 0, y: 200, points: [[0, 0], [100, 0]] },
      { type: 'text', x: 0, y: 300, width: 40, height: 25, text: 'free', fontSize: 20 },
    ];
    expect(kinds(anonymous)).toEqual([['rectangle:label', 'ellipse:', 'arrow:', 'text:free'], 0]);
    // Two shapes of one id: the label is the first one's, not both's.
    expect(kinds([box, shape('c', 'diamond', 200, 0, 100, 60), label])).toEqual([['rectangle:label', 'diamond:'], 0]);
    // A text that names something that is no shape as its container stays a text.
    expect(kinds([{ ...arrow([0, 0], [100, 0], {}), id: 'c' }, label])).toEqual([['arrow:', 'text:label'], 0]);
  });

  test('an arrow that carries the id of its shape and comes before it is still attached to it', () => {
    const { elements: drawing } = interop.fromExcalidraw([{ ...arrow([300, 50], [104, 50], { end: 'A' }), id: 'A' }, shape('A', 'rectangle', 0, 0, 100, 100)]);
    const line = arrowOf(drawing);
    const box = drawing.find((el) => el.type === 'rectangle')!;
    expect(line.id).toBe('A');
    expect(box.id).not.toBe('A');
    expect(line.endBinding).toMatchObject({ elementId: box.id });
    expect(ends(line)[1][0]).toBeCloseTo(106);
    // Two shapes of one id: the arrow is the first one's, wherever the arrow stands.
    const twins = [shape('B', 'rectangle', 0, 0, 100, 100), shape('B', 'rectangle', 0, 400, 100, 100)];
    for (const scene of [[{ ...arrow([300, 50], [104, 50], { end: 'B' }), id: 'B' }, ...twins], [...twins, { ...arrow([300, 50], [104, 50], { end: 'B' }), id: 'B' }]]) {
      const result = interop.fromExcalidraw(scene).elements;
      const first = result.find((el) => el.type === 'rectangle')!;
      expect(arrowOf(result).endBinding).toMatchObject({ elementId: first.id });
      expect(first.y).toBe(0);
    }
  });

  test('an aim of newer files at a shape without a width or a height is a place in the shape, however far off the number', () => {
    for (const [height, aim] of [
      [0, 1e300],
      [0, Number.MAX_VALUE],
      [1.4e-14, 3.5e14],
      [0, -1e300],
    ]) {
      const scene = [
        { id: 'r', type: 'rectangle', x: 0, y: 100, width: 200, height },
        { id: 't', type: 'text', x: 80, y: 90, width: 50, height: 25, text: 'label', fontSize: 20, containerId: 'r' },
        { id: 'a', type: 'arrow', x: 100, y: 0, points: [[0, 0], [0, 94]], endBinding: { elementId: 'r', fixedPoint: [0.5, aim] } },
      ];
      const { elements: drawing } = interop.fromExcalidraw(scene);
      expect(arrowOf(drawing).endBinding).toEqual({ elementId: 'r', ax: 0.5, ay: aim > 0 ? 1 : 0 });
      // The shape grows to hold its label in larger text: the arrow goes with it, not off to where the number said.
      editor.loadScene([]);
      editor.paste(JSON.stringify({ type: 'excalidraw/clipboard', elements: scene, files: {} }));
      const box = editor.store.elements.find((el) => el.type === 'rectangle')!;
      editor.store.setApp({ selectedIds: new Set([box.id]) });
      editor.applyStyle({ fontSize: 28 });
      const line = arrowOf(editor.store.elements);
      expect(allFinite(line)).toBe(true);
      expect(line.height).toBeLessThan(400);
    }
  });

  test('what is read at the far end of what a place may be is read again as it is', () => {
    const again = (drawing: SceneElement[]) => interop.restoreElements(JSON.parse(JSON.stringify(drawing)));
    const scenes: object[][] = [
      [{ id: 'r', type: 'rectangle', x: -1e9, y: 1e9, width: -1e9, height: -10 }],
      [{ id: 'l', type: 'line', x: 1e9, y: -1e9, points: [[1e9, 0], [1e9, -10]] }],
      [{ id: 'l', type: 'line', x: 0, y: 0, points: [[-1e9, 0], [1e9, 10]] }],
      [{ id: 'l', type: 'arrow', x: -3e8, y: 0, width: -1e9, points: [[-1e9, 0], [1e9, 1e9]], angle: 1 }],
      [{ id: 'f', type: 'freedraw', x: 1e9, y: 0, points: [[-2e9, 0], [1e9, 1e9]] }],
      [{ id: 't', type: 'text', x: -1e9, y: 1e9, width: 0, height: 1e9, text: 'hello there', fontSize: 20, textAlign: 'center' }],
      [{ id: 't', type: 'text', x: -1e9, y: 0, width: 0, height: 0, text: 'hello there', fontSize: 20, textAlign: 'right' }],
    ];
    for (const scene of scenes) {
      const first = interop.restoreElements(scene);
      expect(first, JSON.stringify(scene)).toHaveLength(1);
      expect(again(first), JSON.stringify(scene)).toEqual(first);
      const { elements: imported } = interop.fromExcalidraw(scene);
      expect(imported, JSON.stringify(scene)).toHaveLength(1);
      expect(again(imported), JSON.stringify(scene)).toEqual(imported);
      for (const el of [...first, ...imported]) expect(Math.max(Math.abs(el.x), Math.abs(el.y), el.width, el.height)).toBeLessThanOrEqual(1e9);
    }
    // Well within it, nothing is moved.
    const [line] = interop.restoreElements([{ id: 'l', type: 'line', x: 4e8, y: -4e8, points: [[0, 0], [9e7, -9e7]] }]) as LinearElement[];
    expect(ends(line)).toEqual([[4e8, -4e8], [4.9e8, -4.9e8]]);
  });

  test('pasted beside such a shape, an ordinary one is still where numbers can find it', () => {
    editor.loadScene([]);
    const far = { id: 's', type: 'rectangle', x: -9e307, y: 0, width: -9e307, height: 10 };
    editor.paste(JSON.stringify({ type: 'excalidraw/clipboard', elements: [shape('r', 'rectangle', 10, 10, 50, 50), far], files: {} }));
    expect(editor.store.elements).toHaveLength(2);
    expect(allFinite(editor.store.elements)).toBe(true);
    expect(JSON.stringify(editor.sceneFile())).not.toMatch(/"(x|y|width|height)":null/);
  });
});
