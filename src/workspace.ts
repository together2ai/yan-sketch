/**
 * The workspace: the set of drawings the app manages, and keeping the open one saved.
 *
 * The workspace is a folder of `.inkboard` files and the app is an editor
 * over it. Nothing is ever "unsaved": every change is written back to the
 * open file shortly after it is made. This module owns that promise.
 *
 * It has no DOM or Tauri imports. The editor is reached through `SceneHost`
 * and the folder through `WorkspaceBackend`, so the same code runs in the
 * desktop app and in a plain browser, and can be tested without either.
 */

// ------------------------------------------------------------------ backend

export interface FileEntry {
  /** File name as stored, including `.inkboard`. Identifies the file. */
  name: string;
  mtimeMs: number;
  size: number;
  /** Opaque version of the contents; `write` needs the one last seen. */
  rev: string;
}

export interface WorkspaceInfo {
  /** Folder shown in the sidebar header; `null` when there is no real folder. */
  root: string | null;
  files: FileEntry[];
}

export type WsErrorKind = 'invalidName' | 'nameTaken' | 'notFound' | 'conflict' | 'unavailable' | 'invalid' | 'io';

export class WsError extends Error {
  readonly kind: WsErrorKind;

  constructor(kind: WsErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** Where drawings are stored: a real folder (desktop) or localStorage (browser). */
export interface WorkspaceBackend {
  /** True for a real folder: enables "reveal", "change folder" and the trash. */
  readonly native: boolean;
  list(): Promise<WorkspaceInfo>;
  /** An empty file reads as `''`. */
  read(name: string): Promise<{ entry: FileEntry; contents: string }>;
  /** Fails with `conflict` if the file is not at `expectedRev`, `notFound` if it is gone. */
  write(name: string, contents: string, expectedRev: string): Promise<FileEntry>;
  /** Never replaces a file: a taken name becomes `stem 2`, `stem 3`, … */
  create(stem: string, contents: string): Promise<FileEntry>;
  /** Fails with `nameTaken` rather than replacing another file. */
  rename(name: string, newStem: string): Promise<FileEntry>;
  trash(name: string): Promise<void>;
  reveal(name: string | null): Promise<void>;
  /** Lets the user choose another folder; `null` if they cancel. */
  pickRoot(): Promise<WorkspaceInfo | null>;
}

// -------------------------------------------------------------------- names

export const SCENE_EXTENSION = '.inkboard';
export const DEFAULT_STEM = '未命名画板';
const MAX_STEM_BYTES = 200;
const FORBIDDEN = /[\/\\:*?"<>|\u0000-\u001f\u007f-\u009f]/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Display name: the file name without `.inkboard`. */
export function stemOf(name: string): string {
  return name.toLowerCase().endsWith(SCENE_EXTENSION) ? name.slice(0, -SCENE_EXTENSION.length) : name;
}

/**
 * Checks a name typed by the user and returns it trimmed; throws a `WsError`
 * with a message to show next to the field. The backend applies the same
 * rules again (it is the authority); this copy is for immediate feedback.
 */
export function validateStem(raw: string): string {
  const stem = raw.normalize('NFC').trim();
  const invalid = (why: string) => new WsError('invalidName', why);
  if (!stem) throw invalid('名称不能为空');
  if (new TextEncoder().encode(stem).length > MAX_STEM_BYTES) throw invalid('名称太长');
  if (stem.startsWith('.')) throw invalid('名称不能以 . 开头');
  if (stem.endsWith('.')) throw invalid('名称不能以 . 结尾');
  if (FORBIDDEN.test(stem)) throw invalid('名称不能包含 / \\ : * ? " < > | 或控制字符');
  if (RESERVED.test(stem.split('.')[0].trimEnd())) throw invalid('这是系统保留的名称');
  return stem;
}

/** Turns any text (an imported file's name, say) into an acceptable name. */
export function safeStem(raw: string): string {
  let stem = raw
    .normalize('NFC')
    .replace(new RegExp(FORBIDDEN.source, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  // Leave room for a " 999" suffix; cut on a character boundary.
  while (new TextEncoder().encode(stem).length > MAX_STEM_BYTES - 20) stem = [...stem].slice(0, -1).join('').trimEnd();
  try {
    return validateStem(stem);
  } catch {
    return DEFAULT_STEM;
  }
}

// --------------------------------------------------------------------- host

export interface View {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

/** The part of the editor the workspace needs. `main.ts` builds one from `Editor`. */
export interface SceneHost {
  /** Calls `listener` after anything in the editor changed. */
  subscribe(listener: () => void): void;
  /** Identities of everything a file stores; a change here means the file is stale. */
  snapshot(): readonly unknown[];
  /** The open drawing as file contents. */
  serialize(): string;
  /** An empty drawing as file contents (keeping the current canvas background). */
  emptyContents(): string;
  /** Replaces the drawing. Must throw, leaving the editor untouched, if `contents` cannot be read. */
  load(contents: string, name: string | null): void;
  /** Tells the editor the open file's name changed. */
  setName(name: string | null): void;
  /** Commits text being typed, so it is part of what gets saved. */
  finishEditing(): void;
  getView(): View;
  setView(view: View): void;
}

// --------------------------------------------------------------- controller

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

export interface WorkspaceState {
  /** False until the folder has been listed for the first time. */
  ready: boolean;
  root: string | null;
  files: readonly FileEntry[];
  /** Open file, or `null` for a drawing that has no file yet. */
  current: string | null;
  status: SaveStatus;
  /** Why the last save failed. */
  error: string | null;
  /** Why the folder cannot be listed, if it cannot. */
  unavailable: string | null;
}

export interface WorkspaceDeps {
  /** Small synchronous store for the journal and per-file view: `localStorage`. */
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  toast(message: string): void;
  confirm(message: string, confirmLabel: string): Promise<boolean>;
  /** Quiet time after the last change before saving. */
  saveDelayMs?: number;
}

/**
 * Edits that could not be put on disk: a save failed, or the window closed
 * before it could happen. Kept in `storage` and picked up on the next launch.
 */
interface Journal {
  name: string | null;
  rev: string | null;
  contents: string;
  view?: View;
}

interface Session {
  last: string | null;
  views: Record<string, View>;
}

export const JOURNAL_KEY = 'inkboard:journal:v1';
export const SESSION_KEY = 'inkboard:workspace:v1';
/** Where versions before the workspace kept the one drawing. */
export const LEGACY_KEY = 'inkboard:autosave:v1';

/** Longest a change waits for a pause in editing before it is saved anyway. */
const MAX_WAIT_MS = 10_000;
const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_MS = MAX_WAIT_MS;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : '操作失败';
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

export class Workspace {
  state: WorkspaceState = { ready: false, root: null, files: [], current: null, status: 'saved', error: null, unavailable: null };

  private readonly host: SceneHost;
  private readonly backend: WorkspaceBackend;
  private readonly deps: WorkspaceDeps;
  private readonly saveDelayMs: number;
  private readonly listeners = new Set<() => void>();

  /** The open file and the revision of it the editor was loaded from or last wrote. */
  private current: { name: string; rev: string } | null = null;
  /** Counts document changes; `savedVersion` is the one known to be on disk. */
  private version = 0;
  private savedVersion = 0;
  /** What is on disk for the open file, to skip writes that would change nothing. */
  private savedContents: string | null = null;
  private seen: readonly unknown[] = [];
  /** True while the editor's contents are being replaced: changes are not edits. */
  private loading = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirtySince: number | null = null;
  private retryDelayMs = 0;
  private failureShown = false;
  /** Whether there may be a journal in storage to clear. */
  private journaled = true;
  /** The legacy autosave is still in storage because the journal copy of it did not fit. */
  private legacyPending = false;
  /** Every operation runs through this chain, so none interleave. */
  private queue: Promise<unknown> = Promise.resolve();
  private session: Session = { last: null, views: {} };

  constructor(host: SceneHost, backend: WorkspaceBackend, deps: WorkspaceDeps) {
    this.host = host;
    this.backend = backend;
    this.deps = deps;
    this.saveDelayMs = deps.saveDelayMs ?? 600;
  }

  get native(): boolean {
    return this.backend.native;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ------------------------------------------------------------ operations

  /** Lists the folder and opens what the user was last working on. */
  start(): Promise<void> {
    this.seen = this.host.snapshot();
    this.host.subscribe(() => this.onChange());
    this.session = this.readSession();
    return this.run(async () => {
      await this.reload();
      this.setState({ ready: true });
      const journal = this.readJournal() ?? this.migrateLegacy();
      if (journal && this.resume(journal)) return;
      const files = this.state.files;
      const target = files.find((file) => file.name === this.session.last) ?? [...files].sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
      if (target) await this.openFile(target.name).catch((error) => this.deps.toast(messageOf(error)));
    });
  }

  /** Switches to another drawing, saving the open one first. */
  open(name: string): Promise<void> {
    return this.run(() => this.openFile(name)).catch((error) => this.deps.toast(messageOf(error)));
  }

  /** Creates an empty drawing and opens it. Resolves to whether it was created. */
  create(): Promise<boolean> {
    return this.add(DEFAULT_STEM, this.host.emptyContents());
  }

  /**
   * Adds a drawing with the given contents (an import, say) and opens it.
   * Resolves to whether it was added; when not, the reason has been shown.
   */
  add(stem: string, contents: string): Promise<boolean> {
    return this.run(async () => {
      this.host.finishEditing();
      if (!(await this.saveAll())) {
        this.deps.toast('当前画板尚未保存，请先解决保存问题');
        return false;
      }
      const entry = await this.backend.create(safeStem(stem), contents);
      this.upsert(entry);
      // Edits made while the file was being created belong to the old drawing.
      if (!(await this.saveAll())) {
        this.deps.toast(`已添加“${stemOf(entry.name)}”，但当前画板尚未保存，暂未打开`);
        return true;
      }
      this.show(entry, contents);
      return true;
    }).catch((error) => {
      this.deps.toast(messageOf(error));
      return false;
    });
  }

  /** Renames a drawing. Rejects with a `WsError` to show beside the name field. */
  rename(name: string, newStem: string): Promise<void> {
    return this.run(async () => {
      if (name === this.current?.name && !(await this.saveAll())) throw new WsError('io', '当前画板尚未保存，暂时无法重命名');
      // Decided after the save: a conflict moves the open drawing to a copy under another name.
      const isCurrent = name === this.current?.name;
      const entry = await this.backend.rename(name, validateStem(newStem));
      if (entry.name === name) return;
      const view = this.session.views[name];
      delete this.session.views[name];
      if (view) this.session.views[entry.name] = view;
      this.setState({ files: this.state.files.map((file) => (file.name === name ? entry : file)) });
      if (isCurrent) {
        // Renaming does not change the contents: keep the revision we know. Taking the one the
        // backend reports would bless a change made elsewhere that was never loaded.
        this.current = { name: entry.name, rev: this.current?.rev ?? entry.rev };
        this.host.setName(entry.name);
        this.session.last = entry.name;
        this.setState({ current: entry.name });
      }
      this.writeSession();
    });
  }

  /** Makes a copy next to the original. The original stays open. */
  duplicate(name: string): Promise<void> {
    return this.run(async () => {
      let source = name;
      if (name === this.current?.name) {
        if (!(await this.saveAll())) return;
        // A conflict moves the open drawing to a copy; that copy is what is on screen.
        source = this.current?.name ?? name;
      }
      const { contents } = await this.backend.read(source);
      const copy = await this.backend.create(safeStem(`${stemOf(source)} 副本`), contents || this.host.emptyContents());
      this.upsert(copy);
    }).catch((error) => this.deps.toast(messageOf(error)));
  }

  /** Deletes a drawing after asking. On the desktop it goes to the system trash. */
  async remove(name: string): Promise<void> {
    const stem = stemOf(name);
    const agreed = this.backend.native
      ? await this.deps.confirm(`要把“${stem}”移到废纸篓吗？`, '移到废纸篓')
      : await this.deps.confirm(`要永久删除“${stem}”吗？此操作无法撤销。`, '删除');
    if (!agreed) return;
    await this.run(async () => {
      if (name === this.current?.name) {
        // So the copy in the trash is complete. If this fails the user still chose to delete.
        this.host.finishEditing();
        await this.saveAll();
      }
      // Decided after the save: a conflict moves the open drawing to a copy under another name.
      const isCurrent = name === this.current?.name;
      await this.backend.trash(name);
      const index = this.state.files.findIndex((file) => file.name === name);
      const files = this.state.files.filter((file) => file.name !== name);
      delete this.session.views[name];
      this.setState({ files });
      if (!isCurrent) return;
      // The drawing on screen no longer exists; nothing of it may be saved again.
      this.loading = true;
      this.current = null;
      await this.showNeighbour(files[Math.min(index, files.length - 1)]);
    }).catch((error) => this.deps.toast(messageOf(error)));
  }

  /** Re-reads the folder, e.g. when the window regains focus. */
  refresh(): Promise<void> {
    return this.run(async () => {
      await this.reload();
      const current = this.current;
      // With edits pending, the next save settles it: a conflict copy, or the file is recreated.
      if (!current || this.state.unavailable || this.version !== this.savedVersion) return;
      const onDisk = this.state.files.find((file) => file.name === current.name);
      if (!onDisk) {
        const next = [...this.state.files].sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
        const opened = next ? await this.backend.read(next.name).catch(() => null) : null;
        // Edited while the neighbour was being read: the next save puts the file back.
        if (this.version !== this.savedVersion) return;
        this.deps.toast(`“${stemOf(current.name)}”已不在工作区中`);
        this.current = null;
        try {
          if (opened) return this.show(opened.entry, opened.contents);
        } catch (error) {
          this.deps.toast(messageOf(error));
        }
        this.show(null, this.host.emptyContents());
      } else if (onDisk.rev !== current.rev) {
        const opened = await this.backend.read(current.name);
        if (this.version !== this.savedVersion) return;
        this.show(opened.entry, opened.contents);
        this.deps.toast(`“${stemOf(current.name)}”已在别处修改，已重新载入`);
      }
    }).catch((error) => this.deps.toast(messageOf(error)));
  }

  /** Lets the user point the workspace at another folder. */
  changeFolder(): Promise<void> {
    return this.run(async () => {
      this.host.finishEditing();
      // Best effort: a folder that cannot be written is exactly the one the user needs to leave.
      await this.saveAll();
      const info = await this.backend.pickRoot();
      if (!info) return;
      this.session.views = {};
      this.setState({ root: info.root, files: info.files, unavailable: null });
      if (this.version !== this.savedVersion) {
        // Not saved in the old folder (or edited while the dialog was open): keep it, as a new drawing in the new folder.
        this.current = null;
        this.host.setName(null);
        this.setState({ current: null });
        this.schedule(0);
        return;
      }
      this.loading = true;
      this.current = null;
      await this.showNeighbour([...info.files].sort((a, b) => b.mtimeMs - a.mtimeMs)[0]);
    }).catch((error) => this.deps.toast(messageOf(error)));
  }

  reveal(name: string | null): Promise<void> {
    return this.backend.reveal(name).catch((error) => this.deps.toast(messageOf(error)));
  }

  /** Saves now. Resolves to whether the drawing on screen is on disk. */
  flush(): Promise<boolean> {
    return this.run(() => this.saveAll());
  }

  /** For ⌘S: saves now, retrying at once after a failure, and says so. */
  saveNow(): Promise<void> {
    return this.run(async () => {
      this.host.finishEditing();
      // A drawing with no file yet gets one, even if it is still empty.
      if (!this.current) this.version++;
      if (await this.saveAll()) this.deps.toast(`已保存到“${stemOf(this.current?.name ?? DEFAULT_STEM)}”`);
      // The first failure was announced by the autosave; asking again deserves an answer too.
      else this.deps.toast(`保存失败：${this.state.error ?? '未知错误'}`);
    });
  }

  /**
   * Last chance before the page goes away (`pagehide`, quitting): puts
   * pending edits in the journal, synchronously. The next launch picks them up.
   */
  persistNow(): void {
    if (this.version !== this.savedVersion) this.writeJournal(this.host.serialize());
    this.rememberView();
  }

  /**
   * Runs a change that is not the user's doing (text re-measured once its
   * font arrived): it does not make the drawing unsaved.
   */
  untracked(change: () => void): void {
    const wasLoading = this.loading;
    this.loading = true;
    try {
      change();
    } finally {
      this.loading = wasLoading;
    }
    const now = this.host.snapshot();
    if (sameItems(now, this.seen)) return;
    this.seen = now;
    // Still what the file holds, as far as saving is concerned.
    if (this.current && this.version === this.savedVersion) this.savedContents = this.host.serialize();
  }

  // -------------------------------------------------------------- autosave

  private onChange(): void {
    if (this.loading) return;
    const now = this.host.snapshot();
    if (sameItems(now, this.seen)) return;
    this.seen = now;
    this.version++;
    // A failure stays on show until a save succeeds.
    if (this.state.status !== 'error') this.setState({ status: 'dirty' });
    // Also after a failure: the journal should not fall far behind the screen.
    this.schedule(this.saveDelayMs);
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    this.dirtySince ??= Date.now();
    const wait = Math.max(0, Math.min(delayMs, this.dirtySince + MAX_WAIT_MS - Date.now()));
    this.timer = setTimeout(() => void this.flush(), wait);
  }

  /** Saves until what is on disk is what is on screen. False if a save failed. */
  private async saveAll(): Promise<boolean> {
    while (this.version !== this.savedVersion) {
      if (!(await this.save())) return false;
    }
    return true;
  }

  /** One save attempt. Only ever runs inside the queue. */
  private async save(): Promise<boolean> {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.dirtySince = null;
    const version = this.version;
    const contents = this.host.serialize();
    if (this.current && contents === this.savedContents) {
      // Changed and changed back (or a no-op edit): the file is already right.
      // A failure that was showing ends here too, so the next one is announced again.
      this.failureShown = false;
      this.retryDelayMs = 0;
      this.savedVersion = version;
      this.settle();
      return true;
    }
    this.setState({ status: 'saving' });
    try {
      const entry = await this.put(contents);
      if (entry.name !== this.current?.name) this.host.setName(entry.name);
      this.current = { name: entry.name, rev: entry.rev };
      this.savedVersion = version;
      this.savedContents = contents;
      this.retryDelayMs = 0;
      if (this.failureShown) this.deps.toast('保存已恢复');
      this.failureShown = false;
      this.session.last = entry.name;
      this.upsert(entry);
      this.setState({ current: entry.name, error: null });
      this.settle();
      return true;
    } catch (error) {
      // Not on disk: keep the edits where quitting cannot lose them.
      this.writeJournal(contents);
      const message = messageOf(error);
      this.retryDelayMs = Math.min(this.retryDelayMs ? this.retryDelayMs * 2 : FIRST_RETRY_MS, MAX_RETRY_MS);
      this.setState({ status: 'error', error: message });
      if (!this.failureShown) {
        this.failureShown = true;
        this.deps.toast(`自动保存失败：${message}。稍后会自动重试`);
      }
      this.schedule(this.retryDelayMs);
      return false;
    }
  }

  /** After a successful save: done, or go again if edits arrived meanwhile. */
  private settle(): void {
    if (this.version === this.savedVersion) {
      this.clearJournal();
      this.setState({ status: 'saved', error: null });
    } else {
      this.setState({ status: 'dirty' });
      this.schedule(this.saveDelayMs);
    }
  }

  /** Writes the drawing where it belongs without ever replacing someone else's work. */
  private async put(contents: string): Promise<FileEntry> {
    const current = this.current;
    if (!current) return this.backend.create(DEFAULT_STEM, contents);
    try {
      return await this.backend.write(current.name, contents, current.rev);
    } catch (error) {
      if (!(error instanceof WsError)) throw error;
      const stem = stemOf(current.name);
      if (error.kind === 'conflict') {
        // Same contents after all (our own write whose answer was lost, or a
        // journal left over from a save that did succeed): nothing to keep apart.
        const theirs = await this.backend.read(current.name).catch(() => null);
        if (theirs?.contents === contents) return theirs.entry;
        // Only the timestamp changed (touch, sync client): what we started from is still there.
        if (theirs && theirs.contents === this.savedContents) {
          this.current = { name: current.name, rev: theirs.entry.rev };
          return this.put(contents);
        }
        // Changed elsewhere since we read it: keep both, theirs under the name.
        const copy = await this.backend.create(safeStem(`${stem} 冲突副本`), contents);
        this.deps.toast(`“${stem}”已在别处被修改，你的版本已另存为“${stemOf(copy.name)}”`);
        return copy;
      }
      // Deleted or renamed elsewhere while we had edits: put it back.
      if (error.kind === 'notFound') return this.backend.create(safeStem(stem), contents);
      throw error;
    }
  }

  // ------------------------------------------------------------- switching

  private async openFile(name: string): Promise<void> {
    if (name === this.current?.name) return;
    this.host.finishEditing();
    let discard = false;
    if (!(await this.saveAll())) {
      discard = await this.deps.confirm(`当前画板保存失败：${this.state.error ?? ''}。仍要切换吗？未保存的修改将丢失。`, '放弃修改');
      if (!discard) return;
    }
    const opened = await this.backend.read(name);
    // Edits made while the file was being read still belong to the old drawing.
    // No `await` between this check and `show`, so nothing can slip in.
    if (!discard && !(await this.saveAll())) return;
    this.show(opened.entry, opened.contents);
  }

  /**
   * Puts a file's contents on screen and makes it the open file. If the
   * contents cannot be read this throws and the previous drawing stays open:
   * a file the app does not understand is never written back.
   */
  private show(entry: FileEntry | null, contents: string): void {
    this.rememberView();
    this.loading = true;
    try {
      this.host.load(contents, entry?.name ?? null);
      const view = entry ? this.session.views[entry.name] : undefined;
      if (view) this.host.setView(view);
    } finally {
      this.seen = this.host.snapshot();
      this.loading = false;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    this.dirtySince = null;
    this.current = entry ? { name: entry.name, rev: entry.rev } : null;
    this.version = this.savedVersion = 0;
    this.savedContents = entry ? this.host.serialize() : null;
    this.retryDelayMs = 0;
    this.failureShown = false;
    this.clearJournal();
    if (entry) this.session.last = entry.name;
    this.writeSession();
    this.setState({ current: entry?.name ?? null, status: 'saved', error: null });
  }

  /** After the open file went away: shows `next`, or an empty drawing with no file. */
  private async showNeighbour(next: FileEntry | undefined): Promise<void> {
    this.version = this.savedVersion;
    try {
      if (next) {
        const opened = await this.backend.read(next.name);
        this.show(opened.entry, opened.contents);
        return;
      }
    } catch (error) {
      this.deps.toast(messageOf(error));
    }
    this.show(null, this.host.emptyContents());
  }

  // ----------------------------------------------------- journal & session

  /** Continues a session that ended with edits not on disk, as if it never stopped. */
  private resume(journal: Journal): boolean {
    this.loading = true;
    try {
      this.host.load(journal.contents, journal.name);
      if (journal.view) this.host.setView(journal.view);
    } catch {
      this.clearJournal();
      return false;
    } finally {
      this.seen = this.host.snapshot();
      this.loading = false;
    }
    // The ordinary save takes it from here: straight back into the file if
    // the file is as we left it, otherwise beside it.
    this.current = journal.name && journal.rev ? { name: journal.name, rev: journal.rev } : null;
    this.version = 1;
    this.savedVersion = 0;
    this.savedContents = null;
    this.setState({ current: this.current?.name ?? null, status: 'dirty' });
    this.schedule(0);
    return true;
  }

  /** The single drawing of versions before the workspace becomes its first file. */
  private migrateLegacy(): Journal | null {
    const { storage } = this.deps;
    let journal: Journal | null = null;
    try {
      const legacy = JSON.parse(storage.getItem(LEGACY_KEY) ?? 'null');
      if (Array.isArray(legacy?.elements) && legacy.elements.length > 0) {
        const app = typeof legacy.app === 'object' && legacy.app !== null ? legacy.app : {};
        const number = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
        journal = {
          name: null,
          rev: null,
          contents: JSON.stringify({
            type: 'inkboard',
            version: 1,
            elements: legacy.elements,
            appState: {
              viewBackgroundColor: typeof app.viewBackgroundColor === 'string' ? app.viewBackgroundColor : '#ffffff',
              gridEnabled: app.gridEnabled === true,
            },
          }),
          view: { scrollX: number(app.scrollX, 0), scrollY: number(app.scrollY, 0), zoom: Math.min(30, Math.max(0.1, number(app.zoom, 1))) },
        };
        // Written before the old key is removed, so the drawing is always in one of the two.
        try {
          storage.setItem(JOURNAL_KEY, JSON.stringify(journal));
        } catch {
          // No room for a second copy: the old key stays until the drawing is in a file.
          this.legacyPending = true;
          return journal;
        }
      }
      storage.removeItem(LEGACY_KEY);
    } catch {
      // Unreadable or storage unavailable: nothing to migrate.
    }
    return journal;
  }

  private readJournal(): Journal | null {
    try {
      const journal = JSON.parse(this.deps.storage.getItem(JOURNAL_KEY) ?? 'null');
      return typeof journal?.contents === 'string' ? (journal as Journal) : null;
    } catch {
      return null;
    }
  }

  private writeJournal(contents: string): void {
    const journal: Journal = { name: this.current?.name ?? null, rev: this.current?.rev ?? null, contents, view: this.host.getView() };
    try {
      this.deps.storage.setItem(JOURNAL_KEY, JSON.stringify(journal));
      this.journaled = true;
    } catch {
      // Storage full: the save to disk is retried all the same.
    }
  }

  private clearJournal(): void {
    if (!this.journaled) return;
    this.journaled = false;
    try {
      if (this.legacyPending) this.deps.storage.removeItem(LEGACY_KEY);
      this.legacyPending = false;
      this.deps.storage.removeItem(JOURNAL_KEY);
    } catch {
      // Nothing to do.
    }
  }

  private readSession(): Session {
    try {
      const saved = JSON.parse(this.deps.storage.getItem(SESSION_KEY) ?? 'null');
      return {
        last: typeof saved?.last === 'string' ? saved.last : null,
        views: typeof saved?.views === 'object' && saved.views !== null ? saved.views : {},
      };
    } catch {
      return { last: null, views: {} };
    }
  }

  private writeSession(): void {
    try {
      this.deps.storage.setItem(SESSION_KEY, JSON.stringify(this.session));
    } catch {
      // Only the view position is lost.
    }
  }

  private rememberView(): void {
    if (!this.current) return;
    this.session.views[this.current.name] = this.host.getView();
    this.writeSession();
  }

  // ----------------------------------------------------------------- state

  private async reload(): Promise<void> {
    try {
      const info = await this.backend.list();
      this.setState({ root: info.root, files: info.files, unavailable: null });
    } catch (error) {
      this.setState({ files: [], unavailable: messageOf(error) });
    }
  }

  private upsert(entry: FileEntry): void {
    const files = this.state.files.filter((file) => file.name !== entry.name);
    this.setState({ files: [...files, entry] });
  }

  private setState(patch: Partial<WorkspaceState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => {});
    return result;
  }
}
