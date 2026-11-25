import { elementCenter, fitFormulaSize, fitTextSize, isBindable, isInsideShape, isLinear, isShape, scenePoints, toLocal, withScenePoints } from './elements';
import { formulaSvg, isFormulaEngineLoaded } from './formula';
import { DEFAULT_STYLE, MAX_FONT_SIZE, MIN_FONT_SIZE } from './constants';
import { excalidrawFontId, lineHeightOf } from './fonts';
import { clamp, rotatePoint } from './math';
import { labelLayout, measureText } from './text';
import type {
  Arrowhead,
  Binding,
  CurrentStyle,
  FillStyle,
  FontFamily,
  FormulaElement,
  FreedrawElement,
  LinearElement,
  Pt,
  SceneElement,
  ShapeElement,
  StrokeStyle,
  TextAlign,
  TextElement,
} from './types';
import { randomId, randomSeed, textToBase64, truncate } from './util';

/**
 * Reading and writing drawings as data: our own saved elements, and the
 * element format used by Excalidraw's clipboard and `.excalidraw` files, so
 * drawings can be pasted between the two apps.
 *
 * Everything read here is untrusted (a file, the clipboard, localStorage),
 * so every field is checked and defaulted rather than assumed.
 */

type Raw = Record<string, unknown>;

const isRaw = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const str = (value: unknown, fallback: string): string => (typeof value === 'string' ? value : fallback);
function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

const FILL_STYLES: readonly FillStyle[] = ['hachure', 'cross-hatch', 'solid'];
const STROKE_STYLES: readonly StrokeStyle[] = ['solid', 'dashed', 'dotted'];
const TEXT_ALIGNS: readonly TextAlign[] = ['left', 'center', 'right'];
const FONT_FAMILIES: readonly FontFamily[] = ['hand', 'normal', 'code'];
const ARROWHEADS: readonly Arrowhead[] = ['none', 'arrow', 'triangle', 'dot', 'bar'];
const SHAPE_TYPES = ['rectangle', 'diamond', 'ellipse'] as const;

function readPoints(value: unknown): Pt[] {
  if (!Array.isArray(value)) return [];
  const points: Pt[] = [];
  for (const p of value) {
    if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) points.push([p[0], p[1]]);
  }
  return points;
}

/** Fields every element has, with a box normalised to non-negative size. */
function readBase(raw: Raw, round: boolean) {
  const width = num(raw.width, 0);
  const height = num(raw.height, 0);
  return {
    id: str(raw.id, '') || randomId(),
    x: num(raw.x, 0) + Math.min(width, 0),
    y: num(raw.y, 0) + Math.min(height, 0),
    width: Math.abs(width),
    height: Math.abs(height),
    angle: num(raw.angle, 0),
    strokeColor: str(raw.strokeColor, '#1e1e1e'),
    backgroundColor: str(raw.backgroundColor, 'transparent'),
    fillStyle: oneOf(raw.fillStyle, FILL_STYLES, raw.fillStyle === 'zigzag' ? 'hachure' : 'solid'),
    strokeWidth: clamp(num(raw.strokeWidth, 2), 0.5, 16),
    strokeStyle: oneOf(raw.strokeStyle, STROKE_STYLES, 'solid'),
    roughness: clamp(num(raw.roughness, 1), 0, 2),
    opacity: clamp(num(raw.opacity, 100), 0, 100),
    roundness: round ? ('round' as const) : ('sharp' as const),
    seed: num(raw.seed, randomSeed()),
    groupIds: Array.isArray(raw.groupIds) ? raw.groupIds.filter((id): id is string => typeof id === 'string') : [],
  };
}

/**
 * Longest formula source kept from a file or the clipboard. Well above what
 * the engine will typeset, so an over-long formula arrives whole and is
 * reported as such rather than cut into something else.
 */
const MAX_FORMULA_SOURCE = 20_000;

