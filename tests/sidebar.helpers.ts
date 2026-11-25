/**
 * Rig for the sidebar tests: the real `Workspace` over a folder kept in
 * memory, mounted with the sidebar in a happy-dom page, and the gestures a
 * user makes (clicks, keys, typing) as a browser would deliver them.
 *
 * The folder answers without timers, so an operation is over once the
 * pending promises have run: `await settle()`. Timers (autosave, the minute
 * tick, toasts) are vitest's fake ones (`useFakeClock`); turn them with
 * `advance(ms)`.
 */

import { afterEach, beforeEach, onTestFinished, vi } from 'vitest';
import type { MenuItem } from '../src/ui';
import { IS_MAC } from '../src/util';
import * as sidebarModule from '../src/sidebar';
import type { Sidebar, SortOrder } from '../src/sidebar';
import {
  SCENE_EXTENSION,
  Workspace,
  WsError,
  stemOf,
  validateStem,
  type FileEntry,
  type SceneHost,
  type View,
  type WorkspaceBackend,
  type WorkspaceInfo,
} from '../src/workspace';

type SidebarModule = typeof sidebarModule;

// -------------------------------------------------------------------- clock

const NOW = new Date('2026-03-01T12:00:00Z').getTime();
const MINUTE = 60_000;

/** Installs the fake clock and a clean page for every test of the calling file. */
export function useFakeClock(): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    document.body.replaceChildren();
  });
}

/** Moves the clock, running every timer that comes due and the work it starts. */
export async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/** Lets everything that is waiting only for promises finish. */
export function settle(): Promise<void> {
  return advance(0);
}

// ------------------------------------------------------------------- folder

interface Stored {
  contents: string;
  mtimeMs: number;
  rev: number;
}

/** What a `MemoryFolder` can be told to hold back. */
type Held = 'write' | 'rename' | 'trash';

/** A workspace folder in memory. It answers at once unless told to hold or fail. */
export class MemoryFolder implements WorkspaceBackend {
  native = false;
  root: string | null = null;
  /** Makes listing fail with this message. */
  listFails: string | null = null;
  /** Makes every write fail with this message. */
  writeFails: string | null = null;
  /** Makes every rename fail with this message, as a failure the name check cannot foresee. */
  renameFails: string | null = null;
  /** Every `rename` asked of the folder, as `old name -> new stem`. */
  readonly renames: string[] = [];
  /** Every `trash` asked of the folder. */
  readonly trashed: string[] = [];

  private readonly files = new Map<string, Stored>();
  private revs = 0;
  private readonly gates: Record<Held, Promise<void>> = { write: Promise.resolve(), rename: Promise.resolve(), trash: Promise.resolve() };

  /** Puts a drawing in the folder as another program would (or saves it again), last modified `minutesAgo`. */
  put(stem: string, minutesAgo = 0): void {
    this.files.set(stem + SCENE_EXTENSION, { contents: '[]', mtimeMs: Date.now() - minutesAgo * MINUTE, rev: ++this.revs });
  }

  /** Takes a drawing out of the folder as another program would. */
  take(stem: string): void {
    this.files.delete(stem + SCENE_EXTENSION);
  }

  /**
   * Makes operations of one kind wait, after they have been asked for, until
   * the returned function is called.
   */
  hold(what: Held): () => void {
    let release = () => {};
    this.gates[what] = new Promise((resolve) => (release = resolve));
    return release;
  }

  private entry(name: string, stored: Stored): FileEntry {
    return { name, mtimeMs: stored.mtimeMs, size: stored.contents.length, rev: String(stored.rev) };
  }

  private existing(name: string): Stored {
    const stored = this.files.get(name);
    if (!stored) throw new WsError('notFound', `找不到 ${name}`);
    return stored;
  }

  private taken(name: string): boolean {
    return [...this.files.keys()].some((other) => other.toLowerCase() === name.toLowerCase());
  }

  private async store(name: string, contents: string, after = 0): Promise<FileEntry> {
    await this.gates.write;
    if (this.writeFails) throw new WsError('io', this.writeFails);
    const stored = { contents, mtimeMs: Math.max(Date.now(), after + 1), rev: ++this.revs };
    this.files.set(name, stored);
    return this.entry(name, stored);
  }

