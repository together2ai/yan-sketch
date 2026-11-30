/**
 * The pictures of the open board: the bytes its image elements show.
 *
 * An element only names its picture (`fileId`). The bytes are kept here, in
 * a table beside the drawing, and written into the board's file as its
 * `files`. So that a journal need not hold them as well, they are also put
 * in a spool private to the app, ahead of anything that names them: a
 * journal then names pictures, and a drawing resumed from it takes them
 * back from the spool, else from its file, before anything of it is saved.
 *
 * No DOM at import time: this runs in node tests. What decodes and paints
 * pictures is pictureView.ts, what makes them from files is pictureIntake.ts.
 */

import { MIN_PICTURE_SIZE } from './constants';
import type { SceneElement, SceneFileRecord } from './types';
import { base64ToBytes } from './util';
import { markOf } from './workspace';

export type PictureMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/** A picture this build can show, as it is stored. */
export interface PictureRecord {
  mimeType: PictureMime;
  dataURL: string;
}

/** A picture of the open board, at hand. */
export interface HeldPicture {
  /** As the file has them; written back to the letter. */
  readonly mimeType: string;
  readonly dataURL: string;
  /** What the bytes are, if this build shows them; `null`: kept and saved, never decoded or painted. */
  readonly kind: PictureMime | null;
  /** `pictureMark(dataURL)`. */
  readonly mark: string;
  /** The spool is known to hold it: a journal may leave its bytes out. */
  spooled: boolean;
}

/** A picture a journal names without its bytes. */
export interface AbsentPicture {
  mimeType: string;
  mark: string;
}

/** What a scene's `files` holds, read defensively. */
export interface SceneFiles {
  held: ReadonlyMap<string, SceneFileRecord>;
  absent: ReadonlyMap<string, AbsentPicture>;
}

export const NO_FILES: SceneFiles = { held: new Map(), absent: new Map() };

export interface PictureLimits {
  /** Largest file read at all, bytes. */
  fileBytes: number;
  /** Largest picture stored, bytes. */
  storedBytes: number;
  /** Longest side of a stored picture, px. */
  storedSide: number;
  /** Data URL chars of all pictures of one board. */
  boardChars: number;
}

export const DESKTOP_LIMITS: PictureLimits = { fileBytes: 32 << 20, storedBytes: 4 << 20, storedSide: 4096, boardChars: 24_000_000 };
export const SMALL_LIMITS: PictureLimits = { fileBytes: 32 << 20, storedBytes: 512 << 10, storedSide: 1600, boardChars: 1_000_000 };
/** A longer record is kept and saved, never shown. */
export const MAX_PICTURE_URL_CHARS = 12_000_000;
/** A stored picture with more pixels is `broken`. */
export const MAX_PICTURE_PIXELS = 50_000_000;
/** A file with more pixels is refused. */
export const MAX_SOURCE_PIXELS = 100_000_000;
export const MAX_CLIPBOARD_PICTURE_CHARS = 16_000_000;
export const SPOOL_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

/** "18 MB" / "750 KB": three quarters of `boardChars`, for messages. */
export function budgetText(limits: PictureLimits): string {
  // Four base64 chars stand for three bytes.
  const bytes = (limits.boardChars * 3) / 4;
  const tidy = (value: number) => String(Math.round(value * 10) / 10);
  return bytes >= 1_000_000 ? `${tidy(bytes / 1_000_000)} MB` : `${tidy(bytes / 1000)} KB`;
}

// ------------------------------------------------------------------ reading

/** `/^[A-Za-z0-9_-]{1,64}$/` and not `'__proto__'`. */
export function validPictureId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) && value !== '__proto__';
}

/** Most records read of one `files`: no board made here comes near it. */
const MAX_FILE_RECORDS = 10_000;
const ABSENT_MARK = /^[0-9a-z.]{3,80}$/;

/**
 * Never throws. A plain object walked with Object.entries (first 10 000): valid id + string `dataURL` -> held
 * (`mimeType` '' if not a string); valid id + no `dataURL` + `absent` matching /^[0-9a-z.]{3,80}$/ -> absent.
 */
