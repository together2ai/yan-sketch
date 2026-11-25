import type { FontFamily } from './types';

/**
 * The three font families, which are the ones Excalidraw uses, so text looks
 * and measures the same in both apps. The faces are declared in
 * `public/fonts.css` as unicode-range subsets (the CJK handwriting font
 * alone is some 200 files), which the browser fetches only when a character
 * needs them. Canvas text is measured synchronously, so this module also
 * makes sure the right subsets get loaded and tells the app when they arrive.
 */

interface FontInfo {
  /** Excalidraw's numeric id for the family, used when exchanging elements with it. */
  id: number;
  /** CSS font-family list: Excalidraw's own, plus a generic fallback for characters none of them cover. */
  css: string;
  /** Unitless line height Excalidraw gives text of this family. */
  lineHeight: number;
  unitsPerEm: number;
  ascender: number;
  descender: number;
}

/** Families, fallbacks and metrics as in Excalidraw 0.18 (its FONT_METADATA). */
const FONT_INFO: Record<FontFamily, FontInfo> = {
  hand: { id: 5, css: 'Excalifont, Xiaolai, Segoe UI Emoji, sans-serif', lineHeight: 1.25, unitsPerEm: 1000, ascender: 886, descender: -374 },
  normal: { id: 6, css: 'Nunito, Segoe UI Emoji, sans-serif', lineHeight: 1.35, unitsPerEm: 1000, ascender: 1011, descender: -353 },
  code: { id: 8, css: 'Comic Shanns, Segoe UI Emoji, monospace', lineHeight: 1.25, unitsPerEm: 1000, ascender: 750, descender: -250 },
};

const FAMILIES: readonly FontFamily[] = ['hand', 'normal', 'code'];

export function fontFamilyCss(family: FontFamily): string {
  return FONT_INFO[family].css;
}

/** Excalidraw's numeric font id for a family. */
export function excalidrawFontId(family: FontFamily): number {
  return FONT_INFO[family].id;
}

/** Canvas / CSS `font` shorthand. */
export function fontString(fontSize: number, family: FontFamily): string {
  return `${fontSize}px ${FONT_INFO[family].css}`;
}

/** Line height as a multiple of the font size. */
export function lineHeightOf(family: FontFamily): number {
  return FONT_INFO[family].lineHeight;
}

export function lineHeightPx(fontSize: number, family: FontFamily): number {
  return fontSize * FONT_INFO[family].lineHeight;
}

/**
 * Distance from the top of a line box to the alphabetic baseline. Computed
 * from the font's own ascender and descender, as Excalidraw does, rather
 * than from `measureText`, so every browser engine places text identically
 * and canvas text lines up with the text box used for editing.
 */
export function baselineOffset(fontSize: number, family: FontFamily): number {
  const { unitsPerEm, ascender, descender, lineHeight } = FONT_INFO[family];
  const em = fontSize / unitsPerEm;
  return em * ascender + (fontSize * lineHeight - em * ascender + em * descender) / 2;
}

// -------------------------------------------------------------------- loading

/** `family\ntext` strings already looked at, so repeat requests cost one lookup. */
const examined = new Set<string>();
/** Characters already asked for, per family. */
const requested: Record<FontFamily, Set<string>> = { hand: new Set(), normal: new Set(), code: new Set() };
/** Faces known to be loaded; a load that adds none changes no measurements. */
const loadedFaces = new Set<FontFace>();
const listeners = new Set<() => void>();

/** `listener` runs whenever a face that was not available before becomes usable. */
export function onFontsLoaded(listener: () => void): void {
  listeners.add(listener);
}

function loadChars(family: FontFamily, chars: string): Promise<void> {
  // The size is required but irrelevant. The family list selects the
  // families; `chars` selects the unicode-range subsets within them. Without
  // it only the first (Latin) subset would be loaded.
  return document.fonts.load(`16px ${FONT_INFO[family].css}`, chars).then(
    (faces) => {
      let fresh = false;
      for (const face of faces) {
        if (!loadedFaces.has(face)) {
          loadedFaces.add(face);
          fresh = true;
        }
      }
      if (fresh) for (const listener of listeners) listener();
    },
    () => {
      // A face that fails to load leaves the text in the fallback font, which is still readable.
    },
  );
}

/**
 * Starts loading whatever faces `text` needs in `family`. Returns at once;
 * `onFontsLoaded` listeners run when new faces arrive so text measured in
 * the meantime can be measured again. Called wherever text is measured.
 */
export function requestFonts(family: FontFamily, text: string): void {
  const key = `${family}\n${text}`;
  if (examined.has(key)) return;
  if (examined.size > 4000) examined.clear();
  examined.add(key);

  const seen = requested[family];
  let fresh = '';
  for (const char of text) {
    if (!seen.has(char)) {
      seen.add(char);
      fresh += char;
    }
  }
  if (fresh.trim()) void loadChars(family, fresh);
}

/**
 * Resolves once the faces needed to draw `texts` have loaded (or failed to).
 * Awaited before showing a drawing, so its text is measured with the real
 * fonts from the start.
 */
export async function loadFontsFor(texts: Iterable<{ fontFamily: FontFamily; text: string }>): Promise<void> {
  const chars: Record<FontFamily, Set<string>> = { hand: new Set(), normal: new Set(), code: new Set() };
  for (const { fontFamily, text } of texts) {
    for (const char of text) {
      chars[fontFamily].add(char);
      requested[fontFamily].add(char);
    }
  }
  await Promise.all(
    FAMILIES.filter((family) => chars[family].size > 0).map((family) => loadChars(family, [...chars[family]].join(''))),
  );
}

/** Loads the Latin subset of every family: what most text needs, and small. */
export function loadBaseFonts(): Promise<void> {
  return loadFontsFor(FAMILIES.map((fontFamily) => ({ fontFamily, text: 'Aa1' })));
}
