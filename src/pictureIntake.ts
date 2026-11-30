/**
 * Pictures on their way onto a board: files chosen, pasted or dropped, and
 * the pictures a drawing from elsewhere brings along.
 *
 * A picture is stored as the file it came as when a board can hold it so
 * (PNG, JPEG, GIF or WebP, within the limits). Anything else the webview
 * can show is painted once on a canvas and stored as what that gives: an
 * SVG, a kind no board stores, a picture too large, one cut or mirrored
 * where it comes from. Only then may an element name it.
 *
 * The canvas is behind `PictureCodec`, so that all of this but
 * `canvasCodec` itself runs on bytes, and is tested on them.
 */

import type { Editor } from './editor';
import { parseClipboard, type ImportResult } from './interop';
import { clamp } from './math';
import {
  MAX_SOURCE_PIXELS,
  budgetText,
  decodePicture,
  pictureBytes,
  pictureIds,
  sniffKind,
  type DecodedPicture,
  type PictureCodec,
  type PictureCrop,
  type PictureLimits,
  type PictureMime,
  type PictureRecord,
  type PreparedPicture,
  type Raster,
  type UnmadePicture,
} from './pictures';
import { sha1Hex } from './sha1';
import type { Pt, SceneElement } from './types';
import { bytesToBase64 } from './util';

// ---------------------------------------------------------------- the canvas

/** Pixels read back in one go when looking for one that shows through: a large picture whole is hundreds of megabytes. */
const READ_BACK_PIXELS = 1 << 20;

/** Whether nothing shows through what is painted on `ctx`. Throws for a canvas that may not be read back. */
function isOpaque(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const rows = Math.max(1, Math.floor(READ_BACK_PIXELS / width));
  for (let y = 0; y < height; y += rows) {
    const { data } = ctx.getImageData(0, y, width, Math.min(rows, height - y));
    for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return false;
  }
  return true;
}

/** The browser's own: an `<img>` decodes, a canvas of its own paints and encodes. */
export const canvasCodec: PictureCodec = {
  decode: (dataURL) => decodePicture(dataURL),
  raster(source, width, height, from, flip) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const part = from ?? { x: 0, y: 0, width: source.width, height: source.height };
    let opaque: boolean;
    try {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      // Mirrored about the middle of the canvas.
      ctx.translate(flip?.[0] ? canvas.width : 0, flip?.[1] ? canvas.height : 0);
      ctx.scale(flip?.[0] ? -1 : 1, flip?.[1] ? -1 : 1);
      ctx.drawImage(source.image, part.x, part.y, part.width, part.height, 0, 0, canvas.width, canvas.height);
      // Reading it back is also the test of whether it may be: a drawing that pulled in something foreign may not.
      opaque = isOpaque(ctx, canvas.width, canvas.height);
    } catch {
      return null;
    }
    return {
      opaque,
      encode: (type, quality) =>
        new Promise((resolve) => {
          try {
            canvas.toBlob(resolve, type, quality);
          } catch {
            resolve(null);
          }
        }),
    };
  },
};

// ------------------------------------------------------------- one picture

export type RefusalReason = 'tooLarge' | 'unreadable' | 'unsafe' | 'tooLargeStill';

/** Why a file was not taken as a picture. */
export class PictureRefusal extends Error {
  constructor(readonly reason: RefusalReason) {
    super(`picture refused: ${reason}`);
    this.name = 'PictureRefusal';
  }
}

/** Files taken for pictures by their name, where the type says nothing. */
const PICTURE_FILE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif|tiff?)$/i;

/** Whether a file is offered as a picture. Whether it is one, its bytes say (`preparePicture`). */
export function isPictureFile(file: { name?: string; type: string }): boolean {
  return file.type.startsWith('image/') || PICTURE_FILE.test(file.name ?? '');
}