export function readSceneFiles(value: unknown): SceneFiles {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return NO_FILES;
  const held = new Map<string, SceneFileRecord>();
  const absent = new Map<string, AbsentPicture>();
  try {
    for (const [id, item] of Object.entries(value).slice(0, MAX_FILE_RECORDS)) {
      if (!validPictureId(id) || typeof item !== 'object' || item === null) continue;
      const record = item as Record<string, unknown>;
      const mimeType = typeof record.mimeType === 'string' ? record.mimeType : '';
      if (typeof record.dataURL === 'string') held.set(id, { mimeType, dataURL: record.dataURL });
      else if (record.dataURL === undefined && typeof record.absent === 'string' && ABSENT_MARK.test(record.absent)) {
        absent.set(id, { mimeType, mark: record.absent });
      }
    }
  } catch {
    // Whatever it was, it was no table of pictures: what was read of it so far stands.
  }
  return { held, absent };
}

const USABLE_URL = /^data:image\/(?:png|jpeg|gif|webp);base64,/;

/**
 * `data:image/(png|jpeg|gif|webp);base64,` prefix, at most MAX_PICTURE_URL_CHARS, and the first bytes (16 base64
 * chars decoded) are PNG 89504E470D0A1A0A, JPEG FFD8FF, GIF87a/GIF89a or RIFF....WEBP: the kind by the BYTES.
 */
export function usableKind(dataURL: string): PictureMime | null {
  if (dataURL.length > MAX_PICTURE_URL_CHARS) return null;
  const prefix = USABLE_URL.exec(dataURL);
  if (!prefix) return null;
  const head = base64ToBytes(dataURL.slice(prefix[0].length, prefix[0].length + 16));
  const kind = head && sniffKind(head);
  // What says it is a picture and begins as a drawing in text is not one to hand to a decoder.
  return kind && kind !== 'image/svg+xml' ? kind : null;
}

function startsWith(bytes: Uint8Array, magic: readonly number[], at = 0): boolean {
  return bytes.length >= at + magic.length && magic.every((byte, i) => bytes[at + i] === byte);
}

/** What kind of picture bytes are, by how they begin. SVG: text starting `<svg`, `<?xml` or `<!DOCTYPE svg` after BOM/space. */
export function sniffKind(bytes: Uint8Array): PictureMime | 'image/svg+xml' | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // "GIF87a" or "GIF89a".
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  // "RIFF", four bytes of length, "WEBP".
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  let text = '';
  const start = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  for (let i = start; i < Math.min(bytes.length, start + 1024); i++) text += String.fromCharCode(bytes[i]);
  return /^\s*(?:<svg|<\?xml|<!DOCTYPE svg)/i.test(text) ? 'image/svg+xml' : null;
}

/** `${dataURL.length}.${markOf(dataURL.slice(0, 4096) + dataURL.slice(-4096))}`: O(1), tells two pictures apart. */
export function pictureMark(dataURL: string): string {
  return `${dataURL.length}.${markOf(dataURL.slice(0, 4096) + dataURL.slice(-4096))}`;
}

/** The base64 body of a data URL as bytes; `null` when it is no base64 data URL. */
export function pictureBytes(dataURL: string): Uint8Array | null {
  const comma = dataURL.indexOf(',');
  if (comma < 0 || !dataURL.startsWith('data:') || !dataURL.slice(0, comma).endsWith(';base64')) return null;
  return base64ToBytes(dataURL.slice(comma + 1));
}

/** The pictures a drawing names: distinct `fileId`s, sorted. */
export function pictureIds(elements: readonly SceneElement[]): string[] {
  const ids = new Set<string>();
  for (const el of elements) if (el.type === 'image') ids.add(el.fileId);
  return [...ids].sort();
}

/** The name a picture is kept under in the spool: its id and what tells its bytes from any other's. */
export function spoolKey(id: string, mark: string): string {
  return `${id}.${mark}`;
}

// ------------------------------------------------------- decoding and making

export interface DecodedPicture {
  image: CanvasImageSource;
  width: number;
  height: number;
}

/** Rejects for what is no picture. */
export type PictureDecoder = (dataURL: string) => Promise<DecodedPicture>;

