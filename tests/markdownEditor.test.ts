// @vitest-environment happy-dom
/**
 * Writing a Markdown note: the panel its source is typed into, docked at the
 * right edge of the window while the canvas beside it shows the note. What
 * is typed and what the panel's buttons put in, how an edit begins and ends,
 * the panel's place in the app, its width and the edge that sets it, the
 * room it takes from the canvas or leaves it, and the note kept in view
 * beside it.
 *
 * happy-dom lays nothing out: a window is as wide as `window.innerWidth`
 * says (`resizeWindow`), the stage as large as a test states (`stageSize`),
 * and the workspace sidebar takes what a test says it does (`sidebarTakes`).
 */

import { beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import type { CurrentStyle, LinearElement, MarkdownElement, SceneElement } from '../src/types';

type Elements = typeof import('../src/elements');
type EditorModule = typeof import('../src/editor');
type Editor = InstanceType<EditorModule['Editor']>;
type MarkdownEditorModule = typeof import('../src/markdownEditor');
type MarkdownEditor = InstanceType<MarkdownEditorModule['MarkdownEditor']>;

let elements: Elements;
let bindings: typeof import('../src/bindings');
let editor: Editor;
let root: HTMLElement;
let stage: HTMLElement;

/** How wide the window is, and how large the stage beside an open panel, until a test says otherwise. */
const WINDOW_WIDTH = 1600;
const STAGE_WIDTH = 1200;
const STAGE_HEIGHT = 900;
/** Where the panel keeps its width between launches. */
const WIDTH_KEY = 'inkboard:note-panel:v1';

/**
 * Canvas stand-in: every character is half the font size wide, whatever the
 * font, so a note has a size that can be reckoned with.
 */
function fakeContext(): object {
  const state: Record<string | symbol, unknown> = {
    font: '10px sans-serif',
    globalAlpha: 1,
    measureText: (line: string) => {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10);
      return { width: [...line].length * size * 0.5 };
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

/** Makes the window `width` pixels wide, for code that asks. */
function setWindowWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
}

/** The user makes the window `width` pixels wide. */
function resizeWindow(width: number): void {
  setWindowWidth(width);
  window.dispatchEvent(new Event('resize'));
}

/** States how large the stage is: what is left of the window beside the panel, or under one that floats. */
function stageSize(width: number, height: number): void {
  Object.defineProperties(stage, {
    clientWidth: { value: width, configurable: true },
    clientHeight: { value: height, configurable: true },
  });
}

/** How much of the window the workspace sidebar takes, as a test last stated it. */
let sidebarWidth = 0;

/** States how much of the window the workspace sidebar takes: the stage begins where the sidebar ends. */
function sidebarTakes(width: number): void {
  sidebarWidth = width;
  stage.getBoundingClientRect = () => new DOMRect(width, 0, stage.clientWidth, stage.clientHeight);
}

beforeAll(async () => {
  HTMLCanvasElement.prototype.getContext = fakeContext as never;
  (globalThis as { Path2D?: unknown }).Path2D ??= class {};
  Object.defineProperty(document, 'fonts', { value: { load: () => Promise.resolve([]) }, configurable: true });
  elements = await import('../src/elements');
  bindings = await import('../src/bindings');
  const { Editor } = await import('../src/editor');
  const { mountUI } = await import('../src/ui');
  const { attachPointer } = await import('../src/pointer');
  const { attachKeyboard } = await import('../src/keyboard');

  root = document.createElement('div');
  stage = document.createElement('div');
  root.append(stage);
  document.body.append(root);
  setWindowWidth(WINDOW_WIDTH);
  stageSize(STAGE_WIDTH, STAGE_HEIGHT);
  editor = new Editor(stage);
  const ui = mountUI(root, editor, () => undefined);
  attachKeyboard(editor, attachPointer(editor, ui), ui, (command) => void commandsRun.push(command));
});

/** The commands of the app that keys have run since the test began. */
let commandsRun: string[] = [];
beforeEach(() => {
  commandsRun = [];
});

const STYLE: CurrentStyle = {
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'hachure',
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

/** The interface follows the editor once per drawn frame: waits for the next one. */
const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

const note = (source: string, x = 100, y = 100): MarkdownElement => elements.newMarkdown(x, y, STYLE, source);
const get = <T extends SceneElement>(el: T): T => editor.store.get(el.id) as T;
const notes = (): MarkdownElement[] => editor.store.elements.filter((el): el is MarkdownElement => el.type === 'markdown');

/** Starts a test from this drawing, with nothing selected and an empty history. */
async function start(drawing: SceneElement[] = []): Promise<void> {
  editor.finishEditing();
  document.querySelector('.toast')?.remove();
  editor.store.setElements(drawing);
  editor.store.setApp({ selectedIds: new Set(), tool: 'selection', editingId: null, current: { ...STYLE }, scrollX: 0, scrollY: 0, zoom: 1, theme: 'light' });
  editor.history.reset();
  await frame();
}

/** Starts a test from a drawing of one note, with its panel open. */
async function open(source = 'text'): Promise<MarkdownElement> {
  const el = note(source);
  await start([el]);
  editor.editText(el.id);
  return el;
}

beforeEach(async () => {
  await start();
  // Nothing is remembered from the test before, the window and the stage are their usual size, and the sidebar is hidden.
  localStorage.clear();
  setWindowWidth(WINDOW_WIDTH);
  stageSize(STAGE_WIDTH, STAGE_HEIGHT);
  sidebarTakes(0);
});

// -------------------------------------------------------------------- the page

/** The panel a note's source is written in, while one is open. */
const panel = (): HTMLElement | null => root.querySelector<HTMLElement>('.note-panel');
/** The source box of the note being edited. */
const sourceBox = (): HTMLTextAreaElement => root.querySelector<HTMLTextAreaElement>('.markdown-input')!;
/** The button of the panel's header that finishes the edit. */
const doneButton = (): HTMLButtonElement => root.querySelector<HTMLButtonElement>('.note-panel header button')!;
/** The button above the source box that puts in what `title` names. */
const snippet = (title: string): HTMLButtonElement =>
  [...root.querySelectorAll<HTMLButtonElement>('.markdown-snippet')].find((button) => button.title === title)!;
const status = (): string | null => root.querySelector('.markdown-status')!.textContent;
/** The panel's left edge, which is dragged to change its width. */
const edge = (): HTMLElement => root.querySelector<HTMLElement>('.note-panel [role="separator"]')!;
/** What the edge says of the width: the narrowest, the present one and the widest. */
const says = (el: Element): (string | null)[] => ['aria-valuemin', 'aria-valuenow', 'aria-valuemax'].map((name) => el.getAttribute(name));
/** How wide the panel is, as the app's root tells the style sheet. Empty when it tells nothing. */
const width = (): string => root.style.getPropertyValue('--note-width');
/** What is kept of the width for the next launch. */
const remembered = (): unknown => JSON.parse(localStorage.getItem(WIDTH_KEY) ?? 'null');
const editing = (): string | null => editor.store.app.editingId;
/** Whether the panel lies over the canvas rather than beside it, as the app's root tells the style sheet. */
const floating = (): boolean => root.classList.contains('note-floating');
/** How much of the window is left to the controls over the canvas: what the sidebar and a docked panel do not take. */
const controlsRoom = (): number => window.innerWidth - sidebarWidth - (floating() ? 0 : parseFloat(width()));

/** Where a note is on the stage, in screen pixels: its left, top, right and bottom. */
function onScreen(el: MarkdownElement): number[] {
  const { scrollX, scrollY, zoom } = editor.store.app;
  const [x1, y1, x2, y2] = elements.elementBounds(get(el));
  return [(x1 + scrollX) * zoom, (y1 + scrollY) * zoom, (x2 + scrollX) * zoom, (y2 + scrollY) * zoom];
}

/** How far the view is scrolled. */
const scroll = (): number[] => [editor.store.app.scrollX, editor.store.app.scrollY];

// -------------------------------------------------------------------- gestures

/** Types into the source box: what it holds is now `content`, with the cursor at its end. */
function type(content: string): void {
  const box = sourceBox();
  box.value = content;
  box.setSelectionRange(content.length, content.length);
  box.dispatchEvent(new Event('input'));
}

/** Presses a key in the source box. Returns whether the box took it for itself (the default was prevented). */
function press(key: string, modifiers: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
  sourceBox().dispatchEvent(event);
  return event.defaultPrevented;
}

/** Presses a key on whatever has the keyboard, and returns the event to see what became of it. */
function pressFocused(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
}

/** Collects the keys that get as far as `window`, where the canvas listens for its shortcuts. */
function keysReachingWindow(): string[] {
  const keys: string[] = [];
  const listener = (event: KeyboardEvent) => void keys.push(event.key);
  window.addEventListener('keydown', listener);
  onTestFinished(() => window.removeEventListener('keydown', listener));
  return keys;
}

/**
 * Presses the mouse button on `target`. Unless a handler prevents it, the
 * keyboard moves as in a browser: to the nearest element around the target
 * that can have it, or away from whatever had it. Returns the `mousedown`
 * event.
 */
function mouseDown(target: Element, init: PointerEventInit = {}): MouseEvent {
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, ...init }));
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1, ...init });
  target.dispatchEvent(event);
  if (!event.defaultPrevented) {
    const focusable = target.closest<HTMLElement>('input, textarea, button, [tabindex]');
    if (focusable) focusable.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  return event;
}

/**
 * Moves the mouse with its button down. `target` is what the press was on
 * and has captured the pointer: the moves arrive there, wherever the pointer
 * goes.
 */
function mouseMove(target: Element, init: PointerEventInit = {}): void {
  target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, ...init }));
}

/** Releases the mouse button on `target`, completing a click begun with `mouseDown`. */
function mouseUp(target: Element, init: PointerEventInit = {}): void {
  target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, ...init }));
}

/** A whole click: press and release on the same element. Returns the `mousedown` event. */
function click(target: Element, init: PointerEventInit = {}): MouseEvent {
  const down = mouseDown(target, init);
  mouseUp(target, init);
  return down;
}

/** Two clicks in quick succession on the same spot. */
function doubleClick(target: Element): void {
  click(target);
  click(target, { detail: 2 });
  target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
}

/** A whole drag along the window: a press on `target` at `fromX`, a move to `toX`, and the release there. */
function drag(target: Element, fromX: number, toX: number): void {
  mouseDown(target, { clientX: fromX });
  mouseMove(target, { clientX: toX });
  mouseUp(target, { clientX: toX });
}

/** A click on the canvas, at a point of the window. */
function clickCanvas(clientX: number, clientY: number): void {
  const canvas = editor.overlayCanvas;
  canvas.setPointerCapture = () => undefined;
  canvas.releasePointerCapture = () => undefined;
  canvas.hasPointerCapture = () => false;
  const at = { clientX, clientY, button: 0, pointerId: 1, isPrimary: true, bubbles: true, cancelable: true };
  canvas.dispatchEvent(new PointerEvent('pointerdown', at));
  canvas.dispatchEvent(new PointerEvent('pointerup', at));
}

/** The clipboard events, fired at `target` as a browser fires them; returns them to see what became of them. */
function clipboard(target: Element): Event[] {
  return ['copy', 'cut', 'paste'].map((kind) => {
    const event = new Event(kind, { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  });
}

/** Collects the clipboard events that get as far as the document, where the canvas listens for them. */
function clipboardReachingCanvas(): string[] {
  const seen: string[] = [];
  const listener = (event: Event) => void seen.push(event.type);
  for (const kind of ['copy', 'cut', 'paste']) document.addEventListener(kind, listener);
  onTestFinished(() => {
    for (const kind of ['copy', 'cut', 'paste']) document.removeEventListener(kind, listener);
  });
  return seen;
}

const refuse = (): never => {
  throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
};

/** Makes `localStorage` refuse to be read or written, as one that is turned off does. */
function breakStorage(): void {
  vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse });
  onTestFinished(() => void vi.unstubAllGlobals());
}

/** Makes `localStorage` refuse to be written, as one that is full does: what it holds can still be read. */
function fillStorage(): void {
  const storage = localStorage;
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.getItem(key), setItem: refuse, removeItem: refuse, clear: refuse });
  onTestFinished(() => void vi.unstubAllGlobals());
}

/**
 * Stands in for the browser's watch on the size of elements, which never
 * reports here: says what is being watched, and tells the watchers of a
 * change.
 */
