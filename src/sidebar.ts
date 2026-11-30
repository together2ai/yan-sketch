/**
 * The workspace sidebar: the list of drawings and what can be done to them.
 *
 * The sidebar is a view of `Workspace.state` plus a little state of its own
 * (search text, sort order, keyboard cursor, the name being edited). Every
 * action calls a `Workspace` method and the view follows the state.
 *
 * What can be pressed or can hold the keyboard focus lives as long as what it
 * stands for: a row while its file is listed, the footer's retry button from
 * a failed save until one succeeds. Such elements are updated in place and
 * moved as little as possible, never while the focus is inside one. Taking an
 * element out of the document, even to put it straight back, makes a browser
 * forget a press on it and drop the focus, and the state changes several
 * times per save.
 *
 * Keyboard focus normally stays on the canvas, whose shortcuts listen on
 * `window`. Only the search box, the name field and (for keyboard users) the
 * list take it; opening a drawing gives it back, and nothing done with the
 * keyboard in the sidebar reaches the canvas except the app's own shortcuts.
 *
 * The list is an outline: a board's sub-pages follow it, indented, and can be
 * folded away under it. Which board is under which is the workspace's to know
 * (pages.ts). The sidebar shows it and changes it: from a row's menu, with ⌘]
 * and ⌘[, or by dragging a row onto the board it is to go under. A search
 * lists what it finds without the outline.
 *
 * The sidebar is as wide as the user makes it, by dragging its right edge or
 * moving it with the arrow keys. The width is the sidebar's own to remember,
 * under a key of its own in `localStorage`; whether it is open and how it is
 * sorted are saved by the app, with its settings.
 */

import './sidebar.css';

import { h, toast } from './dom';
import { ICONS } from './icons';
import { MAX_PAGE_LEVEL, ancestorsOf, canMovePage, levelOf, outlinePages, type PageRow } from './pages';
import type { MenuItem } from './ui';
import { IS_MAC, isComposing } from './util';
import { stemOf, validateStem, type FileEntry, type SaveStatus, type Workspace, type WorkspaceState } from './workspace';

export type SortOrder = 'recent' | 'name';

export interface SidebarHooks {
  /** Opens a popup menu at a window position; ui.ts owns popups. */
  openMenu(clientX: number, clientY: number, items: (MenuItem | null)[]): void;
  /** Runs the "import a file" command. */
  importFile(): void;
  /** Runs the toggle_sidebar command (which calls `Sidebar.toggle` and compensates the canvas scroll). */
  toggleSidebar(): void;
  /** Called when a preference the sidebar owns (the sort order) changes, so the app can save it. */
  preferencesChanged(): void;
}

export interface SidebarOptions {
  open: boolean;
  sort: SortOrder;
}

export interface Sidebar {
  toggle(): void;
  readonly open: boolean;
  readonly sort: SortOrder;
  /**
   * Quick open: shows the search box (even when there are few files), focuses
   * it and selects its text. The caller makes the sidebar visible first.
   */
  focusSearch(): void;
  /**
   * Starts renaming the open drawing in place (F2 pressed on the canvas).
   * Does nothing when no drawing is open. The caller makes the sidebar
   * visible first.
   */
  renameCurrent(): void;
}

const MOD = IS_MAC ? '⌘' : 'Ctrl+';
const SHIFT = IS_MAC ? '⇧' : 'Shift+';
const REVEAL_LABEL = IS_MAC ? '在访达中显示' : '在文件管理器中显示';
const TRASH_LABEL = IS_MAC ? '移到废纸篓' : '移到回收站';

/** With fewer drawings than this, the search box only appears when asked for. */
const SEARCH_FROM = 8;
/**
 * A click older than this cannot be the first click of a double click that
 * lands somewhere else. Twice the usual system setting, which the page
 * cannot ask for.
 */
const DOUBLE_CLICK_MS = 1000;
const LIST_ID = 'sidebar-files';
const RENAME_ERROR_ID = 'sidebar-rename-error';

/** What a row's fold button says it does, by whether the sub-pages are folded away. */
const UNFOLD_LABEL = '展开子页';
const FOLD_LABEL = '折叠子页';
/**
 * The fold button's chevron, pointing right: sidebar.css turns it downwards
 * on a row whose sub-pages are on show. Drawn like the icons of icons.ts, at
 * the button's size.
 */
const CHEVRON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
/** The custom property, on a row, that sidebar.css indents it by: its level in the outline. */
const LEVEL_PROPERTY = '--level';

/** How far a pressed row has to be pulled, in CSS pixels, before it is being dragged. */
const DRAG_FROM = 5;
/** Where the name of a dragged board floats: this far to the right of the pointer and below it. */
const DRAG_LABEL_OFFSET = 14;
/** A drag held this near the top or the bottom of the list scrolls it: */
const SCROLL_EDGE = 28;
/** at most this many pixels at a step, less the further the pointer is from the edge, */
const SCROLL_PACE = 6;
/** and a step every so many milliseconds. */
const SCROLL_EVERY = 16;

/** The narrowest and the widest the user can make the sidebar, in CSS pixels. */
const MIN_WIDTH = 200;
const MAX_WIDTH = 480;
/** How wide it is until the user says otherwise. sidebar.css has the same number, for when nothing here has set one. */
const DEFAULT_WIDTH = 248;
/** The most of the window's width the sidebar takes, whatever was chosen: the rest is the canvas's. */
const WINDOW_SHARE = 0.6;
/** How far an arrow key moves the sidebar's edge, and how far with Shift. */
const WIDTH_STEP = 16;
const WIDTH_LEAP = 64;
/** The custom property, on the app's root element, that sidebar.css takes the width from. */
const WIDTH_PROPERTY = '--sidebar-width';
/** Where the chosen width is kept between launches, named like the app's other keys in `localStorage`. */
const WIDTH_KEY = 'inkboard:sidebar:v1';

const STATUS_TEXT: Record<SaveStatus, string> = { saved: '已保存', dirty: '待保存', saving: '正在保存…', error: '保存失败' };

/** What the list is redrawn for; the other fields only concern the footer. */
const LIST_FIELDS = ['ready', 'root', 'files', 'current', 'unavailable', 'pages'] as const;

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });
const dayFormat = new Intl.DateTimeFormat('zh-CN');
const momentFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

/** Natural order of the names as shown: "图 2" before "图 10". */
function byName(a: FileEntry, b: FileEntry): number {
  return collator.compare(stemOf(a.name), stemOf(b.name)) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

const ORDER: Record<SortOrder, (a: FileEntry, b: FileEntry) => number> = {
  recent: (a, b) => b.mtimeMs - a.mtimeMs || byName(a, b),
  name: byName,
};

/**
 * Formats a file's time, or returns `''` for a time that is not a date:
 * `Intl` throws on those, and one broken timestamp must not take the list
 * (and whatever the workspace was doing when it notified) down with it.
 */
function formatTime(format: Intl.DateTimeFormat, ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '' : format.format(date);
}

function relativeTime(ms: number, now: number): string {
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} 小时前`;
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / (60 * 24))} 天前`;
  return formatTime(dayFormat, ms);
}

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * What to say about `raw` as a new name for the file `name` while it is being
 * typed, or `null` for nothing. That a name is in use is only a warning: the
 * list may be out of date, and the folder decides when it is asked.
 */
function nameProblem(raw: string, name: string, files: readonly FileEntry[]): string | null {
  let stem: string;
  try {
    stem = validateStem(raw);
  } catch (error) {
    return messageOf(error, '名称无效');
  }
  const wanted = stem.toLowerCase();
  const taken = files.some((file) => file.name !== name && stemOf(file.name).toLowerCase() === wanted);
  return taken ? `已经有名为“${stem}”的画板` : null;
}