/** A formula from untrusted fields: only its source and font size are kept, its box is re-measured. */
function readFormula(base: ReturnType<typeof readBase>, latex: unknown, fontSize: unknown): FormulaElement | null {
  const source = truncate(str(latex, ''), MAX_FORMULA_SOURCE);
  if (!source.trim()) return null;
  const el: FormulaElement = {
    ...base,
    type: 'formula',
    backgroundColor: 'transparent',
    latex: source,
    fontSize: clamp(num(fontSize, 20), MIN_FONT_SIZE, MAX_FONT_SIZE),
  };
  // Until the engine has loaded, a box it produced earlier is the best size
  // there is: keeping it stops an opened drawing from reflowing twice. It is
  // measured for real as soon as the engine arrives.
  const sized = el.width > 0 && el.height > 0 && el.width < 1e5 && el.height < 1e5;
  return !isFormulaEngineLoaded() && sized ? el : fitFormulaSize(el);
}

function uniqueIds(elements: SceneElement[]): SceneElement[] {
  const seen = new Set<string>();
  return elements.map((el) => {
    if (!seen.has(el.id)) {
      seen.add(el.id);
      return el;
    }
    const id = randomId();
    seen.add(id);
    return { ...el, id };
  });
}

/** Reads saved style preferences, replacing anything missing or invalid with the default. */
export function restoreStyle(value: unknown): CurrentStyle {
  const raw = isRaw(value) ? value : {};
  const d = DEFAULT_STYLE;
  return {
    strokeColor: str(raw.strokeColor, d.strokeColor),
    backgroundColor: str(raw.backgroundColor, d.backgroundColor),
    fillStyle: oneOf(raw.fillStyle, FILL_STYLES, d.fillStyle),
    strokeWidth: clamp(num(raw.strokeWidth, d.strokeWidth), 0.5, 16),
    strokeStyle: oneOf(raw.strokeStyle, STROKE_STYLES, d.strokeStyle),
    roughness: clamp(num(raw.roughness, d.roughness), 0, 2),
    opacity: clamp(num(raw.opacity, d.opacity), 0, 100),
    roundness: oneOf(raw.roundness, ['sharp', 'round'] as const, d.roundness),
    fontSize: clamp(num(raw.fontSize, d.fontSize), MIN_FONT_SIZE, MAX_FONT_SIZE),
    fontFamily: oneOf(raw.fontFamily, FONT_FAMILIES, d.fontFamily),
    textAlign: oneOf(raw.textAlign, TEXT_ALIGNS, d.textAlign),
    startArrowhead: oneOf(raw.startArrowhead, ARROWHEADS, d.startArrowhead),
    endArrowhead: oneOf(raw.endArrowhead, ARROWHEADS, d.endArrowhead),
  };
}

// ------------------------------------------------------------ our own format

function restoreElement(raw: Raw): SceneElement | null {
  const base = readBase(raw, raw.roundness === 'round');
  const textProps = (defaultAlign: TextAlign) => ({
    text: str(raw.text, ''),
    fontSize: clamp(num(raw.fontSize, 20), MIN_FONT_SIZE, MAX_FONT_SIZE),
    fontFamily: oneOf(raw.fontFamily, FONT_FAMILIES, 'hand'),
    textAlign: oneOf(raw.textAlign, TEXT_ALIGNS, defaultAlign),
  });
  switch (raw.type) {
    case 'rectangle':
    case 'diamond':
    case 'ellipse':
      return { ...base, type: raw.type, ...textProps('center') };
    case 'text': {
      const el: TextElement = { ...base, type: 'text', ...textProps('left') };
      return el.text.trim() ? fitTextSize(el) : null;
    }
    case 'formula':
      return readFormula(base, raw.latex, raw.fontSize);
    case 'line':
    case 'arrow': {
      const points = readPoints(raw.points);
      if (points.length < 2) return null;
      const binding = (value: unknown): Binding | null =>
        isRaw(value) && typeof value.elementId === 'string'
          ? { elementId: value.elementId, ax: clamp(num(value.ax, 0.5), 0, 1), ay: clamp(num(value.ay, 0.5), 0, 1) }
          : null;
      const el: LinearElement = {
        ...base,
        angle: 0,
        type: raw.type,
        points: [],
        startArrowhead: oneOf(raw.startArrowhead, ARROWHEADS, 'none'),
        endArrowhead: oneOf(raw.endArrowhead, ARROWHEADS, 'none'),
        startBinding: binding(raw.startBinding),
        endBinding: binding(raw.endBinding),
      };
      return withScenePoints(
        el,
        points.map((p): Pt => [base.x + p[0], base.y + p[1]]),
      );
    }
    case 'freedraw': {
      const points = readPoints(raw.points);
      if (points.length < 1) return null;
      const el: FreedrawElement = {
        ...base,
        type: 'freedraw',
        points,
        pressures: Array.isArray(raw.pressures) ? raw.pressures.map((p) => num(p, 0.5)) : [],
        simulatePressure: raw.simulatePressure !== false,
      };
      return el;
    }
    default:
      return null;
  }
}