  async list(): Promise<WorkspaceInfo> {
    if (this.listFails) throw new WsError('unavailable', this.listFails);
    return { root: this.root, files: [...this.files].map(([name, stored]) => this.entry(name, stored)) };
  }

  async read(name: string): Promise<{ entry: FileEntry; contents: string }> {
    const stored = this.existing(name);
    return { entry: this.entry(name, stored), contents: stored.contents };
  }

  async write(name: string, contents: string, expectedRev: string): Promise<FileEntry> {
    const stored = this.existing(name);
    if (String(stored.rev) !== expectedRev) throw new WsError('conflict', `${name} 已在别处被修改`);
    return this.store(name, contents, stored.mtimeMs);
  }

  async create(stem: string, contents: string): Promise<FileEntry> {
    const base = validateStem(stem);
    for (let n = 1; ; n++) {
      const name = `${n === 1 ? base : `${base} ${n}`}${SCENE_EXTENSION}`;
      if (!this.taken(name)) return this.store(name, contents);
    }
  }

  async rename(name: string, newStem: string): Promise<FileEntry> {
    this.renames.push(`${name} -> ${newStem}`);
    await this.gates.rename;
    if (this.renameFails) throw new WsError('io', this.renameFails);
    const stored = this.existing(name);
    const newName = validateStem(newStem) + SCENE_EXTENSION;
    if (newName === name) return this.entry(name, stored);
    if (newName.toLowerCase() !== name.toLowerCase() && this.taken(newName)) {
      throw new WsError('nameTaken', `已经有名为“${stemOf(newName)}”的画板`);
    }
    this.files.delete(name);
    this.files.set(newName, stored);
    return this.entry(newName, stored);
  }

  async trash(name: string): Promise<void> {
    this.trashed.push(name);
    await this.gates.trash;
    this.existing(name);
    this.files.delete(name);
  }

  async reveal(): Promise<void> {}

  async pickRoot(): Promise<WorkspaceInfo | null> {
    return null;
  }
}

// ------------------------------------------------------------------- editor

/** Stands in for the editor: a drawing is a list of strokes. */
export class StubEditor implements SceneHost {
  private strokes: readonly string[] = [];
  private readonly listeners: (() => void)[] = [];

  /** The user draws something: the open drawing now differs from its file. */
  draw(): void {
    this.strokes = [...this.strokes, `stroke ${this.strokes.length + 1}`];
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): void {
    this.listeners.push(listener);
  }

  snapshot(): readonly unknown[] {
    return [this.strokes];
  }

  serialize(): string {
    return JSON.stringify(this.strokes);
  }

  emptyContents(): string {
    return '[]';
  }

  load(contents: string): void {
    this.strokes = JSON.parse(contents || '[]') as string[];
    for (const listener of this.listeners) listener();
  }

  setName(): void {}

  finishEditing(): void {}

  getView(): View {
    return { scrollX: 0, scrollY: 0, zoom: 1 };
  }

  setView(): void {}
}

// -------------------------------------------------------------------- stage

export interface OpenedMenu {
  x: number;
  y: number;
  /** The items as the sidebar passed them, separators included. */
  items: (MenuItem | null)[];
}

export interface StageOptions {
  /** Drawings in the folder at launch: name, and how many minutes ago each was last modified. */
  files?: [stem: string, minutesAgo: number][];
  /** A real folder (reveal, change folder, trash) at this path. */
  root?: string;
  open?: boolean;
  sort?: SortOrder;
  /** False to mount the sidebar before the folder has been listed. */
  start?: boolean;
  /** The sidebar module to mount, when not the one loaded with this file (see `sidebarOn`). */
  module?: SidebarModule;
}

/** The app as far as the sidebar is concerned: its root element, the workspace, and what the sidebar asks of the rest. */
export class Stage {
  /** `#app`. */
  readonly root = document.createElement('div');
  /** Where ui.ts keeps the floating controls and its popup menus. */
  readonly ui = document.createElement('div');
  readonly folder = new MemoryFolder();
  readonly editor = new StubEditor();
  readonly ws: Workspace;
  readonly sidebar: Sidebar;
  /** Every menu the sidebar opened. */
  readonly menus: OpenedMenu[] = [];
  readonly toasts: string[] = [];
  /** Confirmations asked, as `message|button label`. */
  readonly questions: string[] = [];
  /** What the user answers to a confirmation. */
  answer = true;
  /** How often each hook was called. */
  readonly calls = { importFile: 0, toggleSidebar: 0, preferencesChanged: 0 };

