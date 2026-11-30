/**
 * Shared rig for the workspace tests: an in-memory `localStorage`, a stand-in
 * for the editor, and a recording wrapper around the real browser backend.
 *
 * Everything runs on vitest's fake clock (`useFakeClock`). The browser
 * backend answers through a timer even when it has no delay, so an operation
 * only completes once the clock is turned: wait with `finish(operation)`, or
 * let time pass with `advance(ms)`; a bare `await operation` never returns.
 */

import { afterEach, beforeEach, vi } from 'vitest';
import { parsePages, serializePages, type PageTree } from '../src/pages';
import {
  JOURNAL_KEY,
  Workspace,
  WsError,
  type FileEntry,
  type SceneHost,
  type View,
  type WorkspaceBackend,
  type WorkspaceInfo,
} from '../src/workspace';
import { BrowserBackend } from '../src/workspaceBrowser';

// -------------------------------------------------------------------- clock

/** Installs the fake clock for every test of the calling file, from a fixed date. */
export function useFakeClock(): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

/** Moves the clock, running every timer that comes due and the work it starts. */
export async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/**
 * Waits for an operation, turning the clock only as far as the operation
 * needs: to the end of each backend call it is waiting for. With an undelayed
 * backend that is at most a millisecond per call.
 */
export async function finish<T>(operation: Promise<T>): Promise<T> {
  let pending = true;
  const settled = () => {
    pending = false;
  };
  // Observed at once, so a rejection is never reported as unhandled meanwhile.
  operation.then(settled, settled);
  await advance(0);
  while (pending) {
    if (vi.getTimerCount() === 0) throw new Error('The operation is waiting for something other than the clock');
    await vi.advanceTimersToNextTimerAsync();
    // Lets what that timer started run to its next wait, which the call above does not do.
    await advance(0);
  }
  return operation;
}

// ------------------------------------------------------------------ storage

/** `localStorage` in memory. Keys keep insertion order, as the folder listing relies on. */
export class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();

  get length(): number {
    return this.items.size;
  }

  clear(): void {
    this.items.clear();
  }

  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.items.delete(key);
  }

  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

// ------------------------------------------------------------------- editor

/** File contents of a drawing whose elements have these ids, as the fake editor writes it. */
export function scene(ids: readonly string[], background = '#ffffff', grid = false): string {
  return JSON.stringify({
    type: 'inkboard',
    version: 1,
    elements: ids.map((id) => ({ id })),
    appState: { viewBackgroundColor: background, gridEnabled: grid },
  });
}

/** Element ids stored in file contents written by `scene`. */
export function idsIn(contents: string): string[] {
  const parsed = JSON.parse(contents) as { elements: { id: string }[] };
  return parsed.elements.map((element) => element.id);
}

export const HOME_VIEW: View = { scrollX: 0, scrollY: 0, zoom: 1 };

/**
 * Stands in for the editor. A drawing is a list of element ids plus the two
 * canvas settings a file stores. Like the real store it replaces the list on
 * every change and notifies on everything, including changes a file does not
 * store (view, name).
 */
export class FakeHost implements SceneHost {
  ids: readonly string[] = [];
  background = '#ffffff';
  grid = false;
  name: string | null = null;
  view: View = HOME_VIEW;
  /** Text in the on-canvas text box: on screen, but not part of the drawing until committed. */
  typing: string | null = null;
  /** How many times a drawing was put on screen. */
  loads = 0;

  private readonly listeners: (() => void)[] = [];

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  /** The user adds an element. */
  draw(id: string): void {
    this.setIds([...this.ids, id]);
  }

  /** The user changes the elements wholesale (undo, erase, select-all-delete). */
  setIds(ids: readonly string[]): void {
    this.ids = ids;
    this.emit();
  }

  setBackground(background: string): void {
    this.background = background;
    this.emit();
  }

  setGrid(grid: boolean): void {
    this.grid = grid;
    this.emit();
  }

  /** The user scrolls or zooms. */
  pan(view: View): void {
    this.view = view;
    this.emit();
  }

  subscribe(listener: () => void): void {
    this.listeners.push(listener);
  }