/** Whether exactly the platform's shortcut modifier is held: ⌘ on macOS, Ctrl elsewhere. */
function hasMod(event: KeyboardEvent): boolean {
  return (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey;
}

/**
 * Whether a press is one of the primary button. On macOS a press with Ctrl
 * held is not, whichever button the event names: it is the secondary click
 * there and opens the context menu, as it does on the canvas.
 */
function isPrimaryPress(event: PointerEvent): boolean {
  return event.button === 0 && !(IS_MAC && event.ctrlKey);
}

function isBackslash(event: KeyboardEvent): boolean {
  return event.code === 'Backslash' || event.key === '\\';
}

/**
 * Which way ⌘] or ⌘[ moves a board in the outline: 1 for a level down, -1 for
 * a level up, 0 for any other key. With Shift they are other shortcuts.
 */
function levelShift(event: KeyboardEvent): -1 | 0 | 1 {
  if (!hasMod(event) || event.shiftKey) return 0;
  if (event.code === 'BracketRight' || event.key === ']') return 1;
  return event.code === 'BracketLeft' || event.key === '[' ? -1 : 0;
}

/**
 * The app-level shortcuts, which keep working while focus is in the sidebar:
 * new, quick open, save, export copy, export image, import, toggle sidebar.
 */
function isAppShortcut(event: KeyboardEvent): boolean {
  if (!hasMod(event)) return false;
  if (isBackslash(event)) return !event.shiftKey;
  return (event.shiftKey ? ['s', 'e', 'o'] : ['n', 'o', 's']).includes(event.key.toLowerCase());
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The widths the sidebar can have in a window `windowWidth` wide. A narrow
 * window lowers the maximum and, once that is below the usual minimum, the
 * minimum with it: the canvas keeps its share before the sidebar its width.
 */
function widthLimits(windowWidth: number): { min: number; max: number } {
  const max = Math.min(MAX_WIDTH, Math.floor(windowWidth * WINDOW_SHARE));
  return { min: Math.min(MIN_WIDTH, max), max };
}

/** The width nearest to `width` that the sidebar can have in a window `windowWidth` wide. */
function fitWidth(width: number, windowWidth: number): number {
  const { min, max } = widthLimits(windowWidth);
  return clamp(width, min, max);
}

/**
 * The width chosen in an earlier launch, or `null` when there is nothing to
 * go by: none was kept, the storage cannot be read, or what is there is not a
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

/** Keeps the chosen width for the next launch. */
function storeWidth(width: number): void {
  try {
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width }));
  } catch {
    // Storage full or unavailable: only the width is forgotten.
  }
}

function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function setAttribute(el: Element, name: string, value: string | null): void {
  if (el.getAttribute(name) === value) return;
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}

function setHidden(el: HTMLElement, hidden: boolean): void {
  if (el.hidden !== hidden) el.hidden = hidden;
}

function setClass(el: Element, name: string, on: boolean): void {
  if (el.classList.contains(name) !== on) el.classList.toggle(name, on);
}

/** Sets a custom property in an element's own style, or takes it out with `null`. */
function setProperty(el: HTMLElement, name: string, value: string | null): void {
  if (el.style.getPropertyValue(name) === (value ?? '')) return;
  if (value === null) el.style.removeProperty(name);
  else el.style.setProperty(name, value);
}

/**
 * The longest run of entries of `positions` whose values go up, as the set of
 * their indices. Negative entries take no part.
 */
function longestRisingRun(positions: readonly number[]): Set<number> {
  // `ends[k]` is the entry that ends the best run of k + 1 entries so far (the
  // one with the lowest value); `previous` leads from an entry back through its run.
  const ends: number[] = [];
  const previous = positions.map(() => -1);
  positions.forEach((position, index) => {
    if (position < 0) return;
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (positions[ends[middle]] < position) low = middle + 1;
      else high = middle;
    }
    previous[index] = low > 0 ? ends[low - 1] : -1;
    ends[low] = index;
  });
  const run = new Set<number>();
  for (let index = ends.length > 0 ? ends[ends.length - 1] : -1; index >= 0; index = previous[index]) run.add(index);
  return run;
}

/**
 * Makes `wanted` the children of `parent`, in order. Moving a node takes it
 * out of the document for a moment, so as few children are moved as the new
 * order allows (when one row changes place, that row alone), and `held`, the
 * one with the keyboard focus inside, never is: the others move around it.
 */
function arrange(parent: Element, wanted: readonly Element[], held: Element | null): void {
  let child = parent.firstElementChild;
  let inPlace = 0;
  while (child && child === wanted[inPlace]) {
    child = child.nextElementSibling;
    inPlace++;
  }
  if (!child && inPlace === wanted.length) return;

  const keep = new Set(wanted);
  for (const stale of [...parent.children]) if (!keep.has(stale)) stale.remove();
  // Where each wanted child is now; -1 for one that is not there yet.
  const now = new Map([...parent.children].map((el, index) => [el, index]));
  const places = wanted.map((el) => now.get(el) ?? -1);
  // The children that stay are the most that are in order already. Around
  // `held`, only those on the side of it where they belong can be among them.
  const pin = held ? wanted.indexOf(held) : -1;
  const pinPlace = pin < 0 ? -1 : places[pin];
  const staying = longestRisingRun(
    pinPlace < 0 ? places : places.map((place, index) => (index === pin || (index < pin) === (place < pinPlace) ? place : -1)),
  );
  let next: Element | null = null;
  for (let index = wanted.length - 1; index >= 0; index--) {
    if (!staying.has(index)) parent.insertBefore(wanted[index], next);
    next = wanted[index];
  }
}

/** One drawing in the list. */
interface Row {
  el: HTMLLIElement;
  label: HTMLSpanElement;
  time: HTMLSpanElement;
  more: HTMLButtonElement;
  /** Folds its sub-pages away, or shows them again. Hidden on a row that shows none. */
  fold: HTMLButtonElement;
}

/**
 * A press on a row, and the drag of that row it becomes once the pointer has
 * pulled away from where it pressed.
 */
interface RowDrag {
  pointerId: number;
  /** The board that was pressed. */
  name: string;
  fromX: number;
  fromY: number;
  /** Where the pointer is now. */
  x: number;
  y: number;
  /**
   * The board's name, floating by the pointer. There from the moment the
   * press became a drag: until then it is `null`, and the press may yet be a click.
   */
  label: HTMLElement | null;
  /** The row of the board that is dragged, marked as such. */
  source: Element | null;
  /** Where a release would file the board: under this board, at the top level (`null`), or nowhere. */
  to: string | null | undefined;
  /** The row under the pointer that says so: it would take the board, or will not have it. */
  marked: Element | null;
}

/** The name field, while it is open on a row. */
interface Renaming {
  name: string;
  input: HTMLInputElement;
  /** The line under the row that says why the typed name will not do. */
  errorLine: HTMLLIElement;
  /**
   * The file as it was when the field opened. The list orders the row by
   * this, so that the row stays where it is while its name is being typed.
   */
  placed: FileEntry;
  /** Handles a key pressed in the field; returns whether it was one of the field's. */
  onKey(event: KeyboardEvent): boolean;
  /**
   * Accepts the typed name. A name that will not do keeps the field open with
   * the reason shown if `insist` is set (Enter), and is dropped otherwise
   * (focus went elsewhere).
   */
  submit(insist: boolean): void;
  /** Looks at the typed name again, after the names in use changed. */
  recheck(): void;
  /** Closes the field without renaming. */
  end(): void;
}

