import { rebindArrows } from './bindings';
import { MAX_MARKDOWN_LENGTH } from './constants';
import { h } from './dom';
import type { Editor } from './editor';
import { elementBounds, fitMarkdownSize } from './elements';
import { clamp } from './math';
import type { MarkdownElement, SceneElement } from './types';
import { IS_MAC, isComposing, keepsEditing } from './util';

/**
 * Something the buttons above the source put in for the writer: marks
 * around the selection, a mark at the start of each selected line, or
 * lines of their own. Lines of their own that would take the text next to
 * them for their own (a table takes the line after it for a row, and is no
 * table right after a list item) are kept `apart` from it by blank lines.
 * Marks that only count where they touch their text (`**bold **` is not
 * bold) `hug` it: blank space at the ends of the selection stays outside.
 */
type Snippet = { label: string; title: string } & (
  | { around: [string, string]; sample: string; ownLines?: boolean; apart?: boolean; hug?: boolean }
  | { prefix: string }
);

const SNIPPETS: Snippet[] = [
  { label: 'H', title: '标题', prefix: '## ' },
  { label: 'B', title: '粗体', around: ['**', '**'], sample: '粗体', hug: true },
  { label: 'I', title: '斜体', around: ['*', '*'], sample: '斜体', hug: true },
  { label: 'S', title: '删除线', around: ['~~', '~~'], sample: '删除线', hug: true },
  { label: '•', title: '列表', prefix: '- ' },
  { label: '1.', title: '编号列表', prefix: '1. ' },
  { label: '☐', title: '待办', prefix: '- [ ] ' },
  { label: '❝', title: '引用', prefix: '> ' },
  { label: '<>', title: '行内代码', around: ['`', '`'], sample: 'code' },
  { label: '{ }', title: '代码块', around: ['```\n', '\n```'], sample: '', ownLines: true },
  { label: '▦', title: '表格', around: ['| 列一 | 列二 |\n| --- | --- |\n| ', ' |  |'], sample: '内容', ownLines: true, apart: true },
  { label: '🔗', title: '链接', around: ['[', '](https://)'], sample: '链接文字' },
];

/** The keys that finish the edit, as the status line and the button that does the same name them. */
const FINISH_KEYS = `${IS_MAC ? '⌘' : 'Ctrl+'}Enter 或 Esc`;
/**
 * The key that takes the keyboard from the source box to the rest of the
 * panel, and back: Tab is text in the box, and is no way out of it.
 */
const SWITCH_KEY = 'F6';
const HINT = `${FINISH_KEYS} 完成 · Tab 缩进 · ${SWITCH_KEY} 切换焦点`;
const FULL = `已到 ${MAX_MARKDOWN_LENGTH} 个字符的上限`;

/** What starts a list item: its indentation, its bullet or number, and the box of a task. */
const LIST_ITEM = /^(\s*)(?:([-*+])|(\d{1,9})([.)]))( \[[ xX]\])? /;
/** A line that is a rule, though it begins like a list item: three or more of one mark with nothing but space between. */
const RULE = /^\s*([-*])(?:[ \t]*\1){2,}[ \t]*$/;
/** The longest number a list item can have. */
const MAX_ITEM_DIGITS = 9;

/** The class the app's root element has while the panel is open: styles.css makes room for the panel by it. */
const OPEN_CLASS = 'note-open';
/**
 * The class it has as well while the panel lies over the canvas instead of
 * beside it: styles.css gives the canvas its room back by it.
 */
const FLOATING_CLASS = 'note-floating';
/** How much of the canvas is left showing around a note that was brought into view, in CSS pixels. */
const VIEW_MARGIN = 24;
/** The workspace sidebar, by the class sidebar.ts gives it: in a narrow window it floats over the canvas as well. */
const SIDEBAR = '.sidebar';
/** The events the canvas copies, cuts and pastes on. */
const CLIPBOARD_EVENTS = ['copy', 'cut', 'paste'] as const;

/** Whether a key pressed in the panel ends the edit: Escape, or Enter with Ctrl or Cmd. */
function finishesEdit(event: KeyboardEvent): boolean {
  return event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey));
}

/** Whether a key pressed in the panel moves the keyboard between the source box and the rest of the panel. */
function switchesFocus(event: KeyboardEvent): boolean {
  return event.key === SWITCH_KEY && !event.metaKey && !event.ctrlKey && !event.altKey;
}

/** Whether two drawings are made of the very same elements: nothing was changed from the one to the other. */
function sameElements(one: readonly SceneElement[], other: readonly SceneElement[]): boolean {
  return one === other || (one.length === other.length && one.every((el, i) => el === other[i]));
}

/** Whether two drawings read the same, element for element, though they may be made of other objects. */
function sameValues(one: readonly SceneElement[], other: readonly SceneElement[]): boolean {
  return one.length === other.length && one.every((el, i) => el === other[i] || JSON.stringify(el) === JSON.stringify(other[i]));
}