  snapshot(): readonly unknown[] {
    return [this.ids, this.background, this.grid];
  }

  serialize(): string {
    return scene(this.ids, this.background, this.grid);
  }

  emptyContents(): string {
    return scene([], this.background, this.grid);
  }

  load(contents: string, name: string | null): void {
    // Everything is read before anything is touched, as the contract demands.
    let ids: string[] = [];
    let background = '#ffffff';
    let grid = false;
    if (contents.trim()) {
      let parsed: { type?: unknown; elements?: { id: string }[]; appState?: { viewBackgroundColor?: string; gridEnabled?: boolean } };
      try {
        parsed = JSON.parse(contents);
      } catch {
        throw new Error('无法读取：文件不是有效的 JSON');
      }
      if (typeof parsed !== 'object' || parsed === null || parsed.type !== 'inkboard') throw new Error('无法读取：不是砚图画板文件');
      ids = (parsed.elements ?? []).map((element) => element.id);
      background = parsed.appState?.viewBackgroundColor ?? background;
      grid = parsed.appState?.gridEnabled ?? grid;
    }
    // Several notifications, the first with the new elements but the old
    // settings, like the real editor.
    this.typing = null;
    this.setIds(ids);
    this.background = background;
    this.grid = grid;
    this.name = name;
    this.emit();
    this.view = HOME_VIEW;
    this.loads++;
    this.emit();
  }

  setName(name: string | null): void {
    this.name = name;
    this.emit();
  }

  /** How often the workspace asked for what is being typed to be made part of the drawing, for saving it. */
  prepared = 0;

  prepareToSave(): void {
    this.prepared++;
    this.finishEditing();
  }

  finishEditing(): void {
    if (this.typing === null) return;
    const text = this.typing;
    this.typing = null;
    this.draw(text);
  }

  getView(): View {
    return this.view;
  }

  setView(view: View): void {
    this.pan(view);
  }
}

// ------------------------------------------------------------------ backend

export type BackendMethod = 'list' | 'read' | 'write' | 'create' | 'rename' | 'trash' | 'reveal' | 'pickRoot' | 'readPages' | 'writePages';

/**
 * The backend handed to the workspace: the real browser backend, with every
 * call recorded, any method breakable, and a folder dialog that can be
 * answered.
 */
export class RecordingBackend implements WorkspaceBackend {
  native = false;
  /** What the folder dialog leads to; `null` is the user cancelling it. */
  picked: { root: string; folder: BrowserBackend } | null = null;
  /** How long the folder dialog stays open. */
  dialogMs = 0;

  private folder: BrowserBackend;
  private log: { call: string; at: number }[] = [];
  private readonly broken = new Map<BackendMethod, Error>();

  constructor(folder: BrowserBackend) {
    this.folder = folder;
  }

  /**
   * Every call about drawings so far, in order, as `method:first argument`.
   * Reads and writes of the page tree are recorded too but kept out of this
   * list, so a test about drawings reads the same whatever the tree does;
   * ask for them with `callsOf('readPages')` and `pagesWritten`.
   */
  get calls(): string[] {
    return this.log.map((entry) => entry.call).filter((call) => !/^(readPages|writePages):/.test(call));
  }

  /** Every page tree handed over to be stored, in order, whether or not the write went through. */
  get pagesWritten(): PageTree[] {
    return this.callsOf('writePages').map((text) => parsePages(text));
  }

  /** Calls of one method, as their first arguments. */
  callsOf(method: BackendMethod): string[] {
    return this.log.filter((entry) => entry.call.startsWith(`${method}:`)).map((entry) => entry.call.slice(method.length + 1));
  }

  /** When each call of one method was made, on the fake clock. */
  timesOf(method: BackendMethod): number[] {
    return this.log.filter((entry) => entry.call.startsWith(`${method}:`)).map((entry) => entry.at);
  }

  /** Calls that put something in the folder or take something out. */
  get changes(): string[] {
    return this.calls.filter((call) => /^(write|create|rename|trash):/.test(call));
  }

  forgetCalls(): void {
    this.log = [];
  }

  /** Makes every call of `method` fail with `error` until it is mended. */
  break(method: BackendMethod, error: Error): void {
    this.broken.set(method, error);
  }