  constructor(options: StageOptions = {}) {
    this.root.id = 'app';
    this.ui.className = 'ui';
    this.root.append(this.ui);
    document.body.append(this.root);
    // Like ui.ts: a press anywhere outside a popup menu closes it.
    const closeOnPress = (event: Event) => {
      if (!(event.target as Element).closest('[role="menu"]')) this.closeMenu();
    };
    document.addEventListener('pointerdown', closeOnPress);
    onTestFinished(() => document.removeEventListener('pointerdown', closeOnPress));
    // Like the app: an Escape that gets as far as the window closes a popup menu.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') this.closeMenu();
    };
    window.addEventListener('keydown', closeOnEscape);
    onTestFinished(() => window.removeEventListener('keydown', closeOnEscape));
    for (const [stem, minutesAgo] of options.files ?? []) this.folder.put(stem, minutesAgo);
    if (options.root) {
      this.folder.native = true;
      this.folder.root = options.root;
    }
    const storage = new Map<string, string>();
    this.ws = new Workspace(this.editor, this.folder, {
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => void storage.set(key, value),
        removeItem: (key) => void storage.delete(key),
      },
      toast: (message) => void this.toasts.push(message),
      // Like the app's dialog: its button takes the keyboard focus, and the
      // focus is nowhere once the dialog has gone.
      confirm: async (message, label) => {
        this.questions.push(`${message}|${label}`);
        const dialog = document.createElement('div');
        dialog.className = 'modal-backdrop';
        const button = dialog.appendChild(document.createElement('button'));
        this.root.append(dialog);
        button.focus();
        await Promise.resolve();
        dialog.remove();
        return this.answer;
      },
    });
    this.sidebar = (options.module ?? sidebarModule).mountSidebar(
      this.root,
      this.ws,
      {
        // Like ui.ts: one popup at a time, a `role=menu` element under `.ui`
        // that opens without taking the keyboard focus.
        openMenu: (x, y, items) => {
          this.closeMenu();
          this.menus.push({ x, y, items });
          const menu = document.createElement('div');
          menu.setAttribute('role', 'menu');
          menu.append(document.createElement('button'));
          this.ui.append(menu);
        },
        importFile: () => void this.calls.importFile++,
        // Like the `toggle_sidebar` command.
        toggleSidebar: () => {
          this.calls.toggleSidebar++;
          this.sidebar.toggle();
        },
        preferencesChanged: () => void this.calls.preferencesChanged++,
      },
      { open: options.open ?? true, sort: options.sort ?? 'recent' },
    );
  }

  // ------------------------------------------------------------- elements

  get el(): HTMLElement {
    return this.root.querySelector<HTMLElement>('.sidebar')!;
  }

  get list(): HTMLElement {
    return this.el.querySelector<HTMLElement>('[role="listbox"]')!;
  }

  get search(): HTMLInputElement {
    return this.el.querySelector<HTMLInputElement>('.sidebar-search')!;
  }

  get folderButton(): HTMLButtonElement {
    return this.el.querySelector<HTMLButtonElement>('.sidebar-root')!;
  }

  /** The name field, while a drawing is being renamed. */
  get nameField(): HTMLInputElement | null {
    return this.el.querySelector<HTMLInputElement>('.file-rename');
  }

  /** What the line under the name field says, or `''` when it says nothing. */
  get nameError(): string {
    const line = this.el.querySelector<HTMLElement>('.file-rename-error');
    return line && !line.hidden ? (line.textContent ?? '') : '';
  }

  get footer(): HTMLElement {
    return this.el.querySelector<HTMLElement>('.sidebar-status')!;
  }

  /** The text under or instead of the list, or `''` when there is none. */
  get note(): string {
    const note = this.el.querySelector<HTMLElement>('.sidebar-note')!;
    return note.hidden ? '' : [...note.querySelectorAll('p')].map((p) => p.textContent).join(' / ');
  }

  rows(): HTMLElement[] {
    return [...this.el.querySelectorAll<HTMLElement>('[role="option"]')];
  }

  /** The names in the list, top to bottom. */
  names(): string[] {
    return this.rows().map((row) => stemOf(row.dataset.name ?? ''));
  }

  row(stem: string): HTMLElement {
    const row = this.rows().find((candidate) => candidate.dataset.name === stem + SCENE_EXTENSION);
    if (!row) throw new Error(`No row for “${stem}”`);
    return row;
  }

  /** Name of the row marked as the open drawing. */
  get current(): string | null {
    const rows = this.rows().filter((row) => row.getAttribute('aria-selected') === 'true');
    if (rows.length > 1) throw new Error('More than one row is marked as open');
    return rows.length ? stemOf(rows[0].dataset.name ?? '') : null;
  }

  /** Name of the keyboard cursor row. */
  get cursor(): string | null {
    const rows = this.rows().filter((row) => row.classList.contains('cursor'));
    if (rows.length > 1) throw new Error('More than one row is marked as the cursor');
    return rows.length ? stemOf(rows[0].dataset.name ?? '') : null;
  }

  /** Whether keyboard focus is on the canvas, i.e. on nothing. */
  get focusOnCanvas(): boolean {
    return document.activeElement === document.body || document.activeElement === null;
  }

  // ---------------------------------------------------------------- menus

  get menu(): OpenedMenu {
    const menu = this.menus[this.menus.length - 1];
    if (!menu) throw new Error('No menu was opened');
    return menu;
  }

  /** The labels of the last menu opened, `---` for a separator, as the menu shows them. */
  get menuLabels(): string[] {
    const { items } = this.menu;
    // The menu drops separators that end up leading, trailing or doubled.
    const shown = items.filter((item, index) => item || (items[index - 1] && items.slice(index + 1).some(Boolean)));
    return shown.map((item) => item?.label ?? '---');
  }

  item(label: string): MenuItem {
    const item = this.menu.items.find((candidate) => candidate?.label === label);
    if (!item) throw new Error(`No menu item “${label}”`);
    return item;
  }

  /**
   * The user steps into the open menu with the arrow keys. Like ui.ts: the
   * keyboard focus goes to an item, and is nowhere once the menu has gone.
   */
  stepIntoMenu(): void {
    const item = this.ui.querySelector<HTMLElement>('[role="menu"] button');
    if (!item) throw new Error('No menu is showing');
    item.focus();
  }

  /** The user picks an item of the open menu: the menu closes, then the item runs. */
  pick(label: string): void {
    const item = this.item(label);
    this.closeMenu();
    item.run();
  }

  get menuShowing(): boolean {
    return this.ui.querySelector('[role="menu"]') !== null;
  }

  /** The menu goes away, however the user dismissed it. */
  closeMenu(): void {
    this.ui.querySelector('[role="menu"]')?.remove();
  }
}