/**
 * How far a stretch of the screen, from `from` to `to`, has to move to lie
 * within a stage `size` long with the margin to spare at both ends: the least
 * that does it. A stretch the stage has room for, but not with the margin at
 * both ends, has what room there is shared between them. One longer than the
 * stage is put by its start.
 */
function shiftIntoView(from: number, to: number, size: number): number {
  const length = to - from;
  // Not further in than half of what there is: of a narrow strip, some of the stretch is to be seen.
  if (length > size) return Math.min(VIEW_MARGIN, size / 2) - from;
  const margin = Math.min(VIEW_MARGIN, (size - length) / 2);
  if (from < margin) return margin - from;
  return to > size - margin ? size - margin - to : 0;
}

// ------------------------------------------------------------------- width

/** The narrowest and the widest the user can make the panel, in CSS pixels. */
const MIN_WIDTH = 300;
const MAX_WIDTH = 720;
/** How wide it is until the user says otherwise. styles.css has the same number, for when nothing here has set one. */
const DEFAULT_WIDTH = 400;
/** The most of the window's width the panel takes, whatever was chosen: the rest is the canvas's. */
const WINDOW_SHARE = 0.6;
/**
 * The least the controls floating over the canvas need side by side, in CSS
 * pixels: the toolbar, 521 wide and centred, with a gap of 3 to the buttons
 * beside it, which reach 96 in from the left edge while the workspace sidebar
 * is hidden (styles.css, sidebar.css). Centred, it needs as much at its right.
 */
const CONTROLS_ROOM = 720;
/** How far an arrow key moves the panel's edge, and how far with Shift. */
const WIDTH_STEP = 16;
const WIDTH_LEAP = 64;
/** The custom property, on the app's root element, that styles.css takes the width from. */
const WIDTH_PROPERTY = '--note-width';
/** Where the chosen width is kept between launches, named like the app's other keys in `localStorage`. */
const WIDTH_KEY = 'inkboard:note-panel:v1';
/** The class the app's root element has while the edge is being dragged. */
const RESIZING_CLASS = 'note-resizing';

/** How the panel sits in a window: whether it lies over the canvas instead of beside it, and the widths it can have. */
interface Placement {
  floating: boolean;
  min: number;
  max: number;
}

/**
 * How the panel sits in a window `windowWidth` wide, whose first `taken`
 * pixels are the workspace sidebar's.
 *
 * Beside the canvas, the panel is never so wide that the controls over the
 * canvas are left less than they need: the toolbar would stick out under the
 * panels at its sides. A window that cannot spare the panel even its
 * narrowest there has it float over the canvas instead, where it squeezes
 * nothing. That is every window narrower than 900 pixels, in which the
 * workspace sidebar floats as well, and some wider ones.
 *
 * Either way a narrow window lowers the maximum and, once that is below the
 * usual minimum, the minimum with it: the canvas keeps its share before the
 * panel its width.
 */
function placement(windowWidth: number, taken: number): Placement {
  const spare = Math.floor(windowWidth - taken - CONTROLS_ROOM);
  const floating = spare < MIN_WIDTH;
  const max = Math.min(MAX_WIDTH, Math.floor(windowWidth * WINDOW_SHARE), floating ? MAX_WIDTH : spare);
  return { floating, min: Math.min(MIN_WIDTH, max), max };
}

/**
 * The width chosen the last time, or `null` when there is nothing to go by:
 * none was kept, the storage cannot be read, or what is there is not a
 * width. One beyond the limits counts as the nearest one within them.
 */
function storedWidth(): number | null {
  try {
    const width: unknown = JSON.parse(localStorage.getItem(WIDTH_KEY) ?? 'null')?.width;
    return typeof width === 'number' && Number.isFinite(width) ? clamp(Math.round(width), MIN_WIDTH, MAX_WIDTH) : null;
  } catch {
    return null;
  }
}