/** `<img>`, handlers set BEFORE `src`; resolves only with naturalWidth > 0 and naturalHeight > 0. */
export function decodePicture(dataURL: string): Promise<DecodedPicture> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const { naturalWidth: width, naturalHeight: height } = image;
      if (width > 0 && height > 0) resolve({ image, width, height });
      else reject(new Error('picture has no size'));
    };
    image.onerror = () => reject(new Error('not a picture'));
    // Last: a picture already at hand may be done before the next line runs.
    image.src = dataURL;
  });
}

export type PictureLook = { state: 'ready'; image: CanvasImageSource } | { state: 'loading' } | { state: 'missing' } | { state: 'broken' };

export interface PictureSource {
  look(id: string, filtered?: boolean): PictureLook;
  record(id: string): PictureRecord | undefined;
}

export interface PictureCrop {
  x: number;
  y: number;
  width: number;
  height: number;
  naturalWidth: number;
  naturalHeight: number;
}

export interface UnmadePicture {
  id: string;
  dataURL: string;
  crop: PictureCrop | null;
  flip: readonly [boolean, boolean];
}

export interface Raster {
  opaque: boolean;
  encode(type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob | null>;
}

export interface PictureCodec {
  /** Anything the webview shows: also SVG, BMP, TIFF, HEIC. */
  decode(dataURL: string): Promise<DecodedPicture>;
  /**
   * `from` (default: all) of the picture painted width x height on a canvas of its own, mirrored as `flip` says.
   * `null` if there is no canvas or it cannot be read back (tainted).
   */
  raster(
    source: DecodedPicture,
    width: number,
    height: number,
    from?: { x: number; y: number; width: number; height: number },
    flip?: readonly [boolean, boolean],
  ): Raster | null;
}

export interface PreparedPicture {
  id: string;
  record: PictureRecord;
  /** natural size, px */
  width: number;
  height: number;
  scaled: boolean;
  spooled: boolean;
}

/** Space between pictures put on the drawing together. */
const PICTURE_GAP = 24;

/**
 * Boxes for pictures put on the drawing together, relative to the point they are centred on. One picture is
 * shown at its natural size scaled down (never up) to fit 60 % of the view. Several are set in a grid, in the
 * given order, that fits 80 % of the view, each fitted (never enlarged) and centred in its cell. No side comes
 * out under MIN_PICTURE_SIZE. A view without a size fits nothing: natural sizes.
 */
export function layoutPictures(
  sizes: readonly { width: number; height: number }[],
  viewWidth: number,
  viewHeight: number,
): { x: number; y: number; width: number; height: number }[] {
  const count = sizes.length;
  if (count === 0) return [];
  const sized = viewWidth > 0 && viewHeight > 0;
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const share = count === 1 ? 0.6 : 0.8;
  // What one picture may take: its cell of the grid, the gaps taken off.
  const roomX = sized ? Math.max((viewWidth * share - PICTURE_GAP * (cols - 1)) / cols, MIN_PICTURE_SIZE) : Infinity;
  const roomY = sized ? Math.max((viewHeight * share - PICTURE_GAP * (rows - 1)) / rows, MIN_PICTURE_SIZE) : Infinity;
  const fitted = sizes.map((size) => {
    const natural = { width: size.width > 0 ? size.width : MIN_PICTURE_SIZE, height: size.height > 0 ? size.height : MIN_PICTURE_SIZE };
    const fit = Math.min(1, roomX / natural.width, roomY / natural.height);
    // A sliver made smaller still is nothing to see or to take hold of: its smaller side stays the smallest there may be.
    const scale = Math.max(fit, MIN_PICTURE_SIZE / natural.width, MIN_PICTURE_SIZE / natural.height);
    return { width: Math.max(natural.width * scale, MIN_PICTURE_SIZE), height: Math.max(natural.height * scale, MIN_PICTURE_SIZE) };
  });
  // Cells as large as the largest picture in them needs, so that small pictures are not set far apart.
  const cellWidth = Math.max(...fitted.map((box) => box.width));
  const cellHeight = Math.max(...fitted.map((box) => box.height));
  const left = -(cols * cellWidth + (cols - 1) * PICTURE_GAP) / 2;
  const top = -(rows * cellHeight + (rows - 1) * PICTURE_GAP) / 2;
  return fitted.map(({ width, height }, i) => ({
    x: left + (i % cols) * (cellWidth + PICTURE_GAP) + (cellWidth - width) / 2,
    y: top + Math.floor(i / cols) * (cellHeight + PICTURE_GAP) + (cellHeight - height) / 2,
    width,
    height,
  }));
}

// ---------------------------------------------------------------- the spool

export interface PictureSpool {
  /** Keeps the picture under `key`; resolves once it is stored for good. Rejects if it cannot be. */
  put(key: string, record: SceneFileRecord): Promise<void>;
  /** What it holds of `keys`: what is left out is not there. Rejects if it could not be read: that says nothing of what it holds. */
  get(keys: readonly string[]): Promise<Map<string, SceneFileRecord>>;
  /** Forgets what was last put longer ago than `maxAgeMs`, except `keep`. Never rejects. */
  sweep(keep: ReadonlySet<string>, maxAgeMs: number): Promise<void>;
}

/** In memory: tests. No timers (it must work under the fake clock): every method resolves in a microtask. */
export class MemorySpool implements PictureSpool {
  readonly items = new Map<string, { record: SceneFileRecord; at: number }>();
  /** Every `put` rejects with this while set. */
  failing: Error | null = null;
  /** Keys handed to `put`, in order. */
  readonly puts: string[] = [];

