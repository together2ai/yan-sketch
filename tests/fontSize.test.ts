// @vitest-environment happy-dom
/**
 * The font size control of the style panel: any size, stepped through the
 * usual ones or typed in, next to the four presets.
 */

import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { FormulaElement, ShapeElement, TextElement } from '../src/types';

type Constants = typeof import('../src/constants');
type Elements = typeof import('../src/elements');
type Interop = typeof import('../src/interop');
type EditorModule = typeof import('../src/editor');
type Editor = InstanceType<EditorModule['Editor']>;

let constants: Constants;
let elements: Elements;
let interop: Interop;
let editor: Editor;
let root: HTMLElement;
let input: HTMLInputElement;
let down: HTMLButtonElement;
let up: HTMLButtonElement;
let presets: HTMLButtonElement[];

/** Canvas stand-in: measures every character as half the font size, and draws nothing. */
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
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  constants = await import('../src/constants');
  elements = await import('../src/elements');
  interop = await import('../src/interop');
  const { Editor } = await import('../src/editor');
  const { mountUI } = await import('../src/ui');

  root = document.createElement('div');
  const stage = document.createElement('div');
  root.append(stage);
  document.body.append(root);
  editor = new Editor(stage);
  const ui = mountUI(root, editor, () => undefined);
  const { attachPointer } = await import('../src/pointer');
  editor.overlayCanvas.setPointerCapture = () => undefined;
  editor.overlayCanvas.releasePointerCapture = () => undefined;
  attachPointer(editor, ui);
  input = root.querySelector<HTMLInputElement>('.size-input')!;
  [down, up] = [...root.querySelectorAll<HTMLButtonElement>('.size-stepper button')];
  presets = [...root.querySelectorAll<HTMLButtonElement>('.option-btn')].filter((button) => button.querySelector('.size-sample'));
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

let box: ShapeElement;
let note: TextElement;

beforeEach(async () => {
  editor.finishEditing();
  input.blur();
  box = { ...elements.newShape('rectangle', 100, 100, STYLE as never), width: 685, height: 369, text: 'ji jsjijijsa' };
  note = elements.fitTextSize({ ...elements.newText(100, 600, STYLE as never, 'note'), fontSize: 20 } as TextElement);
  editor.store.setElements([box, note]);
  // Each test starts from the same style for new elements and an empty history, whatever ran before it.
  editor.store.setApp({ selectedIds: new Set([box.id]), tool: 'selection', editingId: null, current: { ...editor.store.app.current, ...STYLE } });
  editor.history.reset();
  await frame();
});

const sizeOf = (id: string): number => (editor.store.get(id) as ShapeElement | TextElement).fontSize;

/** The panel follows the editor once per drawn frame: waits for the next one. */
const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

async function select(...ids: string[]): Promise<void> {
  editor.store.setApp({ selectedIds: new Set(ids) });
  await frame();
}

async function click(button: HTMLButtonElement): Promise<void> {
  button.click();
  await frame();
}

/** Moves the keyboard focus to the size field as a click on it does, telling what loses it where it goes. */
function focusField(): void {
  const from = document.activeElement;
  if (from instanceof HTMLElement && from !== input && from !== document.body) {
    from.dispatchEvent(new FocusEvent('blur', { relatedTarget: input }));
  }
  input.focus();
}