export function mountSidebar(root: HTMLElement, workspace: Workspace, hooks: SidebarHooks, options: SidebarOptions): Sidebar {
  let open = options.open;
  let sort = options.sort;
  /** What the list is filtered by: the search text, trimmed. */
  let query = '';
  /**
   * Keyboard cursor: the row that Enter, F2 and Delete act on, distinct from
   * the open drawing. Always a row on show, or `null` when there is none.
   */
  let cursor: string | null = null;
  let renaming: Renaming | null = null;
  /** Files on show, in order. */
  let shown: FileEntry[] = [];
  /**
   * Where each file on show stands in the outline: its level, the board it
   * is under, whether it has sub-pages and whether they are folded away.
   * Empty during a search, whose list is flat.
   */
  let outline = new Map<string, PageRow<FileEntry>>();
  /** Rows on show, by file name. */
  const rows = new Map<string, Row>();
  let rowsMade = 0;

  // ---------------------------------------------------------------- header

  const rootName = h('span', { class: 'sidebar-root-name' });
  const rootButton = h('button', { class: 'sidebar-root', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, rootName);

  /** The folder menu while it is showing. */
  let folderMenu: Element | null = null;
  // Popups belong to ui.ts and close in ways the sidebar is not told about,
  // so `aria-expanded` follows the menu element itself.
  const folderMenuWatch = new MutationObserver(() => {
    if (folderMenu?.isConnected) return;
    folderMenu = null;
    folderMenuWatch.disconnect();
    rootButton.setAttribute('aria-expanded', 'false');
  });

  const showingMenu = (): Element | null => root.querySelector('[role="menu"]');

  function openFolderMenu(): void {
    const box = rootButton.getBoundingClientRect();
    const sortBy = (order: SortOrder, label: string): MenuItem => ({ label, checked: sort === order, run: () => setSort(order) });
    hooks.openMenu(box.left, box.bottom + 4, [
      workspace.native ? { label: `${REVEAL_LABEL}工作区`, run: () => void workspace.reveal(null) } : null,
      workspace.native ? { label: '更换文件夹…', run: () => void workspace.changeFolder() } : null,
      null,
      sortBy('recent', '最近修改'),
      sortBy('name', '名称'),
      null,
      { label: '导入文件…', shortcut: `${SHIFT}${MOD}O`, run: () => hooks.importFile() },
      { label: '刷新列表', run: () => void workspace.refresh() },
    ]);
    folderMenu = showingMenu();
    if (!folderMenu) return;
    rootButton.setAttribute('aria-expanded', 'true');
    folderMenuWatch.observe(root, { childList: true, subtree: true });
  }

  // Pressing the button while its menu is showing closes the menu (any press
  // outside a popup does); the click that follows must not open it again.
  // That is a click made with a pointer: one made with the keyboard counts no
  // clicks (`detail` 0) and has no press of its own, only perhaps an old one
  // that was released elsewhere.
  let pressedWhileExpanded = false;
  rootButton.addEventListener('pointerdown', () => {
    pressedWhileExpanded = rootButton.getAttribute('aria-expanded') === 'true';
  });
  rootButton.addEventListener('click', (event) => {
    const closedByPress = event.detail > 0 && pressedWhileExpanded && rootButton.getAttribute('aria-expanded') !== 'true';
    pressedWhileExpanded = false;
    if (!closedByPress) openFolderMenu();
  });

  const header = h(
    'header',
    { class: 'sidebar-header' },
    rootButton,
    h('button', {
      class: 'icon-btn',
      title: `新建画板 — ${MOD}N`,
      'aria-label': '新建画板',
      html: ICONS.plus,
      onclick: () => void workspace.create(),
    }),
    h('button', {
      class: 'icon-btn',
      title: `隐藏侧边栏 — ${MOD}\\`,
      'aria-label': '隐藏侧边栏',
      html: ICONS.sidebar,
      onclick: () => hooks.toggleSidebar(),
    }),
  );

  function setSort(order: SortOrder): void {
    if (order === sort) return;
    sort = order;
    renderList();
    // Every row may have moved. The one the user is at stays in view: the
    // cursor row while the keyboard is driving the list, else the open drawing.
    const driving = document.activeElement === list || document.activeElement === search;
    reveal(driving ? cursor : workspace.state.current);
    hooks.preferencesChanged();
  }

  // ---------------------------------------------------------------- search

  // A combobox over the list: focus stays in the box while the arrow keys
  // move the cursor row, which `aria-activedescendant` points at.
  const search = h('input', {
    class: 'sidebar-search',
    type: 'text',
    role: 'combobox',
    placeholder: '搜索画板',
    'aria-label': '搜索画板',
    'aria-controls': LIST_ID,
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  // While an input method is composing, the text is not yet what the user means.
  search.addEventListener('input', (event) => {
    if (!(event as InputEvent).isComposing) setQuery(search.value);
  });
  search.addEventListener('compositionend', () => setQuery(search.value));
  search.addEventListener('blur', syncSearch);

  function setQuery(text: string): void {
    const next = text.trim();
    if (next === query) return;
    query = next;
    // Typing aims at the best match; without a query the cursor returns to the open drawing.
    cursor = null;
    renderList();
  }

  function clearQuery(): void {
    search.value = '';
    setQuery('');
  }

  /**
   * Shows the search box while it is of use: with many drawings, a query, or
   * the focus. A box that lost the focus only because its window did is still
   * the active element, and stays.
   */
  function syncSearch(): void {
    const inUse = document.activeElement === search || query !== '';
    setHidden(search, !inUse && workspace.state.files.length < SEARCH_FROM);
  }

  /** Ends a search: a drawing has been opened, the one looked for or another. */
  function endSearch(): void {
    search.value = query = '';
    if (document.activeElement === search) search.blur();
  }

  function focusSearch(): void {
    if (!open) return;
    search.hidden = false;
    search.focus();
    search.select();
  }

  // ------------------------------------------------------------------ list

  const list = h('ul', { class: 'file-list', id: LIST_ID, role: 'listbox', tabindex: 0, 'aria-label': '画板' });
  /** What is said under the list, or in its place: loading, problems, hints. */
  const note = h('div', { class: 'sidebar-note' });
  const body = h('div', { class: 'sidebar-body' }, list, note);
  /** The footer's line of text. Replaced by a new element when it changes: an alert is announced as it appears. */
  let statusLine = h('span', { class: 'sidebar-status-text' });
  const retry = h('button', { class: 'sidebar-retry', onclick: () => void workspace.saveNow() }, '重试');
  const status = h('footer', { class: 'sidebar-status' }, statusLine);
  const sidebar = h('aside', { class: 'sidebar', 'aria-label': '工作区' }, header, search, body, status);
  // Before the floating controls, so that Tab reaches the leftmost region first.
  root.insertBefore(sidebar, [...root.children].find((child) => child.classList.contains('ui')) ?? null);

  function addRow(name: string): Row {
    const label = h('span', { class: 'file-name' });
    const time = h('span', { class: 'file-time' });
    // For the pointer only. With the keyboard the same menu opens on Shift+F10
    // or the menu key, so the button stays out of the option's semantics.
    const more = h('button', { class: 'icon-btn file-more', title: '更多操作', tabindex: -1, 'aria-hidden': 'true', html: ICONS.more });
    // For the pointer only, too. With the keyboard the arrow keys fold and
    // unfold, and the row itself says which it is. Last in the row, though it
    // shows before the name: sidebar.css puts it there.
    const fold = h('button', { class: 'file-fold', tabindex: -1, 'aria-hidden': 'true', hidden: true, html: CHEVRON });
    const el = h('li', { class: 'file-row', id: `file-row-${++rowsMade}`, role: 'option', 'data-name': name }, label, time, more, fold);
    const row: Row = { el, label, time, more, fold };
    rows.set(name, row);
    return row;
  }

  /**
   * The file whose row `target` is in, for a click or a menu. Not the row
   * whose name is being edited: there a click is part of the editing, and
   * the name it would act on is about to change.
   */
  function nameAt(target: EventTarget | null): string | null {
    const name = target instanceof Element ? target.closest<HTMLElement>('.file-row')?.dataset.name : undefined;
    return name === undefined || name === renaming?.name ? null : name;
  }

  const cursorIndex = (): number => shown.findIndex((file) => file.name === cursor);

  /** Scrolls the list, if it has to, until the row of `name` is in view. */
  function reveal(name: string | null): void {
    if (name) rows.get(name)?.el.scrollIntoView({ block: 'nearest' });
  }

  /** Puts the cursor on the row of `name`, if that is on show, and brings it into view. */
  function setCursor(name: string): void {
    if (!rows.has(name)) return;
    cursor = name;
    renderList();
    reveal(cursor);
  }

  function moveCursor(index: number): void {
    const file = shown[Math.max(0, Math.min(shown.length - 1, index))];
    if (file) setCursor(file.name);
  }

  /** Gives the keyboard back to the canvas if something in the sidebar has it. */
  function releaseFocus(): void {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && sidebar.contains(focused)) focused.blur();
  }

  /** Opens a drawing the user picked and gives the keyboard back to the canvas. */
  function activate(name: string): void {
    endSearch();
    cursor = name;
    releaseFocus();
    // Picked among search results, it may be folded away. It is brought out
    // here rather than when it opens: it may be the open drawing already, and
    // its row, which may be clicked a second time, stays the one that it is.
    unfoldTo(name);
    renderList();
    void workspace.open(name);
  }

  /**
   * How many drawings are being deleted from the keyboard. That goes down the
   * list: the cursor takes the place of the deleted row, and is not to follow
   * the drawing the workspace opens when the deleted one was open. A count,
   * since a slow folder can have more than one deletion under way.
   */
  let keyboardDeletions = 0;

  async function trash(name: string): Promise<void> {
    const fromList = document.activeElement === list;
    if (!fromList) return workspace.remove(name);
    keyboardDeletions++;
    try {
      await workspace.remove(name);
    } finally {
      keyboardDeletions--;
    }
    // The confirmation dialog took the focus and gave it to nobody.
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (lost && open && !list.hidden) list.focus();
    // The list may have scrolled to a drawing that opened instead.
    reveal(cursor);
  }

  // --------------------------------------------------------------- outline

  /** True while `unfoldTo` is unfolding boards: the sidebar follows once the last of them is. */
  let unfolding = false;

  /**
   * Unfolds every board that `name` is folded away in, so that its row is on
   * show. The workspace unfolds one board at a time, and says so each time.
   * The list is drawn when they all are: in between it is still without the
   * row, and a cursor that was put on it would go to the board it is folded
   * into, to stay there.
   */
  function unfoldTo(name: string): void {
    const { pages } = workspace.state;
    const folded = ancestorsOf(pages, name).filter((above) => pages.collapsed.includes(above));
    if (folded.length === 0) return;
    unfolding = true;
    try {
      for (const above of folded) workspace.setPageCollapsed(above, false);
    } finally {
      unfolding = false;
    }
    // Nothing unfolds while the workspace is between two folders.
    if (workspace.state.pages !== pages) sync();
  }

  /** Folds the sub-pages of a row away, or shows them again. */
  function toggleFold(name: string): void {
    const at = outline.get(name);
    if (at?.hasChildren) workspace.setPageCollapsed(name, !at.collapsed);
  }

  /**
   * The board that "make sub-page" files `name` under: its sibling just above
   * it, as the list is ordered. `null` when it has none, or cannot go under
   * it: its own sub-pages would end up deeper than the outline goes.
   */
  function siblingAbove(name: string): string | null {
    const at = outline.get(name);
    if (!at) return null;
    let above: string | null = null;
    for (const file of shown) {
      if (file.name === name) break;
      if (outline.get(file.name)?.parent === at.parent) above = file.name;
    }
    return above !== null && canMovePage(workspace.state.pages, name, above) === 'ok' ? above : null;
  }

  /**
   * Files `name` under `parent`, or at the top level with `null`, and keeps
   * its row in view: among its new siblings it may be far from where it was.
   */
  function moveUnder(name: string, parent: string | null): void {
    if (workspace.movePage(name, parent)) reveal(name);
  }

  /** One level down: `name` becomes a sub-page of the board above it. Does nothing when it cannot. */
  function demote(name: string): void {
    const parent = siblingAbove(name);
    if (parent !== null) moveUnder(name, parent);
  }

  /** One level up: `name` leaves the board it is under for that board's own level. Does nothing at the top. */
  function promote(name: string): void {
    const parent = outline.get(name)?.parent ?? null;
    if (parent !== null) moveUnder(name, outline.get(parent)?.parent ?? null);
  }

  /**
   * Makes a new board under `name`. It opens, so the keyboard goes back to
   * the canvas, as it does for a drawing the user picked.
   */
  function addSubpage(name: string): void {
    releaseFocus();
    void workspace.createSubpage(name);
  }

  function openRowMenu(name: string, clientX: number, clientY: number): void {
    // No row is dragged about under a menu. While one is being dragged there
    // is no menu to be had, and a menu that opens is what comes of a press on
    // a row that was still held: it is over as a press that may yet drag.
    if (rowDrag?.label) return;
    endRowDrag();
    // A menu takes the keyboard while its items are stepped through with the
    // arrow keys, and gives it to nobody when one is picked. Opened while the
    // list had it, what is picked is done as its key would do it in the list.
    const fromList = document.activeElement === list;
    const run = (action: () => void) => () => {
      if (fromList) list.focus();
      action();
    };
    // Where the row stands in the outline. A search shows none: there a board
    // can be given a sub-page, which opens and ends the search, but not be
    // moved about or folded in an outline that is not on show.
    const at = outline.get(name);
    const level = at?.level ?? levelOf(workspace.state.pages, name);
    hooks.openMenu(clientX, clientY, [
      { label: '打开', run: run(() => activate(name)), disabled: name === workspace.state.current },
      { label: '重命名', shortcut: 'F2', run: run(() => startRename(name)) },
      { label: '创建副本', run: run(() => void workspace.duplicate(name)) },
      workspace.native ? { label: REVEAL_LABEL, run: run(() => void workspace.reveal(name)) } : null,
      null,
      { label: '新建子页', run: () => addSubpage(name), disabled: level >= MAX_PAGE_LEVEL },
      at ? { label: '降为子页', shortcut: `${MOD}]`, run: run(() => demote(name)), disabled: siblingAbove(name) === null } : null,
      at ? { label: '升一级', shortcut: `${MOD}[`, run: run(() => promote(name)), disabled: at.parent === null } : null,
      at?.hasChildren
        ? { label: at.collapsed ? UNFOLD_LABEL : FOLD_LABEL, run: run(() => workspace.setPageCollapsed(name, !at.collapsed)) }
        : null,
      null,
      { label: workspace.native ? TRASH_LABEL : '删除', shortcut: IS_MAC ? '⌘⌫' : 'Delete', run: run(() => void trash(name)), danger: true },
    ]);
  }

  /** Opens a row's menu under its "more" button, for the button itself and for the keyboard. */
  function openRowMenuAtRow(name: string): void {
    const box = rows.get(name)?.more.getBoundingClientRect();
    if (box) openRowMenu(name, box.left, box.bottom + 2);
  }

  /**
   * The row that the first click of the series of clicks in progress landed
   * on, and when: what a double click is about, even if the list moved under
   * it since. `null` when that click landed on no row, or not in the list.
   */
  let clicked: { name: string; at: number } | null = null;
  /**
   * True from the moment a press became the drag of a row until the next
   * press of the button that drags: the click that its release makes, and
   * the double click that click may complete, are not meant as such.
   */
  let dragged = false;

  // Every series of clicks begins with a press that counts as the first,
  // wherever it lands. Seen on its way down, since the press may be on a
  // popup menu lying over the list.
  document.addEventListener(
    'mousedown',
    (event) => {
      if (event.detail <= 1) clicked = null;
      // Only the primary button drags, and only its release clicks. Another
      // button pressed before that release is not the next press, be it in
      // the middle of the drag or after the drag was called off.
      if (event.button === 0) dragged = false;
    },
    true,
  );
  list.addEventListener('click', (event) => {
    if (dragged) return;
    const target = event.target as Element;
    const name = nameAt(target);
    if (name && target.closest('.file-more')) {
      openRowMenuAtRow(name);
      return;
    }
    // Every click on the fold button folds or unfolds, the second click of a
    // double click like the first.
    if (name && target.closest('.file-fold')) {
      toggleFold(name);
      return;
    }
    // The second click of a double click only leads to the `dblclick`.
    if (event.detail > 1) return;
    clicked = name ? { name, at: event.timeStamp } : null;
    if (name) activate(name);
  });
  list.addEventListener('dblclick', (event) => {
    const first = clicked;
    // Spent: it is not the first click of whatever double click comes next.
    clicked = null;
    const target = event.target as Element;
    if (!first || dragged || target.closest('.file-more, .file-fold')) return;
    // Still on the row it began on, there is no doubt which row is meant,
    // however slowly the user clicks. On another row, either the list moved
    // under the pointer, or the series began with a press the page never saw
    // (on a native menu, or to bring the window forward) and the click
    // remembered here is an old one. Only its age tells the two apart.
    if (nameAt(target) === first.name || event.timeStamp - first.at <= DOUBLE_CLICK_MS) startRename(first.name);
  });
  // While a row is being dragged, the request does not get this far: see `onRowDragMenu`.
  list.addEventListener('contextmenu', (event) => {
    const name = nameAt(event.target);
    // Asked for on the list itself, by keyboard or assistive technology, the
    // menu is the cursor row's.
    if (name) openRowMenu(name, event.clientX, event.clientY);
    else if (event.target === list && cursor) openRowMenuAtRow(cursor);
    else return;
    event.preventDefault();
  });

  // -------------------------------------------------------------- dragging

  // A row is dragged onto the board it is to be a sub-page of, or to the
  // empty part of the list to be a top-level board again. By hand, on pointer
  // events: the drag and drop a browser offers begins with a press that is
  // left to it, and every press in the sidebar is prevented, for the keyboard
  // to stay on the canvas.

  /** The press on a row that may become a drag, or the drag it became. */
  let rowDrag: RowDrag | null = null;
  /** The timer that scrolls the list under a drag held at its top or its bottom edge. */
  let creeping: number | undefined;

  /**
   * How far the list scrolls at each step with the pointer at `x`, `y`: not
   * at all away from its top and bottom edges, more the nearer the pointer
   * is to one, most beyond it. Not at all either when the list is all on
   * show, or with the pointer off to its side: out over the canvas it is
   * near no edge of the list, at whatever height.
   */
  function scrollPace(x: number, y: number): number {
    if (body.scrollHeight <= body.clientHeight) return 0;
    const box = body.getBoundingClientRect();
    if (x < box.left || x > box.right) return 0;
    const above = box.top + SCROLL_EDGE - y;
    const below = y - (box.bottom - SCROLL_EDGE);
    const depth = Math.max(above, below);
    if (depth <= 0) return 0;
    const pace = Math.ceil(Math.min(1, depth / SCROLL_EDGE) * SCROLL_PACE);
    return above > 0 ? -pace : pace;
  }

  function creep(): void {
    const pace = rowDrag?.label ? scrollPace(rowDrag.x, rowDrag.y) : 0;
    if (pace === 0) return;
    const from = body.scrollTop;
    body.scrollTop = clamp(from + pace, 0, body.scrollHeight - body.clientHeight);
    // The rows moved under a pointer that did not.
    if (body.scrollTop !== from) aimRowDrag();
  }

  /** Starts the scrolling of the list under the drag, or stops it. */
  function setCreeping(on: boolean): void {
    if (on === (creeping !== undefined)) return;
    if (on) {
      creeping = window.setInterval(creep, SCROLL_EVERY);
    } else {
      window.clearInterval(creeping);
      creeping = undefined;
    }
  }

  /**
   * Works out, from what is under the pointer, where a release would file the
   * dragged board, and marks it: the row that would take the board or the row
   * that will not have it, or the list as a whole for the top level.
   */
  function aimRowDrag(): void {
    const drag = rowDrag;
    if (!drag?.label) return;
    // The pointer is the list's for the length of the drag: its events no
    // longer say what it is over.
    const under = document.elementFromPoint(drag.x, drag.y);
    const row = under?.closest<HTMLElement>('.file-row') ?? null;
    const over = row && list.contains(row) ? row.dataset.name : undefined;
    const { pages } = workspace.state;
    let to: string | null | undefined;
    let refused = false;
    if (over !== undefined) {
      const verdict = canMovePage(pages, drag.name, over);
      if (verdict === 'ok') to = over;
      // Where it is already, and the board itself, are no place to mark:
      // nothing would come of a release there, and nothing is wrong with it.
      else refused = verdict !== 'same' && verdict !== 'self';
    } else if (under && body.contains(under) && canMovePage(pages, drag.name, null) === 'ok') {
      // Beside the rows, or below the last of them.
      to = null;
    }
    drag.to = to;
    const marked = typeof to === 'string' || refused ? row : null;
    if (drag.marked !== marked) drag.marked?.classList.remove('drop-target', 'drop-refused');
    drag.marked = marked;
    if (marked) {
      setClass(marked, 'drop-target', !refused);
      setClass(marked, 'drop-refused', refused);
    }
    setClass(list, 'drop-top', to === null);
    // For the cursor, which is not the row's to choose while the list has the pointer.
    setClass(sidebar, 'refusing', refused);
  }

  // A row that is pressed is followed from the window, on the way down.
  // Until the press is a drag the pointer is nobody's: what it does arrives
  // at whatever it is over, and that is not the list for long when the press
  // was near the list's edge, or is let go beside it. Once it is a drag, the
  // list has the pointer, and what it does passes the window on its way there.

  const onRowDragMove = (event: PointerEvent): void => {
    const drag = rowDrag;
    if (event.pointerId !== drag?.pointerId) return;
    // A press that was let go where the page did not hear of it: the pointer
    // is back with no button down.
    if (!(event.buttons & 1)) return endRowDrag();
    drag.x = event.clientX;
    drag.y = event.clientY;
    // Until it has pulled away, the press may yet be a click.
    if (!drag.label && Math.hypot(drag.x - drag.fromX, drag.y - drag.fromY) <= DRAG_FROM) return;
    const label = drag.label ?? startRowDrag(drag);
    label.style.transform = `translate(${drag.x + DRAG_LABEL_OFFSET}px, ${drag.y + DRAG_LABEL_OFFSET}px)`;
    aimRowDrag();
    setCreeping(scrollPace(drag.x, drag.y) !== 0);
  };

  const onRowDragRelease = (event: PointerEvent): void => {
    const drag = rowDrag;
    if (event.pointerId !== drag?.pointerId) return;
    if (drag.label) {
      // The board goes where the pointer lets go of it.
      drag.x = event.clientX;
      drag.y = event.clientY;
      aimRowDrag();
    }
    endRowDrag();
    // Let go over a board that will not have it, or over nothing at all,
    // nothing happens and nothing is said: the mark under the pointer said it.
    if (drag.to !== undefined) workspace.movePage(drag.name, drag.to);
  };

  /** The pointer was cancelled, or the list no longer has it. */
  const onRowDragLost = (event: PointerEvent): void => {
    if (event.pointerId === rowDrag?.pointerId) endRowDrag();
  };

  // What `openRowMenu` says of a row's menu goes for any other, the system's
  // or the canvas's: asked for while a row is pressed, wherever the pointer
  // has got to, it ends the press, and while a row is being dragged it is not
  // to be had.
  const onRowDragMenu = (event: MouseEvent): void => {
    if (!rowDrag?.label) return endRowDrag();
    event.preventDefault();
    event.stopPropagation();
  };

  // Escape calls the drag off wherever the keyboard is, which is the canvas
  // as a rule. Caught on its way down: the key is nobody else's meanwhile.
  const onRowDragKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    endRowDrag();
  };

  /**
   * Makes a drag of the press, which has pulled far enough from where it
   * began. The pointer is the list's from here on, wherever it goes: neither
   * the canvas nor the buttons it passes over hear of it. Returns the board's
   * name as it floats by the pointer.
   */
  function startRowDrag(drag: RowDrag): HTMLElement {
    list.setPointerCapture(drag.pointerId);
    dragged = true;
    const label = h('div', { class: 'file-drag-label', 'aria-hidden': 'true' }, stemOf(drag.name));
    drag.label = label;
    drag.source = rows.get(drag.name)?.el ?? null;
    drag.source?.classList.add('drag-source');
    sidebar.append(label);
    sidebar.classList.add('dragging');
    window.addEventListener('keydown', onRowDragKey, true);
    // A window in the background may never hear of the release.
    window.addEventListener('blur', endRowDrag);
    return label;
  }

  /**
   * Ends the press, or the drag it became, with the board where it was. A
   * release that files it elsewhere does so once this has cleared up.
   */
  function endRowDrag(): void {
    const drag = rowDrag;
    if (!drag) return;
    rowDrag = null;
    window.removeEventListener('pointermove', onRowDragMove, true);
    window.removeEventListener('pointerup', onRowDragRelease, true);
    window.removeEventListener('pointercancel', onRowDragLost, true);
    window.removeEventListener('lostpointercapture', onRowDragLost, true);
    window.removeEventListener('pointerdown', endRowDrag, true);
    window.removeEventListener('contextmenu', onRowDragMenu, true);
    if (!drag.label) return;
    if (list.hasPointerCapture(drag.pointerId)) list.releasePointerCapture(drag.pointerId);
    setCreeping(false);
    drag.label.remove();
    drag.source?.classList.remove('drag-source');
    drag.marked?.classList.remove('drop-target', 'drop-refused');
    list.classList.remove('drop-top');
    sidebar.classList.remove('dragging', 'refusing');
    window.removeEventListener('keydown', onRowDragKey, true);
    window.removeEventListener('blur', endRowDrag);
  }

  list.addEventListener('pointerdown', (event) => {
    const name = nameAt(event.target);
    // A finger scrolls the list. A search lists no outline to drag about in,
    // and a press while a name is being edited is what accepts the name.
    if (!name || !isPrimaryPress(event) || event.pointerType === 'touch' || query !== '' || renaming) return;
    // The buttons of a row are pressed, not dragged by.
    if ((event.target as Element).closest('button')) return;
    const { pointerId, clientX: x, clientY: y } = event;
    rowDrag = { pointerId, name, fromX: x, fromY: y, x, y, label: null, source: null, to: undefined, marked: null };
    window.addEventListener('pointermove', onRowDragMove, true);
    window.addEventListener('pointerup', onRowDragRelease, true);
    window.addEventListener('pointercancel', onRowDragLost, true);
    window.addEventListener('lostpointercapture', onRowDragLost, true);
    // One pointer at a time, the latest: the next press, on a row or anywhere
    // else, is another. That also ends a press, or a drag, whose release
    // never arrived.
    window.addEventListener('pointerdown', endRowDrag, true);
    window.addEventListener('contextmenu', onRowDragMenu, true);
  });
  // The rows also move under a pointer that holds still: the wheel scrolls them.
  body.addEventListener('scroll', aimRowDrag);

  // ----------------------------------------------------------------- width

  /**
   * The width the user chose. What is on show is as much of it as the window
   * allows: a narrow window borrows from it, and gives it back on growing.
   */
  let width = storedWidth() ?? DEFAULT_WIDTH;
  /** The width that is kept for the next launch, or would be read as such. */
  let kept = width;

  // The sidebar's right edge, a window splitter: dragged with a pointer, or
  // moved with the arrow keys by whoever reached it with Tab.
  const resizer = h('div', {
    class: 'sidebar-resizer',
    role: 'separator',
    tabindex: 0,
    'aria-orientation': 'vertical',
    'aria-label': '调整侧边栏宽度',
  });

  /** How wide the sidebar is on show. */
  const shownWidth = (): number => fitWidth(width, window.innerWidth);

  /**
   * Puts the width on show, and into what the edge says of itself. The canvas
   * follows by itself: its stage starts where the sidebar ends (sidebar.css),
   * and the editor watches the size of its stage.
   */
  function renderWidth(): void {
    const { min, max } = widthLimits(window.innerWidth);
    const shown = shownWidth();
    // Everything in the app inherits the property: it is not set for nothing.
    if (root.style.getPropertyValue(WIDTH_PROPERTY) !== `${shown}px`) root.style.setProperty(WIDTH_PROPERTY, `${shown}px`);
    setAttribute(resizer, 'aria-valuemin', String(min));
    setAttribute(resizer, 'aria-valuemax', String(max));
    setAttribute(resizer, 'aria-valuenow', String(shown));
  }

  /** Takes `chosen` as the width the user wants, however much of it the window shows. */
  function chooseWidth(chosen: number): void {
    width = chosen;
    renderWidth();
  }

  /** Moves the edge to where the sidebar is `wanted` pixels wide, or as near to it as the limits allow. */
  function resizeTo(wanted: number): void {
    const next = fitWidth(Math.round(wanted), window.innerWidth);
    // An edge pushed against a limit goes nowhere, and what was chosen stays:
    // in a narrow window that may be more than is on show.
    if (next !== shownWidth()) chooseWidth(next);
  }

  /** Keeps the chosen width for the next launch, unless it is the one kept already. */
  function rememberWidth(): void {
    if (width === kept) return;
    kept = width;
    storeWidth(width);
  }

  /**
   * The drag of the edge in progress: the pointer that drags, where it and
   * the edge were when it pressed, and the width chosen until then.
   */
  let drag: { pointerId: number; fromX: number; fromWidth: number; chosen: number } | null = null;

  // Escape calls a drag off wherever the keyboard is, which is seldom the
  // edge: a press does not take the focus. Caught on its way down, since the
  // key is nobody else's while the drag lasts.
  const onDragKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    endDrag(true);
  };

  /**
   * Ends the drag. The width it led to is kept for the next launch, once
   * rather than at every step of the way; with `restore`, the width is again
   * what it was before the drag.
   */
  function endDrag(restore = false): void {
    if (!drag) return;
    const { pointerId, chosen } = drag;
    drag = null;
    if (resizer.hasPointerCapture(pointerId)) resizer.releasePointerCapture(pointerId);
    root.classList.remove('sidebar-resizing');
    window.removeEventListener('keydown', onDragKey, true);
    if (restore) chooseWidth(chosen);
    rememberWidth();
  }

  resizer.addEventListener('pointerdown', (event) => {
    if (!isPrimaryPress(event)) return;
    // One pointer at a time, the latest. That also ends a drag whose release
    // never arrived, which would otherwise be the last one ever.
    endDrag();
    // From here on the pointer is the edge's wherever it goes: the canvas and
    // the rows it passes over hear nothing of it.
    resizer.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, fromX: event.clientX, fromWidth: shownWidth(), chosen: width };
    root.classList.add('sidebar-resizing');
    window.addEventListener('keydown', onDragKey, true);
  });
  resizer.addEventListener('pointermove', (event) => {
    if (event.pointerId === drag?.pointerId) resizeTo(drag.fromWidth + event.clientX - drag.fromX);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    resizer.addEventListener(type, (event) => {
      if (event.pointerId === drag?.pointerId) endDrag();
    });
  }
  resizer.addEventListener('dblclick', () => {
    chooseWidth(DEFAULT_WIDTH);
    rememberWidth();
  });
  // A window that got narrower leaves the canvas its share.
  window.addEventListener('resize', renderWidth);

  function onResizerKey(event: KeyboardEvent): boolean {
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    // Shift makes the arrow keys go further, and makes no difference to the others.
    const step = event.shiftKey ? WIDTH_LEAP : WIDTH_STEP;
    switch (event.key) {
      case 'ArrowLeft':
        resizeTo(shownWidth() - step);
        break;
      case 'ArrowRight':
        resizeTo(shownWidth() + step);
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

  // ---------------------------------------------------------------- render

  /** The open drawing the list was last scrolled to. */
  let revealed: string | null = null;

  function renderList(): void {
    const { state } = workspace;
    const needle = query.toLowerCase();
    const cursorWas = cursorIndex();
    // A row stays where it is while its name is being edited, whatever
    // happens to its file meanwhile (a save gives it a new time).
    const placed = (file: FileEntry): FileEntry => (renaming?.name === file.name ? renaming.placed : file);
    const order = (a: FileEntry, b: FileEntry): number => ORDER[sort](placed(a), placed(b));
    // One row per name. The workspace can list a name twice for a moment: a
    // drawing renamed to the name of one that was deleted by another program,
    // until the folder is read again.
    const listed = new Set<string>();
    const files: FileEntry[] = [];
    for (const file of [...state.files].sort(order)) {
      if (listed.has(file.name)) continue;
      listed.add(file.name);
      files.push(file);
    }
    if (query === '') {
      // Every board under the board it is a sub-page of, siblings in the
      // chosen order, and without the sub-pages that are folded away.
      const lines = outlinePages(state.pages, files, order);
      shown = lines.map((line) => line.file);
      outline = new Map(lines.map((line) => [line.file.name, line]));
    } else {
      // A search looks through all the boards, folded away or not, and lists
      // what it finds as it comes.
      shown = files.filter((file) => stemOf(file.name).toLowerCase().includes(needle));
      outline = new Map();
    }
    const names = new Set(shown.map((file) => file.name));
    /** The row that stands for a board: its own, or that of the nearest board it is folded away in. */
    const standIn = (name: string | null): string | null => {
      if (name === null || names.has(name)) return name;
      return (query === '' && ancestorsOf(state.pages, name).find((above) => names.has(above))) || null;
    };

    // The file whose name is being edited went away: renamed (the edit is
    // done), or deleted or renamed by another program.
    if (renaming && !names.has(renaming.name)) renaming.end();
    // So did the board that was being dragged, or the outline it was dragged about in.
    if (rowDrag && !(query === '' && names.has(rowDrag.name))) endRowDrag();
    // A cursor whose row was folded away goes to the board it was folded
    // into. One whose row went away takes the row that came in its place.
    if (cursor && !names.has(cursor)) cursor = standIn(cursor) ?? shown[Math.min(cursorWas, shown.length - 1)]?.name ?? null;
    // One that is nowhere yet starts from the open drawing, or from the best match of a search.
    if (!cursor) cursor = (query === '' ? standIn(state.current) : null) ?? shown[0]?.name ?? null;

    for (const name of rows.keys()) if (!names.has(name)) rows.delete(name);
    const now = Date.now();
    const wanted: Element[] = [];
    for (const file of shown) {
      const row = rows.get(file.name) ?? addRow(file.name);
      const stem = stemOf(file.name);
      const line = outline.get(file.name);
      // A flat list has no levels to tell of, and nothing to fold.
      const level = line ? String(line.level) : null;
      /** Whether its sub-pages are folded away; `null` for a row that shows none to fold. */
      const folded = line?.hasChildren ? line.collapsed : null;
      const foldLabel = folded === null ? null : folded ? UNFOLD_LABEL : FOLD_LABEL;
      setText(row.label, stem);
      setText(row.time, relativeTime(file.mtimeMs, now));
      setAttribute(row.el, 'title', `${stem}\n修改于 ${formatTime(momentFormat, file.mtimeMs)}`);
      setAttribute(row.el, 'aria-selected', String(file.name === state.current));
      setAttribute(row.el, 'data-level', level);
      setAttribute(row.el, 'aria-level', level);
      setProperty(row.el, LEVEL_PROPERTY, level);
      setAttribute(row.el, 'aria-expanded', folded === null ? null : String(!folded));
      setAttribute(row.fold, 'aria-label', foldLabel);
      setAttribute(row.fold, 'title', foldLabel);
      setHidden(row.fold, folded === null);
      setClass(row.el, 'cursor', file.name === cursor);
      wanted.push(row.el);
      if (renaming?.name === file.name) {
        // The line under the row is indented like the row.
        setProperty(renaming.errorLine, LEVEL_PROPERTY, level);
        wanted.push(renaming.errorLine);
      }
    }
    arrange(list, wanted, (renaming && rows.get(renaming.name)?.el) ?? null);
    setHidden(list, shown.length === 0);
    // The rows may have moved under the pointer that is dragging one of them.
    aimRowDrag();

    const cursorId = (cursor && rows.get(cursor)?.el.id) || null;
    setAttribute(list, 'aria-activedescendant', cursorId);
    setAttribute(search, 'aria-activedescendant', cursorId);
    setAttribute(search, 'aria-expanded', String(shown.length > 0));
    syncSearch();
    renderNote();

    if (state.current !== revealed && (!state.current || rows.has(state.current))) {
      revealed = state.current;
      reveal(state.current);
    }
  }

  let noteShown = '';

  function renderNote(): void {
    const { state } = workspace;
    const paragraph = (text: string, attrs: Record<string, string> = {}) => h('p', attrs, text);
    const actions = (...buttons: (HTMLElement | false)[]) => h('div', { class: 'sidebar-actions' }, ...buttons);
    const button = (label: string, run: () => void) => h('button', { class: 'btn', onclick: run }, label);

    let key = '';
    let content: () => HTMLElement[] = () => [];
    if (!state.ready) {
      key = 'opening';
      content = () => [paragraph('正在打开…')];
    } else if (state.unavailable) {
      const reason = state.unavailable;
      key = `unavailable\n${state.root}\n${reason}`;
      content = () => [
        paragraph('无法打开工作区', { class: 'sidebar-note-title' }),
        ...(state.root ? [paragraph(state.root, { class: 'sidebar-path' })] : []),
        // The backend's own words are for whoever wants the detail.
        paragraph('文件夹可能已被移动或删除、所在磁盘未连接，或没有访问权限。', { title: reason }),
        actions(
          button('重试', () => void workspace.refresh()),
          workspace.native && button('更换文件夹…', () => void workspace.changeFolder()),
        ),
      ];
    } else if (state.files.length === 0) {
      key = 'empty';
      content = () => [
        paragraph('还没有画板', { class: 'sidebar-note-title' }),
        paragraph('直接在画布上画，会自动保存为新画板。'),
        actions(button('导入文件…', () => hooks.importFile())),
      ];
    } else if (shown.length === 0) {
      key = `no match\n${query}`;
      content = () => [paragraph(`没有名称包含“${query}”的画板`)];
    } else if (state.files.length === 1) {
      key = 'hint';
      content = () => [paragraph('画板会自动保存。双击名称可重命名。', { class: 'sidebar-hint' })];
    }
    if (key === noteShown) return;
    noteShown = key;
    note.hidden = key === '';
    note.replaceChildren(...content());
  }

  function renderHeader(): void {
    const folder = workspace.state.root;
    setText(rootName, folder ? folderName(folder) : '工作区');
    setAttribute(rootButton, 'title', folder ?? (workspace.native ? '工作区' : '画板保存在此浏览器中'));
  }

  let statusShown: string | null = null;
  /** The failure last announced, so that retries failing the same way do not repeat it. */
  let announced: string | null = null;
  /** True from a failed save until one succeeds, the attempts in between included. */
  let failing = false;

  function renderStatus(): void {
    const { status: save, error, current } = workspace.state;
    const failed = save === 'error';
    // A drawing with no file yet has nothing to report.
    const text = failed && error ? `保存失败：${error}` : save === 'saved' && !current ? '' : STATUS_TEXT[save];
    if (save === 'saved') announced = null;
    // The retry button stays, untouched, through the attempts that follow a
    // failure. It may have the focus, or be between a press and its release.
    failing = failed || (failing && save === 'saving');
    if (!failing) retry.remove();
    else if (retry.parentNode !== status) status.append(retry);
    const key = `${save}\n${text}`;
    if (key === statusShown) return;
    statusShown = key;
    // Saving happens after every stroke and is only shown. A failure
    // interrupts whoever cannot see it, once.
    const alert = failed && text !== announced;
    if (failed) announced = text;
    status.dataset.status = save;
    status.hidden = text === '';
    const line = h('span', { class: 'sidebar-status-text', role: alert && 'alert' }, text);
    statusLine.replaceWith(line);
    statusLine = line;
  }

  /**
   * Whether the open drawing changed because another one was opened, made or
   * imported. Not when the open drawing only got a name (its first save or a
   * conflict copy, both of which come out of a save in progress), and not
   * when it stands in for one that went away (deleted, renamed, another folder).
   */
  function openedAnother(before: WorkspaceState, state: WorkspaceState): boolean {
    if (state.current === null || state.current === before.current || state.status === 'saving') return false;
    return before.current === null || state.files.some((file) => file.name === before.current);
  }

  /**
   * The name the folder has given the open drawing, when that is all a change
   * to the list comes to: the list of `state` is the list of `before` but for
   * the open drawing's place in it, where another name stands. This is how
   * the workspace renames it, a step before it calls it by the new name.
   * `null` for any other change: a drawing that went away, a folder read again.
   */
  function renamedOpen(before: WorkspaceState, state: WorkspaceState): string | null {
    const { current } = state;
    if (current === null || current !== before.current || state.root !== before.root) return null;
    if (state.files.length !== before.files.length) return null;
    let renamed: string | null = null;
    for (const [index, file] of state.files.entries()) {
      const was = before.files[index];
      if (file === was) continue;
      if (was.name !== current || file.name === current) return null;
      renamed = file.name;
    }
    return renamed;
  }

  let seen: WorkspaceState | null = null;
  /** The name the open drawing is listed under since the last change, if that renamed it; see `renamedOpen`. */
  let renamedTo: string | null = null;
  /**
   * True from the change that made the folder another one until the next
   * change, with which the workspace says which of its boards is open. That
   * is another board than the one that was, also when it has the same name.
   */
  let arriving = false;

  function sync(): void {
    // Not at every step of an unfolding that takes several; see `unfoldTo`.
    if (unfolding) return;
    const { state } = workspace;
    const before = seen;
    const arrived = arriving;
    // Whether another drawing is open than the last time: one of another
    // name, or the one that opens in another folder, whatever its name.
    const another = arrived || state.current !== before?.current;
    // The drawing that opens is not left out of sight, inside boards that
    // are folded: they unfold. Once for each drawing that opens: whoever
    // folds one of them again after that means it. A drawing that only got
    // a new name has not opened: it is where it was, folded away or not.
    if (state.current && another && state.current !== renamedTo) {
      unfoldTo(state.current);
      // Unfolding is a change like any other, and has been through here by
      // now, with all that follows.
      if (workspace.state !== state) return;
    }
    seen = state;
    renamedTo = before && renamedOpen(before, state);
    arriving = before !== null && state.root !== before.root;
    if (!before || arrived || LIST_FIELDS.some((field) => before[field] !== state[field])) {
      // The keyboard cursor starts from the open drawing, and the list is
      // scrolled to it: in another folder also to one of the same name.
      if (state.current && another && keyboardDeletions === 0) cursor = state.current;
      if (arrived) revealed = null;
      // A search is for a drawing to open. Once one is open, however that
      // came about, the list shows it and the keyboard is the canvas's again.
      if (before && openedAnother(before, state)) endSearch();
      renderHeader();
      renderList();
      if (state.files !== before?.files) renaming?.recheck();
    }
    renderStatus();
  }

  // ---------------------------------------------------------------- rename

  function startRename(name: string): void {
    renaming?.end();
    // A row is not dragged about while its name, or any other, is being edited.
    endRowDrag();
    const row = rows.get(name);
    const placed = shown.find((file) => file.name === name);
    if (!row || !placed) return;
    const stem = stemOf(name);
    const backToList = document.activeElement === list;
    const message = h('span', { id: RENAME_ERROR_ID, 'aria-live': 'polite' });
    const errorLine = h('li', { class: 'file-rename-error', role: 'presentation', hidden: true }, message);
    // Indented like the row it is about.
    const line = outline.get(name);
    setProperty(errorLine, LEVEL_PROPERTY, line ? String(line.level) : null);
    const input = h('input', {
      class: 'file-rename',
      type: 'text',
      value: stem,
      'aria-label': '画板名称',
      'aria-describedby': RENAME_ERROR_ID,
      autocomplete: 'off',
      spellcheck: 'false',
    });
    let ended = false;
    /** True while the folder is renaming: the field waits for the answer. */
    let busy = false;
    /** True while an input method is composing: the text is not yet what the user means. */
    let composing = false;
    /** What the folder said to the name as it stands. Shown until the name is edited. */
    let refusal: string | null = null;

    const report = (problem: string | null) => {
      const news = problem !== null && message.textContent !== problem;
      setText(message, problem ?? '');
      setHidden(errorLine, !problem);
      setAttribute(input, 'aria-invalid', problem ? 'true' : null);
      // Under a row at the bottom edge the line would appear out of view.
      if (news) errorLine.scrollIntoView({ block: 'nearest' });
    };
    const check = () => report(refusal ?? nameProblem(input.value, name, workspace.state.files));
    const edited = () => {
      refusal = null;
      check();
    };

    const end = () => {
      if (ended) return;
      ended = true;
      renaming = null;
      const focused = document.activeElement === input;
      input.replaceWith(row.label);
      errorLine.remove();
      row.el.classList.remove('renaming');
      // The keyboard goes back to where it was: the list, or else the canvas.
      if (focused && backToList) list.focus();
    };
    /**
     * Closes the field and lets the row take its place in the order again.
     * `follow` names the row to keep in view there: the edited one, when the
     * field was closed from the keyboard. A click elsewhere closes it too,
     * and the list must not scroll away from under that.
     */
    const close = (follow: string | null = null) => {
      end();
      renderList();
      reveal(follow);
    };

    const submit = async (insist: boolean) => {
      if (ended || busy) return;
      let wanted: string;
      try {
        wanted = validateStem(input.value);
      } catch {
        // Only what cannot be a name at all is settled here. Whether a name
        // is free is for the folder to say.
        if (insist) check();
        else close();
        return;
      }
      if (wanted === stem) return close(insist ? name : null);
      const wasCursor = cursor === name;
      busy = true;
      input.readOnly = true;
      try {
        await workspace.rename(name, wanted);
      } catch (error) {
        busy = false;
        input.readOnly = false;
        refusal = messageOf(error, '重命名失败');
        // Said at the field while the keyboard is still in it, to be corrected.
        // Otherwise the name is dropped, and this is the only word about it.
        if (insist && document.activeElement === input) return check();
        close();
        toast(refusal);
        return;
      }
      // The file is listed under its new name by now, as a new row.
      const renamed = workspace.state.files.find((file) => stemOf(file.name) === wanted);
      if (wasCursor && renamed) cursor = renamed.name;
      close(insist && renamed ? renamed.name : null);
    };

    const onKey = (event: KeyboardEvent): boolean => {
      if (event.key === 'Enter') {
        void submit(true);
        return true;
      }
      if (event.key === 'Escape') {
        if (!busy) close(name);
        return true;
      }
      return false;
    };

    input.addEventListener('input', (event) => {
      composing = (event as InputEvent).isComposing;
      if (!composing) edited();
    });
    input.addEventListener('compositionend', () => {
      composing = false;
      edited();
    });
    // Focus going elsewhere accepts the name, as in Finder. A window that
    // loses the focus blurs the field too, but leaves it the active element:
    // the user is coming back to it.
    input.addEventListener('blur', () => {
      if (document.activeElement !== input) void submit(false);
    });

    const recheck = () => {
      if (!composing) check();
    };
    renaming = { name, input, errorLine, placed, onKey, submit: (insist) => void submit(insist), recheck, end };
    row.label.replaceWith(input);
    row.el.classList.add('renaming');
    row.el.after(errorLine);
    input.focus();
    input.select();
    reveal(name);
  }

  function renameCurrent(): void {
    const { current } = workspace.state;
    if (!open || !current) return;
    // Its row is not on show: a search has left it out, or it is folded away.
    if (!rows.has(current)) clearQuery();
    if (!rows.has(current)) unfoldTo(current);
    startRename(current);
  }

  // -------------------------------------------------------------- keyboard

  function onListKey(event: KeyboardEvent): boolean {
    const bare = !event.metaKey && !event.ctrlKey && !event.altKey;
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey && bare)) {
      if (cursor) openRowMenuAtRow(cursor);
      return true;
    }
    // ⌘⌫ as in Finder. Backspace alone does nothing here: it is too easily
    // pressed by someone who thinks the canvas has the keyboard.
    if (event.key === 'Backspace' && hasMod(event) && !event.shiftKey) {
      if (cursor) void trash(cursor);
      return true;
    }
    // ⌘] and ⌘[ move the cursor row a level down or up, as far as it can go.
    // They are the list's whether or not it can: on the canvas they change
    // the order of the shapes, and in a browser they leave the page.
    const shift = levelShift(event);
    if (shift !== 0) {
      if (cursor) (shift > 0 ? demote : promote)(cursor);
      return true;
    }
    if (!bare || event.shiftKey) return false;
    // Where the cursor row stands in the outline; nowhere in a flat list.
    const at = cursor ? outline.get(cursor) : undefined;
    switch (event.key) {
      case 'ArrowDown':
        moveCursor(cursorIndex() + 1);
        return true;
      case 'ArrowUp':
        moveCursor(cursorIndex() - 1);
        return true;
      // As in any outline: right unfolds, then goes in to the first sub-page;
      // left folds, or else goes out to the board the row is under.
      case 'ArrowRight':
        if (at?.hasChildren && at.collapsed) workspace.setPageCollapsed(at.file.name, false);
        else if (at?.hasChildren) moveCursor(cursorIndex() + 1);
        return true;
      case 'ArrowLeft':
        if (at?.hasChildren && !at.collapsed) workspace.setPageCollapsed(at.file.name, true);
        else if (at?.parent) setCursor(at.parent);
        return true;
      case 'Home':
        moveCursor(0);
        return true;
      case 'End':
        moveCursor(shown.length - 1);
        return true;
      case 'Enter':
        if (cursor) activate(cursor);
        return true;
      case 'F2':
        if (cursor) startRename(cursor);
        return true;
      case 'Delete':
        if (cursor) void trash(cursor);
        return true;
    }
    return false;
  }

  function onSearchKey(event: KeyboardEvent): boolean {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
    switch (event.key) {
      case 'ArrowDown':
        moveCursor(cursorIndex() + 1);
        return true;
      case 'ArrowUp':
        moveCursor(cursorIndex() - 1);
        return true;
      case 'Enter':
        if (cursor) activate(cursor);
        return true;
      case 'Escape':
        // The first Escape is for the query. One with nothing to clear leaves the box.
        if (!search.value || showingMenu()) return false;
        clearQuery();
        return true;
    }
    return false;
  }

  /** Hands a key to whichever part of the sidebar has the focus; returns whether the sidebar used it. */
  function onKey(event: KeyboardEvent): boolean {
    const { target } = event;
    if (renaming && target === renaming.input) return renaming.onKey(event);
    if (target === search && onSearchKey(event)) return true;
    if (target === list && onListKey(event)) return true;
    if (target === resizer && onResizerKey(event)) return true;
    // Escape gives the keyboard back to the canvas from anywhere in the
    // sidebar, its buttons included. With a popup menu showing it is the menu's.
    if (event.key !== 'Escape' || showingMenu()) return false;
    releaseFocus();
    return true;
  }

  sidebar.addEventListener('keydown', (event) => {
    if (isComposing(event)) {
      event.stopPropagation();
      return;
    }
    if (isAppShortcut(event)) {
      // These go on to the app's handler on `window`. It ignores keys while
      // a text field has focus, and ⌘\ has no native menu item to fall back on.
      if (isBackslash(event) && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        event.stopPropagation();
        hooks.toggleSidebar();
      }
      return;
    }
    const handled = onKey(event);
    if (handled) event.preventDefault();
    // No other key leaves the sidebar, or ⌘⌫ pressed over the list would
    // delete the shapes selected on the canvas. An Escape the sidebar left
    // alone is let through: it is for a popup menu to close on.
    if (handled || event.key !== 'Escape') event.stopPropagation();
  });

  // The canvas copies, cuts and pastes on these events when no text field has
  // focus. With the keyboard in the sidebar they are not meant for it. A
  // browser aims them at the page, not at a focused list or button, so they
  // are stopped on their way down rather than at the sidebar.
  for (const type of ['copy', 'cut', 'paste']) {
    document.addEventListener(
      type,
      (event) => {
        if (sidebar.contains(document.activeElement)) event.stopPropagation();
      },
      true,
    );
  }

  sidebar.addEventListener('mousedown', (event) => {
    if (event.target instanceof HTMLInputElement) return;
    // As in the rest of the UI, a click must not take keyboard focus from the
    // canvas. That goes for empty space too, where it would land on the list.
    event.preventDefault();
    // With the focus staying put, the name field would not notice the click
    // that means "done".
    renaming?.submit(false);
  });

  // ---------------------------------------------------------------- toggle

  function apply(): void {
    root.classList.toggle('sidebar-open', open);
    sidebar.hidden = !open;
    // The edge is there to be moved for as long as the sidebar is there.
    if (!open) resizer.remove();
    else if (resizer.parentNode !== sidebar) sidebar.append(resizer);
  }

  function toggle(): void {
    open = !open;
    if (!open) {
      // Focus must not stay inside something that is no longer visible, nor a
      // drag go on with its edge, or its rows, gone.
      releaseFocus();
      endDrag();
      endRowDrag();
    }
    apply();
    if (!open) return;
    // Nothing scrolls, and no time label ticks, while hidden.
    renderList();
    reveal(workspace.state.current);
  }

  workspace.subscribe(sync);
  apply();
  renderWidth();
  sync();
  // "3 分钟前" must not stay on show for an hour.
  window.setInterval(() => {
    if (open) renderList();
  }, 60_000);

  return {
    toggle,
    get open() {
      return open;
    },
    get sort() {
      return sort;
    },
    focusSearch,
    renameCurrent,
  };
}