  async put(key: string, record: SceneFileRecord): Promise<void> {
    this.puts.push(key);
    if (this.failing) throw this.failing;
    // A picture already there is not written again: only when it was last put is.
    const kept = this.items.get(key)?.record ?? { mimeType: record.mimeType, dataURL: record.dataURL };
    this.items.set(key, { record: kept, at: Date.now() });
  }

  async get(keys: readonly string[]): Promise<Map<string, SceneFileRecord>> {
    const found = new Map<string, SceneFileRecord>();
    for (const key of keys) {
      const item = this.items.get(key);
      if (item) found.set(key, item.record);
    }
    return found;
  }

  async sweep(keep: ReadonlySet<string>, maxAgeMs: number): Promise<void> {
    const oldest = Date.now() - maxAgeMs;
    for (const [key, item] of [...this.items]) {
      if (!keep.has(key) && !(item.at >= oldest)) this.items.delete(key);
    }
  }
}

// ---------------------------------------------------------------- the table

/** How old what a board does not hold itself must be before room is made of it for a picture the spool refused. */
const MAKE_ROOM_AGE_MS = 24 * 3600 * 1000;
/** How long the spool is given to answer one call. */
const SPOOL_ANSWER_MS = 5000;
/** How long a spool that is still being opened is waited for before there counts as being none. */
const SPOOL_OPEN_WAIT_MS = 30_000;
/** How often in a row a drawing's pictures are held on to for a spool that could not be read, before they are given up. */
const SPOOL_READ_TRIES = 3;
/** How long after a round that left pictures behind the next one is begun unasked: so often for one drawing, no more. */
const MIRROR_RETRY_MS = [5000, 30_000, 120_000];

/** The spool did not answer in time. Its message is the reason shown for a picture that was refused for it. */
class SpoolSilent extends Error {
  constructor() {
    super('没有回应');
  }
}

/** `call` as it ends, if it ends within SPOOL_ANSWER_MS: a spool that goes silent must not hold up what waits on it for ever. */
function answered<T>(call: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SpoolSilent()), SPOOL_ANSWER_MS);
    call.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function hold(mimeType: string, dataURL: string, spooled: boolean): HeldPicture {
  return { mimeType, dataURL, kind: usableKind(dataURL), mark: pictureMark(dataURL), spooled };
}

/**
 * The table of the open board's pictures, by id. An id never changes
 * meaning while the board is open: what is held under it stays, and a
 * second picture offered under it is not taken. Nothing is dropped when
 * an element is deleted, so that undo finds its picture: what no drawing
 * names any more goes with the next board, or when the history is pruned.
 */
export class PictureStore {
  /** Where pictures are kept ahead of any journal that only names them; `null`: there is no such place. Set at start, or by `expectSpool`. */
  spool: PictureSpool | null = null;
  /** Bytes arrived or left without the drawing changing: repaint. The editor sets it. */
  onChange: () => void = () => {};