function sizeWatch(): { watched(): Element[]; report(): void } {
  interface Watch {
    callback: () => void;
    targets: Element[];
  }
  const watches = new Set<Watch>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly watch: Watch;
      constructor(callback: () => void) {
        this.watch = { callback, targets: [] };
      }
      observe(target: Element): void {
        this.watch.targets.push(target);
        watches.add(this.watch);
      }
      disconnect(): void {
        watches.delete(this.watch);
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  return {
    watched: () => [...watches].flatMap((watch) => watch.targets),
    report: () => [...watches].forEach((watch) => watch.callback()),
  };
}

/**
 * A note panel of its own on the editor of these tests, as the app has one
 * after a launch: it knows nothing of the tests before. Closed again when the
 * test is over.
 */
async function launchPanel(): Promise<MarkdownEditor> {
  const { MarkdownEditor } = await import('../src/markdownEditor');
  const launched = new MarkdownEditor(editor, document.createElement('div'));
  onTestFinished(() => launched.finish());
  return launched;
}

/**
 * A note panel of the app as it is on another platform (`navigator.platform`),
 * working on the editor of these tests. Closed again when the test is over.
 */
async function panelOn(platform: 'MacIntel' | 'Win32'): Promise<MarkdownEditor> {
  Object.defineProperty(navigator, 'platform', { value: platform, configurable: true });
  vi.resetModules();
  const { MarkdownEditor } = await import('../src/markdownEditor');
  const other = new MarkdownEditor(editor, document.createElement('div'));
  onTestFinished(() => {
    other.finish();
    Reflect.deleteProperty(navigator, 'platform');
    vi.resetModules();
  });
  return other;
}

// ---------------------------------------------------------------- style sheets

/** A media query of a style sheet, with the rules it holds. */
const MEDIA_QUERY = /@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g;

/**
 * The text of one of the app's style sheets, without its comments. Read from
 * the disk: the test runner hands style sheets over empty, and Node's types
 * are not among the project's.
 */
async function styleSheet(name: string): Promise<string> {
  const { readFileSync }: { readFileSync(path: string, encoding: 'utf8'): string } = await import(/* @vite-ignore */ `node:${'fs'}`);
  const folder = decodeURIComponent(import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, ''));
  return readFileSync(`${folder}../src/${name}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

/** What a style sheet declares for exactly `selector` in any window, later rules over earlier ones. */
function declared(sheet: string, selector: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, selectors, body] of sheet.replace(MEDIA_QUERY, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selectors.trim().replace(/\s+/g, ' ') !== selector) continue;
    for (const declaration of body.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon > 0) found[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim();
    }
  }
  return found;
}

/**
 * How wide the controls over the canvas have to have it, by the style
 * sheets: the toolbar, which is centred, clear of the buttons that stand
 * furthest in from an edge of the window. Those are the two at the left
 * while the workspace sidebar is hidden.
 */
async function controlsNeed(): Promise<number> {
  const styles = await styleSheet('styles.css');
  const px = (value: string | undefined): number => parseFloat(value ?? '');
  const toolbar = root.querySelector('.toolbar')!;
  const bar = declared(styles, '.toolbar');
  const divider = declared(styles, '.divider');
  const toolbarWidth =
    toolbar.querySelectorAll('.tool-btn').length * px(declared(styles, '.tool-btn').width) +
    toolbar.querySelectorAll('.divider').length * (px(divider.width) + 2 * px(divider.margin?.split(' ')[1])) +
    (toolbar.children.length - 1) * px(bar.gap) +
    2 * px(bar.padding) +
    2 * px(declared(styles, '.island').border);
  const menuButton = { ...declared(styles, '.menu-btn'), ...declared(await styleSheet('sidebar.css'), '#app:not(.sidebar-open) .menu-btn') };
  return toolbarWidth + 2 * (px(menuButton.left) + px(menuButton.width));
}

// --------------------------------------------------------------------- writing

describe('writing a note', () => {
  test('double click, or Enter on a selected note, opens it again', async () => {
    const el = note('again');
    await start([el]);
    editor.overlayCanvas.dispatchEvent(new MouseEvent('dblclick', { clientX: el.x + 20, clientY: el.y + 20, bubbles: true }));
    expect(editing()).toBe(el.id);
    expect(sourceBox().value).toBe('again');
    editor.finishEditing();
    editor.store.setApp({ selectedIds: new Set([el.id]) });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(editing()).toBe(el.id);
    expect(panel()).not.toBeNull();
  });

  test('the Markdown tool is on the M key, and a click with it starts a note with its panel open', async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
    expect(editor.store.app.tool).toBe('markdown');
    clickCanvas(300, 200);
    expect(notes()).toHaveLength(1);
    const [el] = notes();
    expect([el.x, el.y]).toEqual(editor.toScene(300, 200));
    expect(editing()).toBe(el.id);
    expect(sourceBox()).not.toBeNull();
    // The keyboard is in the box, with the cursor after what is there.
    expect(document.activeElement).toBe(sourceBox());
    // The tool has done its job: the next click selects again.
    expect(editor.store.app.tool).toBe('selection');
  });

  test('what is typed shows on the canvas at once, and closing the panel makes it one step', async () => {
    editor.createMarkdownAt(50, 60);
    const [el] = notes();
    type('# Title');
    expect(get(el).source).toBe('# Title');
    type('# Title\n\nand a body');
    expect(get(el).source).toBe('# Title\n\nand a body');
    expect(get(el).height).toBeGreaterThan(el.height);
    expect(editor.history.canUndo).toBe(false);

    expect(press('Escape')).toBe(true);
    expect(root.querySelector('.markdown-input')).toBeNull();
    expect(panel()).toBeNull();
    expect(editing()).toBeNull();
    expect([...editor.store.app.selectedIds]).toEqual([el.id]);
    editor.undo();
    expect(notes()).toHaveLength(0);
    expect(editor.history.canUndo).toBe(false);
    editor.redo();
    expect(notes()[0].source).toBe('# Title\n\nand a body');
  });

  test('a note left empty is taken away again, with nothing to undo', async () => {
    editor.createMarkdownAt(50, 60);
    type('   \n');
    press('Enter', { metaKey: true });
    expect(notes()).toHaveLength(0);
    expect(panel()).toBeNull();
    expect(editor.history.canUndo).toBe(false);
  });

  test('a note opened and closed as it was is the same note, with nothing to undo', async () => {
    const el = await open('unchanged');
    expect(sourceBox().value).toBe('unchanged');
    editor.finishEditing();
    expect(get(el)).toBe(el);
    expect(editor.history.canUndo).toBe(false);
  });

  test('blank space left at the end of a note is not kept', async () => {
    const el = await open('kept');
    type('kept, and more \n\n  ');
    expect(get(el).source).toBe('kept, and more \n\n  ');
    editor.finishEditing();
    expect(get(el).source).toBe('kept, and more');
  });

  test('a note that ends as it began is the same note with nothing to undo, whatever was typed meanwhile', async () => {
    const el = await open('text');
    type('text!');
    expect(get(el)).not.toBe(el);
    type('text');
    press('Escape');
    expect(get(el)).toBe(el);
    expect(editor.history.canUndo).toBe(false);
    expect(editor.history.canRedo).toBe(false);

    // Blank space typed after it is not kept, which leaves the note what it was.
    editor.editText(el.id);
    type('text\n\n  ');
    editor.finishEditing();
    expect(get(el)).toBe(el);
    expect(editor.history.canUndo).toBe(false);
    expect([...editor.store.app.selectedIds]).toEqual([el.id]);

    // So does a note emptied and written again.
    editor.editText(el.id);
    type('');
    type('text');
    press('Enter', { ctrlKey: true });
    expect(get(el)).toBe(el);
    expect(editor.history.canUndo).toBe(false);
  });

  test('a note whose source ends in blank space keeps it, opened and closed as it was', async () => {
    const el = await open('text\n');
    expect(sourceBox().value).toBe('text\n');
    editor.finishEditing();
    expect(get(el)).toBe(el);
    expect(get(el).source).toBe('text\n');
    expect(editor.history.canUndo).toBe(false);

    // Written on and back to what it was, blank end or none, it is the note it was.
    editor.editText(el.id);
    type('text, and more');
    type('text');
    editor.finishEditing();
    expect(get(el)).toBe(el);
    expect(editor.history.canUndo).toBe(false);

    // Once it is another text, it loses the blank end as any note does.
    editor.editText(el.id);
    type('text, changed\n');
    editor.finishEditing();
    expect(get(el).source).toBe('text, changed');
    expect(editor.history.canUndo).toBe(true);
  });

  test('the arrows attached to a note that ends as it began are what they were, too', async () => {
    const el = note('text');
    // An arrow coming up to the middle of the note from below.
    const loose: LinearElement = {
      ...elements.newLinear('arrow', el.x + 260, el.y + 600, STYLE),
      width: 0,
      height: 300,
      points: [
        [0, 0],
        [0, -300],
      ],
      endBinding: { elementId: el.id, ax: 0.5, ay: 0.5 },
    };
    await start(bindings.rebindArrows([el, loose]) as SceneElement[]);
    const arrow = editor.store.elements[1];
    editor.editText(el.id);
    // The note grows downwards, and the arrow follows its edge.
    type(Array(12).fill('a line').join('\n\n'));
    expect(get(arrow)).not.toBe(arrow);
    type('text');
    editor.finishEditing();
    expect(get(el)).toBe(el);
    expect(get(arrow)).toBe(arrow);
    expect(editor.history.canUndo).toBe(false);
  });

  test('what else was done to the note during an edit that left its text as it was is a step all the same', async () => {
    const el = await open('text');
    type('text!');
    // The style panel works on the note being written.
    editor.applyStyle({ opacity: 60 });
    type('text');
    editor.finishEditing();
    expect(get(el).source).toBe('text');
    expect(get(el).opacity).toBe(60);
    expect(editor.history.canUndo).toBe(true);
    editor.undo();
    expect(get(el)).toBe(el);
    expect(editor.history.canUndo).toBe(false);

    // Also with nothing typed at all.
    editor.redo();
    const faint = get(el);
    editor.editText(el.id);
    editor.applyStyle({ opacity: 30 });
    editor.finishEditing();
    expect(get(el).opacity).toBe(30);
    editor.undo();
    expect(get(el)).toBe(faint);

    // The text that was left as it was is left as it was to the letter, a blank end included.
    const blank = await open('text\n');
    type('text\n\n');
    editor.applyStyle({ opacity: 60 });
    editor.finishEditing();
    expect(get(blank).source).toBe('text\n');
    expect(get(blank).opacity).toBe(60);
  });

  test('Enter is a new line; with Ctrl or Cmd it finishes', async () => {
    await open();
    expect(press('Enter')).toBe(false);
    expect(root.querySelector('.markdown-input')).not.toBeNull();
    expect(press('Enter', { ctrlKey: true })).toBe(true);
    expect(root.querySelector('.markdown-input')).toBeNull();
  });

  test('keys typed in the source box are text, not shortcuts of the canvas', async () => {
    await open();
    const keys = keysReachingWindow();
    sourceBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }));
    expect(editor.store.app.tool).toBe('selection');
    sourceBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    expect(notes()).toHaveLength(1);
    expect(keys).toEqual([]);
  });

  test('while an input method is composing, the keys are its own', async () => {
    const el = await open();
    type('- item');
    // Escape drops the candidates, Enter takes one, Tab moves among them: none of that is for the panel.
    for (const key of ['Escape', 'Enter', 'Tab']) expect(press(key, { isComposing: true })).toBe(false);
    expect(sourceBox().value).toBe('- item');
    expect(editing()).toBe(el.id);
  });

  test('the edit ends when the keyboard leaves the box, unless for a control that keeps text open', async () => {
    const el = await open();
    const field = document.createElement('input');
    field.setAttribute('data-keeps-editing', '');
    const elsewhere = document.createElement('input');
    root.append(field, elsewhere);
    onTestFinished(() => {
      field.remove();
      elsewhere.remove();
    });

    field.focus();
    expect(editing()).toBe(el.id);
    expect(panel()).not.toBeNull();
    // The editor gives the keyboard back to the box, as it does once a font size has been typed.
    expect(editor.resumeEditing()).toBe(true);
    expect(document.activeElement).toBe(sourceBox());
    expect(editor.isEditingBox(sourceBox())).toBe(true);

    type('left behind');
    elsewhere.focus();
    expect(panel()).toBeNull();
    expect(editing()).toBeNull();
    expect(get(el).source).toBe('left behind');
    expect(editor.resumeEditing()).toBe(false);

    // So does it when the keyboard goes nowhere at all.
    editor.editText(el.id);
    sourceBox().blur();
    expect(panel()).toBeNull();
  });

  test('Tab moves text in by two spaces, and whole lines when several are selected; Shift+Tab moves them back', async () => {
    const el = await open();
    type('a');
    expect(press('Tab')).toBe(true);
    expect(sourceBox().value).toBe('a  ');
    type('one\ntwo');
    sourceBox().setSelectionRange(1, 6);
    press('Tab');
    expect(sourceBox().value).toBe('  one\n  two');
    expect(get(el).source).toBe('  one\n  two');
    sourceBox().setSelectionRange(0, sourceBox().value.length);
    press('Tab', { shiftKey: true });
    expect(sourceBox().value).toBe('one\ntwo');
  });

  test('Enter in a list item starts the next one, and ends the list in an item still empty', async () => {
    await open();
    type('- one');
    expect(press('Enter')).toBe(true);
    expect(sourceBox().value).toBe('- one\n- ');
    expect(press('Enter')).toBe(true);
    expect(sourceBox().value).toBe('- one\n');

    type('  7. seven');
    press('Enter');
    expect(sourceBox().value).toBe('  7. seven\n  8. ');
    type('- [x] done');
    press('Enter');
    expect(sourceBox().value).toBe('- [x] done\n- [ ] ');
    // Not a list item: Enter is left to the box.
    type('plain - text');
    expect(press('Enter')).toBe(false);
  });

  test('Shift+Tab moves the line of the cursor out and leaves the cursor a cursor', async () => {
    await open();
    type('- a\n  - b\n  - ');
    press('Tab', { shiftKey: true });
    expect(sourceBox().value).toBe('- a\n  - b\n- ');
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([12, 12]);
    // From anywhere in the line, the whole indentation step goes.
    type('    item');
    sourceBox().setSelectionRange(1, 1);
    press('Tab', { shiftKey: true });
    expect(sourceBox().value).toBe('  item');
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([0, 0]);
    // A line without indentation stays as it is, cursor included.
    type('plain line');
    press('Tab', { shiftKey: true });
    expect(sourceBox().value).toBe('plain line');
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([10, 10]);
  });

  test('Tab and Shift+Tab move whole lines, whichever part of them is selected', async () => {
    await open();
    type('  one\n  two');
    // From inside the first line to inside the indentation of the second.
    sourceBox().setSelectionRange(3, 7);
    press('Tab', { shiftKey: true });
    expect(sourceBox().value).toBe('one\ntwo');
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([1, 4]);
    // A line taken with its line break: the line below, only touched at its start, stays.
    type('first\nsecond\nthird');
    sourceBox().setSelectionRange(0, 6);
    press('Tab');
    expect(sourceBox().value).toBe('  first\nsecond\nthird');
    // Empty lines are not given spaces to carry.
    type('a\n\nb');
    sourceBox().setSelectionRange(0, 4);
    press('Tab');
    expect(sourceBox().value).toBe('  a\n\n  b');
  });

  test('Enter before the text of an item makes room for one above it, rather than taking its bullet away', async () => {
    await open();
    type('- one\n- two');
    sourceBox().setSelectionRange(8, 8);
    expect(press('Enter')).toBe(true);
    expect(sourceBox().value).toBe('- one\n- \n- two');
    type('1. first\n2. second');
    sourceBox().setSelectionRange(12, 12);
    press('Enter');
    expect(sourceBox().value).toBe('1. first\n2. \n3. second');
    // Only spaces after the cursor: the item is empty all the same.
    type('- one\n-   ');
    sourceBox().setSelectionRange(8, 8);
    press('Enter');
    expect(sourceBox().value).toBe('- one\n');
  });

  test('a code block or a table put in mid-line stands on lines of its own, before and after', async () => {
    await open();
    type('before after\n\nnext paragraph');
    sourceBox().setSelectionRange(6, 6);
    snippet('代码块').click();
    expect(sourceBox().value).toBe('before\n```\n\n```\n after\n\nnext paragraph');
    type('aa bb cc');
    sourceBox().setSelectionRange(3, 5);
    snippet('代码块').click();
    expect(sourceBox().value).toBe('aa \n```\nbb\n```\n cc');
    type('before after');
    sourceBox().setSelectionRange(6, 6);
    snippet('表格').click();
    expect(sourceBox().value).toBe('before\n\n| 列一 | 列二 |\n| --- | --- |\n| 内容 |  |\n\n after');
  });

  test('a table put in next to text is kept apart from it by blank lines: what follows is no row of it', async () => {
    const { parseMarkdown } = await import('../src/markdown');
    const TABLE = '| 列一 | 列二 |\n| --- | --- |\n| 内容 |  |';
    /** What the source is read as, block by block. */
    const blocks = (): string[] => parseMarkdown(sourceBox().value).map((block) => (block.type === 'table' ? `table of ${block.rows.length}` : block.type));
    await open();
    // At the end of a line, with a line of text right below.
    type('above\nbelow');
    sourceBox().setSelectionRange(5, 5);
    snippet('表格').click();
    expect(sourceBox().value).toBe(`above\n\n${TABLE}\n\nbelow`);
    expect(blocks()).toEqual(['paragraph', 'table of 1', 'paragraph']);
    // On an empty line right under a list item, which would otherwise take the table's lines for its own text.
    type('- item\n\ntext');
    sourceBox().setSelectionRange(7, 7);
    snippet('表格').click();
    expect(sourceBox().value).toBe(`- item\n\n${TABLE}\n\ntext`);
    expect(blocks()).toEqual(['list', 'table of 1', 'paragraph']);
    type('- item\n');
    snippet('表格').click();
    expect(sourceBox().value).toBe(`- item\n\n${TABLE}`);
    expect(blocks()).toEqual(['list', 'table of 1']);
    // Where blank lines are there already, none are added; nor at the two ends of the source.
    type('above\n\n\n\nbelow');
    sourceBox().setSelectionRange(7, 7);
    snippet('表格').click();
    expect(sourceBox().value).toBe(`above\n\n${TABLE}\n\nbelow`);
    type('');
    snippet('表格').click();
    expect(sourceBox().value).toBe(TABLE);
    // Blank space left of the cursor is not text to keep apart from; a code block needs no blank lines at all.
    type('above\n  ');
    snippet('表格').click();
    expect(sourceBox().value).toBe(`above\n  \n${TABLE}`);
    type('above\nbelow');
    sourceBox().setSelectionRange(5, 5);
    snippet('代码块').click();
    expect(sourceBox().value).toBe('above\n```\n\n```\nbelow');
  });

  test('whole lines selected with the break that ends them go onto lines of their own without it', async () => {
    await open();
    type('a\nline\nnext');
    sourceBox().setSelectionRange(2, 7);
    snippet('代码块').click();
    expect(sourceBox().value).toBe('a\n```\nline\n```\nnext');
    // The lines stay selected, without the break.
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([6, 10]);
    type('one\ntwo\n');
    sourceBox().setSelectionRange(0, 8);
    snippet('代码块').click();
    expect(sourceBox().value).toBe('```\none\ntwo\n```\n');
    type('cell\nafter');
    sourceBox().setSelectionRange(0, 5);
    snippet('表格').click();
    expect(sourceBox().value).toBe('| 列一 | 列二 |\n| --- | --- |\n| cell |  |\n\nafter');
    // A break selected by itself is no line: the button works at the end of the line it ends.
    type('a\nb');
    sourceBox().setSelectionRange(1, 2);
    snippet('代码块').click();
    expect(sourceBox().value).toBe('a\n```\n\n```\nb');
    // Marks that go around text take the selection as it is, break and all.
    type('a\nb');
    sourceBox().setSelectionRange(0, 2);
    snippet('行内代码').click();
    expect(sourceBox().value).toBe('`a\n`b');
  });

  test('bold, italic and struck text leave the blank at the ends of the selection outside their marks', async () => {
    const { parseMarkdown } = await import('../src/markdown');
    /** The kinds of inline content the first paragraph of the source is read as. */
    const inlines = (): string[] => {
      const [block] = parseMarkdown(sourceBox().value);
      return block.type === 'paragraph' ? block.children.map((inline) => inline.type) : [block.type];
    };
    await open();
    // A word taken with the space after it, as a loose drag takes it.
    type('word rest');
    sourceBox().setSelectionRange(0, 5);
    snippet('粗体').click();
    expect(sourceBox().value).toBe('**word** rest');
    expect(inlines()).toEqual(['strong', 'text']);
    // The word itself stays selected.
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([2, 6]);
    type('a word');
    sourceBox().setSelectionRange(1, 6);
    snippet('斜体').click();
    expect(sourceBox().value).toBe('a *word*');
    expect(inlines()).toEqual(['text', 'em']);
    type('  word\nrest');
    sourceBox().setSelectionRange(0, 7);
    snippet('删除线').click();
    expect(sourceBox().value).toBe('  ~~word~~\nrest');
    // Nothing but blank selected: there is nothing to hold on to, and the marks go where they were asked.
    type('a   b');
    sourceBox().setSelectionRange(1, 4);
    snippet('粗体').click();
    expect(sourceBox().value).toBe('a**   **b');
  });

  test('a heading, list, task or quote button leaves the selection on the text it was on', async () => {
    await open();
    type('hello world');
    sourceBox().setSelectionRange(5, 5);
    snippet('标题').click();
    expect(sourceBox().value).toBe('## hello world');
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([8, 8]);
    type('one\ntwo\nthree');
    sourceBox().setSelectionRange(1, 6);
    snippet('列表').click();
    expect(sourceBox().value).toBe('- one\n- two\nthree');
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([3, 10]);
    // So the next button works on the same lines.
    snippet('引用').click();
    expect(sourceBox().value).toBe('> - one\n> - two\nthree');
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([5, 14]);
    // A selection that ends right after a line break does not take in the line after it.
    type('one\ntwo');
    sourceBox().setSelectionRange(0, 4);
    snippet('待办').click();
    expect(sourceBox().value).toBe('- [ ] one\ntwo');
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([6, 10]);
  });

  test('Enter leaves a rule alone, though it begins like a list item, and the item with the longest number there can be', async () => {
    await open();
    for (const rule of ['* * *', '- - -', '***', '-  -  -  -']) {
      type(rule);
      expect(press('Enter'), rule).toBe(false);
      expect(sourceBox().value).toBe(rule);
    }
    // Two marks are an item that holds a mark.
    type('- -');
    expect(press('Enter')).toBe(true);
    expect(sourceBox().value).toBe('- -\n- ');
    type('999999998. x');
    expect(press('Enter')).toBe(true);
    expect(sourceBox().value).toBe('999999998. x\n999999999. ');
    type('999999999. x');
    expect(press('Enter')).toBe(false);
    expect(sourceBox().value).toBe('999999999. x');
  });

  test('a blank end that shows on the canvas is gone once it is taken away', async () => {
    // The empty last lines of a code block that was never closed are lines of the block.
    const el = await open('```\ncode\n\n\n\n');
    type('```\ncode');
    expect(get(el).height).toBeLessThan(el.height);
    press('Escape');
    expect(get(el).source).toBe('```\ncode');
    expect(get(el).height).toBeLessThan(el.height);
    expect(editor.history.canUndo).toBe(true);
    editor.undo();
    expect(get(el)).toBe(el);

    // Left where it is, it stays, with whatever blank was typed after it.
    editor.editText(el.id);
    type('```\ncode\n\n\n\n  \n');
    press('Escape');
    expect(get(el)).toBe(el);
    // A line of nothing but a wide space shows as a line as well.
    const wide = await open('text\n　');
    type('text');
    press('Escape');
    expect(get(wide).source).toBe('text');
    expect(get(wide).height).toBeLessThan(wide.height);
  });

  test('a note that is full, or nearly, says so as soon as it is opened', async () => {
    await open('x'.repeat(20000));
    expect(status()).toBe('已到 20000 个字符的上限');
    await open('x'.repeat(19999));
    expect(status()).toBe('还可以输入 1 个字符');
    await open('short');
    expect(status()).toContain('完成');
  });

  test('the Enter that picks a candidate of an input method on WebKit starts no list item and finishes nothing', async () => {
    await open();
    type('- 你好');
    // WebKit sends it after the composition has ended: not composing, key code 229.
    expect(press('Enter', { keyCode: 229 })).toBe(false);
    expect(sourceBox().value).toBe('- 你好');
    expect(press('Enter', { keyCode: 229, metaKey: true, ctrlKey: true })).toBe(false);
    expect(panel()).not.toBeNull();
    expect(press('Tab', { keyCode: 229 })).toBe(false);
    expect(sourceBox().value).toBe('- 你好');
    // On a button of the panel as well.
    const event = new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true });
    snippet('粗体').dispatchEvent(event);
    expect(panel()).not.toBeNull();
    // The same key from the keyboard itself is the key it is.
    expect(press('Enter', { keyCode: 13 })).toBe(true);
    expect(sourceBox().value).toBe('- 你好\n- ');
  });

  test('an item that holds nothing but spaces is empty too: Enter ends the list there', async () => {
    await open();
    type('- one\n-   ');
    expect(press('Enter')).toBe(true);
    expect(sourceBox().value).toBe('- one\n');
    type('- one\n- [ ]  ');
    expect(press('Enter')).toBe(true);
    expect(sourceBox().value).toBe('- one\n');
    // With the cursor before spaces that end the line, too.
    type('- one\n-    ');
    sourceBox().setSelectionRange(8, 8);
    expect(press('Enter')).toBe(true);
    expect(sourceBox().value).toBe('- one\n');
    // Spaces before text do not make an item empty.
    type('- one\n-  x');
    press('Enter');
    expect(sourceBox().value).toBe('- one\n-  x\n- ');
  });

  test('a button pressed on an empty first line works on that line', async () => {
    await open();
    type('\nbody');
    sourceBox().setSelectionRange(0, 0);
    snippet('标题').click();
    expect(sourceBox().value).toBe('## \nbody');
    type('\nbody');
    sourceBox().setSelectionRange(0, 0);
    press('Tab', { shiftKey: true });
    expect(sourceBox().value).toBe('\nbody');
  });

  test('what the panel puts in counts towards the length a note can have, like what is typed', async () => {
    const el = await open();
    const full = `- ${'x'.repeat(19998)}`;
    type(full);
    expect(status()).toBe('已到 20000 个字符的上限');
    press('Tab');
    snippet('表格').click();
    expect(press('Enter')).toBe(true);
    sourceBox().setSelectionRange(0, full.length);
    press('Tab');
    expect(sourceBox().value).toBe(full);
    expect(status()).toBe('已到 20000 个字符的上限');
    // Close to the limit, what is left is said, and never as less than nothing.
    type('y'.repeat(19500));
    expect(status()).toBe('还可以输入 500 个字符');
    editor.finishEditing();
    expect(get(el).source).toHaveLength(19500);
  });

  test('the buttons above the box put Markdown in for the writer', async () => {
    const el = await open();
    type('word');
    sourceBox().setSelectionRange(0, 4);
    snippet('粗体').click();
    expect(sourceBox().value).toBe('**word**');
    expect(get(el).source).toBe('**word**');
    // The word stays selected, so the next button works on it.
    expect([sourceBox().selectionStart, sourceBox().selectionEnd]).toEqual([2, 6]);

    type('one\ntwo');
    sourceBox().setSelectionRange(0, 7);
    snippet('列表').click();
    expect(sourceBox().value).toBe('- one\n- two');

    type('before');
    snippet('代码块').click();
    expect(sourceBox().value).toBe('before\n```\n\n```');
    expect(root.querySelector('.markdown-input')).not.toBeNull();
  });

  test('the box does not take more than a note can hold', async () => {
    await open();
    expect(sourceBox().maxLength).toBe(20000);
  });

  test('another note opened while one is open takes the panel over, and each edit is a step of its own', async () => {
    const first = note('first');
    const second = note('second', 100, 400);
    await start([first, second]);
    editor.markdownEditor.start(first.id);
    const firstPanel = panel()!;
    type('first, changed');

    editor.markdownEditor.start(second.id);
    expect(firstPanel.isConnected).toBe(false);
    expect(root.querySelectorAll('.note-panel')).toHaveLength(1);
    expect(root.classList.contains('note-open')).toBe(true);
    expect(sourceBox().value).toBe('second');
    expect(document.activeElement).toBe(sourceBox());
    expect(editing()).toBe(second.id);
    expect(editor.markdownEditor.active).toBe(true);
    // The first edit is over, and is in the history already.
    expect(get(first).source).toBe('first, changed');
    expect(editor.history.canUndo).toBe(true);

    type('second, changed');
    expect(get(first).source).toBe('first, changed');
    editor.finishEditing();
    expect(editor.markdownEditor.active).toBe(false);
    editor.undo();
    expect([get(first).source, get(second).source]).toEqual(['first, changed', 'second']);
    editor.undo();
    expect([get(first).source, get(second).source]).toEqual(['first', 'second']);
    expect(editor.history.canUndo).toBe(false);
  });

  test('a box that hears only after its panel closed that it lost the keyboard ends no other edit', async () => {
    const first = note('first');
    const second = note('second', 100, 400);
    await start([first, second]);
    editor.editText(first.id);
    const closed = sourceBox();
    editor.editText(second.id);
    // Some browsers tell a box that was taken out of the page so, when the next panel is open already.
    closed.dispatchEvent(new FocusEvent('blur'));
    expect(editing()).toBe(second.id);
    expect(sourceBox().value).toBe('second');
  });

  test('only a note has a panel to open', async () => {
    const el = note('text');
    const shape = elements.newText(0, 0, STYLE, 'not a note');
    await start([el, shape]);
    editor.markdownEditor.start(shape.id);
    editor.markdownEditor.start('nothing by this name');
    expect(panel()).toBeNull();
    expect(editor.markdownEditor.active).toBe(false);
    expect(editor.markdownEditor.focus()).toBe(false);
    expect(root.classList.contains('note-open')).toBe(false);
    expect(editing()).toBeNull();
  });
});

