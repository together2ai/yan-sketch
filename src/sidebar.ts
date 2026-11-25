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
 */

import './sidebar.css';

import { h, toast } from './dom';
import { ICONS } from './icons';
import type { MenuItem } from './ui';
import { IS_MAC } from './util';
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

const STATUS_TEXT: Record<SaveStatus, string> = { saved: '已保存', dirty: '待保存', saving: '正在保存…', error: '保存失败' };

/** What the list is redrawn for; the other fields only concern the footer. */
const LIST_FIELDS = ['ready', 'root', 'files', 'current', 'unavailable'] as const;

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

/**
 * True while an input method is composing: the key is the input method's.
 * That includes the Enter that confirms a candidate, which WebKit delivers
 * after the composition has ended, recognisable only by key code 229.
 */
function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/** Whether exactly the platform's shortcut modifier is held: ⌘ on macOS, Ctrl elsewhere. */
function hasMod(event: KeyboardEvent): boolean {
  return (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey;
}

function isBackslash(event: KeyboardEvent): boolean {
  return event.code === 'Backslash' || event.key === '\\';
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
    const el = h('li', { class: 'file-row', id: `file-row-${++rowsMade}`, role: 'option', 'data-name': name }, label, time, more);
    const row: Row = { el, label, time, more };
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

  function moveCursor(index: number): void {
    const file = shown[Math.max(0, Math.min(shown.length - 1, index))];
    if (!file) return;
    cursor = file.name;
    renderList();
    reveal(cursor);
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

  function openRowMenu(name: string, clientX: number, clientY: number): void {
    // A menu takes the keyboard while its items are stepped through with the
    // arrow keys, and gives it to nobody when one is picked. Opened while the
    // list had it, what is picked is done as its key would do it in the list.
    const fromList = document.activeElement === list;
    const run = (action: () => void) => () => {
      if (fromList) list.focus();
      action();
    };
    hooks.openMenu(clientX, clientY, [
      { label: '打开', run: run(() => activate(name)), disabled: name === workspace.state.current },
      { label: '重命名', shortcut: 'F2', run: run(() => startRename(name)) },
      { label: '创建副本', run: run(() => void workspace.duplicate(name)) },
      workspace.native ? { label: REVEAL_LABEL, run: run(() => void workspace.reveal(name)) } : null,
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

  // Every series of clicks begins with a press that counts as the first,
  // wherever it lands. Seen on its way down, since the press may be on a
  // popup menu lying over the list.
  document.addEventListener(
    'mousedown',
    (event) => {
      if (event.detail <= 1) clicked = null;
    },
    true,
  );
  list.addEventListener('click', (event) => {
    const target = event.target as Element;
    const name = nameAt(target);
    if (name && target.closest('.file-more')) {
      openRowMenuAtRow(name);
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
    if (!first || target.closest('.file-more')) return;
    // Still on the row it began on, there is no doubt which row is meant,
    // however slowly the user clicks. On another row, either the list moved
    // under the pointer, or the series began with a press the page never saw
    // (on a native menu, or to bring the window forward) and the click
    // remembered here is an old one. Only its age tells the two apart.
    if (nameAt(target) === first.name || event.timeStamp - first.at <= DOUBLE_CLICK_MS) startRename(first.name);
  });
  list.addEventListener('contextmenu', (event) => {
    const name = nameAt(event.target);
    // Asked for on the list itself, by keyboard or assistive technology, the
    // menu is the cursor row's.
    if (name) openRowMenu(name, event.clientX, event.clientY);
    else if (event.target === list && cursor) openRowMenuAtRow(cursor);
    else return;
    event.preventDefault();
  });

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
    const matches = state.files
      .filter((file) => stemOf(file.name).toLowerCase().includes(needle))
      .sort((a, b) => ORDER[sort](placed(a), placed(b)));
    // One row per name. The workspace can list a name twice for a moment: a
    // drawing renamed to the name of one that was deleted by another program,
    // until the folder is read again.
    const names = new Set<string>();
    shown = [];
    for (const file of matches) {
      if (names.has(file.name)) continue;
      names.add(file.name);
      shown.push(file);
    }

    // The file whose name is being edited went away: renamed (the edit is
    // done), or deleted or renamed by another program.
    if (renaming && !names.has(renaming.name)) renaming.end();
    // A cursor whose row went away takes the row that came in its place.
    if (cursor && !names.has(cursor)) cursor = shown[Math.min(cursorWas, shown.length - 1)]?.name ?? null;
    // One that is nowhere yet starts from the open drawing, or from the best match of a search.
    if (!cursor) cursor = ((query === '' && shown.find((file) => file.name === state.current)) || shown[0])?.name ?? null;

    for (const name of rows.keys()) if (!names.has(name)) rows.delete(name);
    const now = Date.now();
    const wanted: Element[] = [];
    for (const file of shown) {
      const row = rows.get(file.name) ?? addRow(file.name);
      const stem = stemOf(file.name);
      setText(row.label, stem);
      setText(row.time, relativeTime(file.mtimeMs, now));
      setAttribute(row.el, 'title', `${stem}\n修改于 ${formatTime(momentFormat, file.mtimeMs)}`);
      setAttribute(row.el, 'aria-selected', String(file.name === state.current));
      if (row.el.classList.contains('cursor') !== (file.name === cursor)) row.el.classList.toggle('cursor');
      wanted.push(row.el);
      if (renaming?.name === file.name) wanted.push(renaming.errorLine);
    }
    arrange(list, wanted, (renaming && rows.get(renaming.name)?.el) ?? null);
    setHidden(list, shown.length === 0);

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

  let seen: WorkspaceState | null = null;

  function sync(): void {
    const { state } = workspace;
    const before = seen;
    seen = state;
    if (!before || LIST_FIELDS.some((field) => before[field] !== state[field])) {
      // The keyboard cursor starts from the open drawing.
      if (state.current && state.current !== before?.current && keyboardDeletions === 0) cursor = state.current;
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
    const row = rows.get(name);
    const placed = shown.find((file) => file.name === name);
    if (!row || !placed) return;
    const stem = stemOf(name);
    const backToList = document.activeElement === list;
    const message = h('span', { id: RENAME_ERROR_ID, 'aria-live': 'polite' });
    const errorLine = h('li', { class: 'file-rename-error', role: 'presentation', hidden: true }, message);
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
    if (!rows.has(current)) clearQuery();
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
    if (!bare || event.shiftKey) return false;
    switch (event.key) {
      case 'ArrowDown':
        moveCursor(cursorIndex() + 1);
        return true;
      case 'ArrowUp':
        moveCursor(cursorIndex() - 1);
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
  }

  function toggle(): void {
    open = !open;
    // Focus must not stay inside something that is no longer visible.
    if (!open) releaseFocus();
    apply();
    if (!open) return;
    // Nothing scrolls, and no time label ticks, while hidden.
    renderList();
    reveal(workspace.state.current);
  }

  workspace.subscribe(sync);
  apply();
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
