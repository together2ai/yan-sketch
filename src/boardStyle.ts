import { isLinear, isShape } from './elements';
import type { CurrentStyle, FontFamily, SceneElement } from './types';

/**
 * The look of a drawing as a whole: sketched by hand (rough lines, the
 * handwriting font) or clean (exact lines, the regular font). Both are made
 * of what every element already carries, its roughness and its font, so a
 * drawing switched to one of them is an ordinary drawing: it opens the same
 * way in Excalidraw and every element can still be changed on its own.
 *
 * The code font belongs to neither look. It marks code in a drawing of
 * either kind, so switching leaves it alone and it does not count as mixed.
 *
 * Only what shows is part of a look. The font of a shape without a label
 * shows nowhere, so it neither counts nor is switched: a label written
 * later is in the font of what is written then (see `TextEditor`). A
 * Markdown note has a look of its own and takes no part: it is neither
 * sketched nor set in these fonts.
 */
export type BoardStyle = 'sketch' | 'clean';

/** Roughness of lines drawn anew in each look. */
const ROUGHNESS: Record<BoardStyle, number> = { sketch: 1, clean: 0 };
/** Font of text written anew in each look. */
const FONT: Record<BoardStyle, FontFamily> = { sketch: 'hand', clean: 'normal' };

function roughnessStyle(roughness: number): BoardStyle {
  return roughness > 0 ? 'sketch' : 'clean';
}

function fontStyle(font: FontFamily): BoardStyle | null {
  return font === 'hand' ? 'sketch' : font === 'normal' ? 'clean' : null;
}

/** A roughness in the given look: how sketchy a line already is stays as it was. */
function roughnessIn(style: BoardStyle, roughness: number): number {
  return roughnessStyle(roughness) === style ? roughness : ROUGHNESS[style];
}

/** A font in the given look. */
function fontIn(style: BoardStyle, font: FontFamily): FontFamily {
  return fontStyle(font) === null ? font : FONT[style];
}

/** Whether the element's lines are drawn with its roughness. */
function showsRoughness(el: SceneElement): boolean {
  return isShape(el) || isLinear(el);
}

/** The font the element shows text in, if it shows any. */
function shownFont(el: SceneElement): FontFamily | null {
  if (el.type === 'text') return el.fontFamily;
  return isShape(el) && el.text !== '' ? el.fontFamily : null;
}

/**
 * The style change that gives one element the given look: nothing but what
 * shows. Where a property means nothing for the element, applying the
 * change skips it.
 */
export function boardStylePatch(el: SceneElement, style: BoardStyle): Partial<CurrentStyle> {
  const patch: Partial<CurrentStyle> = { roughness: roughnessIn(style, el.roughness) };
  const font = shownFont(el);
  if (font !== null) patch.fontFamily = fontIn(style, font);
  return patch;
}

/** Whether the element shows text in the code font, which no look changes. */
export function showsCodeFont(el: SceneElement): boolean {
  return shownFont(el) === 'code';
}

/** What new elements are drawn with in the given look. */
export function boardStyleDefaults(style: BoardStyle, current: CurrentStyle): Partial<CurrentStyle> {
  return { roughness: roughnessIn(style, current.roughness), fontFamily: FONT[style] };
}

/**
 * The look everything in the drawing agrees on, or `null` when it mixes
 * both. An empty drawing (or one of only freehand strokes, formulas and
 * code) has the look of what would be drawn next.
 */
export function boardStyleOf(elements: readonly SceneElement[], current: CurrentStyle): BoardStyle | null {
  let found: BoardStyle | null = null;
  const mixes = (style: BoardStyle | null): boolean => {
    if (style === null) return false;
    if (found !== null && found !== style) return true;
    found = style;
    return false;
  };
  for (const el of elements) {
    if (showsRoughness(el) && mixes(roughnessStyle(el.roughness))) return null;
    const font = shownFont(el);
    if (font !== null && mixes(fontStyle(font))) return null;
  }
  if (found !== null) return found;
  if (mixes(roughnessStyle(current.roughness)) || mixes(fontStyle(current.fontFamily))) return null;
  return found;
}