/** Keeps the chosen width for the next launch. Returns whether the storage took it: one that is full or turned off does not. */
function storeWidth(width: number): boolean {
  try {
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a press is one of the primary button. On macOS a press with Ctrl
 * held is not, whichever button the event names: it is the secondary click
 * there and opens the context menu, as it does on the canvas.
 */
function isPrimaryPress(event: PointerEvent): boolean {
  return event.button === 0 && !(IS_MAC && event.ctrlKey);
}

/** The panel's left edge, for as long as the panel is open. */
interface PanelEdge {
  /** The edge itself, to go into the panel. */
  el: HTMLElement;
  /** How wide the panel is on show, and whether it lies over the canvas instead of beside it. */
  placed(): { width: number; floating: boolean };
  /** Handles a key pressed on the edge; returns whether it was one of the edge's. */
  onKey(event: KeyboardEvent): boolean;
  /** The panel is closing: ends a drag where it is, and takes what the edge put on the root off again. */
  detach(): void;
}

/**
 * Makes the left edge of a panel that is opening in `root`, beside `stage`,
 * and puts the panel's width on show there. The edge is a window splitter
 * with the rules of the workspace sidebar's (sidebar.ts): dragged with a
 * pointer, or moved with the arrow keys by whoever has the keyboard on it. It
 * is the panel's left edge that moves, so the panel grows as the edge goes
 * left.
 *
 * The panel opens `openingWidth` pixels wide, or as much of that as the
 * window allows, and `keep` is told each time the user chooses another width.
 */
function mountEdge(root: HTMLElement, stage: HTMLElement, openingWidth: number, keep: (width: number) => void): PanelEdge {
  /**
   * The width the user chose. What is on show is as much of it as the window
   * allows: a narrow window, or the controls over the canvas, borrow from it,
   * and give it back when there is room.
   */
  let width = openingWidth;
  /** The width that was kept last. */
  let kept = width;

  const el = h('div', {
    class: 'note-panel-resizer',
    role: 'separator',
    tabindex: 0,
    'aria-orientation': 'vertical',
    'aria-label': '调整 Markdown 面板宽度',
    'aria-keyshortcuts': SWITCH_KEY,
  });

  /**
   * How the panel sits in the window as it is now. The stage begins where the
   * workspace sidebar ends, when that takes its room from the canvas.
   */
  const placedNow = (): Placement => placement(window.innerWidth, stage.getBoundingClientRect().left);

  /** The width nearest to `wanted` that the panel can have now. */
  function fitWidth(wanted: number): number {
    const { min, max } = placedNow();
    return clamp(wanted, min, max);
  }

  /** How wide the panel is on show. */
  const shownWidth = (): number => fitWidth(width);

  /**
   * Puts the width on show, with whether the panel floats, and into what the
   * edge says of itself. The canvas follows by itself: its stage ends where a
   * docked panel begins (styles.css), and the editor watches the size of its
   * stage.
   */
  function renderWidth(): void {
    const { floating, min, max } = placedNow();
    const shown = clamp(width, min, max);
    // Everything in the app inherits the property: it is not set for nothing.
    if (root.style.getPropertyValue(WIDTH_PROPERTY) !== `${shown}px`) root.style.setProperty(WIDTH_PROPERTY, `${shown}px`);
    root.classList.toggle(FLOATING_CLASS, floating);
    el.setAttribute('aria-valuemin', String(min));
    el.setAttribute('aria-valuemax', String(max));
    el.setAttribute('aria-valuenow', String(shown));
  }

  /** Takes `chosen` as the width the user wants, however much of it the window shows. */
  function chooseWidth(chosen: number): void {
    width = chosen;
    renderWidth();
  }

  /** Moves the edge to where the panel is `wanted` pixels wide, or as near to it as the limits allow. */
  function resizeTo(wanted: number): void {
    const next = fitWidth(Math.round(wanted));
    // An edge pushed against a limit goes nowhere, and what was chosen stays:
    // in a narrow window that may be more than is on show.
    if (next !== shownWidth()) chooseWidth(next);
  }

  /** Has the chosen width kept for the next time, unless it is the one kept already. */
  function rememberWidth(): void {
    if (width === kept) return;
    kept = width;
    keep(width);
  }

  /**
   * The drag of the edge in progress: the pointer that drags, where it and
   * the edge were when it pressed, and the width chosen until then.
   */
  let drag: { pointerId: number; fromX: number; fromWidth: number; chosen: number } | null = null;

  // Escape calls a drag off wherever the keyboard is, which is the source box
  // as a rule: there it would end the edit. Caught on its way down, since the
  // key is nobody else's while the drag lasts.
  const onDragKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    endDrag(true);
  };

  /**
   * Ends the drag. The width it led to is kept for the next time, once
   * rather than at every step of the way; with `restore`, the width is again
   * what it was before the drag.
   */
  function endDrag(restore = false): void {
    if (!drag) return;
    const { pointerId, chosen, fromWidth } = drag;
    drag = null;
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
    root.classList.remove(RESIZING_CLASS);
    window.removeEventListener('keydown', onDragKey, true);
    if (restore) chooseWidth(chosen);
    // A drag that ends where it began chose nothing: what was chosen before it, and may be
    // more than the window shows, stays chosen.
    else if (shownWidth() === fromWidth) width = chosen;
    rememberWidth();
  }

  el.addEventListener('pointerdown', (event) => {
    if (!isPrimaryPress(event)) return;
    // One pointer at a time, the latest. That also ends a drag whose release
    // never arrived, which would otherwise be the last one ever.
    endDrag();
    // From here on the pointer is the edge's wherever it goes: the canvas and
    // the buttons it passes over hear nothing of it.
    el.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, fromX: event.clientX, fromWidth: shownWidth(), chosen: width };
    root.classList.add(RESIZING_CLASS);
    window.addEventListener('keydown', onDragKey, true);
  });
  el.addEventListener('pointermove', (event) => {
    // As far as the pointer has gone left, the panel is wider.
    if (event.pointerId === drag?.pointerId) resizeTo(drag.fromWidth + drag.fromX - event.clientX);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    el.addEventListener(type, (event) => {
      if (event.pointerId === drag?.pointerId) endDrag();
    });
  }
  el.addEventListener('dblclick', () => {
    chooseWidth(DEFAULT_WIDTH);
    rememberWidth();
  });
  // A window that got narrower leaves the canvas its share.
  window.addEventListener('resize', renderWidth);
  // So does a workspace sidebar that was shown or dragged wider, which the
  // window says nothing of: the stage changes size with it. What follows
  // changes the size of the stage in turn, so it waits for the next frame: a
  // browser reports a watched element that is resized while it tells of it.
  let widthFrame = 0;
  const stageWatch = new ResizeObserver(() => {
    widthFrame ||= requestAnimationFrame(() => {
      widthFrame = 0;
      renderWidth();
    });
  });
  stageWatch.observe(stage);

  function onKey(event: KeyboardEvent): boolean {
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    // Shift makes the arrow keys go further, and makes no difference to the others.
    const step = event.shiftKey ? WIDTH_LEAP : WIDTH_STEP;
    switch (event.key) {
      // The edge goes the way the arrow points, and it is the panel's left one.
      case 'ArrowLeft':
        resizeTo(shownWidth() + step);
        break;
      case 'ArrowRight':
        resizeTo(shownWidth() - step);
        break;
      // The narrowest, the widest and the usual width are the user's choice
      // as they are, also in a window too narrow to show them.
      case 'Home':
        chooseWidth(MIN_WIDTH);
        break;
      case 'End':
        chooseWidth(MAX_WIDTH);
        break;
      case 'Enter':
        chooseWidth(DEFAULT_WIDTH);
        break;
      default:
        return false;
    }
    rememberWidth();
    return true;
  }

  function detach(): void {
    endDrag();
    window.removeEventListener('resize', renderWidth);
    stageWatch.disconnect();
    cancelAnimationFrame(widthFrame);
    root.style.removeProperty(WIDTH_PROPERTY);
    root.classList.remove(FLOATING_CLASS);
  }

  renderWidth();
  return { el, placed: () => ({ width: shownWidth(), floating: placedNow().floating }), onKey, detach };
}

// ------------------------------------------------------------------ editor

/**
 * Editing a Markdown note's source: a panel docked at the right edge of the
 * window, as tall as the window, while the canvas beside it keeps drawing
 * the note typeset, which is the live preview. Every keystroke reaches the
 * note; the whole edit is one undo step, recorded when the panel closes, and
 * a note that ends as it began leaves nothing to undo.
 *
 * The panel takes its room from the canvas rather than lying over it: while
 * it is open the app's root says so, and the stage and the controls floating
 * over it end where the panel begins (styles.css). Only where the window
 * cannot spare that room does the panel float over the canvas (`placement`).
 * A note that is then not on show whole is scrolled back into view.
 *
 * The keyboard is in the source box for as long as the panel is open. A
 * press on the panel does not take it away, F6 takes it to the panel's edge
 * and buttons and back, and the edit ends when it leaves the panel for
 * anything but a control that keeps text open.
 *
 * The panel is as wide as the user makes it. The width is the panel's own to
 * remember, under a key of its own in `localStorage`: read each time the
 * panel opens, kept each time the user chooses another. One the storage
 * would not take is remembered here for as long as the app runs.
 */
export class MarkdownEditor {
  private panel: HTMLElement | null = null;
  private input: HTMLTextAreaElement | null = null;
  private status: HTMLElement | null = null;
  /** The panel's left edge, which is dragged to make the panel wider or narrower. */
  private edge: PanelEdge | null = null;
  /** The app's root element, which the panel is in. */
  private root: HTMLElement | null = null;
  private elementId: string | null = null;
  /** The source the note had when the edit began. */
  private sourceBefore = '';
  /**
   * The drawing as the edit found it, for as long as nothing but the panel
   * has changed the drawing since: what a note that ends as it began goes
   * back to.
   */
  private found: readonly SceneElement[] | null = null;
  /** The drawing as the panel last left it. Anything else there is somebody else's change. */
  private left: readonly SceneElement[] | null = null;
  /** The drawing as the edit found it, whatever was changed since: what all of it may have been changed back to. */
  private started: readonly SceneElement[] | null = null;
  /** Stops the panel hearing what it listens for outside itself. */
  private unlisten: (() => void) | null = null;
  /**
   * A width the user chose that the storage would not take. It is the
   * panel's width for as long as the app runs, or until one is stored: a
   * storage that fails costs the memory of the next launch, not of the next
   * edit.
   */
  private unsaved: number | null = null;

  constructor(
    private readonly editor: Editor,
    /** The layer over the canvas, which editors that work in place are given. This one works beside the canvas. */
    _layer: HTMLElement,
  ) {}

  get active(): boolean {
    return this.panel !== null;
  }

  /** Gives the keyboard back to the source box. False if there is none. */
  focus(): boolean {
    this.input?.focus({ preventScroll: true });
    return this.input !== null;
  }

  /** Whether `target` is the source box. */
  owns(target: EventTarget | null): boolean {
    return target !== null && target === this.input;
  }

  private target(): MarkdownElement | undefined {
    const el = this.elementId ? this.editor.store.get(this.elementId) : undefined;
    return el?.type === 'markdown' ? el : undefined;
  }

  /** Puts `source` on the note being edited; arrows attached to it follow its new box. */
  private apply(source: string): void {
    const current = this.target();
    if (!current || current.source === source) return;
    const next = fitMarkdownSize({ ...current, source });
    const { store } = this.editor;
    this.noticeOtherChanges();
    store.setElements(rebindArrows(store.elements.map((el) => (el.id === next.id ? next : el))));
    this.left = store.elements;
  }

  /**
   * Sees whether the drawing is still as the panel last left it. If it is
   * not, something else was changed during the edit (the style panel works
   * on the note being written), and the drawing the edit found is no longer
   * one to go back to.
   */
  private noticeOtherChanges(): void {
    if (this.left && !sameElements(this.editor.store.elements, this.left)) this.found = null;
  }

  /** Keeps the width the user chose for the next time the panel opens: in the storage, or here if the storage will not have it. */
  private keepWidth(width: number): void {
    this.unsaved = storeWidth(width) ? null : width;
  }

  /** Opens the panel on a note. One that is open on another note is closed first, as an edit of its own. */
  start(id: string): void {
    this.finish();
    const { store, stage } = this.editor;
    const el = store.get(id);
    if (!el || el.type !== 'markdown') return;

    // The stage and the interface are in the app's root, and the panel goes
    // beside them. A stage that is in nothing takes the panel itself.
    const root = stage.parentElement ?? stage;
    const input = this.sourceBox(el.source);
    const status = h('div', { class: 'markdown-status', role: 'status' }, HINT);
    const edge = mountEdge(root, stage, this.unsaved ?? storedWidth() ?? DEFAULT_WIDTH, (width) => this.keepWidth(width));
    // The edge comes first, though it shows at the side: from it, Tab goes
    // through the buttons and on into the source box.
    const panel = h('aside', { class: 'note-panel', 'aria-label': '编辑 Markdown' }, edge.el, this.header(), this.snippetButtons(), input, status);
    root.append(panel);
    root.classList.add(OPEN_CLASS);
    this.panel = panel;
    this.input = input;
    this.status = status;
    this.edge = edge;
    this.root = root;
    this.elementId = id;
    this.sourceBefore = el.source;
    this.found = this.left = this.started = store.elements;
    store.setApp({ editingId: id, selectedIds: new Set() });
    // A note that is full, or nearly, says so from the start.
    this.showRoom();

    this.unlisten = this.listen(panel, input, edge);
    this.bringIntoView(el, edge);
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }

  /** The box the source is typed into, holding `source`. */
  private sourceBox(source: string): HTMLTextAreaElement {
    const input = h('textarea', {
      class: 'markdown-input',
      spellcheck: 'false',
      placeholder: '# 标题\n\n正文，**粗体**，`代码`\n\n- 列表\n\n```js\nconsole.log(1)\n```',
      maxlength: MAX_MARKDOWN_LENGTH,
      autocapitalize: 'off',
      autocorrect: 'off',
      'aria-label': 'Markdown 源码',
    });
    input.value = source;
    return input;
  }

  /** The top of the panel: what it is, and the button that finishes the edit. */
  private header(): HTMLElement {
    return h(
      'header',
      { class: 'note-panel-header' },
      h('h2', { class: 'note-panel-title' }, 'Markdown'),
      h('button', { class: 'btn btn-primary note-panel-done', title: `完成编辑 — ${FINISH_KEYS}`, onclick: () => this.finish() }, '完成'),
    );
  }

  /** The row of buttons above the source box, one for each snippet. */
  private snippetButtons(): HTMLElement {
    return h(
      'div',
      { class: 'markdown-snippets' },
      ...SNIPPETS.map((snippet) =>
        h('button', { class: 'markdown-snippet', title: snippet.title, 'aria-label': snippet.title, onclick: () => this.insert(snippet) }, snippet.label),
      ),
    );
  }

  /**
   * Has the panel hear what is typed and pressed in it, and where the
   * keyboard goes. Returns what stops it hearing the events it listens for
   * outside itself, for when it closes.
   */
  private listen(panel: HTMLElement, input: HTMLTextAreaElement, edge: PanelEdge): () => void {
    // A press on a button, on the edge or on the panel itself must not take
    // the keyboard from the source box, which would end the edit.
    panel.addEventListener('mousedown', (event) => {
      if (event.target !== input) event.preventDefault();
    });
    // The edit ends when the keyboard leaves the panel, wherever in it the
    // keyboard was. `blur` does not bubble, and is heard on its way down. A
    // panel that has closed already has no edit left to end.
    panel.addEventListener(
      'blur',
      (event) => {
        if (this.panel === panel && !this.keepsOpen(event.relatedTarget)) this.finish();
      },
      true,
    );

    input.addEventListener('input', () => this.onInput());
    input.addEventListener('keydown', (event) => {
      // Keys typed here are the note's text, not canvas shortcuts.
      event.stopPropagation();
      // Nor are those an input method takes: the Enter that picks a candidate starts no list item.
      if (isComposing(event)) return;
      if (finishesEdit(event)) {
        event.preventDefault();
        this.finish();
      } else if (switchesFocus(event)) {
        // Tab is text here, so it is this key that leads on to the edge, and
        // from there Tab leads through the buttons and back into the box.
        event.preventDefault();
        edge.el.focus({ preventScroll: true });
      } else if (event.key === 'Tab') {
        event.preventDefault();
        this.indent(event.shiftKey);
      } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey && this.continueList()) {
        event.preventDefault();
      }
    });
    // With the keyboard elsewhere in the panel, on a button or on the edge,
    // keys are no canvas shortcuts either. The ones that finish the edit do
    // so from there too, and the one that led there leads back; the edge
    // moves by its own.
    panel.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (isComposing(event)) return;
      if (finishesEdit(event)) {
        event.preventDefault();
        this.finish();
      } else if (switchesFocus(event)) {
        event.preventDefault();
        input.focus({ preventScroll: true });
      } else if (event.target === edge.el && edge.onKey(event)) {
        event.preventDefault();
      }
    });

    // The canvas copies, cuts and pastes on these events when no text field
    // has the keyboard. With it on a button of the panel or on the edge they
    // are not meant for the canvas, where a paste would end the edit on top
    // of what it puts on the drawing. A browser aims them at the page, not at
    // what has the keyboard, so they are stopped on their way down, as
    // sidebar.ts stops its own.
    const keepFromCanvas = (event: Event): void => {
      if (panel.contains(document.activeElement)) event.stopPropagation();
    };
    for (const type of CLIPBOARD_EVENTS) document.addEventListener(type, keepFromCanvas, true);
    return () => {
      for (const type of CLIPBOARD_EVENTS) document.removeEventListener(type, keepFromCanvas, true);
    };
  }

  /**
   * Whether the edit goes on when the keyboard moves to `target`: somewhere
   * else in the panel, or a control that keeps text open.
   */
  private keepsOpen(target: EventTarget | null): boolean {
    return keepsEditing(target) || (target instanceof Node && this.panel?.contains(target) === true);
  }

  /**
   * Scrolls the view so that the note is all on show, if it is not now that
   * the panel is open: by the least that brings the note in with a margin
   * around it. A note larger than what is on show is put by its top left
   * corner. Once, as the panel opens: what is typed afterwards moves nothing.
   */
  private bringIntoView(el: MarkdownElement, edge: PanelEdge): void {
    const { stage, store } = this.editor;
    const [from, to] = this.widthOnShow(edge);
    const height = stage.clientHeight;
    // A stage that is not laid out, or lies all under what floats over it,
    // shows nothing, and has nothing to bring into view.
    if (to <= from || height <= 0) return;
    const { zoom, scrollX, scrollY } = store.app;
    const [x1, y1, x2, y2] = elementBounds(el);
    const left = (x1 + scrollX) * zoom;
    const top = (y1 + scrollY) * zoom;
    const right = (x2 + scrollX) * zoom;
    const bottom = (y2 + scrollY) * zoom;
    if (left >= from && top >= 0 && right <= to && bottom <= height) return;
    const dx = shiftIntoView(left - from, right - from, to - from);
    const dy = shiftIntoView(top, bottom, height);
    if (dx !== 0 || dy !== 0) store.setApp({ scrollX: scrollX + dx / zoom, scrollY: scrollY + dy / zoom });
  }

  /**
   * The part of the stage's width that is on show, as where it begins and
   * where it ends, counted from the stage's left edge. A docked panel has
   * taken its room from the stage already. One that floats lies over the end
   * of the stage, and in a narrow window the workspace sidebar floats over
   * its beginning: the note is no more to be seen under them than beyond the
   * stage.
   */
  private widthOnShow(edge: PanelEdge): [number, number] {
    const { stage } = this.editor;
    const { width, floating } = edge.placed();
    const sidebar = this.root?.querySelector(SIDEBAR);
    // Docked, the sidebar ends where the stage begins; hidden, it is nowhere.
    const from = sidebar ? Math.max(0, sidebar.getBoundingClientRect().right - stage.getBoundingClientRect().left) : 0;
    return [from, stage.clientWidth - (floating ? width : 0)];
  }

  private onInput(): void {
    const { input, status } = this;
    if (!input || !status) return;
    this.apply(input.value);
    this.showRoom();
  }

  /** Says in the status line how much more the note can hold, once that is little. */
  private showRoom(): void {
    const { input, status } = this;
    if (!input || !status) return;
    const left = MAX_MARKDOWN_LENGTH - input.value.length;
    status.textContent = left <= 0 ? FULL : left < MAX_MARKDOWN_LENGTH / 10 ? `还可以输入 ${left} 个字符` : HINT;
  }

  /** Where the line holding position `at` starts. */
  private lineStart(at: number): number {
    return at <= 0 ? 0 : (this.input?.value ?? '').lastIndexOf('\n', at - 1) + 1;
  }

  /** Where the line holding position `at` ends: at its line break, or at the end of the source. */
  private lineEnd(at: number): number {
    const value = this.input?.value ?? '';
    const end = value.indexOf('\n', at);
    return end < 0 ? value.length : end;
  }

  /**
   * The whole lines the selection touches, as `[from, to)`. A line the
   * selection only reaches the start of (it ends right after a line break)
   * is not one of them.
   */
  private selectedLines(): [number, number] {
    const input = this.input!;
    const { selectionStart: start, selectionEnd: end } = input;
    const last = end > start && input.value[end - 1] === '\n' ? end - 1 : end;
    return [this.lineStart(start), this.lineEnd(last)];
  }

  /**
   * Puts `text` in place of what is between `from` and `to`, unless the
   * note would then be longer than a note can be: the box limits what is
   * typed into it, not what the panel puts in. Says so and returns false
   * when it does not fit.
   */
  private replace(text: string, from: number, to: number): boolean {
    const { input, status } = this;
    if (!input) return false;
    if (input.value.length - (to - from) + text.length > MAX_MARKDOWN_LENGTH) {
      if (status) status.textContent = FULL;
      return false;
    }
    input.setRangeText(text, from, to, 'end');
    return true;
  }

  /** Puts a snippet in at the selection. */
  private insert(snippet: Snippet): void {
    const input = this.input;
    if (!input) return;
    // What follows is typed into the source: the keyboard comes back from wherever it was.
    input.focus({ preventScroll: true });
    const { value, selectionStart: start, selectionEnd: end } = input;
    if ('prefix' in snippet) {
      const [from, to] = this.selectedLines();
      const lines = value.slice(from, to).split('\n');
      if (!this.replace(lines.map((line) => snippet.prefix + line).join('\n'), from, to)) return;
      // The selection stays on the text it was on, so that the next button or Tab works on the same lines.
      const added = snippet.prefix.length;
      input.setSelectionRange(start + added, end + added * lines.length);
    } else {
      const [before, after] = snippet.around;
      // Whole lines are often selected with the break that ends them. That break is not part of
      // what goes on lines of its own: it stays where it is, after them.
      let first = start;
      let last = snippet.ownLines && end > start && value[end - 1] === '\n' ? end - 1 : end;
      if (snippet.hug && value.slice(first, last).trim()) {
        const selected = value.slice(first, last);
        first += selected.length - selected.trimStart().length;
        last -= selected.length - selected.trimEnd().length;
      }
      const inner = value.slice(first, last) || snippet.sample;
      // Lines of their own start and end on one: a break before unless the selection starts a
      // line, and one after unless it ends one, so that what follows is not drawn into them.
      const lineFrom = this.lineStart(first);
      const lineTo = this.lineEnd(last);
      let lead = snippet.ownLines && first > lineFrom ? '\n' : '';
      let tail = snippet.ownLines && last < lineTo ? '\n' : '';
      if (snippet.apart) {
        // The line that will be above them, and the one below: what is left of the selection's
        // own lines, or else the lines next to those. Text there is kept off by a blank line.
        const above = first > lineFrom ? value.slice(lineFrom, first) : value.slice(this.lineStart(lineFrom - 1), Math.max(lineFrom - 1, 0));
        const below = last < lineTo ? value.slice(last, lineTo) : value.slice(lineTo + 1, this.lineEnd(lineTo + 1));
        if (above.trim()) lead += '\n';
        if (below.trim()) tail += '\n';
      }
      if (!this.replace(lead + before + inner + after + tail, first, last)) return;
      const innerStart = first + lead.length + before.length;
      input.setSelectionRange(innerStart, innerStart + inner.length);
    }
    this.onInput();
  }

  /**
   * Tab: two spaces at the cursor. With a selection, or with Shift, the
   * lines the selection touches move in (or out) by two as a whole, and the
   * selection stays on the text it was on.
   */
  private indent(outdent: boolean): void {
    const input = this.input;
    if (!input) return;
    const { value, selectionStart: start, selectionEnd: end } = input;
    if (!outdent && start === end) {
      if (this.replace('  ', start, end)) this.onInput();
      return;
    }
    const [from, to] = this.selectedLines();
    const lines = value.slice(from, to).split('\n');
    const moved = lines.map((line) => (outdent ? line.replace(/^(?: {1,2}|\t)/, '') : line && `  ${line}`));
    if (!this.replace(moved.join('\n'), from, to)) return;
    // Each end of the selection stays on the text it was on: it moves by what was put in before
    // it, or taken away, and one that was in indentation now gone is at the start of its line.
    const shifted = (at: number): number => {
      let lineFrom = from;
      let delta = 0;
      for (let i = 0; i < lines.length && at >= lineFrom; i++) {
        const change = moved[i].length - lines[i].length;
        delta += change < 0 ? -Math.min(-change, at - lineFrom) : change;
        lineFrom += lines[i].length + 1;
      }
      return at + delta;
    };
    input.setSelectionRange(shifted(start), shifted(end));
    this.onInput();
  }

  /**
   * Enter inside a list item starts the next one, with the same bullet or
   * the next number; in an item that is still empty it ends the list
   * instead. False when the cursor is not in a list item, and Enter is just
   * Enter.
   */
  private continueList(): boolean {
    const input = this.input;
    if (!input || input.selectionStart !== input.selectionEnd) return false;
    const at = input.selectionStart;
    const from = this.lineStart(at);
    const line = input.value.slice(from, at);
    const item = LIST_ITEM.exec(line);
    // A rule begins like an item and is none; nor is there an item after the one with the longest number.
    if (!item || RULE.test(input.value.slice(from, this.lineEnd(at)))) return false;
    if (item[3] && String(Number(item[3]) + 1).length > MAX_ITEM_DIGITS) return false;
    // An item that holds nothing but spaces is empty as well.
    const empty = line.slice(item[0].length).trim() === '' && input.value.slice(at, this.lineEnd(at)).trim() === '';
    const marker = item[2] ?? `${Number(item[3]) + 1}${item[4]}`;
    const done = empty ? this.replace('', from, this.lineEnd(at)) : this.replace(`\n${item[1]}${marker}${item[5] ? ' [ ]' : ''} `, at, at);
    // What does not fit is not put in, and the key is not left to the box either: it would not fit there.
    if (done) this.onInput();
    return true;
  }

  /**
   * Closes the panel and commits the note. One left empty is removed; one
   * that ends as it began is the note it was, with nothing to undo.
   */
  finish(): void {
    const { panel, input, edge, root } = this;
    const id = this.elementId;
    if (!panel || !input || !edge || !root || !id) return;
    // Blank space at the end is not kept. A note whose text is otherwise what
    // it was keeps the source it had, such an end included: unless the end
    // was taken away and had shown on the canvas (the empty last lines of an
    // unfinished code block), which is a change like any other.
    const typed = input.value.replace(/\s+$/, '');
    const before = this.sourceBefore;
    const note = this.target();
    const endShowed = note !== undefined && fitMarkdownSize({ ...note, source: typed }).height !== fitMarkdownSize({ ...note, source: before }).height;
    const asBefore = typed === before.replace(/\s+$/, '') && (input.value.startsWith(before) || !endShowed);
    const source = asBefore ? this.sourceBefore : typed;
    this.noticeOtherChanges();
    const found = asBefore ? this.found : null;
    const started = asBefore ? this.started : null;
    // Clear first: removing the panel fires `blur`, which calls back in here.
    this.panel = this.input = this.status = this.edge = this.root = null;
    this.elementId = null;
    this.found = this.left = this.started = null;
    this.unlisten?.();
    this.unlisten = null;
    // The canvas has the whole window again.
    edge.detach();
    panel.remove();
    root.classList.remove(OPEN_CLASS);

    const { store } = this.editor;
    const el = store.get(id);
    let kept = false;
    if (el?.type === 'markdown') {
      if (!source.trim()) {
        store.setElements(rebindArrows(store.elements.filter((other) => other.id !== id)));
      } else {
        if (found) {
          // With its text as it was and nothing else changed meanwhile, the
          // drawing is the one the edit found, element for element: opening a
          // note, or writing in it what is taken back again, leaves nothing
          // to undo.
          store.setElements(found);
        } else {
          if (el.source !== source) {
            const next = fitMarkdownSize({ ...el, source });
            store.setElements(rebindArrows(store.elements.map((other) => (other.id === id ? next : other))));
          }
          // What else was changed meanwhile may have been changed back as well (the size of the text
          // stepped up and down again): a drawing that reads as the one the edit found is that one.
          if (started && sameValues(store.elements, started)) store.setElements(started);
        }
        kept = true;
      }
    }
    store.setApp({ editingId: null, selectedIds: new Set(kept ? [id] : []) });
    this.editor.commit();
  }
}