/** Reads elements saved in our own format, dropping anything malformed. */
export function restoreElements(value: unknown): SceneElement[] {
  if (!Array.isArray(value)) return [];
  const elements: SceneElement[] = [];
  for (const item of value) {
    const el = isRaw(item) ? restoreElement(item) : null;
    if (el) elements.push(el);
  }
  return uniqueIds(elements);
}

// ---------------------------------------------------------- Excalidraw import

// Excalidraw numbers its fonts; these are the handwritten, sans and mono ones.
const EXCALIDRAW_FONTS: Record<number, FontFamily> = {
  1: 'hand',
  2: 'normal',
  3: 'code',
  5: 'hand',
  6: 'normal',
  7: 'hand',
  8: 'code',
  9: 'normal',
};

function importArrowhead(value: unknown): Arrowhead {
  if (typeof value !== 'string') return 'none';
  if (value.startsWith('triangle')) return 'triangle';
  if (value === 'dot' || value.startsWith('circle')) return 'dot';
  if (value === 'bar') return 'bar';
  return 'arrow';
}

function importTextProps(raw: Raw, text: string) {
  return {
    text,
    fontSize: clamp(num(raw.fontSize, 20), MIN_FONT_SIZE, MAX_FONT_SIZE),
    fontFamily: EXCALIDRAW_FONTS[num(raw.fontFamily, 5)] ?? 'hand',
    textAlign: oneOf(raw.textAlign, TEXT_ALIGNS, 'left'),
  };
}

/**
 * Converts an Excalidraw binding to ours. Newer files store the attachment
 * as a point within the shape, which maps directly. Older ones store a
 * "focus" value instead; for those we aim where the arrow already points, so
 * it keeps its direction when the shape next moves.
 */
function importBinding(raw: unknown, arrow: LinearElement, atStart: boolean, byId: ReadonlyMap<string, SceneElement>): Binding | null {
  if (!isRaw(raw) || typeof raw.elementId !== 'string') return null;
  const target = byId.get(raw.elementId);
  if (!target || !isBindable(target)) return null;
  if (Array.isArray(raw.fixedPoint) && Number.isFinite(raw.fixedPoint[0]) && Number.isFinite(raw.fixedPoint[1])) {
    return { elementId: target.id, ax: clamp(raw.fixedPoint[0], 0, 1), ay: clamp(raw.fixedPoint[1], 0, 1) };
  }
  const pts = scenePoints(arrow);
  const tip = atStart ? pts[0] : pts[pts.length - 1];
  const from = atStart ? pts[1] : pts[pts.length - 2];
  const [cx, cy] = elementCenter(target);
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq > 0) {
    // Closest point to the shape's centre on the arrow's line of travel.
    const t = ((cx - from[0]) * dx + (cy - from[1]) * dy) / lengthSq;
    const fx = from[0] + dx * t;
    const fy = from[1] + dy * t;
    if (isInsideShape(target, fx, fy) && target.width && target.height) {
      const [lx, ly] = toLocal(target, fx, fy);
      return { elementId: target.id, ax: clamp(lx / target.width, 0, 1), ay: clamp(ly / target.height, 0, 1) };
    }
  }
  return { elementId: target.id, ax: 0.5, ay: 0.5 };
}

/**
 * The formula an Excalidraw element stands for, if it is one of ours: we
 * send formulas there as pictures (or text) carrying their source in
 * `customData`, which Excalidraw keeps.
 */