// ------------------------------------------------------------------- the panel

describe('the panel', () => {
  test('is a sidebar of the app at the right of the stage, there for as long as the edit', async () => {
    const el = note('text');
    await start([el]);
    expect(panel()).toBeNull();
    expect(root.classList.contains('note-open')).toBe(false);
    expect(width()).toBe('');

    editor.editText(el.id);
    const aside = panel()!;
    expect(aside.tagName).toBe('ASIDE');
    // In the app's root, after the stage and the interface: not in the stage, which it takes its room from.
    expect(aside.parentElement).toBe(root);
    expect(root.lastElementChild).toBe(aside);
    expect(stage.contains(aside)).toBe(false);
    expect(stage.classList.contains('note-open')).toBe(false);
    // The style sheet makes room for it by this class, and takes its width from this property.
    expect(root.classList.contains('note-open')).toBe(true);
    expect(width()).toBe('400px');
    expect(editor.markdownEditor.active).toBe(true);

    editor.finishEditing();
    expect(panel()).toBeNull();
    expect(aside.isConnected).toBe(false);
    expect(root.classList.contains('note-open')).toBe(false);
    expect(width()).toBe('');
    expect(root.getAttribute('style') ?? '').not.toContain('--note');
    expect(editor.markdownEditor.active).toBe(false);
  });

  test('has, from top to bottom, a header, the buttons, the source box and the status line', async () => {
    await open('# Source');
    // The edge comes first, out of the flow: it is where the keyboard enters the panel's controls.
    const [handle, header, buttons, box, line, ...rest] = [...panel()!.children];
    expect(rest).toEqual([]);

    expect(header.tagName).toBe('HEADER');
    expect(header.querySelector('h2')!.textContent).toBe('Markdown');
    expect(doneButton().textContent).toBe('完成');
    // The button says which keys do the same.
    expect(doneButton().title).toContain('Enter');
    expect(doneButton().title).toContain('Esc');

    expect(buttons.className).toBe('markdown-snippets');
    expect([...buttons.children].map((button) => button.className)).toEqual(Array(12).fill('markdown-snippet'));
    expect(box).toBe(sourceBox());
    expect(sourceBox().tagName).toBe('TEXTAREA');
    expect(sourceBox().value).toBe('# Source');
    expect(line.className).toBe('markdown-status');
    expect(line.getAttribute('role')).toBe('status');
    expect(line.textContent).toContain('Tab 缩进');
    expect(handle).toBe(edge());
  });

  test('the button in the header finishes the edit, as one step', async () => {
    editor.createMarkdownAt(50, 60);
    const [el] = notes();
    type('# Done');
    // Pressing it does not take the keyboard from the box: the edit ends with the click, not before.
    expect(mouseDown(doneButton()).defaultPrevented).toBe(true);
    expect(editing()).toBe(el.id);
    mouseUp(doneButton());

    expect(panel()).toBeNull();
    expect(editing()).toBeNull();
    expect([...editor.store.app.selectedIds]).toEqual([el.id]);
    expect(get(el).source).toBe('# Done');
    editor.undo();
    expect(notes()).toHaveLength(0);
    expect(editor.history.canUndo).toBe(false);
  });

  test('a press anywhere in the panel but in the box leaves the keyboard in the box, and the edit open', async () => {
    const el = await open('word');
    const aside = panel()!;
    const header = aside.querySelector('header')!;
    const idle = [aside, header, header.querySelector('h2')!, aside.querySelector('.markdown-snippets')!, aside.querySelector('.markdown-status')!, edge()];
    for (const target of idle) {
      expect(click(target).defaultPrevented, target.className || target.tagName).toBe(true);
      expect(document.activeElement).toBe(sourceBox());
      expect(editing()).toBe(el.id);
    }
    // The buttons do what they are for all the same.
    sourceBox().setSelectionRange(0, 4);
    expect(click(snippet('斜体')).defaultPrevented).toBe(true);
    expect(sourceBox().value).toBe('*word*');
    expect(document.activeElement).toBe(sourceBox());
    expect(panel()).toBe(aside);

    // A press in the box is the box's own: it puts the cursor there.
    expect(click(sourceBox()).defaultPrevented).toBe(false);
    expect(editing()).toBe(el.id);
    // And one outside the panel takes the keyboard away, which ends the edit.
    click(root);
    expect(panel()).toBeNull();
    expect(get(el).source).toBe('*word*');
  });

  test('the keyboard can go from the box to the rest of the panel, and ends the edit when it leaves the panel', async () => {
    const el = await open();
    edge().focus();
    expect(editing()).toBe(el.id);
    doneButton().focus();
    expect(editing()).toBe(el.id);
    snippet('粗体').focus();
    expect(editing()).toBe(el.id);
    sourceBox().focus();
    expect(editing()).toBe(el.id);
    expect(panel()).not.toBeNull();

    // A button used from the keyboard brings the keyboard back to the box.
    snippet('粗体').focus();
    snippet('粗体').click();
    expect(document.activeElement).toBe(sourceBox());
    expect(get(el).source).toBe('text**粗体**');

    // From the edge to nowhere, as when the canvas is pressed: the edit is over.
    edge().focus();
    edge().blur();
    expect(panel()).toBeNull();
    expect(editing()).toBeNull();
    expect(editor.history.canUndo).toBe(true);
  });

  test('keys pressed on its buttons and its edge are not shortcuts of the canvas, and the keys that finish do', async () => {
    const el = await open();
    const keys = keysReachingWindow();
    for (const holder of [edge(), doneButton(), snippet('标题')]) {
      holder.focus();
      // R picks the rectangle tool, Delete removes what is selected, A with Ctrl or Cmd selects everything.
      pressFocused('r');
      pressFocused('Delete');
      pressFocused('a', { ctrlKey: true });
      pressFocused('a', { metaKey: true });
    }
    expect(keys).toEqual([]);
    expect(editor.store.app.tool).toBe('selection');
    expect(editing()).toBe(el.id);

    // An input method's keys are left alone here too.
    expect(pressFocused('Escape', { isComposing: true }).defaultPrevented).toBe(false);
    expect(editing()).toBe(el.id);
    expect(pressFocused('Escape').defaultPrevented).toBe(true);
    expect(panel()).toBeNull();

    editor.editText(el.id);
    doneButton().focus();
    expect(pressFocused('Enter', { metaKey: true }).defaultPrevented).toBe(true);
    expect(panel()).toBeNull();
    expect(keys).toEqual([]);
  });

  test('F6 takes the keyboard from the box, where Tab is text, to the edge and the buttons, and back', async () => {
    const el = await open();
    const keys = keysReachingWindow();
    // Tab and Shift+Tab are the box's own: they are no way out of it.
    expect(press('Tab')).toBe(true);
    expect(press('Tab', { shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(sourceBox());

    expect(press('F6')).toBe(true);
    expect(document.activeElement).toBe(edge());
    expect(editing()).toBe(el.id);
    // There the edge's keys are at hand.
    pressFocused('ArrowLeft');
    expect(width()).toBe('416px');

    // Tab goes on from the edge through the buttons and into the box: that is their order in the panel.
    const stops = [...panel()!.querySelectorAll<HTMLElement>('[tabindex], button, textarea')];
    expect(stops[0]).toBe(edge());
    expect(stops[1]).toBe(doneButton());
    expect(stops.slice(1, -1).map((stop) => stop.tagName)).toEqual(Array(13).fill('BUTTON'));
    expect(stops.at(-1)).toBe(sourceBox());

    // F6 again, on the edge or on a button, is the way back.
    expect(pressFocused('F6').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(sourceBox());
    snippet('列表').focus();
    pressFocused('F6');
    expect(document.activeElement).toBe(sourceBox());
    expect(editing()).toBe(el.id);

    // An input method's F6, and F6 with Ctrl, Cmd or Alt, are somebody else's.
    for (const init of [{ isComposing: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(press('F6', init), JSON.stringify(init)).toBe(false);
      expect(document.activeElement).toBe(sourceBox());
    }
    expect(keys).toEqual([]);

    // The status line names the key, and the edge says it is the one that leads to it.
    expect(status()).toContain('F6');
    expect(edge().getAttribute('aria-keyshortcuts')).toBe('F6');
  });

  test('copy, cut and paste with the keyboard on a button or on the edge are not the canvas’s', async () => {
    const el = await open();
    const seen = clipboardReachingCanvas();
    // A browser aims them at the page, not at a focused button.
    for (const holder of [doneButton(), snippet('粗体'), edge()]) {
      holder.focus();
      clipboard(document.body);
    }
    expect(seen).toEqual([]);

    // Words on the clipboard do not become a text on the drawing, which would end the edit as well.
    doneButton().focus();
    const words = new DataTransfer();
    words.setData('text/plain', 'pasted words');
    document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: words }));
    expect(editor.store.elements).toHaveLength(1);
    expect(editing()).toBe(el.id);
    expect(panel()).not.toBeNull();

    // In the box they are the box's own, and are left to it.
    sourceBox().focus();
    expect(clipboard(sourceBox()).map((event) => event.defaultPrevented)).toEqual([false, false, false]);
    expect(seen).toEqual([]);

    // With the panel closed, they are the canvas's again.
    editor.finishEditing();
    clipboard(document.body);
    expect(seen).toEqual(['copy', 'cut', 'paste']);

    // And the panel has stopped listening for them: what it listened with is not left behind, edit after edit.
    const next = note('next');
    await start([next]);
    const kinds = (calls: unknown[][]) => calls.map(([kind]) => kind).filter((kind) => ['copy', 'cut', 'paste'].includes(String(kind)));
    const listened = vi.spyOn(document, 'addEventListener');
    const stopped = vi.spyOn(document, 'removeEventListener');
    onTestFinished(() => void vi.restoreAllMocks());
    editor.editText(next.id);
    expect(kinds(listened.mock.calls)).toEqual(['copy', 'cut', 'paste']);
    expect(kinds(stopped.mock.calls)).toEqual([]);
    editor.finishEditing();
    expect(stopped.mock.calls.filter(([kind]) => kind === 'paste')).toEqual(listened.mock.calls.filter(([kind]) => kind === 'paste'));
    expect(kinds(stopped.mock.calls)).toEqual(['copy', 'cut', 'paste']);
  });
});

// ------------------------------------------------------------------- its width

describe('the width of the panel', () => {
  test('the left edge is a separator that says how wide the panel is and can be', async () => {
    await open();
    const handle = edge();
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-label')).toBe('调整 Markdown 面板宽度');
    expect(handle.tabIndex).toBe(0);
    expect(handle.parentElement).toBe(panel());
    // 400 pixels until the user says otherwise.
    expect(width()).toBe('400px');
    expect(says(handle)).toEqual(['300', '400', '720']);
  });

  test('dragging the edge to the left makes the panel wider, to the right narrower', async () => {
    await open();
    const handle = edge();
    mouseDown(handle, { clientX: 1200 });
    expect(width()).toBe('400px');
    mouseMove(handle, { clientX: 1100 });
    expect(width()).toBe('500px');
    expect(says(handle)).toEqual(['300', '500', '720']);
    mouseMove(handle, { clientX: 1249.6 });
    expect(width()).toBe('350px');
    mouseUp(handle, { clientX: 1249.6 });
    expect(width()).toBe('350px');

    // Released, the pointer moves nothing.
    mouseMove(handle, { clientX: 900 });
    expect(width()).toBe('350px');
    // The next drag starts from where the edge is now.
    drag(handle, 1250, 1230);
    expect(width()).toBe('370px');
  });

  test('a drag stops at the narrowest and at the widest, and comes back with the pointer', async () => {
    await open();
    const handle = edge();
    mouseDown(handle, { clientX: 1200 });
    mouseMove(handle, { clientX: 1500 });
    expect(width()).toBe('300px');
    mouseMove(handle, { clientX: 100 });
    expect(width()).toBe('720px');
    // The edge is under the pointer again as soon as the pointer is back within the limits.
    mouseMove(handle, { clientX: 1000 });
    expect(width()).toBe('600px');
    mouseUp(handle, { clientX: 1000 });
    expect(says(handle)).toEqual(['300', '600', '720']);
  });

  test('in a narrow window the panel takes at most 60% of it', async () => {
    resizeWindow(1000);
    await open();
    const handle = edge();
    expect(width()).toBe('400px');
    expect(says(handle)).toEqual(['300', '400', '600']);

    drag(handle, 600, 100);
    expect(width()).toBe('600px');
    handle.focus();
    pressFocused('End');
    expect(width()).toBe('600px');

    // The canvas keeps its share even where that leaves the panel less than its minimum.
    resizeWindow(400);
    expect(width()).toBe('240px');
    expect(says(handle)).toEqual(['240', '240', '240']);
  });

  test('the pointer is the edge’s for the length of the drag, and the edit goes on through it', async () => {
    const el = await open();
    const handle = edge();
    type('typed');
    // Nothing gets selected, and the box keeps the keyboard.
    expect(mouseDown(handle, { pointerId: 7, clientX: 1200 }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(sourceBox());
    // Captured: neither the canvas nor the buttons hear of the pointer passing over them.
    expect(handle.hasPointerCapture(7)).toBe(true);
    expect(root.classList.contains('note-resizing')).toBe(true);

    mouseMove(handle, { pointerId: 7, clientX: 1100 });
    mouseUp(handle, { pointerId: 7, clientX: 1100 });
    expect(handle.hasPointerCapture(7)).toBe(false);
    expect(root.classList.contains('note-resizing')).toBe(false);
    expect(width()).toBe('500px');

    // The same edit, still open and still one step to come.
    expect(editing()).toBe(el.id);
    expect(panel()!.contains(handle)).toBe(true);
    expect(document.activeElement).toBe(sourceBox());
    expect(editor.history.canUndo).toBe(false);
    type('typed, then more');
    expect(get(el).source).toBe('typed, then more');
  });

  test('only the primary button drags', async () => {
    await open();
    const handle = edge();
    for (const button of [1, 2]) {
      mouseDown(handle, { button, clientX: 1200 });
      expect(handle.hasPointerCapture(0)).toBe(false);
      mouseMove(handle, { clientX: 1000 });
      mouseUp(handle, { button, clientX: 1000 });
    }
    expect(width()).toBe('400px');
    expect(remembered()).toBeNull();
  });

  test('on macOS a press with Ctrl held is the secondary click, and drags nothing', async () => {
    const el = note('text');
    await start([el]);
    (await panelOn('MacIntel')).start(el.id);
    const handle = edge();
    expect(doneButton().title).toContain('⌘Enter');
    expect(mouseDown(handle, { ctrlKey: true, pointerId: 1, clientX: 1200 }).defaultPrevented).toBe(true);
    expect(handle.hasPointerCapture(1)).toBe(false);
    expect(root.classList.contains('note-resizing')).toBe(false);
    mouseMove(handle, { ctrlKey: true, pointerId: 1, clientX: 1000 });
    expect(width()).toBe('400px');
    expect(remembered()).toBeNull();

    // ⌘ changes nothing about a press: with it held the primary button drags as ever.
    mouseDown(handle, { metaKey: true, pointerId: 1, clientX: 1200 });
    expect(handle.hasPointerCapture(1)).toBe(true);
    mouseMove(handle, { metaKey: true, pointerId: 1, clientX: 1100 });
    mouseUp(handle, { metaKey: true, pointerId: 1, clientX: 1100 });
    expect(width()).toBe('500px');
    expect(remembered()).toEqual({ width: 500 });
  });

  test('elsewhere a press with Ctrl held is a press like any other', async () => {
    const el = note('text');
    await start([el]);
    (await panelOn('Win32')).start(el.id);
    const handle = edge();
    expect(doneButton().title).toContain('Ctrl+Enter');
    mouseDown(handle, { ctrlKey: true, pointerId: 1, clientX: 1200 });
    expect(handle.hasPointerCapture(1)).toBe(true);
    expect(root.classList.contains('note-resizing')).toBe(true);
    mouseMove(handle, { ctrlKey: true, pointerId: 1, clientX: 1100 });
    mouseUp(handle, { ctrlKey: true, pointerId: 1, clientX: 1100 });
    expect(width()).toBe('500px');
    expect(remembered()).toEqual({ width: 500 });
  });

  test('a pointer that did not start the drag has no part in it, and a new press takes a drag over', async () => {
    await open();
    const handle = edge();
    mouseDown(handle, { pointerId: 1, clientX: 1200 });
    mouseMove(handle, { pointerId: 2, clientX: 1000 });
    expect(width()).toBe('400px');
    mouseUp(handle, { pointerId: 2, clientX: 1000 });
    // Still on: the first pointer goes on dragging.
    mouseMove(handle, { pointerId: 1, clientX: 1100 });
    expect(width()).toBe('500px');

    // Its release never comes. The next press ends it where it was, like any other, and drags on from there.
    mouseDown(handle, { pointerId: 2, clientX: 1100 });
    expect(handle.hasPointerCapture(1)).toBe(false);
    expect(remembered()).toEqual({ width: 500 });
    mouseMove(handle, { pointerId: 2, clientX: 1080 });
    expect(width()).toBe('520px');
    mouseMove(handle, { pointerId: 1, clientX: 900 });
    expect(width()).toBe('520px');
    mouseUp(handle, { pointerId: 2, clientX: 1080 });
    expect(remembered()).toEqual({ width: 520 });
  });

  test('a cancelled pointer or a lost capture ends the drag where it is', async () => {
    await open();
    const handle = edge();
    let at = 1200;
    let wide = 400;
    for (const ending of ['pointercancel', 'lostpointercapture']) {
      mouseDown(handle, { clientX: at });
      mouseMove(handle, { clientX: (at -= 30) });
      wide += 30;
      handle.dispatchEvent(new PointerEvent(ending, { bubbles: true }));
      expect(root.classList.contains('note-resizing')).toBe(false);
      mouseMove(handle, { clientX: 900 });
      expect(width()).toBe(`${wide}px`);
      expect(remembered()).toEqual({ width: wide });
    }
  });

  test('Escape during a drag puts the width back, and is nobody else’s: the edit goes on', async () => {
    const el = await open();
    const handle = edge();
    const keys = keysReachingWindow();
    drag(handle, 1200, 1150);
    expect(width()).toBe('450px');

    mouseDown(handle, { clientX: 1150 });
    mouseMove(handle, { clientX: 1000 });
    expect(width()).toBe('600px');
    // The keyboard is in the source box, where Escape would finish the edit.
    expect(document.activeElement).toBe(sourceBox());
    expect(pressFocused('Escape').defaultPrevented).toBe(true);
    expect(width()).toBe('450px');
    expect(says(handle)).toEqual(['300', '450', '720']);
    expect(editing()).toBe(el.id);
    expect(panel()).not.toBeNull();
    expect(keys).toEqual([]);
    // The drag is over, though the button is still down.
    expect(handle.hasPointerCapture(0)).toBe(false);
    expect(root.classList.contains('note-resizing')).toBe(false);
    mouseMove(handle, { clientX: 900 });
    mouseUp(handle, { clientX: 900 });
    expect(width()).toBe('450px');
    expect(remembered()).toEqual({ width: 450 });

    // Any other key is the box's while the drag lasts.
    mouseDown(handle, { clientX: 1150 });
    expect(press('Tab')).toBe(true);
    expect(sourceBox().value).toBe('text  ');
    mouseUp(handle, { clientX: 1150 });

    // Without a drag, Escape is what it was.
    expect(pressFocused('Escape').defaultPrevented).toBe(true);
    expect(panel()).toBeNull();
    expect(keys).toEqual([]);
  });

  test('the arrow keys move the focused edge by 16 pixels, by 64 with Shift: to the left the panel grows', async () => {
    const el = await open();
    const handle = edge();
    const keys = keysReachingWindow();
    handle.focus();

    expect(pressFocused('ArrowLeft').defaultPrevented).toBe(true);
    expect(width()).toBe('416px');
    expect(says(handle)).toEqual(['300', '416', '720']);
    pressFocused('ArrowLeft', { shiftKey: true });
    expect(width()).toBe('480px');
    pressFocused('ArrowRight');
    expect(width()).toBe('464px');
    pressFocused('ArrowRight', { shiftKey: true });
    expect(width()).toBe('400px');

    // A step that would pass a limit ends on it.
    pressFocused('ArrowRight', { shiftKey: true });
    pressFocused('ArrowRight', { shiftKey: true });
    expect(width()).toBe('300px');
    pressFocused('ArrowRight');
    expect(width()).toBe('300px');
    for (let presses = 0; presses < 7; presses++) pressFocused('ArrowLeft', { shiftKey: true });
    expect(width()).toBe('720px');

    // With another modifier, or up and down, the keys are not the edge's.
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      expect(pressFocused('ArrowLeft', init).defaultPrevented).toBe(false);
    }
    expect(pressFocused('ArrowUp').defaultPrevented).toBe(false);
    expect(pressFocused('ArrowDown').defaultPrevented).toBe(false);
    expect(width()).toBe('720px');

    // The keyboard stays on the edge, the edit stays open, and the canvas, where arrows nudge the selection, hears nothing.
    expect(document.activeElement).toBe(handle);
    expect(editing()).toBe(el.id);
    expect(keys).toEqual([]);
  });

  test('Home and End go to the narrowest and the widest, Enter back to the usual width', async () => {
    const el = await open();
    const handle = edge();
    const keys = keysReachingWindow();
    handle.focus();

    expect(pressFocused('End').defaultPrevented).toBe(true);
    expect(width()).toBe('720px');
    expect(pressFocused('Home').defaultPrevented).toBe(true);
    expect(width()).toBe('300px');
    expect(remembered()).toEqual({ width: 300 });
    expect(pressFocused('Enter').defaultPrevented).toBe(true);
    expect(width()).toBe('400px');
    expect(says(handle)).toEqual(['300', '400', '720']);
    expect(remembered()).toEqual({ width: 400 });
    expect(editing()).toBe(el.id);
    expect(keys).toEqual([]);
  });

  test('a double click on the edge goes back to the usual width', async () => {
    const el = await open();
    const handle = edge();
    drag(handle, 1200, 1050);
    expect(width()).toBe('550px');

    doubleClick(handle);
    expect(width()).toBe('400px');
    expect(says(handle)).toEqual(['300', '400', '720']);
    expect(remembered()).toEqual({ width: 400 });
    expect(root.classList.contains('note-resizing')).toBe(false);
    expect(editing()).toBe(el.id);
    expect(document.activeElement).toBe(sourceBox());
  });

  test('the width is kept once it is chosen, and is the width of the panel the next time it opens', async () => {
    const el = await open();
    const handle = edge();
    // Nothing is kept of a width nobody chose.
    expect(remembered()).toBeNull();

    handle.focus();
    pressFocused('ArrowLeft');
    expect(remembered()).toEqual({ width: 416 });

    // A drag is kept when it is over, not at every step of the way.
    mouseDown(handle, { clientX: 1184 });
    mouseMove(handle, { clientX: 1150 });
    mouseMove(handle, { clientX: 1100 });
    expect(remembered()).toEqual({ width: 416 });
    mouseUp(handle, { clientX: 1100 });
    expect(remembered()).toEqual({ width: 500 });

    // A press without a move chose nothing new.
    localStorage.removeItem(WIDTH_KEY);
    click(handle);
    expect(remembered()).toBeNull();
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: 500 }));

    // The next edit, of this note or of another, has the panel as it was left.
    editor.finishEditing();
    expect(width()).toBe('');
    editor.editText(el.id);
    expect(width()).toBe('500px');
    expect(says(edge())).toEqual(['300', '500', '720']);
    editor.createMarkdownAt(40, 40);
    expect(width()).toBe('500px');
    // Reading it is not choosing it: what is kept is left as it was found.
    expect(localStorage.getItem(WIDTH_KEY)).toBe('{"width":500}');
  });

  test('what is kept but is not a width is ignored', async () => {
    const el = note('text');
    await start([el]);
    const garbage = ['not json', '', 'null', '300', '"300"', '[300]', '{}', '{"width":"300"}', '{"width":null}', '{"width":[300]}'];
    // A number, but none that a width can be: it is read as infinity.
    for (const kept of [...garbage, '{"width":1e999}']) {
      localStorage.setItem(WIDTH_KEY, kept);
      editor.editText(el.id);
      expect(width(), kept).toBe('400px');
      expect(says(edge()), kept).toEqual(['300', '400', '720']);
      editor.finishEditing();
      // Left as it was found, too: nothing was chosen.
      expect(localStorage.getItem(WIDTH_KEY)).toBe(kept);
    }
  });

  test('a kept width beyond the limits is taken as the nearest one within them', async () => {
    const el = note('text');
    await start([el]);
    const kept: [number, string][] = [
      [120, '300px'],
      [0, '300px'],
      [-300, '300px'],
      [299.4, '300px'],
      [4000, '720px'],
      [450.6, '451px'],
    ];
    for (const [stored, shown] of kept) {
      localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: stored }));
      editor.editText(el.id);
      expect(width(), String(stored)).toBe(shown);
      editor.finishEditing();
    }
  });

  test('storage that cannot be read or written costs nothing but the memory of the next launch', async () => {
    const el = note('text');
    await start([el]);
    const launched = await launchPanel();
    breakStorage();
    launched.start(el.id);
    const handle = edge();
    expect(width()).toBe('400px');

    handle.focus();
    pressFocused('ArrowLeft');
    expect(width()).toBe('416px');
    drag(handle, 1184, 1100);
    expect(width()).toBe('500px');
    doubleClick(handle);
    expect(width()).toBe('400px');
    drag(handle, 1200, 1100);

    // The edit is none the worse for it.
    sourceBox().focus();
    type('written all the same');
    press('Escape');
    expect(get(el).source).toBe('written all the same');
    expect(width()).toBe('');

    // For as long as the app runs, the panel opens as wide as it was left.
    launched.start(el.id);
    expect(width()).toBe('500px');
    expect(says(edge())).toEqual(['300', '500', '720']);
    edge().focus();
    pressFocused('End');
    launched.finish();
    launched.start(el.id);
    expect(width()).toBe('720px');
    // The usual width is a choice like any other.
    doubleClick(edge());
    launched.finish();
    launched.start(el.id);
    expect(width()).toBe('400px');
    edge().focus();
    pressFocused('Home');
    launched.finish();

    // Only the next launch knows nothing of it.
    (await launchPanel()).start(el.id);
    expect(width()).toBe('400px');
  });

  test('a width that a full storage would not take is the panel’s until one is stored', async () => {
    const el = note('text');
    await start([el]);
    const launched = await launchPanel();
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: 450 }));
    fillStorage();
    launched.start(el.id);
    expect(width()).toBe('450px');
    drag(edge(), 1150, 1000);
    expect(width()).toBe('600px');
    // What the storage holds is the width of an earlier day.
    expect(remembered()).toEqual({ width: 450 });
    launched.finish();
    launched.start(el.id);
    expect(width()).toBe('600px');

    // With room in the storage again, the next choice is kept there, and the storage is what counts once more.
    vi.unstubAllGlobals();
    drag(edge(), 1000, 1050);
    expect(remembered()).toEqual({ width: 550 });
    launched.finish();
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: 380 }));
    launched.start(el.id);
    expect(width()).toBe('380px');
  });

  test('a window made narrower takes from the panel, and gives it back on growing', async () => {
    await open();
    const handle = edge();
    drag(handle, 1200, 900);
    expect(width()).toBe('700px');

    resizeWindow(1000);
    expect(width()).toBe('600px');
    expect(says(handle)).toEqual(['300', '600', '600']);
    resizeWindow(600);
    expect(width()).toBe('360px');
    expect(says(handle)).toEqual(['300', '360', '360']);
    // The window chose nothing: what the user chose is still what is kept.
    expect(remembered()).toEqual({ width: 700 });

    resizeWindow(1600);
    expect(width()).toBe('700px');
    expect(says(handle)).toEqual(['300', '700', '720']);
  });

  test('pushing against the limit of a narrow window does not give up the chosen width', async () => {
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: 600 }));
    resizeWindow(800);
    await open();
    const handle = edge();
    expect(width()).toBe('480px');

    handle.focus();
    pressFocused('ArrowLeft');
    pressFocused('ArrowLeft', { shiftKey: true });
    drag(handle, 320, 100);
    expect(width()).toBe('480px');
    resizeWindow(1600);
    expect(width()).toBe('600px');
    expect(remembered()).toEqual({ width: 600 });

    // A change that shows is a choice like any other, and starts from what is on show.
    resizeWindow(800);
    pressFocused('ArrowRight');
    expect(width()).toBe('464px');
    expect(remembered()).toEqual({ width: 464 });
    resizeWindow(1600);
    expect(width()).toBe('464px');

    // The widest asked for in a window too narrow for it is had when the window grows.
    resizeWindow(800);
    pressFocused('End');
    expect(width()).toBe('480px');
    expect(remembered()).toEqual({ width: 720 });
    resizeWindow(1600);
    expect(width()).toBe('720px');
  });

  test('a drag that ends where it began chooses nothing: a wider width chosen before stays chosen', async () => {
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: 720 }));
    resizeWindow(1280);
    sidebarTakes(248);
    await open();
    // Beside the sidebar the controls leave the panel 312 of the 720.
    expect(width()).toBe('312px');
    const handle = edge();
    // Away from the limit and back to it, past where the press was.
    mouseDown(handle, { clientX: 968 });
    mouseMove(handle, { clientX: 998 });
    expect(width()).toBe('300px');
    mouseMove(handle, { clientX: 900 });
    mouseUp(handle, { clientX: 900 });
    expect(width()).toBe('312px');
    expect(remembered()).toEqual({ width: 720 });
    sidebarTakes(0);
    resizeWindow(1600);
    expect(width()).toBe('720px');

    // One that ends somewhere else is a choice, as ever.
    drag(handle, 880, 1000);
    expect(width()).toBe('600px');
    expect(remembered()).toEqual({ width: 600 });
  });

  test('an edit that ends in the middle of a drag ends the drag where it is', async () => {
    await open();
    const handle = edge();
    mouseDown(handle, { clientX: 1200 });
    mouseMove(handle, { clientX: 1100 });
    expect(press('Enter', { ctrlKey: true })).toBe(true);

    expect(panel()).toBeNull();
    expect(root.classList.contains('note-resizing')).toBe(false);
    expect(root.classList.contains('note-open')).toBe(false);
    expect(handle.hasPointerCapture(0)).toBe(false);
    expect(remembered()).toEqual({ width: 500 });
    expect(width()).toBe('');
    // The button that is still down drags an edge that is gone, and Escape is the canvas's again.
    mouseMove(handle, { clientX: 1000 });
    mouseUp(handle, { clientX: 1000 });
    const keys = keysReachingWindow();
    pressFocused('Escape');
    expect(keys).toEqual(['Escape']);
    expect(remembered()).toEqual({ width: 500 });
    // Nor is the window's width any business of a panel that is closed.
    resizeWindow(700);
    expect(width()).toBe('');
  });
});

