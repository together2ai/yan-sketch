import { fontFamilyCss } from './fonts';
import type { FontFamily } from './types';
import { bytesToBase64 } from './util';

/**
 * Embedding fonts into exported SVG. An SVG only names its fonts, so on a
 * machine without them the text would fall back to something else. Exports
 * therefore carry the font files they use, as data URLs, limited to the
 * unicode-range subsets the text actually touches.
 */

interface DeclaredFace {
  family: string;
  url: string;
  /** Descriptors copied into the embedded rule so matching works the same way. */
  weight: string;
  style: string;
  unicodeRange: string;
  ranges: [number, number][];
}

/** Parses a CSS `unicode-range` value such as `U+20-7E, U+4E??, U+A0`. */
function parseUnicodeRange(value: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const part of value.split(',')) {
    const match = /^\s*U\+([0-9A-F?]+)(?:-([0-9A-F]+))?\s*$/i.exec(part);
    if (!match) continue;
    const [, first, last] = match;
    if (first.includes('?')) {
      ranges.push([parseInt(first.replace(/\?/g, '0'), 16), parseInt(first.replace(/\?/g, 'F'), 16)]);
    } else {
      ranges.push([parseInt(first, 16), parseInt(last ?? first, 16)]);
    }
  }
  return ranges;
}

let declared: DeclaredFace[] | null = null;

/** Every `@font-face` in the page's own stylesheets. */
function declaredFaces(): DeclaredFace[] {
  if (declared) return declared;
  const faces: DeclaredFace[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // A stylesheet from another origin cannot be read, and is not ours.
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const source = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(rule.style.getPropertyValue('src'))?.[1];
      if (!source || source.startsWith('data:')) continue;
      const unicodeRange = rule.style.getPropertyValue('unicode-range');
      faces.push({
        family: rule.style.getPropertyValue('font-family').replace(/["']/g, '').trim(),
        url: new URL(source, sheet.href ?? document.baseURI).href,
        weight: rule.style.getPropertyValue('font-weight') || '400',
        style: rule.style.getPropertyValue('font-style') || 'normal',
        unicodeRange,
        // A face without a range covers everything.
        ranges: unicodeRange ? parseUnicodeRange(unicodeRange) : [[0, 0x10ffff]],
      });
    }
  }
  // Only remember a successful scan: the stylesheet may still have been loading.
  if (faces.length) declared = faces;
  return faces;
}

const covers = (face: DeclaredFace, codePoint: number) =>
  face.ranges.some(([first, last]) => codePoint >= first && codePoint <= last);

/** Font files, as base64, by URL. They never change while the app runs. */
const fileCache = new Map<string, Promise<string | null>>();
const fontLicenseFiles = new Map([
  ['Excalifont', 'Excalifont-OFL.txt'],
  ['Xiaolai', 'Xiaolai-OFL.txt'],
  ['Nunito', 'Nunito-OFL.txt'],
  ['Comic Shanns', 'ComicShanns-MIT.txt'],
]);

function fetchBase64(url: string): Promise<string | null> {
  let pending = fileCache.get(url);
  if (!pending) {
    pending = fetch(url)
      .then(async (response) => (response.ok ? bytesToBase64(new Uint8Array(await response.arrayBuffer())) : null))
      .catch(() => null);
    fileCache.set(url, pending);
  }
  return pending;
}

/**
 * CSS `@font-face` rules, with the font data inline, for exactly the faces
 * needed to draw `texts`. Empty when nothing can be embedded (the export
 * then still names the fonts, as before).
 */
export async function embeddedFontCss(texts: Iterable<{ fontFamily: FontFamily; text: string }>): Promise<string> {
  const faces = declaredFaces();
  const byFamily = new Map<string, DeclaredFace[]>();
  for (const face of faces) byFamily.set(face.family, [...(byFamily.get(face.family) ?? []), face]);

  const needed = new Set<DeclaredFace>();
  const seen = new Set<string>();
  for (const { fontFamily, text } of texts) {
    // The families a character is looked up in, in order, as the browser does.
    const families = fontFamilyCss(fontFamily)
      .split(',')
      .map((name) => byFamily.get(name.replace(/["']/g, '').trim()))
      .filter((list) => list !== undefined);
    for (const char of text) {
      const key = `${fontFamily}${char}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const codePoint = char.codePointAt(0)!;
      for (const family of families) {
        const matching = family.filter((face) => covers(face, codePoint));
        if (matching.length === 0) continue;
        for (const face of matching) needed.add(face);
        break; // The first family that has the character is the one used.
      }
    }
  }

  const facesWithData = await Promise.all(
    [...needed].map(async (face) => {
      const data = await fetchBase64(face.url);
      return { face, data };
    }),
  );
  const loadedFaces = facesWithData.filter(({ data }) => data);
  const families = new Set(loadedFaces.map(({ face }) => face.family));
  const notices = new Map<string, string>();
  await Promise.all([...families].map(async (family) => {
    const file = fontLicenseFiles.get(family);
    if (!file) return;
    const notice = await fetch(new URL(`./licenses/${file}`, document.baseURI))
      .then((response) => response.ok ? response.text() : '')
      .catch(() => '');
    if (notice.trim()) notices.set(family, notice);
  }));

  const comments = [...families].flatMap((family) => {
    const notice = notices.get(family);
    return notice ? [`/* ${family}\n${notice.replaceAll('*/', '* /')} */\n`] : [];
  });
  const rules = loadedFaces.flatMap(({ face, data }) => {
    if (!notices.has(face.family)) return [];
    return [
      `@font-face{font-family:"${face.family}";font-style:${face.style};font-weight:${face.weight};` +
      `src:url(data:font/woff2;base64,${data}) format("woff2");` +
      `${face.unicodeRange ? `unicode-range:${face.unicodeRange};` : ''}}`,
    ];
  });
  return comments.concat(rules).join('');
}