function ownFormula(raw: Raw, box: ReturnType<typeof readBase>): FormulaElement | null {
  const data = isRaw(raw.customData) && isRaw(raw.customData.inkboard) ? raw.customData.inkboard : null;
  if (data?.type !== 'formula') return null;
  return readFormula({ ...box, strokeColor: str(data.strokeColor, '#1e1e1e') }, data.latex, data.fontSize);
}

export interface ImportResult {
  elements: SceneElement[];
  /** Elements of kinds we cannot represent (images, frames, embeds…). */
  skipped: number;
}

/** Converts Excalidraw elements (from its clipboard or a `.excalidraw` file) to ours. */
export function fromExcalidraw(value: unknown): ImportResult {
  const items = Array.isArray(value) ? value.filter((item): item is Raw => isRaw(item) && item.isDeleted !== true) : [];
  const rawById = new Map<unknown, Raw>(items.map((item) => [item.id, item]));

  // Excalidraw keeps a shape's label as a separate text element pointing at
  // its container; we store it on the shape itself.
  const labels = new Map<unknown, Raw>();
  const labelIds = new Set<unknown>();
  for (const item of items) {
    if (item.type !== 'text' || typeof item.containerId !== 'string') continue;
    const container = rawById.get(item.containerId);
    if (container && SHAPE_TYPES.includes(container.type as (typeof SHAPE_TYPES)[number])) {
      labels.set(container.id, item);
      labelIds.add(item.id);
    }
  }

  const elements: SceneElement[] = [];
  const pendingBindings: { id: string; raw: Raw }[] = [];
  let skipped = 0;

  for (const raw of items) {
    if (labelIds.has(raw.id)) continue;
    switch (raw.type) {
      case 'rectangle':
      case 'diamond':
      case 'ellipse': {
        const label = labels.get(raw.id);
        const el: ShapeElement = {
          ...readBase(raw, !!raw.roundness),
          type: raw.type,
          ...(label
            ? importTextProps(label, str(label.originalText, str(label.text, '')))
            : { text: '', fontSize: 20, fontFamily: 'hand' as const, textAlign: 'center' as const }),
          textAlign: 'center',
        };
        elements.push(el);
        break;
      }
      case 'text': {
        const base = readBase(raw, false);
        // A formula of ours that could not travel as a picture went as its source text.
        const formula = ownFormula(raw, base);
        if (formula) {
          elements.push(formula);
          break;
        }
        const el: TextElement = { ...base, type: 'text', backgroundColor: 'transparent', ...importTextProps(raw, str(raw.text, '')) };
        if (!el.text.trim()) break;
        // Our font has different metrics: re-measure, keeping the text
        // anchored where it was horizontally and centred vertically.
        const fitted = fitTextSize(el);
        elements.push({ ...fitted, y: fitted.y + (base.height - fitted.height) / 2 });
        break;
      }
      case 'line':
      case 'arrow': {
        const points = readPoints(raw.points);
        if (points.length < 2) break;
        const x = num(raw.x, 0);
        const y = num(raw.y, 0);
        let scene = points.map((p): Pt => [x + p[0], y + p[1]]);
        const angle = num(raw.angle, 0);
        if (angle) {
          const xs = scene.map((p) => p[0]);
          const ys = scene.map((p) => p[1]);
          const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
          const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
          scene = scene.map((p) => rotatePoint(p[0], p[1], cx, cy, angle));
        }
        const el: LinearElement = {
          ...readBase(raw, !!raw.roundness && raw.elbowed !== true),
          angle: 0,
          backgroundColor: 'transparent',
          type: raw.type,
          points: [],
          startArrowhead: importArrowhead(raw.startArrowhead),
          endArrowhead: importArrowhead(raw.endArrowhead),
          startBinding: null,
          endBinding: null,
        };
        elements.push(withScenePoints(el, scene));
        if (raw.startBinding || raw.endBinding) pendingBindings.push({ id: el.id, raw });
        break;
      }
      case 'freedraw': {
        const points = readPoints(raw.points);
        if (points.length < 1) break;
        const base = readBase(raw, false);
        const el: FreedrawElement = {
          ...base,
          type: 'freedraw',
          backgroundColor: 'transparent',
          points: [],
          pressures: Array.isArray(raw.pressures) ? raw.pressures.map((p) => num(p, 0.5)) : [],
          simulatePressure: raw.simulatePressure !== false,
        };
        const x = num(raw.x, 0);
        const y = num(raw.y, 0);
        elements.push(
          withScenePoints(
            el,
            points.map((p): Pt => [x + p[0], y + p[1]]),
          ),
        );
        break;
      }
      case 'image': {
        // A formula copied from here comes back as its picture, with the source in `customData`.
        const box = readBase(raw, false);
        const el = ownFormula(raw, box);
        if (!el) {
          skipped++;
          break;
        }
        // The picture may have been resized over there: match its height, keep its centre.
        const scale = box.height > 0 && el.height > 0 ? box.height / el.height : 1;
        const sized = fitFormulaSize({ ...el, fontSize: clamp(el.fontSize * scale, MIN_FONT_SIZE, MAX_FONT_SIZE) });
        elements.push({ ...sized, x: box.x + (box.width - sized.width) / 2, y: box.y + (box.height - sized.height) / 2 });
        break;
      }
      default:
        skipped++;
    }
  }

  const unique = uniqueIds(elements);
  if (pendingBindings.length === 0) return { elements: unique, skipped };
  const byId = new Map(unique.map((el) => [el.id, el]));
  const rawByArrow = new Map(pendingBindings.map((p) => [p.id, p.raw]));
  return {
    skipped,
    elements: unique.map((el) => {
      const raw = rawByArrow.get(el.id);
      if (!raw || !isLinear(el)) return el;
      return {
        ...el,
        startBinding: importBinding(raw.startBinding, el, true, byId),
        endBinding: importBinding(raw.endBinding, el, false, byId),
      };
    }),
  };
}