/** Types `value` into the size field, as a user does, without applying it. */
function typeOnly(value: string): void {
  focusField();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The button of the interface whose title starts with `title`. */
function button(title: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((el) => (el.getAttribute('title') ?? '').startsWith(title));
  if (!found) throw new Error(`no button titled ${title}`);
  return found;
}

/** How many states the undo history holds. */
const undoSteps = (): number => (editor.history as unknown as { undoStack: unknown[] }).undoStack.length;

/** Sets the size new elements get, without touching any element. */
function setDefaultSize(fontSize: number): void {
  editor.store.setApp({ current: { ...editor.store.app.current, fontSize } });
}

/** A press and release on an empty part of the canvas. */
function pressCanvas(): void {
  const init = { bubbles: true, cancelable: true, clientX: 2000, clientY: 2000, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, isPrimary: true };
  editor.overlayCanvas.dispatchEvent(new PointerEvent('pointerdown', init));
  editor.overlayCanvas.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
}

function press(key: string): void {
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

/** Types `value` into the size field and presses `key`. */
async function type(value: string, key = 'Enter'): Promise<void> {
  typeOnly(value);
  press(key);
  await frame();
}

describe('stepping through font sizes', () => {
  test('goes to the next usual size in either direction and stops at the ends', () => {
    const { nextFontSize } = constants;
    expect(nextFontSize(36, 1)).toBe(48);
    expect(nextFontSize(36, -1)).toBe(28);
    expect(nextFontSize(20, 1)).toBe(24);
    // From a size in between, the nearest usual size on that side.
    expect(nextFontSize(43.5, 1)).toBe(48);
    expect(nextFontSize(43.5, -1)).toBe(36);
    expect(nextFontSize(800, 1)).toBe(800);
    expect(nextFontSize(4, -1)).toBe(4);
    expect(nextFontSize(2000, -1)).toBe(800);
    expect(nextFontSize(1, 1)).toBe(4);
  });

  test('a size that shows as a usual one steps like it', () => {
    const { nextFontSize } = constants;
    // 35.96 and 36.04 both show as 36: a step must not merely round them to it.
    expect(nextFontSize(35.96, 1)).toBe(48);
    expect(nextFontSize(36.04, -1)).toBe(28);
    expect(nextFontSize(36.04, 1)).toBe(48);
    expect(nextFontSize(35.96, -1)).toBe(28);
  });

  test('walks through every usual size, up and down', () => {
    const { nextFontSize, FONT_SIZE_STEPS } = constants;
    const walk = (from: number, direction: 1 | -1): number[] => {
      const sizes = [from];
      for (let i = 0; i < 100; i++) {
        const next = nextFontSize(sizes[sizes.length - 1], direction);
        if (next === sizes[sizes.length - 1]) break;
        sizes.push(next);
      }
      return sizes;
    };
    expect(walk(4, 1)).toEqual(FONT_SIZE_STEPS);
    expect(walk(800, -1)).toEqual([...FONT_SIZE_STEPS].reverse());
  });

  test('the usual sizes are in order, within the limits and include the presets', () => {
    const { FONT_SIZE_STEPS, FONT_SIZES, MIN_FONT_SIZE, MAX_FONT_SIZE } = constants;
    expect([...FONT_SIZE_STEPS].sort((a, b) => a - b)).toEqual(FONT_SIZE_STEPS);
    expect(FONT_SIZE_STEPS[0]).toBe(MIN_FONT_SIZE);
    expect(FONT_SIZE_STEPS[FONT_SIZE_STEPS.length - 1]).toBe(MAX_FONT_SIZE);
    for (const { value } of FONT_SIZES) expect(FONT_SIZE_STEPS).toContain(value);
  });
});

describe('the font size control', () => {
  test('shows the size of the selection', async () => {
    expect(input.value).toBe('36');
    await select(note.id);
    expect(input.value).toBe('20');
  });

  test('the buttons make the label of a shape larger and smaller, beyond the presets', async () => {
    await click(up);
    expect(sizeOf(box.id)).toBe(48);
    expect(input.value).toBe('48');
    await click(up);
    await click(up);
    expect(sizeOf(box.id)).toBe(80);
    await click(down);
    expect(sizeOf(box.id)).toBe(64);
    // Only the selection changes.
    expect(sizeOf(note.id)).toBe(20);
  });

  test('clicks that follow each other within a frame each take a step', () => {
    up.click();
    up.click();
    up.click();
    expect(sizeOf(box.id)).toBe(80);
  });

  test('a typed size applies with Enter and leaves the field', async () => {
    await type('120');
    expect(sizeOf(box.id)).toBe(120);
    expect(input.value).toBe('120');
    expect(document.activeElement).not.toBe(input);
  });

  test('a typed size applies when the field is left', async () => {
    typeOnly('72');
    input.dispatchEvent(new Event('change', { bubbles: true }));
    expect(sizeOf(box.id)).toBe(72);

    // Also where leaving the field reports no change.
    typeOnly('90');
    input.blur();
    expect(sizeOf(box.id)).toBe(90);
  });

  test('what is being typed is left alone while the panel refreshes', async () => {
    typeOnly('1');
    editor.store.setApp({ scrollX: 10 });
    await frame();
    await frame();
    expect(input.value).toBe('1');
    expect(sizeOf(box.id)).toBe(36);
    press('Escape');
  });

  test('sizes are rounded to a tenth and kept within the limits', async () => {
    await type('50.26');
    expect(sizeOf(box.id)).toBe(50.3);
    await type('72px');
    expect(sizeOf(box.id)).toBe(72);
    await type('5000');
    expect(sizeOf(box.id)).toBe(800);
    expect(up.disabled).toBe(true);
    await type('0.5');
    expect(sizeOf(box.id)).toBe(4);
    expect(down.disabled).toBe(true);
    expect(up.disabled).toBe(false);
  });

  test('full-width digits are taken as digits', async () => {
    await type('４８');
    expect(sizeOf(box.id)).toBe(48);
    await type('６４．５');
    expect(sizeOf(box.id)).toBe(64.5);
  });

  test('what is not a size is dropped', async () => {
    for (const value of ['abc', '', '-12', '0', 'NaN', 'Infinity', '1e999', '48,5']) {
      await type(value);
      expect(sizeOf(box.id)).toBe(36);
      expect(input.value).toBe('36');
    }
  });

  test('Escape drops what was typed', async () => {
    await type('999', 'Escape');
    expect(sizeOf(box.id)).toBe(36);
    expect(input.value).toBe('36');
    expect(document.activeElement).not.toBe(input);
    // Nothing is left over to apply later.
    input.dispatchEvent(new Event('change', { bubbles: true }));
    expect(sizeOf(box.id)).toBe(36);
  });

  test('the arrow keys step the size while the field keeps the focus', async () => {
    focusField();
    press('ArrowUp');
    await frame();
    expect(sizeOf(box.id)).toBe(48);
    expect(input.value).toBe('48');
    expect(document.activeElement).toBe(input);
    press('ArrowDown');
    expect(sizeOf(box.id)).toBe(36);
  });

  test('a step starts from the size just typed', async () => {
    await type('100', 'ArrowUp');
    expect(sizeOf(box.id)).toBe(128);
    expect(input.value).toBe('128');

    typeOnly('40');
    await click(up);
    expect(sizeOf(box.id)).toBe(48);
    expect(input.value).toBe('48');
    // The 40 is gone: leaving the field does not bring it back.
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.blur();
    expect(sizeOf(box.id)).toBe(48);
  });

  test('the field follows the buttons, the presets and undo while it has the focus', async () => {
    focusField();
    await click(up);
    await click(up);
    expect(input.value).toBe('64');
    await click(presets[0]);
    expect(sizeOf(box.id)).toBe(16);
    expect(input.value).toBe('16');
    editor.undo();
    await frame();
    expect(sizeOf(box.id)).toBe(64);
    expect(input.value).toBe('64');
    // Enter in a field nothing was typed into changes nothing.
    press('Enter');
    await frame();
    expect(sizeOf(box.id)).toBe(64);
  });

  test('a preset chosen after typing wins over what was typed', async () => {
    typeOnly('40');
    await click(presets[3]);
    expect(input.value).toBe('36');
    await click(presets[0]);
    expect(input.value).toBe('16');
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.blur();
    expect(sizeOf(box.id)).toBe(16);
  });

  test('applying the size that is shown changes nothing, also for a size with more digits', async () => {
    editor.store.setElements([{ ...box, fontSize: 41.3712 }, note]);
    editor.commit();
    await frame();
    expect(input.value).toBe('41.4');
    const before = editor.store.elements;
    focusField();
    press('Enter');
    await frame();
    expect(editor.store.elements).toBe(before);
    expect(sizeOf(box.id)).toBe(41.3712);
  });

  test('text is re-measured and a shape grows to hold its larger label', async () => {
    await select(note.id);
    const before = editor.store.get(note.id) as TextElement;
    await type('40');
    const after = editor.store.get(note.id) as TextElement;
    expect(after.fontSize).toBe(40);
    expect(after.width).toBeCloseTo(before.width * 2);

    const small = { ...box, id: 'small', width: 200, height: 60 };
    editor.store.setElements([small]);
    await select('small');
    await type('96');
    const grown = editor.store.get('small') as ShapeElement;
    expect(grown.fontSize).toBe(96);
    expect(grown.height).toBeGreaterThan(60);
  });

  test('a formula takes the size and is re-measured', async () => {
    const formula = elements.fitFormulaSize(elements.newFormula(100, 800, { ...STYLE, fontSize: 20 } as never, 'x^2 + y^2'));
    editor.store.setElements([formula]);
    await select(formula.id);
    expect(input.closest('section')!.hidden).toBe(false);
    expect(input.value).toBe('20');
    await type('60');
    const after = editor.store.get(formula.id) as FormulaElement;
    expect(after.fontSize).toBe(60);
    expect(after.width).toBeGreaterThan(formula.width);
    expect([after.x, after.y]).toEqual([formula.x, formula.y]);
  });

  test('every change is one undo step', async () => {
    await click(up);
    await type('100');
    expect(sizeOf(box.id)).toBe(100);
    editor.undo();
    expect(sizeOf(box.id)).toBe(48);
    editor.undo();
    expect(sizeOf(box.id)).toBe(36);
    await frame();
    // Applying the size it already has adds no step.
    const steps = undoSteps();
    await type('36');
    expect(undoSteps()).toBe(steps);
    expect(sizeOf(box.id)).toBe(36);
  });

  test('with nothing selected it sets the size new text gets', async () => {
    editor.store.setApp({ selectedIds: new Set(), tool: 'text' });
    await frame();
    await type('50.26');
    expect(editor.store.app.current.fontSize).toBe(50.3);
    expect(sizeOf(box.id)).toBe(36);
    // The size is kept as it is where the style is saved and read back.
    expect(interop.restoreStyle(JSON.parse(JSON.stringify(editor.store.app.current))).fontSize).toBe(50.3);
    await click(down);
    expect(editor.store.app.current.fontSize).toBe(48);
  });

  test('no preset is marked for a size that is not one', async () => {
    expect(presets).toHaveLength(4);
    expect(presets.filter((button) => button.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
    await click(up);
    expect(presets.filter((button) => button.getAttribute('aria-pressed') === 'true')).toHaveLength(0);
  });

  test('shows and steps the size of text that can be seen, not that of a shape without a label', async () => {
    const backdrop = { ...elements.newShape('rectangle', 0, 0, { ...STYLE, fontSize: 20 } as never), width: 900, height: 600 };
    editor.store.setElements([backdrop, box]);
    await select(backdrop.id, box.id);
    expect(input.value).toBe('36');
    await click(up);
    expect(sizeOf(box.id)).toBe(48);

    const title = elements.fitTextSize({ ...elements.newText(150, 20, STYLE as never, 'title'), fontSize: 64 } as TextElement);
    editor.store.setElements([backdrop, title]);
    await select(backdrop.id, title.id);
    expect(input.value).toBe('64');
    await click(up);
    expect(sizeOf(title.id)).toBe(80);
  });
});

describe('a size that was typed but not applied', () => {
  test('is replaced by an undo', async () => {
    await click(up);
    typeOnly('40');
    await click(button('撤销'));
    expect(sizeOf(box.id)).toBe(36);
    expect(input.value).toBe('36');
    input.blur();
    expect(sizeOf(box.id)).toBe(36);
  });

  test('is replaced when another element is selected', async () => {
    typeOnly('40');
    await select(note.id);
    expect(input.value).toBe('20');
    input.blur();
    expect(sizeOf(note.id)).toBe(20);
    expect(sizeOf(box.id)).toBe(36);
  });

  test('does not go to a copy made in the meantime', async () => {
    typeOnly('40');
    await click(button('创建副本'));
    expect(input.value).toBe('36');
    press('Enter');
    await frame();
    expect(editor.store.elements.filter((el) => el.type === 'rectangle').map((el) => (el as ShapeElement).fontSize)).toEqual([36, 36]);
  });

  test('does not become the size of what the next tool draws, also when both sizes were equal', async () => {
    for (const fontSize of [36, 20]) {
      setDefaultSize(fontSize);
      await select(box.id);
      typeOnly('40');
      await click(button('文字'));
      expect(editor.store.app.tool).toBe('text');
      expect(input.value).toBe(String(fontSize));
      // A press on the canvas takes the keyboard from the field.
      input.blur();
      expect(editor.store.app.current.fontSize).toBe(fontSize);
      expect(sizeOf(box.id)).toBe(36);
    }
  });

  test('is dropped with the element it was typed for', async () => {
    setDefaultSize(20);
    await select(note.id);
    typeOnly('72');
    await click(button('删除'));
    expect(editor.store.get(note.id)).toBeUndefined();
    expect(input.closest('aside')!.hidden).toBe(true);
    // The field is out of sight: it does not keep the keyboard.
    expect(document.activeElement).not.toBe(input);
    expect(editor.store.app.current.fontSize).toBe(20);

    await click(button('矩形'));
    expect(input.value).toBe('20');
    input.blur();
    expect(editor.store.app.current.fontSize).toBe(20);
  });

  test('is dropped when the selection has no text left to size', async () => {
    const line = elements.newLinear('line', 100, 900, STYLE as never);
    editor.store.setElements([box, note, line]);
    await select(note.id);
    typeOnly('72');
    await select(line.id);
    expect(input.closest('section')!.hidden).toBe(true);
    expect(document.activeElement).not.toBe(input);
    expect(sizeOf(note.id)).toBe(20);
  });

  test('stays when the same elements only change their stacking order', async () => {
    const other = elements.fitTextSize({ ...elements.newText(100, 900, STYLE as never, 'other'), fontSize: 20 } as TextElement);
    editor.store.setElements([note, other]);
    await select(note.id, other.id);
    typeOnly('40');
    // As an undo of an earlier "bring to front" does.
    editor.store.setElements([other, note]);
    await frame();
    expect(input.value).toBe('40');
    input.blur();
    expect([sizeOf(note.id), sizeOf(other.id)]).toEqual([40, 40]);
  });

  test('is what the buttons are enabled for', async () => {
    await type('800');
    expect(up.disabled).toBe(true);
    typeOnly('40');
    expect(up.disabled).toBe(false);
    await frame();
    expect(up.disabled).toBe(false);
    await click(up);
    expect(sizeOf(box.id)).toBe(48);

    await type('4');
    expect(down.disabled).toBe(true);
    typeOnly('40');
    expect(down.disabled).toBe(false);
    typeOnly('abc');
    expect(down.disabled).toBe(true);
    typeOnly('900');
    expect(up.disabled).toBe(true);
    press('Escape');
    expect(down.disabled).toBe(true);
    expect(up.disabled).toBe(false);
  });
});

describe('the font shown for a mixed selection', () => {
  test('is that of the text, not of a shape without a label', async () => {
    const empty = { ...elements.newShape('rectangle', 100, 900, { ...STYLE, fontFamily: 'hand' } as never), width: 300, height: 200 };
    const code = elements.fitTextSize({ ...elements.newText(500, 900, { ...STYLE, fontFamily: 'code' } as never, 'code'), fontSize: 20 } as TextElement);
    editor.store.setElements([empty, code]);
    await select(empty.id, code.id);
    const pressed = [...root.querySelectorAll<HTMLButtonElement>('.option-btn')].filter(
      (el) => el.querySelector('.font-sample') && el.getAttribute('aria-pressed') === 'true',
    );
    expect(pressed.map((el) => el.title)).toEqual(['等宽']);
  });
});

describe('the font size control while text is being edited', () => {
  const textarea = (): HTMLTextAreaElement => root.querySelector<HTMLTextAreaElement>('textarea.text-editor')!;

  test('the buttons size the label being edited and leave the edit open', async () => {
    editor.editText(box.id);
    await frame();
    await click(up);
    expect(sizeOf(box.id)).toBe(48);
    expect(editor.store.app.editingId).toBe(box.id);
    expect(textarea()).not.toBeNull();
  });

  test('typing a size does not end the edit of a label, and the keyboard goes back to the label', async () => {
    editor.editText(box.id);
    await frame();
    await type('72');
    expect(editor.store.app.editingId).toBe(box.id);
    expect(sizeOf(box.id)).toBe(72);
    expect(document.activeElement).toBe(textarea());
    expect(input.closest('section')!.hidden).toBe(false);

    await type('999', 'Escape');
    expect(editor.store.app.editingId).toBe(box.id);
    expect(sizeOf(box.id)).toBe(72);
    expect(document.activeElement).toBe(textarea());
  });

  test('a text that is still empty survives a click into the field and takes the size', async () => {
    editor.store.setApp({ selectedIds: new Set(), tool: 'text' });
    editor.createTextAt(300, 900);
    await frame();
    const id = editor.store.app.editingId!;
    focusField();
    await frame();
    expect(editor.store.get(id)).toBeDefined();
    expect(input.closest('aside')!.hidden).toBe(false);

    await type('72');
    expect(sizeOf(id)).toBe(72);
    expect(document.activeElement).toBe(textarea());
    textarea().value = 'hello';
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
    editor.finishEditing();
    const text = editor.store.get(id) as TextElement;
    expect(text.text).toBe('hello');
    expect(text.fontSize).toBe(72);
  });

  test('a label that is still empty keeps its edit and the control', async () => {
    const empty = { ...elements.newShape('rectangle', 100, 600, STYLE as never), width: 300, height: 200 };
    editor.store.setElements([box, empty]);
    editor.editText(empty.id);
    await frame();
    focusField();
    await frame();
    expect(editor.store.app.editingId).toBe(empty.id);
    expect(input.closest('section')!.hidden).toBe(false);
  });

  test('a formula being written is not closed by a click into the field', async () => {
    editor.store.setApp({ selectedIds: new Set(), tool: 'formula' });
    editor.createFormulaAt(300, 900);
    await frame();
    const id = editor.store.app.editingId!;
    const source = root.querySelector<HTMLTextAreaElement>('textarea.formula-input')!;
    source.value = String.raw`\frac{a}{`;
    source.dispatchEvent(new Event('input', { bubbles: true }));
    focusField();
    await frame();
    expect(editor.store.app.editingId).toBe(id);
    expect(root.querySelector('textarea.formula-input')).toBe(source);
    expect(source.value).toBe(String.raw`\frac{a}{`);
    await type('48');
    expect(sizeOf(id)).toBe(48);
    expect(document.activeElement).toBe(source);
  });

  test('moving on to anything else still ends the edit', async () => {
    editor.editText(box.id);
    await frame();
    textarea().dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
    expect(editor.store.app.editingId).toBeNull();
  });

  test('a size chosen before any text is typed is not an undo step of its own', async () => {
    editor.store.setApp({ selectedIds: new Set(), tool: 'text' });
    editor.createTextAt(300, 900);
    await frame();
    const id = editor.store.app.editingId!;
    await click(up);
    textarea().value = 'hello';
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
    editor.finishEditing();
    expect((editor.store.get(id) as TextElement).text).toBe('hello');
    editor.undo();
    // No text without text is left behind.
    expect(editor.store.get(id)).toBeUndefined();
  });

  test('leaving the field without a destination applies the size and gives the keyboard back to the text', async () => {
    editor.editText(box.id);
    await frame();
    typeOnly('72');
    input.blur();
    expect(sizeOf(box.id)).toBe(72);
    expect(editor.store.app.editingId).toBe(box.id);
    expect(document.activeElement).toBe(textarea());
  });

  test('leaving the field for another control ends the edit, as leaving the text for it does', async () => {
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    try {
      editor.editText(box.id);
      await frame();
      textarea().value = 'abc';
      textarea().dispatchEvent(new Event('input', { bubbles: true }));
      typeOnly('72');
      const steps = undoSteps();
      elsewhere.focus();
      await frame();
      expect(editor.store.app.editingId).toBeNull();
      expect(root.querySelector('textarea.text-editor')).toBeNull();
      expect(document.activeElement).toBe(elsewhere);
      const edited = editor.store.get(box.id) as ShapeElement;
      expect(edited.text).toBe('abc');
      expect(edited.fontSize).toBe(72);
      expect([...editor.store.app.selectedIds]).toEqual([box.id]);
      // The text and its size are one step.
      expect(undoSteps()).toBe(steps + 1);
    } finally {
      elsewhere.remove();
    }
  });

  test('a press on the canvas ends the edit with the typed size as part of it', async () => {
    editor.editText(box.id);
    await frame();
    textarea().value = 'abc';
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
    typeOnly('72');
    const steps = undoSteps();
    pressCanvas();
    await frame();
    expect(editor.store.app.editingId).toBeNull();
    expect(root.querySelector('textarea.text-editor')).toBeNull();
    expect(editor.store.get(box.id)).toMatchObject({ text: 'abc', fontSize: 72 });
    expect(undoSteps()).toBe(steps + 1);
    editor.undo();
    expect(editor.store.get(box.id)).toMatchObject({ text: 'ji jsjijijsa', fontSize: 36 });
  });

  test('a new text sized in the field and ended by a press on the canvas is one step', async () => {
    editor.store.setApp({ selectedIds: new Set(), tool: 'text' });
    editor.createTextAt(300, 900);
    await frame();
    const id = editor.store.app.editingId!;
    textarea().value = 'hello';
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
    typeOnly('72');
    const steps = undoSteps();
    pressCanvas();
    await frame();
    expect(editor.store.get(id)).toMatchObject({ text: 'hello', fontSize: 72 });
    expect(undoSteps()).toBe(steps + 1);
    editor.undo();
    expect(editor.store.get(id)).toBeUndefined();
  });

  test('a formula snippet takes the keyboard back to the source and the typed size is applied', async () => {
    editor.store.setApp({ selectedIds: new Set(), tool: 'formula' });
    editor.createFormulaAt(300, 900);
    await frame();
    const id = editor.store.app.editingId!;
    const source = root.querySelector<HTMLTextAreaElement>('textarea.formula-input')!;
    source.value = 'x';
    source.setSelectionRange(1, 1);
    source.dispatchEvent(new Event('input', { bubbles: true }));
    typeOnly('48');
    const snippet = root.querySelector<HTMLButtonElement>('.formula-snippet')!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    snippet.dispatchEvent(down);
    // The press itself moves no focus, as for every button.
    expect(down.defaultPrevented).toBe(true);
    snippet.click();
    await frame();
    expect(document.activeElement).toBe(source);
    expect(editor.store.app.editingId).toBe(id);
    expect(source.value.startsWith('x')).toBe(true);
    expect(source.value.length).toBeGreaterThan(1);
    expect(source.selectionStart).toBe(source.value.length);
    expect(sizeOf(id)).toBe(48);
    expect(input.value).toBe('48');
  });

  test('going back from the field to the text keeps the edit', async () => {
    editor.editText(box.id);
    await frame();
    typeOnly('72');
    textarea().focus();
    await frame();
    expect(editor.store.app.editingId).toBe(box.id);
    expect(sizeOf(box.id)).toBe(72);
    expect(document.activeElement).toBe(textarea());
  });

  test('a size typed for the text being edited does not go to what the next tool draws', async () => {
    setDefaultSize(36);
    editor.editText(box.id);
    await frame();
    typeOnly('72');
    await click(button('矩形'));
    expect(editor.store.app.editingId).toBeNull();
    expect(input.value).toBe('36');
    input.blur();
    expect(sizeOf(box.id)).toBe(36);
    expect(editor.store.app.current.fontSize).toBe(36);
  });

  for (const [name, change, expected] of [
    [
      'the opacity slider',
      () => {
        const slider = root.querySelector<HTMLInputElement>('input.slider')!;
        slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        slider.value = '50';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
      },
      { opacity: 50 },
    ],
    [
      'the colour picker',
      () => {
        const picker = root.querySelector<HTMLInputElement>('input[type=color]')!;
        picker.value = '#ff0000';
        picker.dispatchEvent(new Event('input', { bubbles: true }));
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      },
      { strokeColor: '#ff0000' },
    ],
  ] as const) {
    test(`${name} used before any text is typed is not an undo step of its own`, async () => {
      editor.store.setApp({ selectedIds: new Set(), tool: 'text' });
      editor.createTextAt(300, 900);
      await frame();
      const id = editor.store.app.editingId!;
      const steps = undoSteps();
      focusField();
      await frame();
      change();
      expect(editor.store.app.editingId).toBe(id);
      expect(editor.store.get(id)).toMatchObject(expected);
      expect(undoSteps()).toBe(steps);

      press('Enter');
      textarea().value = 'hello';
      textarea().dispatchEvent(new Event('input', { bubbles: true }));
      editor.finishEditing();
      expect(editor.store.get(id)).toMatchObject({ text: 'hello', ...expected });
      expect(undoSteps()).toBe(steps + 1);
      editor.undo();
      // No text without text is left behind.
      expect(editor.store.get(id)).toBeUndefined();
    });

    test(`${name} used while a label is edited is part of that edit`, async () => {
      editor.editText(box.id);
      await frame();
      const steps = undoSteps();
      textarea().value = 'half';
      textarea().dispatchEvent(new Event('input', { bubbles: true }));
      focusField();
      change();
      expect(undoSteps()).toBe(steps);
      editor.finishEditing();
      expect(editor.store.get(box.id)).toMatchObject({ text: 'half', ...expected });
      expect(undoSteps()).toBe(steps + 1);
      editor.undo();
      expect(editor.store.get(box.id)).toMatchObject({ text: 'ji jsjijijsa', opacity: 100, strokeColor: '#1e1e1e' });
    });

    test(`${name} is an undo step when nothing is being edited`, async () => {
      const steps = undoSteps();
      change();
      expect(editor.store.get(box.id)).toMatchObject(expected);
      expect(undoSteps()).toBe(steps + 1);
    });
  }
});

describe('changing the size of rotated text', () => {
  /** Where the point at shares `fx`, `fy` of the box is on the canvas. */
  function place(el: TextElement | FormulaElement, fx: number, fy: number): number[] {
    const [cx, cy] = [el.x + el.width / 2, el.y + el.height / 2];
    const [dx, dy] = [el.x + fx * el.width - cx, el.y + fy * el.height - cy];
    const [cos, sin] = [Math.cos(el.angle), Math.sin(el.angle)];
    return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
  }

  for (const [textAlign, share] of [
    ['left', 0],
    ['center', 0.5],
    ['right', 1],
  ] as const) {
    test(`${textAlign}-aligned text keeps the edge it is aligned to where it is`, async () => {
      const turned = { ...elements.fitTextSize({ ...elements.newText(100, 600, { ...STYLE, textAlign } as never, 'hello world'), fontSize: 20 } as TextElement), angle: Math.PI / 2 };
      const flat = elements.fitTextSize({ ...elements.newText(100, 900, { ...STYLE, textAlign } as never, 'hello world'), fontSize: 20 } as TextElement);
      editor.store.setElements([turned, flat]);
      await select(turned.id, flat.id);
      await type('160');
      for (const before of [turned, flat]) {
        const after = editor.store.get(before.id) as TextElement;
        expect(after.fontSize).toBe(160);
        const [x, y] = place(before, share, 0);
        const [nx, ny] = place(after, share, 0);
        expect(nx).toBeCloseTo(x);
        expect(ny).toBeCloseTo(y);
      }
    });
  }

  test('a rotated formula keeps its corner where it is', async () => {
    const formula = { ...elements.fitFormulaSize(elements.newFormula(100, 800, { ...STYLE, fontSize: 20 } as never, 'x^2 + y^2')), angle: 0.7 };
    editor.store.setElements([formula]);
    await select(formula.id);
    await type('60');
    const after = editor.store.get(formula.id) as FormulaElement;
    expect(after.width).toBeGreaterThan(formula.width);
    const [x, y] = place(formula, 0, 0);
    const [nx, ny] = place(after, 0, 0);
    expect(nx).toBeCloseTo(x);
    expect(ny).toBeCloseTo(y);
  });
});