/** Mounts the sidebar over a folder with the given drawings and, unless told not to, lets the workspace start. */
export async function mount(options: StageOptions = {}): Promise<Stage> {
  const stage = new Stage(options);
  if (options.start !== false) {
    void stage.ws.start();
    await settle();
  }
  return stage;
}

/**
 * The sidebar as it is on another platform. Platform differences are decided
 * when the modules load, so they are loaded again with the platform changed.
 */
export async function sidebarOn(platform: 'MacIntel' | 'Win32'): Promise<SidebarModule> {
  vi.resetModules();
  Object.defineProperty(navigator, 'platform', { value: platform, configurable: true });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, 'platform');
    vi.resetModules();
  });
  return import('../src/sidebar');
}

// ----------------------------------------------------------------- gestures

/** The platform's shortcut modifier, for the modules as loaded with this file: ⌘ on macOS, Ctrl elsewhere. */
export const MOD: KeyboardEventInit = IS_MAC ? { metaKey: true } : { ctrlKey: true };
/** The other one of ⌘ and Ctrl: not a shortcut modifier on this platform. */
export const OTHER_MOD: KeyboardEventInit = IS_MAC ? { ctrlKey: true } : { metaKey: true };

/** Presses a key with focus on `target` and returns the event, to see what became of it. */
export function press(target: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

/** Presses a key on whatever has the focus. */
export function pressFocused(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return press(document.activeElement ?? document.body, key, init);
}

/**
 * Collects the keys that get as far as `window`, where the canvas listens,
 * written like `Ctrl+Shift+S`.
 */
export function keysReachingWindow(): string[] {
  const keys: string[] = [];
  const listener = (event: KeyboardEvent) => {
    const modifiers = [event.metaKey && 'Meta', event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift'];
    keys.push([...modifiers.filter(Boolean), event.key].join('+'));
  };
  window.addEventListener('keydown', listener);
  onTestFinished(() => window.removeEventListener('keydown', listener));
  return keys;
}

/**
 * Presses the mouse button on `target`. Unless a handler prevents it, focus
 * moves as in a browser: to the nearest focusable element around the target,
 * or away from whatever had it. Returns the `mousedown` event.
 */
export function mouseDown(target: Element, init: MouseEventInit = {}): MouseEvent {
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, ...init }));
  // `detail` counts the clicks of a series: 1 unless the caller says this press is a later one.
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1, ...init });
  target.dispatchEvent(event);
  if (!event.defaultPrevented) {
    const focusable = target.closest<HTMLElement>('input, button, [tabindex]');
    if (focusable) focusable.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  return event;
}