  private held = new Map<string, HeldPicture>();
  /** Pictures the drawing was loaded with by name only, not looked for yet. */
  private absent = new Map<string, AbsentPicture>();
  /** Counts the drawings put on screen: what was begun for one is not finished on the next. */
  private drawing = 0;
  /** The round of `mirror` under way, and those waiting behind it. */
  private mirroring: Promise<void> = Promise.resolve();
  /** The last round left pictures behind that the spool did not take. */
  private behind = false;
  /** The round that will be begun unasked for them, and how many such there were for this drawing. */
  private retry: ReturnType<typeof setTimeout> | undefined;
  private retries = 0;
  /** Until when a spool that is still being opened is waited for; 0: none is. */
  private spoolDue = 0;
  /** How often in a row the spool could not be read for this drawing's lacking pictures. */
  private unread = 0;

  // ---- the table

  /** A drawing is being put on screen: only what `referenced` names is kept of `files`; nothing is spooled yet. */
  replace(files: SceneFiles, referenced: readonly string[]): void {
    this.drawing++;
    this.held = new Map();
    this.absent = new Map();
    // What was still to be tried was for the drawing before.
    clearTimeout(this.retry);
    this.retry = undefined;
    this.retries = 0;
    this.behind = false;
    this.unread = 0;
    for (const id of referenced) {
      const record = files.held.get(id);
      const named = files.absent.get(id);
      if (record) this.held.set(id, hold(record.mimeType, record.dataURL, false));
      else if (named) this.absent.set(id, { mimeType: named.mimeType, mark: named.mark });
    }
  }

  /** The picture held under `id`: the same object for as long as it is held. */
  entry(id: string): HeldPicture | undefined {
    return this.held.get(id);
  }

  /** Whether the bytes of `id` are at hand. */
  has(id: string): boolean {
    return this.held.has(id);
  }

  /** The picture under `id` as this build can show it; none for one it only keeps. */
  record(id: string): PictureRecord | undefined {
    const entry = this.held.get(id);
    return entry?.kind ? { mimeType: entry.kind, dataURL: entry.dataURL } : undefined;
  }

  /** No-op if bytes are at hand under `id`; fills an id that was missing or lacking. */
  add(id: string, record: PictureRecord, spooled = false): void {
    if (this.held.has(id)) return;
    this.absent.delete(id);
    this.held.set(id, hold(record.mimeType, record.dataURL, spooled));
    // Elements that named it before it was here show it now.
    this.onChange();
  }

  /**
   * Puts a picture where a journal may leave it out, BEFORE anything names it. Resolves to whether it is there
   * now (false: there is no spool). Rejects if the spool refuses it, after one try at making room
   * (`sweep(spoolKeys, 24 h)` and a second `put`), or does not answer within a few seconds. Adds nothing to the table.
   */
  async secure(id: string, record: PictureRecord): Promise<boolean> {
    const { spool } = this;
    if (!spool) return false;
    const key = spoolKey(id, pictureMark(record.dataURL));
    const kept: SceneFileRecord = { mimeType: record.mimeType, dataURL: record.dataURL };
    try {
      await answered(spool.put(key, kept));
    } catch (error) {
      // One that does not answer is not asked again: the picture has waited long enough.
      if (error instanceof SpoolSilent) throw error;
      // Most likely full: what no open board holds and a day has not touched makes room.
      await answered(spool.sweep(new Set(this.spoolKeys()), MAKE_ROOM_AGE_MS));
      await answered(spool.put(key, kept));
    }
    // The spool takes pictures: those a round had to leave behind are offered again.
    if (this.behind) void this.mirror();
    return true;
  }

  /** Data URL chars of those of `ids` that are at hand, each counted once. */
  chars(ids: Iterable<string>): number {
    let total = 0;
    for (const id of new Set(ids)) total += this.held.get(id)?.dataURL.length ?? 0;
    return total;
  }

  /** Data URL chars of everything at hand. */
  totalChars(): number {
    let total = 0;
    for (const entry of this.held.values()) total += entry.dataURL.length;
    return total;
  }

  /** Drops what is at hand of ids not in `live` (never a lacking one). */
  prune(live: ReadonlySet<string>): void {
    for (const id of [...this.held.keys()]) if (!live.has(id)) this.held.delete(id);
  }

  // ---- file, journal, spool

