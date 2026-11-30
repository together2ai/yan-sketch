/** The pictures of the open board as they are painted: decoded from the bytes the store holds. */

import { darkCopy } from './pictureDark';
import {
  decodePicture,
  MAX_PICTURE_PIXELS,
  type DecodedPicture,
  type HeldPicture,
  type PictureDecoder,
  type PictureLook,
  type PictureRecord,
  type PictureSource,
  type PictureStore,
} from './pictures';

/** Pixels of all the dark copies kept: each is a canvas of its own, at four bytes a pixel. */
const MAX_DARK_PIXELS = 24_000_000;

const LOADING: PictureLook = { state: 'loading' };
const MISSING: PictureLook = { state: 'missing' };
const BROKEN: PictureLook = { state: 'broken' };

/** A picture's copy for the dark canvas (see pictureDark.ts). */
interface DarkCopy {
  look: PictureLook;
  pixels: number;
  /** The paint that last showed it. */
  painted: number;
}

/** What is known of one held picture. */
interface Shown {
  /** Settles once the picture is decoded or known to be none. Never rejects. */
  done: Promise<void>;
  /** The decoded picture: `null` until then, and for good if it is none. */
  picture: DecodedPicture | null;
  /** How it looks on a canvas shown as it is painted. */
  look: PictureLook;
  /** Its copy for the dark canvas: not asked for yet, waiting to be made, made, or (`null`) not to be had. */
  dark: DarkCopy | 'waiting' | null | undefined;
  /** The paint that last asked for the dark copy. */
  wanted: number;
}

/** A picture a dark copy is kept of. Held weakly, as `shown` holds it: the board lets go of a picture, not this list. */
interface Darkened {
  id: string;
  ref: WeakRef<HeldPicture>;
}

function pixelsOf(image: CanvasImageSource, picture: DecodedPicture): number {
  const { width, height } = image as { width?: unknown; height?: unknown };
  // What says no size of its own is no larger than what it was made of.
  return typeof width === 'number' && typeof height === 'number' ? width * height : picture.width * picture.height;
}

export class PictureView implements PictureSource {
  /** Seams for tests. */
  decoder: PictureDecoder = decodePicture;
  darkener: (picture: DecodedPicture) => CanvasImageSource | null = darkCopy;
  /** A picture finished decoding or failed, or a dark copy is ready: repaint. The editor sets it. */
  onReady: () => void = () => {};

  /**
   * By the store's own entry: a picture the board lets go of takes what
   * is known of it along, and copies of an element, undo snapshots and both
   * themes share one decode.
   */
  private readonly shown = new WeakMap<HeldPicture, Shown>();
  /** Pictures whose dark copy is still to be made, in the order they were asked for. */
  private readonly waiting: { id: string; entry: HeldPicture }[] = [];
  private scheduled = false;
  /** The pictures a dark copy is kept of. */
  private readonly darkened = new Set<Darkened>();
  /** Counts the paints of the dark canvas: what is asked for in one go, nothing awaited between, is one paint. */
  private paint = 0;
  private painting = false;
  /** The last paint showed more dark copies than are otherwise kept. */
  private crowded = false;

  constructor(private readonly store: PictureStore) {}

  look(id: string, filtered = false): PictureLook {
    const entry = this.store.entry(id);
    if (!entry) return this.store.isLacking(id) ? LOADING : MISSING;
    const shown = this.shownOf(entry);
    if (!shown) return BROKEN;
    return filtered && shown.picture ? this.darkLook(id, entry, shown) : shown.look;
  }

  record(id: string): PictureRecord | undefined {
    return this.store.record(id);
  }

  /** Every usable picture of `ids` decoded or known not to; lacking ones are not waited for. Never rejects. */
  whenReady(ids: Iterable<string>): Promise<void> {
    const waits: Promise<void>[] = [];
    for (const id of new Set(ids)) {
      const entry = this.store.entry(id);
      const shown = entry && this.shownOf(entry);
      if (shown) waits.push(shown.done);
    }
    return Promise.all(waits).then(() => undefined);
  }

  /** The size of a picture's own pixels, once it is decoded. */
  naturalSize(id: string): { width: number; height: number } | null {
    const entry = this.store.entry(id);
    const picture = entry && this.shown.get(entry)?.picture;
    return picture ? { width: picture.width, height: picture.height } : null;
  }