/** An SVG has no pixels of its own: it is stored this many times its size, so that it stays sharp when zoomed in on. */
const SVG_SHARPNESS = 2;
/** And at least this long on its longer side: an icon is drawn a few pixels large. */
const SVG_MIN_SIDE = 256;
const JPEG_QUALITY = 0.9;
/** How much smaller each next try at a picture that came out too large is, and how many tries there are. */
const SHRINK = 0.75;
const MAX_ROUNDS = 6;

type Made = Omit<PreparedPicture, 'spooled'>;
type Region = { x: number; y: number; width: number; height: number };

/**
 * The part of a decoded picture a crop means, in its pixels; `null` when
 * that is all of it, or no part of it at all.
 */
function cropRegion(crop: PictureCrop, width: number, height: number): Region | null {
  // A crop is in pixels of the picture as it was measured where it was cut: here it may have been decoded another size.
  const { naturalWidth } = crop;
  const factor = Number.isFinite(naturalWidth) && naturalWidth > 0 && naturalWidth !== width ? width / naturalWidth : 1;
  const left = clamp(crop.x * factor, 0, width);
  const top = clamp(crop.y * factor, 0, height);
  const right = clamp((crop.x + crop.width) * factor, 0, width);
  const bottom = clamp((crop.y + crop.height) * factor, 0, height);
  if (!(right - left >= 1 && bottom - top >= 1)) return null;
  if (left === 0 && top === 0 && right === width && bottom === height) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** `raster` as a file of `type`, if that is something and no more than `most` bytes. */
async function encodeWithin(raster: Raster, type: 'image/png' | 'image/jpeg', most: number): Promise<Uint8Array | null> {
  try {
    const blob = await raster.encode(type, type === 'image/jpeg' ? JPEG_QUALITY : undefined);
    if (!blob || blob.size === 0 || blob.size > most) return null;
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

/** A file read and decoded: what a picture, or each of several parts of one, is made of. */
interface Source {
  bytes: Uint8Array;
  /** What the bytes are; `null`: no kind a board stores, though the webview may show it. */
  kind: PictureMime | 'image/svg+xml' | null;
  /** The bytes as a data URL of their kind. */
  dataURL: string;
  decoded: DecodedPicture;
}

/** Reads a file and decodes it, or rejects with a `PictureRefusal`. */
async function readSource(blob: Blob, limits: PictureLimits, codec: PictureCodec): Promise<Source> {
  if (blob.size === 0) throw new PictureRefusal('unreadable');
  if (blob.size > limits.fileBytes) throw new PictureRefusal('tooLarge');
  let bytes: Uint8Array;
  try {
    // Not `fetch`: the page may not connect to `blob:` or `data:` addresses.
    bytes = new Uint8Array(await blob.arrayBuffer());
  } catch {
    throw new PictureRefusal('unreadable');
  }
  // What it is, its bytes say, never its name. Only a drawing in text may begin in ways not known here: its type is believed.
  const type = blob.type.split(';')[0].trim().toLowerCase();
  const sniffed = sniffKind(bytes);
  const kind = sniffed ?? (type === 'image/svg+xml' ? type : null);
  const dataURL = `data:${kind ?? (/^image\/[a-z0-9.+-]+$/.test(type) ? type : 'application/octet-stream')};base64,${bytesToBase64(bytes)}`;

  let decoded: DecodedPicture;
  try {
    decoded = await codec.decode(dataURL);
  } catch {
    throw new PictureRefusal('unreadable');
  }
  const { width, height } = decoded;
  if (!(width > 0 && height > 0)) throw new PictureRefusal('unreadable');
  if (width * height > MAX_SOURCE_PIXELS) throw new PictureRefusal('tooLarge');
  return { bytes, kind, dataURL, decoded };
}

/** The picture a board stores of a source, or of the part of it `bake` cuts and mirrors; rejects with a `PictureRefusal`. */
async function makePicture(
  source: Source,
  limits: PictureLimits,
  codec: PictureCodec,
  bake?: { crop: PictureCrop | null; flip: readonly [boolean, boolean] },
): Promise<Made> {
  const { bytes, kind, decoded } = source;
  const { width, height } = decoded;
  const svg = kind === 'image/svg+xml';
  const region = bake?.crop ? cropRegion(bake.crop, width, height) : null;
  const flip = bake && (bake.flip[0] || bake.flip[1]) ? bake.flip : undefined;
  // One of the kinds a board stores, with nothing to change about it: the file itself.
  if (kind !== null && kind !== 'image/svg+xml' && !region && !flip && bytes.length <= limits.storedBytes && Math.max(width, height) <= limits.storedSide) {
    return { id: sha1Hex(bytes), record: { mimeType: kind, dataURL: source.dataURL }, width, height, scaled: false };
  }

  const part = region ?? { x: 0, y: 0, width, height };
  const longer = Math.max(part.width, part.height);
  let scale = svg ? clamp(SVG_SHARPNESS * longer, SVG_MIN_SIDE, limits.storedSide) / longer : Math.min(1, limits.storedSide / longer);
  for (let round = 0; round < MAX_ROUNDS; round++, scale *= SHRINK) {
    let raster: Raster | null;
    try {
      raster = codec.raster(
        decoded,
        Math.max(1, Math.round(part.width * scale)),
        Math.max(1, Math.round(part.height * scale)),
        region ?? undefined,
        flip,
      );
    } catch {
      raster = null;
    }
    // Only a drawing can hold what makes a canvas unreadable; anything else that cannot be painted is no picture here.
    if (!raster) throw new PictureRefusal(svg ? 'unsafe' : 'unreadable');
    // Only PNG keeps what shows through. A photograph stays one; anything else is first tried without loss.
    const types = !raster.opaque ? (['image/png'] as const) : kind === 'image/jpeg' ? (['image/jpeg'] as const) : (['image/png', 'image/jpeg'] as const);
    for (const mimeType of types) {
      const encoded = await encodeWithin(raster, mimeType, limits.storedBytes);
      if (!encoded) continue;
      const dataURL = `data:${mimeType};base64,${bytesToBase64(encoded)}`;
      return { id: sha1Hex(encoded), record: { mimeType, dataURL }, width: part.width, height: part.height, scaled: scale < 1 };
    }
  }
  throw new PictureRefusal('tooLargeStill');
}

/**
 * Makes of a file a picture a board can store, or rejects with a
 * `PictureRefusal`. A PNG, JPEG, GIF or WebP within the limits is taken
 * byte for byte, so its id is the one Excalidraw gives the same file and
 * what a camera wrote into it stays. Everything else is painted and
 * encoded anew, smaller if it must be; so is whatever `bake` cuts or
 * mirrors. `width` and `height` say how large it is to be shown at 100 %.
 */
export async function preparePicture(
  blob: Blob,
  limits: PictureLimits,
  codec: PictureCodec,
  bake?: { crop: PictureCrop | null; flip: readonly [boolean, boolean] },
): Promise<Made> {
  return makePicture(await readSource(blob, limits, codec), limits, codec, bake);
}

// ---------------------------------------------------- the id a picture goes by

/** Whether a data URL holds the bytes that go by the name `id`, their SHA-1. */
function holdsBytes(dataURL: string, id: string): boolean {
  const bytes = pictureBytes(dataURL);
  return bytes !== null && sha1Hex(bytes) === id;
}

/**
 * The id a picture goes by where `taken` says which data URL an id stands
 * for already: its own, unless that stands for another. An id means one
 * picture for as long as a board is open, so then it goes by its bytes,
 * their SHA-1; and where that name too is another picture's (Excalidraw
 * names a picture after the file it was given, and keeps a smaller one),
 * by the first of `<SHA-1>-2`, `-3`, ... that is not. A name that stands
 * for these very bytes, however they are written there (their kind said
 * otherwise, their end not filled up), is theirs: the same picture comes
 * to the same id every time. `null` for what is no base64 data URL.
 */
function idOnBoard(id: string, dataURL: string, taken: (id: string) => string | undefined): string | null {
  const there = taken(id);
  if (there === undefined || there === dataURL) return id;
  const bytes = pictureBytes(dataURL);
  if (!bytes) return null;
  const sha1 = sha1Hex(bytes);
  // Only what is written another way is decoded and hashed to see whether it is the same: the work of a whole picture.
  const anothers = (name: string): boolean => {
    const held = taken(name);
    return held !== undefined && held !== dataURL && !holdsBytes(held, sha1);
  };
  let name = sha1;
  for (let n = 2; anothers(name); n++) name = `${sha1}-${n}`;
  return name;
}

// ------------------------------------------------------ files onto the board

/** Most pictures put on the drawing in one go. */
const MAX_PICTURES_AT_ONCE = 20;

/** What a file is called in a message: its name, where it has one (a pasted picture has none). */
function nameOf(file: Blob): string {
  const { name } = file as { name?: unknown };
  return typeof name === 'string' && name !== '' ? name : '图片';
}

function refusalMessage(reason: RefusalReason, name: string): string {
  switch (reason) {
    case 'tooLarge':
      return `“${name}”太大（超过 32 MB），没有插入`;
    case 'unreadable':
      return `无法读取图片“${name}”`;
    case 'unsafe':
      return `“${name}”含有无法安全转换的内容，没有插入`;
    case 'tooLargeStill':
      return `“${name}”压缩后仍然太大，没有插入`;
  }
}

function reasonOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return typeof error === 'string' && error !== '' ? error : '未知错误';
}

/**
 * Puts files on the drawing as pictures, laid out together around `at`
 * (a scene point) or the middle of the view, as one undo step, and says
 * what could not be taken. Each picture is in the spool before its
 * element exists. Reading takes a while: if another board is on screen
 * by then, nothing is inserted; if a text is being typed or a stroke
 * drawn by then, they go in once that is over. Never rejects. Resolves to
 * whether it had something to say (that a picture was made smaller is
 * only a remark).
 */
export async function insertPictureFiles(editor: Editor, files: readonly Blob[], at: Pt | null): Promise<boolean> {
  if (files.length === 0) return false;
  const { pictures } = editor;
  const epoch = editor.sceneEpoch;
  const limits = editor.pictureLimits;
  const codec = editor.pictureCodec ?? canvasCodec;
  // What there is to say of the files themselves, in the order it matters, which is the order it arises in: only the first is said.
  const causes: string[] = [];
  const say = (text: string): void => void causes.push(text);
  const switched = (): boolean => {
    if (editor.sceneEpoch === epoch) return false;
    editor.notify('画板已切换，图片没有插入');
    return true;
  };

  if (files.length > MAX_PICTURES_AT_ONCE) say(`一次最多插入 ${MAX_PICTURES_AT_ONCE} 张图片，其余的已忽略`);
  const prepared: Made[] = [];
  for (const file of files.slice(0, MAX_PICTURES_AT_ONCE)) {
    try {
      prepared.push(await preparePicture(file, limits, codec));
    } catch (error) {
      say(refusalMessage(error instanceof PictureRefusal ? error.reason : 'unreadable', nameOf(file)));
    }
  }
  if (switched()) return true;

  const held = (id: string): string | undefined => pictures.entry(id)?.dataURL;
  /** A picture under the id it goes by on the board as it is now: not its own where the board holds other bytes under that. */
  const named = <T extends Made>(picture: T): T => {
    const id = idOnBoard(picture.id, picture.record.dataURL, held) ?? picture.id;
    return id === picture.id ? picture : { ...picture, id };
  };
  /** Those the board as it is now may still take. A picture it shows already, or one that comes twice, is written once. */
  const fit = <T extends Made>(list: readonly T[]): T[] => {
    const shown = pictureIds(editor.store.elements);
    let room = limits.boardChars - pictures.chars(shown);
    const counted = new Set(shown.filter((id) => pictures.has(id)));
    const fitting: T[] = [];
    for (const picture of list) {
      // Under an id the table holds, what it holds is what will be written.
      const cost = counted.has(picture.id) ? 0 : (pictures.entry(picture.id) ?? picture.record).dataURL.length;
      if (cost > Math.max(room, 0)) continue;
      room -= cost;
      counted.add(picture.id);
      fitting.push(picture);
    }
    return fitting;
  };

  // A first time, before anything is put by: what the board has no room for needs no place in the spool.
  const fitting = fit(prepared.map(named));
  let over = prepared.length - fitting.length;

  // Durable first: a journal only names a picture, so it must be where a resumed drawing finds it before anything names it.
  const ready: PreparedPicture[] = [];
  const secured = new Map<string, boolean>();
  let refused: string | null = null;
  for (const picture of fitting) {
    let spooled = secured.get(picture.id);
    if (spooled === undefined) {
      try {
        spooled = await pictures.secure(picture.id, picture.record);
      } catch (error) {
        refused = `图片没有插入：无法写入本机的临时存储（${reasonOf(error)}）`;
        break;
      }
      secured.set(picture.id, spooled);
    }
    ready.push({ ...picture, spooled });
  }
  if (switched()) return true;
  // What is ready only now does not end what the user has begun meanwhile: it waits for the text to be typed, the stroke to be drawn.
  // With nothing to go in there is only something to say, and that waits for nothing.
  while (ready.length > 0 && editor.busy) {
    await editor.whenIdle();
    if (switched()) return true;
  }

  // Once more, against the board as it is at this moment: other pictures may have gone in since these were read,
  // and nothing is waited for between here and their going in. A picture that has to go by another id than it
  // was put by under is not known to be in the spool under that one.
  const landing = fit(
    ready.map((picture) => {
      const now = named(picture);
      return now === picture ? picture : { ...now, spooled: false };
    }),
  );
  over += ready.length - landing.length;

  editor.insertPictures(landing, at);
  const cause = causes[0] ?? (over > 0 ? `这个画板的图片已达上限（约 ${budgetText(limits)}），${over} 张没有插入` : refused);
  if (cause !== null) editor.notify(cause);
  else if (landing.some((picture) => picture.scaled)) editor.notify('图片较大，已缩小后插入', true);
  return cause !== null;
}

/** The picker last opened, held on to: one nothing refers to may be gone before the user has chosen. */
let picker: HTMLInputElement | null = null;

/**
 * Lets the user choose picture files and hands them to `onPicked`. Must
 * be called while handling a click or a key: only then does the browser
 * open the dialog. Nothing is waited for: a dialog closed without a
 * choice just never calls back.
 */
export function choosePictures(onPicked: (files: File[]) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'image/*';
  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? []);
    if (picker === input) picker = null;
    if (files.length > 0) onPicked(files);
  });
  picker = input;
  input.click();
}