// ------------------------------------------------------- its room in the window

describe('the room the panel takes from the canvas', () => {
  test('the style sheet has the canvas and its controls end where a docked panel begins, and leaves them the window under one that floats', async () => {
    const styles = await styleSheet('styles.css');
    expect(declared(styles, '#app > .stage, #app > .ui').right).toBe('var(--note-w)');
    // Nothing is taken until the app says a panel is open, and nothing by one it says floats.
    expect(declared(styles, '#app')['--note-w']).toBe('0px');
    expect(declared(styles, '#app.note-open')['--note-w']).toBe('var(--note-width)');
    expect(declared(styles, '#app.note-floating')['--note-w']).toBe('0px');
    // Of two rules that weigh the same, the later one has it.
    expect(styles.indexOf('#app.note-floating {')).toBeGreaterThan(styles.indexOf('#app.note-open {'));
    // The width of the window alone does not say which it is: no media query has a part in it.
    expect((styles.match(MEDIA_QUERY) ?? []).filter((query) => query.includes('note'))).toEqual([]);
    // A panel that floats leaves some of the canvas in sight.
    expect(declared(styles, '#app.note-floating .note-panel')['max-width']).toBe('85%');
  });

  test('a docked panel leaves the toolbar and the buttons beside it the room they need, in any window and beside any sidebar', async () => {
    // By the style sheets as they are: 14 buttons and a divider between the two buttons at the left and as much at the right.
    const needed = await controlsNeed();
    expect(needed).toBeGreaterThan(600);
    const el = note('text');
    await start([el]);
    let docked = 0;
    for (const chosen of [300, 400, 720]) {
      localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: chosen }));
      for (const sidebar of [0, 248, 480]) {
        for (let windowWidth = 760; windowWidth <= 2000; windowWidth += 20) {
          setWindowWidth(windowWidth);
          // In a window narrower than 900 pixels the sidebar floats, and takes nothing.
          sidebarTakes(windowWidth < 900 ? 0 : sidebar);
          editor.editText(el.id);
          if (!floating()) {
            docked++;
            expect(controlsRoom(), `a window of ${windowWidth}, a sidebar of ${sidebar}, a panel of ${chosen}`).toBeGreaterThanOrEqual(needed);
          }
          editor.finishEditing();
        }
      }
    }
    // Which is not to say that it floats everywhere.
    expect(docked).toBeGreaterThan(300);
  });

  test('in the app’s usual window, beside the workspace sidebar, the panel is docked and as wide as the controls allow', async () => {
    setWindowWidth(1280);
    sidebarTakes(248);
    await open();
    expect(floating()).toBe(false);
    expect(width()).toBe('312px');
    expect(says(edge())).toEqual(['300', '312', '312']);
    expect(controlsRoom()).toBe(720);
    // With the sidebar hidden there is room for all of it.
    editor.finishEditing();
    sidebarTakes(0);
    editor.editText(notes()[0].id);
    expect(floating()).toBe(false);
    expect(width()).toBe('400px');
    expect(says(edge())).toEqual(['300', '400', '560']);
  });

  test('where the window cannot spare the panel its narrowest beside the controls, the panel floats over the canvas', async () => {
    const el = note('text');
    await start([el]);
    // The window, what the sidebar takes of it, and how wide a docked panel is there.
    const windows: [number, number, string | null][] = [
      [1024, 248, null],
      [1267, 248, null],
      [1268, 248, '300px'],
      [1368, 248, '400px'],
      [1019, 0, null],
      [1020, 0, '300px'],
      [1120, 0, '400px'],
      // Narrower than 900 pixels, where the sidebar floats as well, it always does.
      [899, 0, null],
      [760, 0, null],
    ];
    for (const [windowWidth, sidebar, docked] of windows) {
      setWindowWidth(windowWidth);
      sidebarTakes(sidebar);
      editor.editText(el.id);
      expect(floating(), String(windowWidth)).toBe(docked === null);
      // Floating, it is as wide as was asked for: it squeezes nothing.
      expect(width(), String(windowWidth)).toBe(docked ?? '400px');
      expect(root.classList.contains('note-open')).toBe(true);
      editor.finishEditing();
      expect(floating()).toBe(false);
    }

    // One that floats can be as wide as 60% of the window, as ever.
    setWindowWidth(1024);
    sidebarTakes(248);
    editor.editText(el.id);
    expect(says(edge())).toEqual(['300', '400', '614']);
    drag(edge(), 624, 300);
    expect(width()).toBe('614px');
    expect(floating()).toBe(true);
  });

  test('what the controls keep of the width is borrowed, and given back when there is room', async () => {
    setWindowWidth(1280);
    sidebarTakes(248);
    await open();
    const handle = edge();
    handle.focus();
    // Against the limit the edge goes nowhere, and nothing is chosen.
    pressFocused('ArrowLeft');
    drag(handle, 968, 700);
    expect(width()).toBe('312px');
    expect(remembered()).toBeNull();
    // Narrower is a choice like any other.
    pressFocused('ArrowRight');
    expect(width()).toBe('300px');
    expect(remembered()).toEqual({ width: 300 });
    // The widest asked for here is had where there is room for it.
    pressFocused('End');
    expect(width()).toBe('312px');
    expect(remembered()).toEqual({ width: 720 });
    resizeWindow(1500);
    expect(width()).toBe('532px');
    expect(says(handle)).toEqual(['300', '532', '532']);
    sidebarTakes(0);
    resizeWindow(1600);
    expect(width()).toBe('720px');
    expect(remembered()).toEqual({ width: 720 });
  });

  test('the panel follows the workspace sidebar as it is shown, dragged and hidden', async () => {
    const watch = sizeWatch();
    setWindowWidth(1280);
    await open();
    // The stage is watched: it begins where the sidebar ends.
    expect(watch.watched()).toEqual([stage]);
    expect([floating(), width()]).toEqual([false, '400px']);

    // The panel follows in the next frame: the stage it resizes is the one being watched.
    sidebarTakes(248);
    watch.report();
    expect(width()).toBe('400px');
    await frame();
    expect([floating(), width()]).toEqual([false, '312px']);
    expect(says(edge())).toEqual(['300', '312', '312']);
    // Dragged wider, the sidebar leaves the panel no room beside the controls.
    sidebarTakes(300);
    watch.report();
    watch.report();
    await frame();
    expect([floating(), width()]).toEqual([true, '400px']);
    sidebarTakes(0);
    watch.report();
    await frame();
    expect([floating(), width()]).toEqual([false, '400px']);
    // None of that was the user choosing a width.
    expect(remembered()).toBeNull();

    // A panel that is closed watches nothing, and one that closes with a change still to follow lets it be.
    sidebarTakes(300);
    watch.report();
    editor.finishEditing();
    expect(watch.watched()).toEqual([]);
    await frame();
    expect([floating(), width()]).toEqual([false, '']);
  });
});

