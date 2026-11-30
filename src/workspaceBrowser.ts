/**
 * The workspace kept in `localStorage`, for running the app in a plain
 * browser (`npm run dev`).
 *
 * One key per drawing and no index, so, as with the real folder, the stored
 * files are the only source of truth. Another tab is "another program
 * editing the folder", which makes the conflict handling testable by hand.
 * The page tree has a key of its own, as it has a file of its own in the folder.
 */

import {
  SCENE_EXTENSION,
  WsError,
  stemOf,
  validateStem,
  type FileEntry,
  type WorkspaceBackend,
  type WorkspaceInfo,
} from './workspace';

const PREFIX = 'inkboard:ws:v1:';
/** The page tree. Not under `PREFIX`, so it is neither listed as a drawing nor in the way of one's name. */
const PAGES_KEY = 'inkboard:pages:v1';

interface Stored {
  contents: string;
  mtimeMs: number;
}

export class BrowserBackend implements WorkspaceBackend {
  readonly native = false;
  /** Development knobs (settable from the console) to see slow and failing saves. */
  delayMs = 0;
  failWrites = false;

  private readonly storage: Storage;

  constructor(storage: Storage) {
    this.storage = storage;
  }

  private pause(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.delayMs));
  }

  private names(): string[] {
    const names: string[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (key?.startsWith(PREFIX)) names.push(key.slice(PREFIX.length));
    }
    return names;
  }

  private get(name: string): Stored | null {
    try {
      const stored = JSON.parse(this.storage.getItem(PREFIX + name) ?? 'null');
      return typeof stored?.contents === 'string' && typeof stored.mtimeMs === 'number' ? stored : null;
    } catch {
      return null;
    }
  }

  private entry(name: string, stored: Stored): FileEntry {
    return { name, mtimeMs: stored.mtimeMs, size: stored.contents.length, rev: `${stored.mtimeMs}-${stored.contents.length}` };
  }

  private existing(name: string): Stored {
    const stored = this.get(name);
    if (!stored) throw new WsError('notFound', `找不到 ${name}`);
    return stored;
  }

  private put(name: string, contents: string, after = 0): FileEntry {
    if (this.failWrites) throw new WsError('io', `写入 ${name} 失败：模拟的磁盘错误`);
    // Strictly newer than the version it replaces, so `rev` always changes.
    const stored: Stored = { contents, mtimeMs: Math.max(Date.now(), after + 1) };
    try {
      this.storage.setItem(PREFIX + name, JSON.stringify(stored));
    } catch {
      throw new WsError('io', `写入 ${name} 失败：浏览器存储空间已满`);
    }
    return this.entry(name, stored);
  }

  /** Same notion of "taken" as the default macOS and Windows file systems. */
  private taken(name: string): string | undefined {
    const lower = name.toLowerCase();
    return this.names().find((other) => other.toLowerCase() === lower);
  }

  async list(): Promise<WorkspaceInfo> {
    await this.pause();
    const files: FileEntry[] = [];
    for (const name of this.names()) {
      const stored = this.get(name);
      if (stored) files.push(this.entry(name, stored));
    }
    return { root: null, files };
  }

  async read(name: string): Promise<{ entry: FileEntry; contents: string }> {
    await this.pause();
    const stored = this.existing(name);
    return { entry: this.entry(name, stored), contents: stored.contents };
  }

  async write(name: string, contents: string, expectedRev: string): Promise<FileEntry> {
    await this.pause();
    const stored = this.existing(name);
    if (this.entry(name, stored).rev !== expectedRev) throw new WsError('conflict', `${name} 已在别处被修改`);
    return this.put(name, contents, stored.mtimeMs);
  }

  async create(stem: string, contents: string): Promise<FileEntry> {
    await this.pause();
    const base = validateStem(stem);
    for (let n = 1; n <= 999; n++) {
      const name = `${n === 1 ? base : `${base} ${n}`}${SCENE_EXTENSION}`;
      if (!this.taken(name)) return this.put(name, contents);
    }
    throw new WsError('nameTaken', `“${base}”的同名文件太多`);
  }

  async rename(name: string, newStem: string): Promise<FileEntry> {
    await this.pause();
    const stored = this.existing(name);
    const newName = validateStem(newStem) + SCENE_EXTENSION;
    if (newName === name) return this.entry(name, stored);
    const other = this.taken(newName);
    if (other && other !== name) throw new WsError('nameTaken', `已经有名为“${stemOf(newName)}”的画板`);
    try {
      this.storage.setItem(PREFIX + newName, JSON.stringify(stored));
    } catch {
      throw new WsError('io', '重命名失败：浏览器存储空间已满');
    }
    this.storage.removeItem(PREFIX + name);
    return this.entry(newName, stored);
  }

  async trash(name: string): Promise<void> {
    await this.pause();
    this.existing(name);
    this.storage.removeItem(PREFIX + name);
  }

  async readPages(): Promise<string | null> {
    await this.pause();
    return this.storage.getItem(PAGES_KEY);
  }

  async writePages(text: string, expected?: string | null): Promise<void> {
    await this.pause();
    if (this.failWrites) throw new WsError('io', '模拟的磁盘错误');
    // Compared and stored in one go: nothing runs between the two, in this tab or another.
    if (expected !== undefined && this.storage.getItem(PAGES_KEY) !== expected) throw new WsError('conflict', '子页结构已在别处被修改');
    try {
      this.storage.setItem(PAGES_KEY, text);
    } catch {
      throw new WsError('io', '浏览器存储空间已满');
    }
  }

  async reveal(): Promise<void> {}

  async pickRoot(): Promise<WorkspaceInfo | null> {
    return null;
  }
}