/** The picture files a paste carries: a screenshot, a copied image, image files copied in a file manager. */
export function pastedPictures(data: DataTransfer): File[] {
  let files = Array.from(data.files ?? []);
  if (files.length === 0) {
    // Some webviews list a pasted picture only among the items.
    files = Array.from(data.items ?? [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
  }
  return files.filter(isPictureFile);
}

/** The forms a clipboard carries its text in beside the plain one. */
export interface TextForms {
  /** Its `text/html`; empty, or left out, where it has none. */
  html?: string;
  /** Whether it has a `text/rtf`. */
  rtf?: boolean;
}

/**
 * Whether HTML says anything in words. Asked of the document it parses
 * to, not of the text: a browser wraps a lone copied picture in a
 * document of its own, with marks around it, and what a picture is called
 * where it does not show is no text.
 */
function hasWords(html: string): boolean {
  if (html.trim() === '') return false;
  try {
    // Parsed apart from the page: nothing in it runs, and nothing it names is fetched.
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    for (const unseen of parsed.querySelectorAll('script, style, template, title, noscript')) unseen.remove();
    return (parsed.body?.textContent ?? '').trim() !== '';
  } catch {
    return false;
  }
}

/**
 * Whether the paste was taken: a drawing, else pictures, else text. Text
 * beside a picture is usually its name or its address, and the picture is
 * what was meant. Not so text that was copied as text: cells of a
 * spreadsheet, a sentence from an office application come with a picture
 * of themselves, and there the text is what was meant. Such text has a
 * TAB in it, or is on the clipboard formatted as well (`forms`): as rich
 * text, or as HTML that says something outside its pictures.
 */
export function pasteClipboard(editor: Editor, text: string, pictures: readonly Blob[], forms: TextForms = {}): boolean {
  const copiedAsText = (): boolean => text.includes('\t') || (text.trim() !== '' && (forms.rtf === true || hasWords(forms.html ?? '')));
  if (pictures.length > 0 && !copiedAsText() && parseClipboard(text) === null) {
    void insertPictureFiles(editor, pictures, editor.pointer);
    return true;
  }
  if (text === '') return false;
  editor.paste(text);
  return true;
}

// ------------------------------------------- pictures that come with a drawing

export interface SettleOptions {
  limits: PictureLimits;
  codec: PictureCodec;
  /** Pictures at hand elsewhere, for elements whose bytes did not come along (the open board, the last copy). */
  have?: (id: string) => PictureRecord | undefined;
  /** The data URL the board holds under an id: an incoming picture with that id and other bytes gets a new id. */
  held?: (id: string) => string | undefined;
  /** Data URL chars the board may still take (default: no limit). */
  room?: number;
  /**
   * The ids the board's elements show: `room` has their pictures counted. One the board only keeps for undo is
   * written again once an element names it, and is counted then. Left out: no held picture is counted.
   */
  shown?: ReadonlySet<string>;
}

export interface SettledImport {
  /** Every image element left has its bytes in `files` or in the board (`held`). */
  elements: SceneElement[];
  /** The pictures those elements need that the board does not hold yet. */
  files: Map<string, PictureRecord>;
  /** Image elements left out: no bytes anywhere, or unreadable. Those `result` had left out already are counted in. */
  dropped: number;
  /** Image elements left out because the board is full. */
  over: number;
}

/** Where the elements naming one incoming picture end: under an id, or left out. */
type Fate = { id: string } | { lost: 'dropped' | 'over' };

/** The type a data URL says its bytes are. */
function mimeOf(dataURL: string): string {
  return /^data:([^;,]*)/.exec(dataURL)?.[1] ?? '';
}

/** A picture an import brought as a data URL, read and decoded; `null` if it cannot be. */
async function sourceOf(dataURL: string, options: SettleOptions): Promise<Source | null> {
  const bytes = pictureBytes(dataURL);
  if (!bytes) return null;
  try {
    // The array is one `pictureBytes` made itself, never over shared memory, which is all the type has against it.
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeOf(dataURL) });
    return await readSource(blob, options.limits, options.codec);
  } catch {
    return null;
  }
}