// ------------------------------------------------------------ the note in view

describe('the note beside the panel', () => {
  test('a note the stage shows whole stays where it is, however near the edges', async () => {
    const el = note('text');
    await start([el]);
    // The stage ends right behind the note, and the view begins right before it.
    editor.store.setApp({ scrollX: -99, scrollY: -99 });
    stageSize(el.width + 2, el.height + 2);
    editor.editText(el.id);
    expect(scroll()).toEqual([-99, -99]);
    expect(onScreen(el)).toEqual([1, 1, el.width + 1, el.height + 1]);
  });

  test('a note the narrower stage cuts off is brought in by the least that shows it whole, a margin of 24 pixels around it', async () => {
    const el = note('text');
    await start([el]);
    // The panel has taken the part of the stage that the last 30 pixels of the note were in.
    stageSize(el.x + el.width - 30, STAGE_HEIGHT);
    editor.editText(el.id);
    expect(scroll()).toEqual([-54, 0]);
    expect(onScreen(el)[2]).toBe(el.x + el.width - 30 - 24);
    // The view moved, the drawing did not: there is nothing to undo.
    expect(get(el)).toBe(el);
    expect(editor.history.canUndo).toBe(false);
  });

  test('from beyond the left and the top it comes in to the margin there, from below to the one at the bottom', async () => {
    const el = note('text');
    await start([el]);
    editor.store.setApp({ scrollX: -150, scrollY: -130 });
    expect(onScreen(el).slice(0, 2)).toEqual([-50, -30]);
    editor.editText(el.id);
    expect(onScreen(el).slice(0, 2)).toEqual([24, 24]);
    expect(scroll()).toEqual([-76, -76]);

    await start([el]);
    stageSize(STAGE_WIDTH, el.y + el.height - 10);
    editor.editText(el.id);
    expect(scroll()).toEqual([0, -34]);
    expect(onScreen(el)[3]).toBe(el.y + el.height - 10 - 24);
  });

  test('with the view zoomed, it scrolls by as much of the drawing as that is on the screen', async () => {
    const el = note('text');
    await start([el]);
    editor.store.setApp({ zoom: 2 });
    // At twice the size the note reaches from 200 to 200 + 2 × its width: the last 40 pixels are cut off.
    stageSize(200 + 2 * el.width - 40, 2 * STAGE_HEIGHT);
    editor.editText(el.id);
    expect(scroll()).toEqual([-32, 0]);
    expect(onScreen(el)[2]).toBe(200 + 2 * el.width - 40 - 24);
    expect(editor.store.app.zoom).toBe(2);
  });

  test('a note larger than the stage shows is put by its top left corner', async () => {
    const el = note('one\n\ntwo\n\nthree');
    await start([el]);
    stageSize(el.width - 100, el.height - 20);
    editor.editText(el.id);
    expect(onScreen(el).slice(0, 2)).toEqual([24, 24]);
    expect(scroll()).toEqual([-76, -76]);

    // Too tall only: it is put by its top, and is left where it is from side to side.
    await start([el]);
    editor.store.setApp({ scrollY: -400 });
    stageSize(STAGE_WIDTH, el.height - 20);
    editor.editText(el.id);
    expect(scroll()).toEqual([0, -76]);
  });

  test('a note the stage has room for, but not with the margin at both ends, is shown whole with the margin there is', async () => {
    const el = note('text');
    await start([el]);
    // Twenty pixels more than the note is wide, and the note five pixels over the edge.
    stageSize(el.width + 20, STAGE_HEIGHT);
    editor.store.setApp({ scrollX: -75 });
    expect(onScreen(el)[2]).toBe(el.width + 25);
    editor.editText(el.id);
    expect(onScreen(el).filter((_, side) => side % 2 === 0)).toEqual([10, el.width + 10]);

    // From the other side, too, and from top to bottom as from side to side.
    await start([el]);
    stageSize(el.width + 30, el.height + 8);
    editor.store.setApp({ scrollX: -150, scrollY: -120 });
    editor.editText(el.id);
    expect(onScreen(el)).toEqual([15, 4, el.width + 15, el.height + 4]);

    // A note exactly as large as the stage fills it.
    await start([el]);
    stageSize(el.width, el.height);
    editor.editText(el.id);
    expect(onScreen(el)).toEqual([0, 0, el.width, el.height]);
  });

  test('brought in from one side, it has its margin on every side', async () => {
    const el = note('text');
    await start([el]);
    // All on show from top to bottom, ten pixels under the top of the stage, and cut off at the right.
    editor.store.setApp({ scrollY: -90 });
    stageSize(el.x + el.width - 30, STAGE_HEIGHT);
    editor.editText(el.id);
    expect(onScreen(el)[1]).toBe(24);
    expect(onScreen(el)[2]).toBe(el.x + el.width - 30 - 24);
  });

  test('it is brought in once, as the panel opens: not while it is written, nor when the panel closes', async () => {
    const el = note('text');
    await start([el]);
    stageSize(el.x + el.width - 30, el.y + el.height + 30);
    editor.editText(el.id);
    expect(scroll()).toEqual([-54, 0]);

    // The note grows out of the stage at the bottom, and the view stays.
    type(Array(40).fill('a line').join('\n\n'));
    expect(onScreen(el)[3]).toBeGreaterThan(el.y + el.height + 30);
    expect(scroll()).toEqual([-54, 0]);
    // Nor does the edge, dragged or moved, scroll the view.
    drag(edge(), 1200, 1100);
    resizeWindow(900);
    expect(scroll()).toEqual([-54, 0]);
    editor.finishEditing();
    expect(scroll()).toEqual([-54, 0]);
  });

  test('beside a panel that floats, the note is brought into the part of the stage that the panel leaves on show', async () => {
    // Too narrow a window for the panel to dock: the stage keeps the width of the window, its last 400 pixels under the panel.
    setWindowWidth(1000);
    stageSize(1000, 700);
    const el = note('text', 420);
    await start([el]);
    expect(onScreen(el)[2]).toBe(940);
    editor.editText(el.id);
    expect(floating()).toBe(true);
    expect(onScreen(el)[2]).toBe(1000 - 400 - 24);
    expect(scroll()).toEqual([-364, 0]);

    // One the part on show has whole stays where it is; the stage going on under the panel makes no difference.
    await start([el]);
    editor.store.setApp({ scrollX: -419 });
    editor.editText(el.id);
    expect(scroll()).toEqual([-419, 0]);
    expect(onScreen(el)[2]).toBe(521);

    // The panel as wide as the user made it leaves less on show.
    await start([el]);
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: 450 }));
    editor.editText(el.id);
    expect(onScreen(el).filter((_, side) => side % 2 === 0)).toEqual([15, 535]);
  });

  test('a note wider than what a floating panel leaves on show is put by its top left corner there', async () => {
    setWindowWidth(800);
    stageSize(800, 700);
    const el = note('text', 420);
    await start([el]);
    editor.editText(el.id);
    expect(floating()).toBe(true);
    // 400 pixels are left of the panel, to a note of 520.
    expect(onScreen(el).slice(0, 2)).toEqual([24, 100]);

    // A note started with the tool where the panel then opens comes out from under it.
    await start();
    editor.setTool('markdown');
    clickCanvas(500, 200);
    const [started] = notes();
    expect(editing()).toBe(started.id);
    expect(onScreen(started)[0]).toBe(24);
  });

  test('nor is the note left under a workspace sidebar that floats over the stage as well', async () => {
    const sidebar = document.createElement('aside');
    sidebar.className = 'sidebar';
    sidebar.getBoundingClientRect = () => new DOMRect(0, 0, 248, 700);
    root.append(sidebar);
    onTestFinished(() => sidebar.remove());
    setWindowWidth(800);
    stageSize(800, 700);
    const el = note('text', 300);
    await start([el]);
    editor.editText(el.id);
    // 152 pixels show between the two: the note is put by its corner there.
    expect(onScreen(el)[0]).toBe(248 + 24);

    // A sidebar that is docked lies over nothing: the stage begins where it ends.
    await start([el]);
    setWindowWidth(1600);
    stageSize(952, 700);
    sidebarTakes(248);
    editor.editText(el.id);
    expect(floating()).toBe(false);
    expect(scroll()).toEqual([0, 0]);

    // Nor does one that is hidden: the note goes to the stage's own edge.
    await start([el]);
    sidebar.hidden = true;
    sidebar.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    sidebarTakes(0);
    setWindowWidth(800);
    stageSize(800, 700);
    editor.editText(el.id);
    expect(onScreen(el)[0]).toBe(24);
  });

  test('of a strip narrower than the margin between a floating sidebar and a floating panel, the note still shows some', async () => {
    const sidebar = document.createElement('aside');
    sidebar.className = 'sidebar';
    sidebar.getBoundingClientRect = () => new DOMRect(0, 0, 340, 700);
    root.append(sidebar);
    onTestFinished(() => sidebar.remove());
    setWindowWidth(760);
    stageSize(760, 700);
    // The panel takes 400 of the 760: the stage shows from 340 to 360.
    const el = note('text', 345);
    await start([el]);
    editor.editText(el.id);
    expect(floating()).toBe(true);
    // Its left edge comes half way into the strip, not a whole margin, which is beyond its end.
    expect(onScreen(el)[0]).toBe(350);
  });

  test('a stage that is not laid out has nothing to bring into view', async () => {
    const el = note('text');
    await start([el]);
    editor.store.setApp({ scrollX: -5000, scrollY: -5000 });
    for (const [stageWidth, stageHeight] of [[0, 0], [0, 900], [1200, 0]]) {
      stageSize(stageWidth, stageHeight);
      editor.editText(el.id);
      expect(scroll()).toEqual([-5000, -5000]);
      editor.finishEditing();
    }
  });

  test('a note that takes the panel over from another is brought into view like any other', async () => {
    const near = note('near');
    const far = note('far', 3000, 2000);
    await start([near, far]);
    editor.editText(near.id);
    expect(scroll()).toEqual([0, 0]);

    editor.editText(far.id);
    expect(sourceBox().value).toBe('far');
    const [, , right, bottom] = onScreen(far);
    expect([right, bottom]).toEqual([STAGE_WIDTH - 24, STAGE_HEIGHT - 24]);
  });
});

