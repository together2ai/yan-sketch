/**
 * The workspace: the set of drawings the app manages, and keeping the open one saved.
 *
 * The workspace is a folder of `.inkboard` files and the app is an editor
 * over it. Nothing is ever "unsaved": every change is written back to the
 * open file shortly after it is made. This module owns that promise.
 *
 * Boards can be sub-pages of other boards. Which is under which is not in the
 * files but in a tree stored beside them (pages.ts); this module keeps that
 * tree in step with the files as they are created, renamed and deleted.
 *
 * It has no DOM or Tauri imports. The editor is reached through `SceneHost`
 * and the folder through `WorkspaceBackend`, so the same code runs in the
 * desktop app and in a plain browser, and can be tested without either.
 */

import {
  MAX_PAGE_LEVEL,
  NO_PAGES,
  canMovePage,
  hasChildren,
  levelOf,
  mergePages,
  movePage,
  parentOf,
  parsePages,
  removePage,
  renamePage,
  samePages,
  serializePages,
  setPageCollapsed,
  settlePages,
  type MoveVerdict,
  type PageTree,
} from './pages';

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
  /**
   * The page tree stored beside the drawings, as text (see pages.ts); `null` if none has
   * been stored. Optional, as is `writePages`: a backend written before sub-pages existed
   * (a test double, say) has neither, and the tree then lasts as long as the session.
   */
  readPages?(): Promise<string | null>;
  /**
   * Replaces the stored page tree. Given `expected`, only if that is exactly what is stored
   * now (`null`: nothing is): otherwise it rejects with a conflict and stores nothing, so
   * that a tree another window stored meanwhile is not written over (see `storePages`).
   * Without it, whatever is stored is replaced.
   */
  writePages?(text: string, expected?: string | null): Promise<void>;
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
  /**
   * Makes what is being typed part of what gets saved, as `finishEditing`
   * does, but may leave open an edit whose text is in the drawing already:
   * saving is no reason to close it.
   */
  prepareToSave(): void;
  getView(): View;
  setView(view: View): void;
  /**
   * The drawing for the journal with pictures only named where the editor keeps their bytes elsewhere:
   * `'unspooled'` leaves in the bytes of those it does not, `'none'` leaves in none. `unsafe` counts pictures
   * named although their bytes are kept nowhere else. `null` when that leaves out no more than the form before it.
   */
  journal?(keep: 'unspooled' | 'none'): { contents: string; unsafe: number } | null;
  /** How many pictures the drawing was loaded with by name only, and have not been looked for yet. */
  lacking?(): number;
  /**
   * Has the drawing take back the pictures it lacks, from where the editor keeps them and, if that is not
   * enough, from its file: `read` resolves to what the file holds now (`null`: no such file) and rejects when
   * it cannot be read. Nothing is lacking afterwards; resolves to how many pictures had to be given up.
   * Rejects, giving nothing up, when `read` does.
   */
  supply?(read: () => Promise<string | null>): Promise<number>;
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
  /**
   * Which board is a sub-page of which, and which parents are folded. It fits `files`: it
   * names no other board, except the open one while that one's file is gone and its next
   * save is to put it back. (While the folder cannot be listed, it is kept as it was.)
   * Never changed in place: a new object means a change.
   */
  pages: PageTree;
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
  /** The drawing as file contents, except that it may name pictures without their bytes. */
  contents: string;
  view?: View;
  /** The mark (`markOf`) of what the file held when it was read or last written: by it, a file that was only touched is known again. */
  base?: string;
  /** The marks of what writes that were never heard back from would have put in the file: it may hold any of them. */
  sent?: string[];
  /** A file that was to be made for the drawing, without an answer: the name asked for, and the marks of what it may hold. */
  lost?: { stem: string; marks: string[] };
}

/** A file asked for without an answer (see `createFile`), and the names there were before, none of which it is. */
interface LostCreate {
  stem: string;
  marks: string[];
  known: ReadonlySet<string>;
}

/**
 * A mark that tells one text from another without keeping it: its length
 * and two sums over it. Two texts with one mark are the same text, for all
 * that chance has to say about it: what a file holds is compared by it
 * where the text it held is no longer at hand (after a relaunch), or was
 * never known to have arrived (a write without an answer).
 */