  mend(method: BackendMethod): void {
    this.broken.delete(method);
  }

  private enter(method: BackendMethod, subject: string | null = ''): void {
    this.log.push({ call: `${method}:${subject ?? ''}`, at: Date.now() });
    const error = this.broken.get(method);
    if (error) throw error;
  }

  async list(): Promise<WorkspaceInfo> {
    this.enter('list');
    return this.folder.list();
  }

  async read(name: string): Promise<{ entry: FileEntry; contents: string }> {
    this.enter('read', name);
    return this.folder.read(name);
  }

  async write(name: string, contents: string, expectedRev: string): Promise<FileEntry> {
    this.enter('write', name);
    return this.folder.write(name, contents, expectedRev);
  }

  async create(stem: string, contents: string): Promise<FileEntry> {
    this.enter('create', stem);
    return this.folder.create(stem, contents);
  }

  async rename(name: string, newStem: string): Promise<FileEntry> {
    this.enter('rename', name);
    return this.folder.rename(name, newStem);
  }

  async trash(name: string): Promise<void> {
    this.enter('trash', name);
    return this.folder.trash(name);
  }

  async reveal(name: string | null): Promise<void> {
    this.enter('reveal', name);
    return this.folder.reveal();
  }

  async pickRoot(): Promise<WorkspaceInfo | null> {
    this.enter('pickRoot');
    if (this.dialogMs > 0) await new Promise((resolve) => setTimeout(resolve, this.dialogMs));
    if (!this.picked) return null;
    this.folder = this.picked.folder;
    return { ...(await this.folder.list()), root: this.picked.root };
  }

  // The two methods a backend may lack. Properties rather than methods, so `dropPages` can take them away.

  readPages?: () => Promise<string | null> = async () => {
    this.enter('readPages');
    return this.folder.readPages();
  };

  writePages?: (text: string, expected?: string | null) => Promise<void> = async (text, expected) => {
    this.enter('writePages', text);
    return this.folder.writePages(text, expected);
  };

  /** Turns this into a backend written before sub-pages existed: one that cannot store the page tree. */
  dropPages(): void {
    this.readPages = undefined;
    this.writePages = undefined;
  }
}

// ---------------------------------------------------------------------- rig

type LocalStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface RigOptions {
  /** The folder. Pass an earlier rig's to model the next launch, or a second window. */
  storage?: MemoryStorage;
  /** Where the journal and the session are kept; the folder's storage unless given, as in the app. */
  local?: LocalStorage;
  /** Left out, the workspace uses its own quiet time. */
  saveDelayMs?: number;
  /** Pretend to be the desktop backend (a real folder, a trash). */
  native?: boolean;
  /** False for a backend that cannot store the page tree. */
  pages?: boolean;
}

/** One app window: a workspace over a folder, with a fake editor and a user who answers dialogs. */
export class Rig {
  readonly storage: MemoryStorage;
  readonly local: LocalStorage;
  /** The real backend under the workspace; set `delayMs` and `failWrites` on it. */
  readonly folder: BrowserBackend;
  readonly backend: RecordingBackend;
  /** Another program working in the same folder: undelayed, unrecorded, never failing. */
  readonly outside: BrowserBackend;
  readonly host = new FakeHost();
  readonly ws: Workspace;
  readonly toasts: string[] = [];
  /** Confirmations asked, as `message|button label`. */
  readonly questions: string[] = [];
  /** What the user answers to a confirmation. */
  answer = true;

  constructor(options: RigOptions = {}) {
    this.storage = options.storage ?? new MemoryStorage();
    this.local = options.local ?? this.storage;
    this.folder = new BrowserBackend(this.storage);
    this.outside = new BrowserBackend(this.storage);
    this.backend = new RecordingBackend(this.folder);
    this.backend.native = options.native ?? false;
    if (options.pages === false) this.backend.dropPages();
    this.ws = new Workspace(this.host, this.backend, {
      storage: this.local,
      toast: (message) => void this.toasts.push(message),
      confirm: async (message, label) => {
        this.questions.push(`${message}|${label}`);
        return this.answer;
      },
      ...(options.saveDelayMs === undefined ? {} : { saveDelayMs: options.saveDelayMs }),
    });
  }