// ---------------------------------------------------------- Excalidraw export

const EXPORT_ARROWHEADS: Record<Arrowhead, string | null> = {
  none: null,
  arrow: 'arrow',
  triangle: 'triangle',
  dot: 'circle',
  bar: 'bar',
};

function exportBase(el: SceneElement) {
  return {
    id: el.id,
    type: el.type,
    x: el.x,
    y: el.y,
    width: el.width,
    height: el.height,
    angle: el.angle,
    strokeColor: el.strokeColor,
    backgroundColor: el.backgroundColor,
    fillStyle: el.fillStyle,
    strokeWidth: el.strokeWidth,
    strokeStyle: el.strokeStyle,
    roughness: el.roughness,
    opacity: el.opacity,
    groupIds: el.groupIds,
    frameId: null,
    index: null,
    roundness: el.roundness === 'round' ? { type: isLinear(el) ? 2 : 3 } : null,
    seed: el.seed,
    version: 1,
    versionNonce: randomSeed(),
    isDeleted: false,
    boundElements: null as { type: string; id: string }[] | null,
    updated: Date.now(),
    link: null,
    locked: false,
  };
}

function exportText(el: TextElement | ShapeElement, text: string, containerId: string | null) {
  return {
    text,
    fontSize: el.fontSize,
    fontFamily: excalidrawFontId(el.fontFamily),
    textAlign: el.textAlign,
    verticalAlign: containerId ? 'middle' : 'top',
    containerId,
    originalText: el.text,
    autoResize: true,
    lineHeight: lineHeightOf(el.fontFamily),
  };
}

/**
 * The formula as an SVG picture, for apps that have no formula element.
 * Drawn at four times the element's size so it stays sharp if the receiver
 * turns it into a bitmap; `null` when the formula cannot be typeset.
 */
function formulaDataUrl(el: FormulaElement): string | null {
  const scale = 4;
  const svg = formulaSvg(el.latex, Math.ceil(el.width * scale), Math.ceil(el.height * scale), el.strokeColor);
  return svg && `data:image/svg+xml;base64,${textToBase64(svg)}`;
}