  /** The `files` of a scene of these elements: referenced and at hand, sorted by id; `undefined` when none. */
  filesFor(elements: readonly SceneElement[]): Record<string, SceneFileRecord> | undefined {
    const files: Record<string, SceneFileRecord> = {};
    let any = false;
    for (const id of pictureIds(elements)) {
      const entry = this.held.get(id);
      if (!entry) continue;
      files[id] = { mimeType: entry.mimeType, dataURL: entry.dataURL };
      any = true;
    }
    return any ? files : undefined;
  }

  /**
   * The `files` of a journal. `'unspooled'`: bytes of the pictures the spool is not known to hold, the others
   * named; `'none'`: all named. Lacking pictures are always named again. `unsafe` counts pictures named
   * although the spool is not known to hold them. `null` when that leaves out no more than the form before it:
   * for `'unspooled'` when nothing is lacking and nothing referenced is spooled; for `'none'` when nothing
   * referenced and at hand is unspooled.
   */
  journalFiles(elements: readonly SceneElement[], keep: 'unspooled' | 'none'): { files: Record<string, unknown> | undefined; unsafe: number } | null {
    const ids = pictureIds(elements);
    const atHand = ids.map((id) => this.held.get(id)).filter((entry): entry is HeldPicture => entry !== undefined);
    if (keep === 'unspooled' && this.absent.size === 0 && !atHand.some((entry) => entry.spooled)) return null;
    if (keep === 'none' && !atHand.some((entry) => !entry.spooled)) return null;
    const files: Record<string, unknown> = {};
    let any = false;
    let unsafe = 0;
    for (const id of ids) {
      const entry = this.held.get(id);
      const named = this.absent.get(id);
      if (entry && keep === 'unspooled' && !entry.spooled) files[id] = { mimeType: entry.mimeType, dataURL: entry.dataURL };
      else if (entry) {
        files[id] = { mimeType: entry.mimeType, absent: entry.mark };
        if (!entry.spooled) unsafe++;
      } else if (named) files[id] = { mimeType: named.mimeType, absent: named.mark };
      else continue;
      any = true;
    }
    return { files: any ? files : undefined, unsafe };
  }

  /** How many pictures the drawing was loaded with by name only and have not been looked for yet. */
  lacking(): number {
    return this.absent.size;
  }

  isLacking(id: string): boolean {
    return this.absent.has(id);
  }

  /**
   * Looks for the lacking pictures: in the spool (key id + mark; taken only if `pictureMark` of what comes back
   * is the mark), then, only if some are still lacking, in what `readFile()` gives (`null`: no such file; a
   * record is taken only with the same id and the same mark). What is found nowhere is given up (it shows as
   * missing). Nothing is lacking afterwards; resolves to how many were given up. If `readFile` rejects, that
   * rejection is passed on, nothing is given up, and what the spool gave stays. Ends with `onChange()` and `mirror()`.
   *
   * A picture is given up only once the spool has said it does not have it. While the spool is still being
   * opened (`expectSpool`), or when it could not be read or did not answer, what the file does not give stays
   * lacking and this rejects, to be tried again; after SPOOL_READ_TRIES such failures in a row of a spool that
   * is there, the pictures are given up all the same, so that saving is not held up for ever.
   */
  async supply(readFile: () => Promise<SceneFiles | null>): Promise<number> {
    const { spool, drawing } = this;
    let lost = 0;
    let filled = false;
    try {
      // "The spool does not have it" is said by the spool, or by there being none: not while one is still being opened.
      let asked = Date.now() >= this.spoolDue;
      if (spool && this.absent.size > 0) {
        const keys = [...this.absent].map(([id, named]) => spoolKey(id, named.mark));
        let found: Map<string, SceneFileRecord> | null = null;
        try {
          found = await answered(spool.get(keys));
        } catch {
          // One that fails, or does not answer, has not said what it holds.
        }
        // Another drawing is on screen: this one's pictures are no longer wanted, nor its table there to fill.
        if (this.drawing !== drawing) return 0;
        asked = found !== null;
        this.unread = asked ? 0 : this.unread + 1;
        for (const [id, named] of [...this.absent]) {
          const record = found?.get(spoolKey(id, named.mark));
          if (!record || pictureMark(record.dataURL) !== named.mark) continue;
          // The type as this board's file had it: the spool is shared, and keeps one record per picture.
          this.fill(id, named.mimeType, record.dataURL, true);
          filled = true;
        }
      }
      if (this.absent.size > 0) {
        const files = await readFile();
        if (this.drawing !== drawing) return 0;
        const giveUp = asked || this.unread > SPOOL_READ_TRIES;
        for (const [id, named] of [...this.absent]) {
          const record = files?.held.get(id);
          if (record && pictureMark(record.dataURL) === named.mark) {
            this.fill(id, record.mimeType, record.dataURL, false);
            filled = true;
          } else if (giveUp) {
            lost++;
            this.absent.delete(id);
          }
        }
        // The spool may hold them: they stay lacking, and are named again in a journal written meanwhile.
        if (this.absent.size > 0) throw new Error('暂时无法读取本机的临时存储');
      }
      filled = true;
      return lost;
    } finally {
      if (filled && this.drawing === drawing) {
        this.onChange();
        // What the file gave is not in the spool yet. Not waited for: a save does not wait on the spool.
        void this.mirror();
      }
    }
  }