/** Releases the mouse button on `target`, completing a click begun with `mouseDown`. */
export function mouseUp(target: Element, init: MouseEventInit = {}): void {
  target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, ...init }));
}

/** A whole click: press and release on the same element. */
export function click(target: Element, init: MouseEventInit = {}): void {
  mouseDown(target, init);
  mouseUp(target, init);
}

/**
 * Two clicks in quick succession on the same spot. The second lands on
 * whatever is under the pointer by then: `after()`, if the first click moved
 * the page under it or made what it landed on go away.
 */
export function doubleClick(target: Element, after: () => Element = () => target): void {
  click(target);
  const second = after();
  mouseDown(second, { detail: 2 });
  mouseUp(second, { detail: 2 });
  second.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
}

/**
 * What a browser does to the focused element when its window stops being the
 * active one: a `blur` event, while the element stays `document.activeElement`.
 */
export function windowBlur(focused: Element): void {
  focused.dispatchEvent(new FocusEvent('blur'));
}

/** The clipboard events, fired where a browser fires them; returns them to see what became of them. */
export function clipboard(target: Element): Event[] {
  return ['copy', 'cut', 'paste'].map((type) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  });
}

/**
 * Collects what is scrolled into view from now on: a row by the name of its
 * drawing, anything else by its class.
 */
export function scrolls(): string[] {
  const seen: string[] = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    seen.push(this.dataset.name ? stemOf(this.dataset.name) : this.className);
  };
  onTestFinished(() => void (HTMLElement.prototype.scrollIntoView = original));
  return seen;
}

/** Replaces the text of a field, as typing over it does. */
export function type(field: HTMLInputElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
}

/** Text arriving from an input method that is still composing: not final yet. */
export function compose(field: HTMLInputElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
}

/**
 * The input method commits its text. As in Chromium, the last `input` event
 * still counts as composing and none follows the end of the composition.
 */
export function endComposition(field: HTMLInputElement, text: string): void {
  compose(field, text);
  field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
}

/** What happened to the tree under an element since `watch` was called on it. */
export interface Changes {
  /** How many changes of any kind: nodes, attributes, text. */
  count(): number;
  /** The elements taken out of the tree, a moved one included. */
  removed(): Element[];
  /** Forgets the changes so far. */
  reset(): void;
}

export function watch(target: Element): Changes {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => void records.push(...batch));
  observer.observe(target, { childList: true, attributes: true, characterData: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  const all = () => {
    records.push(...observer.takeRecords());
    return records;
  };
  return {
    count: () => all().length,
    removed: () => all().flatMap((record) => [...record.removedNodes].filter((node): node is Element => node.nodeType === Node.ELEMENT_NODE)),
    reset: () => void (all().length = 0),
  };
}