  /** Lists the folder and opens what `start` decides to open. */
  start(): Promise<void> {
    return finish(this.ws.start());
  }

  /** Puts a drawing in the folder from outside. Each one is newer than everything before it. */
  seed(stem: string, ids: readonly string[]): Promise<FileEntry> {
    return this.seedContents(stem, scene(ids));
  }

  /** Like `seed`, for a file that is not a drawing the fake editor wrote: empty, damaged, foreign. */
  async seedContents(stem: string, contents: string): Promise<FileEntry> {
    await advance(1);
    return finish(this.outside.create(stem, contents));
  }

  /** What the folder holds under `name`, or `null` if there is no such file. */
  async contentsOnDisk(name: string): Promise<string | null> {
    try {
      return (await finish(this.outside.read(name))).contents;
    } catch (error) {
      if (error instanceof WsError && error.kind === 'notFound') return null;
      throw error;
    }
  }

  /** The stored drawing as element ids, or `null` if there is no such file. */
  async onDisk(name: string): Promise<string[] | null> {
    const contents = await this.contentsOnDisk(name);
    return contents === null ? null : idsIn(contents);
  }

  /** Names of all files in the folder, sorted. */
  async names(): Promise<string[]> {
    const { files } = await finish(this.outside.list());
    return files.map((file) => file.name).sort();
  }

  /** Every element id stored in any file of the folder: what survives if the app dies now. */
  async idsOnDisk(): Promise<string[]> {
    const ids: string[] = [];
    for (const name of await this.names()) ids.push(...((await this.onDisk(name)) ?? []));
    return ids;
  }

  /** Another program replaces a file's contents. */
  async rewriteElsewhere(name: string, contents: string): Promise<FileEntry> {
    const { entry } = await finish(this.outside.read(name));
    return finish(this.outside.write(name, contents, entry.rev));
  }

  /** Another program saves a different drawing under `name`. */
  editElsewhere(name: string, ids: readonly string[]): Promise<FileEntry> {
    return this.rewriteElsewhere(name, scene(ids));
  }

  removeElsewhere(name: string): Promise<void> {
    return finish(this.outside.trash(name));
  }

  /** Stores a page tree from outside: `parents` maps each sub-page to its parent, both as stems. */
  seedPages(parents: Record<string, string>, collapsed: readonly string[] = []): Promise<void> {
    const file = (stem: string) => `${stem}.inkboard`;
    const named = Object.fromEntries(Object.entries(parents).map(([child, parent]) => [file(child), file(parent)]));
    return this.seedPagesText(serializePages({ parents: named, collapsed: collapsed.map(file) }));
  }

  /** Like `seedPages`, for text that is not a tree the app wrote: damaged, hand-edited, from the future. */
  seedPagesText(text: string): Promise<void> {
    return finish(this.outside.writePages(text));
  }

  /** The page tree as stored, exactly; `null` if none has been stored. */
  pagesTextOnDisk(): Promise<string | null> {
    return finish(this.outside.readPages());
  }

  /** The page tree the folder holds: what the next launch starts from. */
  async pagesOnDisk(): Promise<PageTree> {
    return parsePages(await this.pagesTextOnDisk());
  }

  /**
   * Waits for what the workspace still has to do in the background, such as
   * storing the tree after a `movePage`. A drawing with edits pending is
   * saved on the way.
   */
  async idle(): Promise<void> {
    await finish(this.ws.flush());
  }

  /** The journal as stored, or `null` if there is none. */
  journal(): { name: string | null; rev: string | null; contents: string; view?: View } | null {
    const stored = this.local.getItem(JOURNAL_KEY);
    return stored === null ? null : JSON.parse(stored);
  }

  /**
   * The window closes: the page gets its last, synchronous word and then
   * nothing of this session runs any more. Start a new rig on the same
   * storage for the next launch.
   */
  quit(): void {
    this.ws.persistNow();
    this.crash();
  }

  /** The app dies without a last word. Stops every timer, so only with one window alive at a time. */
  crash(): void {
    vi.clearAllTimers();
  }
}