/** The picture an import could not take as it came, made of its source into one a board stores; `null` if it cannot be. */
async function make(source: Source, picture: UnmadePicture, options: SettleOptions): Promise<Made | null> {
  try {
    return await makePicture(source, options.limits, options.codec, { crop: picture.crop, flip: picture.flip });
  } catch {
    return null;
  }
}

function settle(result: ImportResult, options: SettleOptions, made: ReadonlyMap<string, Made | null>): SettledImport {
  const { have, held } = options;
  const files = new Map<string, PictureRecord>();
  let room = options.room ?? Infinity;
  /** The data URL an id stands for already, on the board or among the pictures taken so far. */
  const taken = (id: string): string | undefined => held?.(id) ?? files.get(id)?.dataURL;
  /** Held pictures `room` has counted: those the board shows, and those an element of this import has come to name. */
  const counted = new Set(options.shown ?? []);
  /**
   * Whether there is room for a picture that is there already. One the board shows, or one taken a moment ago,
   * costs nothing more; one it only keeps for undo (cut, deleted) comes back into the file with this element.
   */
  const fits = (id: string): boolean => {
    const there = options.shown && !counted.has(id) ? held?.(id) : undefined;
    if (there === undefined) return true;
    if (there.length > room) return false;
    room -= there.length;
    counted.add(id);
    return true;
  };

  const decide = (incoming: string): Fate => {
    let id = incoming;
    let record: PictureRecord | undefined;
    if (made.has(incoming)) {
      const picture = made.get(incoming);
      if (!picture) return { lost: 'dropped' };
      ({ id, record } = picture);
    } else {
      record = result.files.get(incoming) ?? have?.(incoming);
      // Named only: fine if the board has the picture, as for a copy pasted back where it was made.
      if (!record) {
        if (held?.(incoming) === undefined) return { lost: 'dropped' };
        return fits(id) ? { id } : { lost: 'over' };
      }
    }
    // No element may show another's picture: one whose id another has goes by a name of its own.
    const named = idOnBoard(id, record.dataURL, taken);
    if (named === null) return { lost: 'dropped' };
    id = named;
    // The name of these very bytes: the picture is there already.
    if (taken(id) !== undefined) return fits(id) ? { id } : { lost: 'over' };
    if (record.dataURL.length > room) return { lost: 'over' };
    room -= record.dataURL.length;
    files.set(id, record);
    return { id };
  };

  const fates = new Map<string, Fate>();
  const elements: SceneElement[] = [];
  let { dropped } = result;
  let over = 0;
  for (const el of result.elements) {
    if (el.type !== 'image') {
      elements.push(el);
      continue;
    }
    let fate = fates.get(el.fileId);
    if (!fate) fates.set(el.fileId, (fate = decide(el.fileId)));
    if ('id' in fate) elements.push(fate.id === el.fileId ? el : { ...el, fileId: fate.id });
    else if (fate.lost === 'over') over++;
    else dropped++;
  }
  return { elements, files, dropped, over };
}