describe('the panel and the rest of the app', () => {
  const canvasAt = (clientX: number, clientY: number) => ({ clientX, clientY, button: 0, pointerId: 1, isPrimary: true, bubbles: true, cancelable: true });
  /** Has the canvas take presses as a browser's would: capturing the pointer is a matter of the browser. */
  function canvas(): HTMLCanvasElement {
    const target = editor.overlayCanvas;
    target.setPointerCapture = () => undefined;
    target.releasePointerCapture = () => undefined;
    target.hasPointerCapture = () => false;
    return target;
  }

  test('a double click with the Markdown tool leaves one note with its panel open', async () => {
    editor.setTool('markdown');
    const at = canvasAt(300, 200);
    canvas().dispatchEvent(new PointerEvent('pointerdown', at));
    canvas().dispatchEvent(new PointerEvent('pointerup', at));
    expect(notes()).toHaveLength(1);
    const [el] = notes();
    expect(editing()).toBe(el.id);

    // The second press is not one on the canvas: it ends no edit, and leaves the keyboard in the box.
    canvas().dispatchEvent(new PointerEvent('pointerdown', at));
    const down = new MouseEvent('mousedown', at);
    canvas().dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    canvas().dispatchEvent(new PointerEvent('pointerup', at));
    canvas().dispatchEvent(new MouseEvent('dblclick', at));
    expect(notes()).toEqual([el]);
    expect(editing()).toBe(el.id);
    expect(panel()).not.toBeNull();
    expect(editor.store.elements).toHaveLength(1);
  });

  test('where the second press ends the edit all the same, the double click opens the note again', async () => {
    editor.setTool('markdown');
    const at = canvasAt(300, 200);
    canvas().dispatchEvent(new PointerEvent('pointerdown', at));
    canvas().dispatchEvent(new PointerEvent('pointerup', at));
    expect(notes()).toHaveLength(1);
    // The box loses the keyboard to the press, as a browser might have it: the empty note is gone.
    editor.finishEditing();
    expect(notes()).toHaveLength(0);
    canvas().dispatchEvent(new MouseEvent('dblclick', at));
    expect(notes()).toHaveLength(1);
    expect(editing()).toBe(notes()[0].id);
    expect(panel()).not.toBeNull();
    // No text was begun in its place.
    expect(editor.store.elements).toHaveLength(1);
  });

  test('a press somewhere else right after the tool click is a press on the canvas, and ends the edit', async () => {
    editor.setTool('markdown');
    canvas().dispatchEvent(new PointerEvent('pointerdown', canvasAt(300, 200)));
    canvas().dispatchEvent(new PointerEvent('pointerup', canvasAt(300, 200)));
    expect(notes()).toHaveLength(1);
    const elsewhere = canvasAt(340, 200);
    canvas().dispatchEvent(new PointerEvent('pointerdown', elsewhere));
    const down = new MouseEvent('mousedown', elsewhere);
    canvas().dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    canvas().dispatchEvent(new PointerEvent('pointerup', elsewhere));
    expect(notes()).toHaveLength(0);
    expect(panel()).toBeNull();
  });

  test('once the edit the tool click opened has ended, a press at the same place is a press on the canvas again', async () => {
    editor.setTool('markdown');
    const at = canvasAt(300, 200);
    canvas().dispatchEvent(new PointerEvent('pointerdown', at));
    canvas().dispatchEvent(new PointerEvent('pointerup', at));
    type('kept');
    press('Escape');
    const [el] = notes();
    expect(editing()).toBeNull();
    // Right away, on the note that is there now: it is picked like anything else.
    editor.store.select([]);
    canvas().dispatchEvent(new PointerEvent('pointerdown', at));
    const down = new MouseEvent('mousedown', at);
    canvas().dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    canvas().dispatchEvent(new PointerEvent('pointerup', at));
    expect([...editor.store.app.selectedIds]).toEqual([el.id]);
  });

  test('the commands of the app work from the source box and from the panel: they are no text', async () => {
    await open();
    const ctrl = { ctrlKey: true };
    expect(press('s', ctrl)).toBe(true);
    expect(press('n', ctrl)).toBe(true);
    expect(press('o', ctrl)).toBe(true);
    expect(press('\\', { ...ctrl, code: 'Backslash' })).toBe(true);
    expect(commandsRun).toEqual(['save', 'new', 'open', 'toggle_sidebar']);
    snippet('粗体').focus();
    expect(pressFocused('s', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(commandsRun.at(-1)).toBe('save_as');
    // The keys of the canvas are still the box's own: nothing else was run, and the note is as it was.
    sourceBox().focus();
    expect(press('a', ctrl)).toBe(false);
    expect(press('z', ctrl)).toBe(false);
    expect(press('Delete')).toBe(false);
    expect(commandsRun).toHaveLength(5);
    expect(panel()).not.toBeNull();
    // Nor are they heard while an input method has the keyboard.
    expect(press('s', { ...ctrl, isComposing: true })).toBe(false);
    expect(commandsRun).toHaveLength(5);
  });

  test('a key typed into any field of the app is no shortcut of the canvas, and the same key with nothing focused is', async () => {
    const field = document.createElement('input');
    root.append(field);
    onTestFinished(() => field.remove());
    field.focus();
    const key = (target: Element, name: string): boolean => {
      const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(key(field, 'r')).toBe(false);
    expect(editor.store.app.tool).toBe('selection');
    field.blur();
    expect(key(document.body, 'r')).toBe(true);
    expect(editor.store.app.tool).toBe('rectangle');
    editor.setTool('selection');
    // A key that something else has already made its own is not a shortcut on top of that.
    const taken = (event: KeyboardEvent): void => event.preventDefault();
    document.addEventListener('keydown', taken, true);
    onTestFinished(() => document.removeEventListener('keydown', taken, true));
    key(document.body, 'r');
    expect(editor.store.app.tool).toBe('selection');
  });

  test('saving in the middle of writing leaves the panel open; a text that is being typed is closed for it', async () => {
    const el = await open();
    type('half a sentence');
    editor.prepareToSave();
    expect(editing()).toBe(el.id);
    expect(panel()).not.toBeNull();
    // What is saved holds what was typed so far.
    expect((editor.sceneFile().elements.find((saved) => saved.id === el.id) as MarkdownElement).source).toBe('half a sentence');
    press('Escape');

    editor.createTextAt(600, 600);
    expect(editing()).not.toBeNull();
    const box = root.querySelector('textarea')!;
    box.value = 'typed';
    box.dispatchEvent(new Event('input'));
    editor.prepareToSave();
    expect(editing()).toBeNull();
    expect(editor.store.elements.some((saved) => saved.type === 'text' && saved.text === 'typed')).toBe(true);
  });

  test('undo with a note just begun and still empty takes the note away, and nothing before it', async () => {
    const box = elements.newShape('rectangle', 0, 0, STYLE);
    await start([]);
    editor.insert([{ ...box, width: 100, height: 80 }]);
    expect(editor.history.canUndo).toBe(true);
    editor.createMarkdownAt(300, 200);
    expect(editor.store.elements.map((el) => el.type)).toEqual(['rectangle', 'markdown']);
    editor.undo();
    expect(panel()).toBeNull();
    expect(editor.store.elements.map((el) => el.type)).toEqual(['rectangle']);
    expect(editor.history.canRedo).toBe(false);
    // The next one takes back the step before it.
    editor.undo();
    expect(editor.store.elements).toEqual([]);

    // With something written, the note is the step that is undone, as ever.
    editor.redo();
    editor.createMarkdownAt(300, 200);
    type('a note');
    editor.undo();
    expect(editor.store.elements.map((el) => el.type)).toEqual(['rectangle']);
    expect(editor.history.canRedo).toBe(true);
    // And with no edit open, undo is undo.
    editor.undo();
    expect(editor.store.elements).toEqual([]);
  });

  test('what was changed and changed back during an edit that left the text as it was is no step', async () => {
    const el = await open();
    // The size of its text stepped up and down again, and it made see-through and solid again.
    editor.applyStyle({ fontSize: 28 });
    expect(get(el).fontSize).toBe(28);
    editor.applyStyle({ fontSize: 20 });
    editor.applyStyle({ opacity: 40 });
    editor.applyStyle({ opacity: 100 });
    expect(get(el)).not.toBe(el);
    expect(get(el)).toEqual(el);
    expect(editing()).toBe(el.id);
    press('Escape');
    expect(get(el)).toBe(el);
    expect(editor.history.canUndo).toBe(false);

    // With arrows attached to it, which were made anew as it grew and shrank.
    const line: LinearElement = {
      ...elements.newLinear('arrow', el.x + 100, el.y + 400, STYLE),
      width: 0,
      height: 200,
      points: [
        [0, 0],
        [0, -200],
      ],
      endBinding: { elementId: el.id, ax: 0.5, ay: 0.5 },
    };
    const drawing = [...bindings.rebindArrows([el, line])];
    await start(drawing);
    editor.editText(el.id);
    editor.applyStyle({ fontSize: 28 });
    editor.applyStyle({ fontSize: 20 });
    press('Escape');
    expect(editor.store.elements).toEqual(drawing);
    expect(editor.history.canUndo).toBe(false);
  });

  test('the Enter that picks a candidate of an input method finishes neither a formula nor a text', async () => {
    editor.createFormulaAt(300, 200);
    const formula = root.querySelector<HTMLElement>('.formula-input')!;
    const key = (target: Element, init: KeyboardEventInit): void => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    key(formula, { key: 'Enter', keyCode: 229 });
    expect(editing()).not.toBeNull();
    key(formula, { key: 'Escape', keyCode: 229 });
    expect(editing()).not.toBeNull();
    key(formula, { key: 'Escape' });
    expect(editing()).toBeNull();

    editor.createTextAt(600, 600);
    const text = root.querySelector('textarea')!;
    key(text, { key: 'Enter', keyCode: 229, ctrlKey: true, metaKey: true });
    key(text, { key: 'Escape', keyCode: 229 });
    expect(editing()).not.toBeNull();
    key(text, { key: 'Escape' });
    expect(editing()).toBeNull();
  });
});