  /** What is known of a held picture; the first ask has it decoded. `null` for one this build keeps but does not show. */
  private shownOf(entry: HeldPicture): Shown | null {
    if (entry.kind === null) return null;
    const known = this.shown.get(entry);
    if (known) return known;
    const shown: Shown = { done: Promise.resolve(), picture: null, look: LOADING, dark: undefined, wanted: 0 };
    this.shown.set(entry, shown);
    let decoding: Promise<DecodedPicture>;
    try {
      decoding = this.decoder(entry.dataURL);
    } catch (error) {
      decoding = Promise.reject(error);
    }
    shown.done = decoding.then(
      (picture) => {
        // Nothing to paint, or more than is safe to: a broken `<img>` throws when it is drawn, a huge one may take the webview down.
        if (picture.width > 0 && picture.height > 0 && picture.width * picture.height <= MAX_PICTURE_PIXELS) {
          shown.picture = picture;
          shown.look = { state: 'ready', image: picture.image };
        } else {
          shown.look = BROKEN;
        }
      },
      () => {
        shown.look = BROKEN;
      },
    );
    void shown.done.then(() => this.onReady());
    return shown;
  }

  // ------------------------------------------------------------ dark copies

  private darkLook(id: string, entry: HeldPicture, shown: Shown): PictureLook {
    if (!this.painting) {
      this.painting = true;
      this.paint++;
      queueMicrotask(() => {
        this.painting = false;
        // Copies kept past the limit because one paint showed them all: what this one no longer shows may go.
        if (this.crowded) this.trimDark();
      });
    }
    const { dark } = shown;
    // No copy to be had: inverted by the filter rather than not shown at all.
    if (dark === null) return shown.look;
    if (dark === undefined || dark === 'waiting') {
      shown.wanted = this.paint;
      if (dark === undefined) {
        shown.dark = 'waiting';
        this.waiting.push({ id, entry });
        this.schedule();
      }
      return LOADING;
    }
    dark.painted = this.paint;
    return dark.look;
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    // One copy a turn: reading a large picture back and writing it again takes a while, and input and paints are to get in between.
    setTimeout(() => {
      this.scheduled = false;
      this.makeDark();
    }, 0);
  }

  /** Makes the dark copy of the first picture waiting for one that is still wanted. */
  private makeDark(): void {
    for (;;) {
      const next = this.waiting.shift();
      if (!next) return;
      const shown = this.shown.get(next.entry);
      if (!shown?.picture || shown.dark !== 'waiting') continue;
      // Off the board, or out of sight since: it is asked for again when it is painted again.
      if (this.store.entry(next.id) !== next.entry || shown.wanted !== this.paint) {
        shown.dark = undefined;
        continue;
      }
      let image: CanvasImageSource | null;
      try {
        image = this.darkener(shown.picture);
      } catch {
        image = null;
      }
      if (image) {
        shown.dark = { look: { state: 'ready', image }, pixels: pixelsOf(image, shown.picture), painted: this.paint };
        this.darkened.add({ id: next.id, ref: new WeakRef(next.entry) });
        this.trimDark();
      } else {
        shown.dark = null;
      }
      break;
    }
    if (this.waiting.length > 0) this.schedule();
    this.onReady();
  }

  /**
   * Lets go of the dark copies painted longest ago until those kept are
   * within the limit. Never of one the last paint showed: it would be
   * asked for on the next paint and made again, another dropped for it,
   * and so on without end.
   */
  private trimDark(): void {
    const kept: { item: Darkened; shown: Shown; copy: DarkCopy }[] = [];
    let pixels = 0;
    for (const item of this.darkened) {
      const entry = item.ref.deref();
      const shown = entry && this.shown.get(entry);
      const copy = shown?.dark;
      if (!shown || !copy || copy === 'waiting') {
        this.darkened.delete(item);
      } else if (this.store.entry(item.id) !== entry) {
        // Off the board: nothing paints it again.
        this.drop(item, shown, copy);
      } else {
        kept.push({ item, shown, copy });
        pixels += copy.pixels;
      }
    }
    kept.sort((a, b) => a.copy.painted - b.copy.painted);
    for (const { item, shown, copy } of kept) {
      if (pixels <= MAX_DARK_PIXELS || copy.painted === this.paint) break;
      this.drop(item, shown, copy);
      pixels -= copy.pixels;
    }
    this.crowded = pixels > MAX_DARK_PIXELS;
  }

  private drop(item: Darkened, shown: Shown, copy: DarkCopy): void {
    shown.dark = undefined;
    this.darkened.delete(item);
    const image = copy.look.state === 'ready' ? copy.look.image : null;
    // Not left to the collector: until it comes by, a webview counts the pixels of a canvas nobody holds against what a page may have.
    if (typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement) {
      image.width = 0;
      image.height = 0;
    }
  }
}