/**
 * Sees to it that every image element of an import has its picture: the
 * bytes that came along, else those at hand elsewhere, else the board's
 * own. Pictures that must be made first are made, and their elements
 * named after what was made; elements whose picture is nowhere, cannot be
 * made, or no longer fits the board are left out and counted.
 *
 * Synchronous (no promise) when nothing has to be made, so a paste without foreign pictures stays synchronous.
 */
export function settlePictures(result: ImportResult, options: SettleOptions): SettledImport | Promise<SettledImport> {
  const named = new Set(pictureIds(result.elements));
  const unmade = new Map<string, UnmadePicture>();
  for (const picture of result.unmade) if (named.has(picture.id) && !unmade.has(picture.id)) unmade.set(picture.id, picture);
  if (unmade.size === 0) return settle(result, options, new Map());
  return (async () => {
    // By the picture they are parts of: it is read and decoded once, however many parts are cut from it, and
    // one picture after the other, so that no more than one is held decoded.
    const sources = new Map<string, UnmadePicture[]>();
    for (const picture of unmade.values()) {
      const parts = sources.get(picture.dataURL);
      if (parts) parts.push(picture);
      else sources.set(picture.dataURL, [picture]);
    }
    const made = new Map<string, Made | null>();
    for (const [dataURL, parts] of sources) {
      const source = await sourceOf(dataURL, options);
      for (const part of parts) made.set(part.id, source && (await make(source, part, options)));
    }
    return settle(result, options, made);
  })();
}

/**
 * What was settled a while ago, against the board as it is now: for an
 * import that had to wait (a picture was made, or kept safe) and goes in
 * only now. Pictures that no longer fit are left out as `settlePictures`
 * leaves them out, and an id the board has meanwhile come to hold for
 * other bytes is no longer the picture's. Nothing is made, so nothing is
 * waited for.
 */
export function settleAgain(settled: SettledImport, options: SettleOptions): SettledImport {
  const again = settle({ elements: settled.elements, skipped: 0, files: settled.files, unmade: [], dropped: 0 }, options, new Map());
  return { ...again, dropped: settled.dropped + again.dropped, over: settled.over + again.over };
}