export function markOf(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    // Each step can be undone: two texts that differ somewhere are not brought together by what follows.
    b = Math.imul(b + code, 0x85ebca6b);
    b ^= b >>> 13;
  }
  return `${text.length}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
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
/** Longest drawing the journal takes whole while the editor can also give it with its pictures only named: the store is small, and shared. */
const JOURNAL_WHOLE_MAX = 1_000_000;

/** Said when a board would end up further down than the page list goes. */
const TOO_DEEP = `最多只能有 ${MAX_PAGE_LEVEL} 级子页`;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : '操作失败';
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

export class Workspace {
  state: WorkspaceState = { ready: false, root: null, files: [], current: null, status: 'saved', error: null, unavailable: null, pages: NO_PAGES };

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
  /** What is on disk for the open file, as the editor would write it, to skip writes that would change nothing. */
  private savedContents: string | null = null;
  /**
   * What the open file held, to the letter, when it was read or last
   * written. The editor may write a drawing otherwise than it found it
   * (sizes measured anew, arrows attached again): this is what tells a file
   * that was changed elsewhere from one that was only touched.
   */
  private fileContents: string | null = null;
  /**
   * The mark of what the open file held when a session that ended with
   * edits not on disk had last read or written it. Taken from the journal,
   * and good until the file is read or written in this session.
   */
  private baseMark: string | null = null;
  /**
   * The marks of what the writes to the open file that were never heard back
   * from would have put in it. One of them may have arrived all the same: a
   * file that holds it holds our own work, not a change made elsewhere. While
   * there are any, the file is read before it is written again or taken to
   * be as it was (`catchUp`), which settles them.
   */
  private sent: string[] = [];
  /** A file that was to be made for the drawing and may have been, for all that was heard of it. */
  private lost: LostCreate | null = null;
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
  /** That pictures did not fit the journal has been said; said again only for another journal. */
  private unsafeShown = false;
  /** Every operation runs through this chain, so none interleave. */
  private queue: Promise<unknown> = Promise.resolve();
  private session: Session = { last: null, views: {} };
  /** The page tree on show is not the one in the folder: it changed since, or writing it failed. */
  private pagesUnsaved = false;
  /** That failure has been reported; trying the same write again stays quiet. */
  private pagesFailureShown = false;
  /**
   * The folder's page tree as text, as this window last read or wrote it, while the tree on
   * show is that one with at most corrections made to it (entries dropped for files that are
   * gone). `undefined` once the tree on show holds a change made here that the folder does
   * not have, and when the folder's has never been read. See `storePages` for what it is for.
   */
  private pagesBase: string | null | undefined = undefined;
  /**
   * The folder's page tree as text, as this window last read or wrote it and took it up:
   * what the tree on show was made from. It is what the next write expects to find there,
   * and what a change made here is told apart from one made by another window by.
   * `undefined` when the folder's has never been read.
   */
  private pagesFolder: string | null | undefined = undefined;
  /**
   * The folder dialog is open, or its answer is being taken in: the folder the backend means
   * may no longer be the one on show, so a change to the page tree could not be stored.
   */
  private leaving = false;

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
      // Read first: the drawing whose edits wait in the journal keeps its place in the page tree.
      const waiting = this.readJournal();
      await this.reload(waiting?.name);
      this.setState({ ready: true });
      const journal = waiting ?? this.migrateLegacy();
      const resumed = journal !== null && this.resume(journal);
      // The place kept for the drawing in the journal is given up if that is not the one now open.
      this.dropStrays();
      if (resumed) return;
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
   * Creates an empty drawing as a sub-page of `parent` and opens it. Resolves to whether it
   * was created: not under a board at the deepest level, which is said. See `add`.
   */
  createSubpage(parent: string): Promise<boolean> {
    return this.add(DEFAULT_STEM, this.host.emptyContents(), parent);
  }

  /**
   * Adds a drawing with the given contents (an import, say) and opens it: a
   * top-level board, or a sub-page of `parent`, which is unfolded to show it.
   * Resolves to whether it was added; when not, the reason has been shown.
   * If `parent` can no longer take it by the time its file exists (moved to
   * level 4 meanwhile, say), it is added as a top-level board and that is said.
   */
  add(stem: string, contents: string, parent: string | null = null): Promise<boolean> {
    return this.run(async () => {
      // Refused before anything is created: the file would have nowhere to go.
      if (parent !== null && !this.roomUnder(parent)) return false;
      this.host.finishEditing();
      if (!(await this.saveAll())) {
        this.deps.toast('当前画板尚未保存，请先解决保存问题');
        return false;
      }
      const entry = await this.backend.create(safeStem(stem), contents);
      const verdict = this.adopt(entry, parent, true);
      // The tree changed while the file was being created. The file is there now: it is a top-level board, and the user is told why.
      if (parent !== null && verdict !== 'ok') this.deps.toast(verdict === 'too-deep' ? TOO_DEEP : `“${stemOf(parent)}”已不在工作区中`);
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
      this.setPages(
        renamePage(this.state.pages, name, entry.name),
        this.state.files.map((file) => (file.name === name ? entry : file)),
      );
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

  /** Makes a copy next to the original: under the same parent. The original stays open. */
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
      this.adopt(copy, parentOf(this.state.pages, source));
    }).catch((error) => this.deps.toast(messageOf(error)));
  }

  /**
   * Deletes a drawing after asking. On the desktop it goes to the system trash.
   * Its sub-pages are not deleted: they move up to where it was.
   */
  async remove(name: string): Promise<void> {
    const stem = stemOf(name);
    // Said in the question, so nobody has to wonder what happens to them.
    const kept = hasChildren(this.state.pages, name) ? '它的子页会保留。' : '';
    const agreed = this.backend.native
      ? await this.deps.confirm(`要把“${stem}”移到废纸篓吗？${kept}`, '移到废纸篓')
      : await this.deps.confirm(`要永久删除“${stem}”吗？此操作无法撤销。${kept}`, '删除');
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
      this.setPages(removePage(this.state.pages, name), files);
      if (!isCurrent) return;
      // The drawing on screen no longer exists; nothing of it may be saved again.
      this.loading = true;
      this.current = null;
      await this.showNeighbour(files[Math.min(index, files.length - 1)]);
    }).catch((error) => this.deps.toast(messageOf(error)));
  }

  /**
   * Makes `name` a sub-page of `parent`, or a top-level board with `null`; its
   * own sub-pages come along, and a folded `parent` is unfolded to show it.
   * The list changes at once; the folder is told in the background. Returns
   * whether the board is there now. When not, the user has been told why,
   * except for a name that is not in the list, where there is nobody to tell.
   * Refused, too, while the dialog of `changeFolder` is open.
   */
  movePage(name: string, parent: string | null): boolean {
    if (!this.listed(name) || (parent !== null && !this.listed(parent))) return false;
    const verdict = canMovePage(this.state.pages, name, parent);
    if (verdict === 'same') return true;
    if (verdict !== 'ok') {
      this.deps.toast(verdict === 'too-deep' ? TOO_DEEP : '不能把画板移到它自己的子页下面');
      return false;
    }
    if (this.leaving) {
      this.deps.toast('正在更换文件夹，暂时无法移动画板');
      return false;
    }
    const moved = movePage(this.state.pages, name, parent);
    this.setPages(parent === null ? moved : setPageCollapsed(moved, parent, false));
    this.flushPages();
    return true;
  }

  /**
   * Folds the sub-pages of `name` away in the list, or shows them again. Remembered with the
   * tree. Nothing happens for a board without sub-pages, or while the dialog of `changeFolder` is open.
   */
  setPageCollapsed(name: string, collapsed: boolean): void {
    if (this.leaving) return;
    this.setPages(setPageCollapsed(this.state.pages, name, collapsed));
    this.flushPages();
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
        // Only touched (a sync client, `touch`): it holds what it held, and the drawing stays as it is, with its history.
        if (opened.contents === this.fileContents) {
          this.current = { name: opened.entry.name, rev: opened.entry.rev };
          return;
        }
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
      // While the backend still means the old folder: its page tree must not end up in the new one.
      await this.savePages();
      // From here until the list on show is the new folder's, a change to the tree would have no folder to go to.
      this.leaving = true;
      let info: WorkspaceInfo | null;
      let text: string | null | undefined;
      try {
        info = await this.backend.pickRoot();
        text = info ? await this.readPagesText() : undefined;
      } finally {
        this.leaving = false;
      }
      if (!info) return;
      this.session.views = {};
      // What was known of the old folder's pages, written or not, says nothing about this one's.
      this.pagesUnsaved = false;
      this.pagesBase = this.pagesFolder = text;
      const names = info.files.map((file) => file.name);
      this.setState({ root: info.root, files: info.files, unavailable: null, pages: this.fit(parsePages(text ?? null), names) });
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
      this.host.prepareToSave();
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
      if (!(await this.rejoin())) return false;
      if (!(await this.save())) return false;
    }
    return true;
  }

  /**
   * A drawing resumed from a journal that only names some of its pictures takes them back before anything of
   * it is saved: from where the editor keeps them, else from its file. False while that file cannot be read:
   * nothing is written, and the save is tried again like one that failed.
   */
  private async rejoin(): Promise<boolean> {
    if (!this.host.lacking?.() || !this.host.supply) return true;
    const current = this.current;
    try {
      // Only a source of bytes: what is known of the file (its revision, its text, what was sent) stays as it is.
      const lost = await this.host.supply(async () => {
        if (!current) return null;
        try {
          return (await this.backend.read(current.name)).contents;
        } catch (error) {
          if (error instanceof WsError && error.kind === 'notFound') return null;
          throw error;
        }
      });
      if (lost > 0) this.deps.toast(`有 ${lost} 张图片的数据没能找回（原文件已被删除或在别处改动）`);
      return true;
    } catch (error) {
      // As a save that failed: the wait starts over, the edits made meanwhile are journalled, and it is tried again.
      clearTimeout(this.timer);
      this.timer = undefined;
      this.dirtySince = null;
      this.writeJournal(this.host.serialize());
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

  /** One save attempt. Only ever runs inside the queue. */
  private async save(): Promise<boolean> {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.dirtySince = null;
    const version = this.version;
    const contents = this.host.serialize();
    // Changed and changed back (or a no-op edit): the file is already right.
    if (this.current && this.sent.length === 0 && contents === this.savedContents) return this.asItWas(version);
    this.setState({ status: 'saving' });
    try {
      let arrived: FileEntry | null = null;
      if (this.current && this.sent.length > 0) {
        // A write that was never answered may be what the file holds: it is looked at before anything is decided.
        arrived = await this.catchUp(this.current);
        if (!arrived && contents === this.savedContents) return this.asItWas(version);
      }
      // The write that arrived was this very drawing: there is nothing left to write.
      const entry = arrived && contents === this.savedContents ? arrived : await this.put(contents);
      if (entry.name !== this.current?.name) this.host.setName(entry.name);
      this.current = { name: entry.name, rev: entry.rev };
      this.savedVersion = version;
      this.savedContents = this.fileContents = contents;
      this.baseMark = null;
      this.sent = [];
      this.lost = null;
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

  /** The drawing is what the file holds already: saved, with nothing written. */
  private asItWas(version: number): true {
    // A failure that was showing ends here too, so the next one is announced again.
    this.failureShown = false;
    this.retryDelayMs = 0;
    this.savedVersion = version;
    this.settle();
    return true;
  }

  /** After a successful save: done, or go again if edits arrived meanwhile. */
  private settle(): void {
    if (this.version === this.savedVersion) {
      this.clearJournal();
      this.setState({ status: 'saved', error: null });
    } else {
      // A journal left by a save that failed speaks of a file as it no longer is: it is brought up to
      // date, and goes on keeping what is not on disk yet.
      if (this.journaled) this.writeJournal(this.host.serialize(), true);
      this.setState({ status: 'dirty' });
      this.schedule(this.saveDelayMs);
    }
  }

  /**
   * Reads the open file after a write to it that was never answered, and
   * settles what became of that write. The file as it was last known: the
   * write never arrived. Holding what a write was to put there: it did
   * arrive, the file is ours at a revision not heard of, and its entry is
   * the answer. Holding anything else, it was changed elsewhere, and the
   * write that follows is refused and keeps both. A file that is gone is
   * put back by that write; one that cannot be read is not written either,
   * and the save fails for now.
   */
  private async catchUp(current: { name: string; rev: string }): Promise<FileEntry | null> {
    let opened: { entry: FileEntry; contents: string };
    try {
      opened = await this.backend.read(current.name);
    } catch (error) {
      if (!(error instanceof WsError) || error.kind !== 'notFound') throw error;
      this.sent = [];
      return null;
    }
    const { entry, contents } = opened;
    const mark = contents === this.fileContents ? null : markOf(contents);
    const arrived = mark !== null && this.sent.includes(mark);
    this.sent = [];
    if (arrived) this.savedContents = contents;
    else if (mark !== null && mark !== this.baseMark) return null;
    this.current = { name: current.name, rev: entry.rev };
    this.fileContents = contents;
    this.baseMark = null;
    return arrived ? entry : null;
  }

  /** Writes the drawing where it belongs without ever replacing someone else's work. */
  private async put(contents: string): Promise<FileEntry> {
    const current = this.current;
    if (!current) {
      const entry = await this.createFile(DEFAULT_STEM, contents);
      this.adopt(entry, null);
      return entry;
    }
    // Until the folder answers, this may or may not be what the file holds.
    this.sent = [...this.sent, markOf(contents)];
    try {
      return await this.backend.write(current.name, contents, current.rev);
    } catch (error) {
      if (!(error instanceof WsError)) throw error;
      const stem = stemOf(current.name);
      let gone = error.kind === 'notFound';
      if (error.kind === 'conflict') {
        // What it holds says whether it was changed elsewhere. Gone meanwhile, it is put back; not to be
        // read, it is not known to hold anyone's work, and the save fails rather than set a copy beside it.
        const theirs = await this.backend.read(current.name).catch((failed) => {
          if (failed instanceof WsError && failed.kind === 'notFound') return null;
          throw failed;
        });
        if (theirs) {
          // Same contents after all (our own write whose answer was lost, or a
          // journal left over from a save that did succeed): nothing to keep apart.
          if (theirs.contents === contents) return theirs.entry;
          // Only the timestamp changed (touch, sync client): what we started from is still there.
          // Or it is a write of our own that arrived without our hearing of it.
          if (this.isOurs(theirs.contents)) {
            this.current = { name: current.name, rev: theirs.entry.rev };
            return this.put(contents);
          }
          // Changed elsewhere since we read it: keep both, theirs under the name.
          const copy = await this.createFile(safeStem(`${stem} 冲突副本`), contents);
          // Listed next to the drawing it was split from, whose sub-pages stay with that one.
          this.adopt(copy, parentOf(this.state.pages, current.name));
          this.deps.toast(`“${stem}”已在别处被修改，你的版本已另存为“${stemOf(copy.name)}”`);
          return copy;
        }
        gone = true;
      }
      // Deleted or renamed elsewhere while we had edits: put it back.
      if (gone) {
        const entry = await this.createFile(safeStem(stem), contents);
        // Still the same board, even where its name could not be had again: it keeps its place.
        this.setPages(renamePage(this.state.pages, current.name, entry.name));
        return entry;
      }
      throw error;
    }
  }

  /**
   * Makes a file for the drawing. A file asked for before without an answer
   * may have been made all the same: it is looked for first and, if it is
   * there, it is the file, brought up to what the drawing is now. So a
   * create that arrived unheard leaves no second file behind.
   */
  private async createFile(stem: string, contents: string): Promise<FileEntry> {
    const mark = markOf(contents);
    const lost = this.lost?.stem === stem ? this.lost : null;
    const made = lost && (await this.madeFor(lost));
    if (lost && made) {
      if (made.contents === contents) return made.entry;
      // Until the folder answers, it holds what it held or what it is to hold.
      lost.marks = [markOf(made.contents), mark];
      return this.backend.write(made.entry.name, contents, made.entry.rev);
    }
    this.lost = { stem, marks: [mark], known: new Set(this.state.files.map((file) => file.name)) };
    return this.backend.create(stem, contents);
  }

  /** The file a create that was never answered has made, if it made one: of the name it would have got, not there before, and holding what was sent. */
  private async madeFor(lost: LostCreate): Promise<{ entry: FileEntry; contents: string } | null> {
    const { files } = await this.backend.list();
    const named = (name: string): boolean => {
      const stem = stemOf(name);
      return stem === lost.stem || (stem.startsWith(`${lost.stem} `) && /^[1-9]\d*$/.test(stem.slice(lost.stem.length + 1)));
    };
    const newest = files.filter((file) => named(file.name) && !lost.known.has(file.name)).sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const file of newest) {
      const opened = await this.backend.read(file.name).catch(() => null);
      if (opened && lost.marks.includes(markOf(opened.contents))) return opened;
    }
    return null;
  }

  /**
   * Whether the open file, holding `contents`, holds nothing that was put
   * there elsewhere: what it held when it was read or last written, or what
   * a write that was never heard back from was to put in it.
   */
  private isOurs(contents: string): boolean {
    if (contents === this.fileContents) return true;
    if (this.baseMark === null && this.sent.length === 0) return false;
    const mark = markOf(contents);
    return mark === this.baseMark || this.sent.includes(mark);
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
    this.fileContents = entry ? contents : null;
    this.baseMark = null;
    this.sent = [];
    this.lost = null;
    this.retryDelayMs = 0;
    this.failureShown = false;
    this.clearJournal();
    if (entry) this.session.last = entry.name;
    this.writeSession();
    // The drawing that was open until now may have kept a place in the tree for a file that is gone.
    this.setState({ current: entry?.name ?? null, status: 'saved', error: null, pages: this.withoutStrays() });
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
    this.savedContents = this.fileContents = null;
    // What the file held when the session that left the journal last read or wrote it, and what it
    // had sent off without an answer: a file that holds either was not changed elsewhere.
    this.baseMark = typeof journal.base === 'string' ? journal.base : null;
    const marks = (value: unknown): string[] => (Array.isArray(value) ? value.filter((mark): mark is string => typeof mark === 'string') : []);
    this.sent = marks(journal.sent);
    // Which files there were then is not known any more: what it holds has to tell the file that was made.
    this.lost = typeof journal.lost?.stem === 'string' ? { stem: journal.lost.stem, marks: marks(journal.lost.marks), known: new Set() } : null;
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

  private writeJournal(contents: string, stale = false): void {
    const journal: Journal = { name: this.current?.name ?? null, rev: this.current?.rev ?? null, contents, view: this.host.getView() };
    // Not the text itself, which would make the journal twice the drawing: it has to fit the storage.
    const base = this.fileContents !== null ? markOf(this.fileContents) : this.baseMark;
    if (base !== null) journal.base = base;
    if (this.sent.length > 0) journal.sent = this.sent;
    if (this.lost) journal.lost = { stem: this.lost.stem, marks: this.lost.marks };
    const { host } = this;
    // Whole, a journal needs nothing else to be resumed from. No form for a drawing that lacks pictures itself: it would not even name them.
    const whole = host.lacking?.() ? null : { contents, unsafe: 0 };
    const small = whole !== null && contents.length <= JOURNAL_WHOLE_MAX;
    const forms: (() => { contents: string; unsafe: number } | null)[] = [
      () => (small ? whole : null),
      () => host.journal?.('unspooled') ?? null,
      () => (small ? null : whole),
      () => host.journal?.('none') ?? null,
    ];
    for (const form of forms) {
      const made = form();
      if (!made) continue;
      try {
        this.deps.storage.setItem(JOURNAL_KEY, JSON.stringify({ ...journal, contents: made.contents }));
      } catch {
        // Storage full: the next, smaller form. The save to disk is retried all the same.
        continue;
      }
      this.journaled = true;
      if (made.unsafe > 0 && !this.unsafeShown) {
        this.unsafeShown = true;
        this.deps.toast(`有 ${made.unsafe} 张图片放不进临时备份：保存恢复之前请不要退出`);
      }
      return;
    }
    // Nothing fits. After a save that went through, the journal still in storage speaks of a file as it no
    // longer is: resumed, it would come back as a copy of an older drawing. (After a failed save it is left:
    // there it is still newer than the file.) `journaled` stays: `clearJournal` has the legacy key to see to.
    if (stale) {
      try {
        this.deps.storage.removeItem(JOURNAL_KEY);
      } catch {
        // Nothing to do.
      }
    }
  }

  private clearJournal(): void {
    this.unsafeShown = false;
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

  /**
   * Lists the folder and reads the page tree stored in it, made to fit the
   * files listed and the open drawing (see `boards`). `resuming` names the
   * drawing about to be resumed from the journal, if there is one.
   */
  private async reload(resuming: string | null = null): Promise<void> {
    try {
      const [info, text] = await Promise.all([this.backend.list(), this.readPagesText()]);
      // A change made here that the folder does not have yet wins over what it has; with nothing read, memory is all there is.
      let known = this.state.pages;
      if (text !== undefined && !(this.pagesUnsaved && this.pagesBase === undefined)) {
        // Also when a correction was still waiting to be stored: it is made again, to what the folder holds now.
        known = parsePages(text);
        this.pagesBase = this.pagesFolder = text;
        this.pagesUnsaved = false;
      }
      const names = this.boards(info.files);
      // Like the open drawing, the one about to be resumed keeps its place: its save puts the file back if it is gone.
      if (resuming !== null) names.push(resuming);
      this.setState({ root: info.root, files: info.files, unavailable: null, pages: this.fit(known, names) });
    } catch (error) {
      // The page tree stays as it is: nothing can be said about files that cannot be listed.
      this.setState({ files: [], unavailable: messageOf(error) });
    }
  }

  private upsert(entry: FileEntry): void {
    // Listed as it is: a file `adopt` has just put there.
    if (this.state.files.includes(entry)) return;
    const files = this.state.files.filter((file) => file.name !== entry.name);
    this.setState({ files: [...files, entry] });
  }

  private setState(patch: Partial<WorkspaceState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    // Whatever the operation did to the page tree is in the folder before the next one starts.
    const result = this.queue.then(operation, operation).finally(() => this.savePages());
    this.queue = result.catch(() => {});
    return result;
  }

  // ----------------------------------------------------------------- pages

  private listed(name: string): boolean {
    return this.state.files.some((file) => file.name === name);
  }

  /** Whether a new board can become a sub-page of `parent`. Says why when it cannot. */
  private roomUnder(parent: string): boolean {
    if (!this.listed(parent)) {
      this.deps.toast(`“${stemOf(parent)}”已不在工作区中`);
      return false;
    }
    if (levelOf(this.state.pages, parent) >= MAX_PAGE_LEVEL) {
      this.deps.toast(TOO_DEEP);
      return false;
    }
    return true;
  }

  /**
   * The boards the page tree may name: the files listed, and the open drawing
   * even when its file is gone. With edits waiting, its next save puts the file
   * back; without, `refresh` closes it, and until it has, the board keeps its
   * place, for an edit may still arrive.
   */
  private boards(files: readonly FileEntry[] = this.state.files): string[] {
    const names = files.map((file) => file.name);
    if (this.current) names.push(this.current.name);
    return names;
  }

  /**
   * Lists a file that was just created: as a sub-page of `parent` if it fits
   * there, as a top-level board if not, and returns `ok` or why not. Whatever
   * the tree said about an earlier file of the same name does not apply to
   * this one.
   *
   * Whether `parent` is in the list is not asked: it comes from the tree, or
   * was in the list when the file was asked for, and while the folder cannot
   * be listed the list is no guide. If it is gone after all, the next listing
   * moves the new board up.
   */
  private adopt(entry: FileEntry, parent: string | null, unfold = false): MoveVerdict {
    const files = [...this.state.files.filter((file) => file.name !== entry.name), entry];
    let pages = removePage(this.state.pages, entry.name);
    const verdict = parent === null ? 'ok' : canMovePage(pages, entry.name, parent);
    if (parent !== null && verdict === 'ok') {
      pages = movePage(pages, entry.name, parent);
      if (unfold) pages = setPageCollapsed(pages, parent, false);
    }
    this.setPages(pages, files);
    return verdict;
  }

  /**
   * Replaces the page tree, together with the list when both change in one
   * step. The folder gets the tree when the running operation ends (see `run`).
   */
  private setPages(pages: PageTree, files: readonly FileEntry[] = this.state.files): void {
    if (pages === this.state.pages && files === this.state.files) return;
    if (pages !== this.state.pages) {
      this.pagesUnsaved = true;
      // A change made here: stored whatever the folder holds by then.
      this.pagesBase = undefined;
      // A new change: if it cannot be written either, that is said again.
      this.pagesFailureShown = false;
    }
    this.setState({ files, pages });
  }

  /**
   * `known` made valid for the boards called `names`: the tree to show from
   * now on. If it had to be corrected, the folder gets the corrected one. If it
   * says what the tree on show says, that one is returned, so that nothing
   * looks changed.
   */
  private fit(known: PageTree, names: readonly string[]): PageTree {
    const pages = settlePages(known, names);
    const shown = samePages(pages, this.state.pages);
    if (pages !== known) this.pagesUnsaved = true;
    // Another tree than the one on show, or nothing left to store: should a later write fail, that is said again.
    if (!shown || !this.pagesUnsaved) this.pagesFailureShown = false;
    return shown ? this.state.pages : pages;
  }

  /**
   * The tree on show without the boards that are neither in the list nor
   * open: a drawing that was closed with its file gone (its edits given up, or
   * never brought back from the journal) no longer has a save coming that
   * would put it back, so it gives up the place kept for it.
   */
  private withoutStrays(): PageTree {
    // Nothing can be said about files that cannot be listed.
    return this.state.unavailable ? this.state.pages : this.fit(this.state.pages, this.boards());
  }

  private dropStrays(): void {
    const pages = this.withoutStrays();
    if (pages !== this.state.pages) this.setState({ pages });
  }

  /**
   * The folder's page tree as text; `null` if none has been stored, and
   * `undefined` when there is none to go by: the backend keeps none, or it
   * cannot be read.
   */
  private async readPagesText(): Promise<string | null | undefined> {
    if (!this.backend.readPages) return undefined;
    try {
      return await this.backend.readPages();
    } catch {
      return undefined;
    }
  }

  /**
   * Puts the page tree in the folder if it is not there yet, going again for
   * as long as it changes meanwhile. Never rejects and never undoes anything:
   * a failure is reported once, the tree on show stays, and the end of the
   * next operation tries again.
   */
  private async savePages(): Promise<void> {
    let stored = true;
    while (this.pagesUnsaved && stored) stored = await this.storePages();
  }

  /**
   * One step of `savePages`; resolves to whether it got anywhere.
   *
   * The tree has no revision, and this window may not be the only one that
   * writes it. So it is stored only over the tree this window last took up
   * from the folder (`pagesFolder`). If the folder holds another by now the
   * backend refuses, and what happens then depends on what was to be stored.
   *
   * A change made here is made again on top of the tree found there
   * (`mergePages`): what this window changed about a board stays as it has
   * it, everything else is as the other window left it, and the next step
   * stores that. Neither window's change is lost.
   *
   * A correction is another matter. It says "these files are gone", which is
   * how a folder looks for a moment while another window renames a board: the
   * file has its new name, the tree that goes with it is not stored yet. A
   * correction that finds another tree than the one it corrected is dropped,
   * and the folder's tree is taken, corrected again if it needs it.
   *
   * A folder whose tree has never been read, or cannot be read when the write
   * is refused, is written whatever it holds: there is nothing to go by.
   */
  private async storePages(): Promise<boolean> {
    try {
      // Nor is anything settled while the folder cannot be listed: a correction is kept as it is.
      if (this.pagesBase !== undefined && this.state.unavailable) return false;
      const pages = this.state.pages;
      const text = serializePages(pages);
      const folder = this.pagesFolder;
      try {
        // A backend that stores no tree has nothing to fall behind.
        await this.backend.writePages?.(text, folder);
      } catch (error) {
        if (!(error instanceof WsError) || error.kind !== 'conflict') throw error;
        const theirs = await this.readPagesText();
        if (theirs !== undefined) {
          this.rebasePages(folder, theirs);
          return true;
        }
        await this.backend.writePages?.(text);
      }
      // What the folder holds now, whatever was changed here while it was being written.
      this.pagesFolder = text;
      // Changed again while it was being written: the folder is still behind.
      if (pages === this.state.pages) {
        this.pagesUnsaved = false;
        this.pagesBase = text;
      }
      this.pagesFailureShown = false;
      return true;
    } catch (error) {
      if (!this.pagesFailureShown) {
        this.pagesFailureShown = true;
        this.deps.toast(`子页结构没有保存：${messageOf(error)}`);
      }
      return false;
    }
  }

  /**
   * Takes up the tree another window stored, `theirs`, where this window
   * still went by `base`. A change made here is made again on top of it, and
   * stays to be stored if the folder's tree does not have it already; a mere
   * correction is given up for it.
   */
  private rebasePages(base: string | null | undefined, theirs: string | null): void {
    const found = parsePages(theirs);
    // Asked now: a change may have been made here while the folder was being read.
    const changed = this.pagesBase === undefined;
    const known = changed ? mergePages(parsePages(base ?? null), found, this.state.pages) : found;
    const ahead = changed && known !== found;
    this.pagesFolder = theirs;
    if (!ahead) this.pagesBase = theirs;
    this.pagesUnsaved = ahead;
    // If this one needs correcting for the boards there are, the next step stores that, checked in the same way.
    const pages = this.fit(known, this.boards());
    if (pages !== this.state.pages) this.setState({ pages });
  }

  /** After a change made outside any operation: runs one that does nothing, for its end to write the tree. */
  private flushPages(): void {
    if (this.pagesUnsaved) void this.run(async () => {});
  }
}