/**
 * Converts our elements to Excalidraw's format so a copied selection can be
 * pasted there. Arrow attachments are not carried over. Formulas, which
 * Excalidraw has no element for, go as SVG pictures listed in `files`.
 */
export function toExcalidraw(elements: readonly SceneElement[]): { elements: object[]; files: Record<string, object> } {
  const out: object[] = [];
  const files: Record<string, object> = {};
  for (const el of elements) {
    if (isShape(el)) {
      const shape = exportBase(el);
      out.push(shape);
      if (el.text) {
        const layout = labelLayout(el);
        const text = layout.lines.join('\n');
        const { width } = measureText(text, el.fontSize, el.fontFamily);
        const labelId = randomId();
        shape.boundElements = [{ type: 'text', id: labelId }];
        out.push({
          ...exportBase(el),
          id: labelId,
          type: 'text',
          x: el.x + (el.width - width) / 2,
          y: el.y + layout.y,
          width,
          height: layout.height,
          backgroundColor: 'transparent',
          roundness: null,
          ...exportText(el, text, el.id),
        });
      }
    } else if (el.type === 'text') {
      out.push({ ...exportBase(el), ...exportText(el, el.text, null) });
    } else if (el.type === 'formula') {
      // Either way the source travels along, so pasting back here restores the formula.
      const customData = { inkboard: { type: 'formula', latex: el.latex, fontSize: el.fontSize, strokeColor: el.strokeColor } };
      const dataURL = formulaDataUrl(el);
      if (dataURL) {
        // A fresh id per copy: Excalidraw never replaces a file whose id it already has.
        const fileId = randomId();
        files[fileId] = { id: fileId, mimeType: 'image/svg+xml', dataURL, created: Date.now() };
        out.push({ ...exportBase(el), type: 'image', strokeColor: 'transparent', roundness: null, fileId, status: 'saved', scale: [1, 1], crop: null, customData });
      } else {
        // No picture to offer (the formula does not typeset): send the source as text.
        out.push({
          ...exportBase(el),
          type: 'text',
          roundness: null,
          text: el.latex,
          fontSize: el.fontSize,
          fontFamily: excalidrawFontId('code'),
          textAlign: 'left',
          verticalAlign: 'top',
          containerId: null,
          originalText: el.latex,
          autoResize: true,
          lineHeight: lineHeightOf('code'),
          customData,
        });
      }
    } else {
      // Excalidraw expects points relative to the first one.
      const [ox, oy] = el.points[0];
      const shared = {
        ...exportBase(el),
        x: el.x + ox,
        y: el.y + oy,
        points: el.points.map((p) => [p[0] - ox, p[1] - oy]),
        lastCommittedPoint: null,
      };
      if (el.type === 'freedraw') {
        out.push({ ...shared, pressures: el.pressures, simulatePressure: el.simulatePressure });
      } else {
        out.push({
          ...shared,
          startBinding: null,
          endBinding: null,
          startArrowhead: EXPORT_ARROWHEADS[el.startArrowhead],
          endArrowhead: EXPORT_ARROWHEADS[el.endArrowhead],
          elbowed: false,
        });
      }
    }
  }
  return { elements: out, files };
}

// ------------------------------------------------------------------ clipboard

export const CLIPBOARD_TYPE = 'excalidraw/clipboard';

/**
 * Serialises a selection for the clipboard. The payload is a valid
 * Excalidraw clipboard, with our own lossless copy alongside for pasting
 * back into this app.
 */
export function serializeClipboard(elements: readonly SceneElement[]): string {
  return JSON.stringify({ type: CLIPBOARD_TYPE, ...toExcalidraw(elements), inkboard: elements });
}

/** Elements carried by pasted text, or `null` if the text is not a drawing. */
export function parseClipboard(text: string): ImportResult | null {
  if (!text.includes('"elements"')) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRaw(data)) return null;
  if (Array.isArray(data.inkboard)) return { elements: restoreElements(data.inkboard), skipped: 0 };
  if (data.type === 'inkboard') return { elements: restoreElements(data.elements), skipped: 0 };
  if (data.type === CLIPBOARD_TYPE || data.type === 'excalidraw') return fromExcalidraw(data.elements);
  return null;
}