  /** Takes bytes found for a lacking picture, unless some arrived meanwhile. */
  private fill(id: string, mimeType: string, dataURL: string, spooled: boolean): void {
    this.absent.delete(id);
    if (!this.held.has(id)) this.held.set(id, hold(mimeType, dataURL, spooled));
  }

  /**
   * Puts every unspooled picture at hand into the spool, one after another, marking each as it is confirmed.
   * A `replace` meanwhile ends the round. A refused `put` is passed over quietly, one that is not answered ends
   * the round; what is left behind so is tried again after the next picture the spool takes (`secure`), and
   * a few times unasked. Never rejects.
   */
  mirror(): Promise<void> {
    // One round at a time: the next begins where this one ends, and puts only what it left.
    this.mirroring = this.mirroring.then(() => this.mirrorRound());
    return this.mirroring;
  }

  private async mirrorRound(): Promise<void> {
    const { spool, drawing } = this;
    if (!spool) return;
    let behind = false;
    for (const [id, entry] of [...this.held]) {
      if (entry.spooled) continue;
      try {
        await answered(spool.put(spoolKey(id, entry.mark), { mimeType: entry.mimeType, dataURL: entry.dataURL }));
      } catch (error) {
        if (this.drawing !== drawing) return;
        // Full, or no room for this one: the journal keeps the bytes of what is not marked. The others may still fit.
        behind = true;
        // Unless it does not answer at all: the rest would only each wait as long.
        if (error instanceof SpoolSilent) break;
        continue;
      }
      entry.spooled = true;
      if (this.drawing !== drawing) return;
    }
    this.behind = behind;
    if (!behind) {
      clearTimeout(this.retry);
      this.retry = undefined;
      this.retries = 0;
    } else if (this.retry === undefined && this.retries < MIRROR_RETRY_MS.length) {
      this.retry = setTimeout(() => {
        this.retry = undefined;
        void this.mirror();
      }, MIRROR_RETRY_MS[this.retries++]);
    }
  }

  /**
   * The spool is still being opened: it is attached once it is there (`attached` is then told, and the pictures
   * at hand are put in it), unless there is one by then. Until the opening has answered, for SPOOL_OPEN_WAIT_MS
   * at most, `supply` does not take "no spool" for "the spool does not have it".
   */
  expectSpool(opening: Promise<PictureSpool | null>, attached: () => void = () => {}): void {
    const due = Date.now() + SPOOL_OPEN_WAIT_MS;
    this.spoolDue = due;
    const answer = (spool: PictureSpool | null): void => {
      if (this.spoolDue === due) this.spoolDue = 0;
      if (!spool || this.spool) return;
      this.spool = spool;
      attached();
      void this.mirror();
    };
    opening.then(answer, () => answer(null));
  }

  /** Spool keys of everything at hand or lacking: what a sweep must keep. */
  spoolKeys(): string[] {
    const keys: string[] = [];
    for (const [id, entry] of this.held) keys.push(spoolKey(id, entry.mark));
    for (const [id, named] of this.absent) keys.push(spoolKey(id, named.mark));
    return keys;
  }
}
