import rough from 'roughjs';
import type { RoughCanvas } from 'roughjs/bin/canvas';
import { moveElements, rebindArrows } from './bindings';
import { MAX_ZOOM, MIN_ZOOM } from './constants';
import {
  cloneElements,
  commonBounds,
  elementCenter,
  fitFormulaSize,
  fitTextSize,
  growToFitLabel,
  hasFontSize,
  hasText,
  hitTest,
  isAutoSized,
  isLinear,
  isShape,
  newFormula,
  newText,
  translateElement,
} from './elements';
import { FormulaEditor } from './formulaEditor';
import { isFormulaEngineLoaded, loadFormulaEngine } from './formula';
import { parseClipboard, serializeClipboard } from './interop';
import { clamp, rotatePoint } from './math';
import { renderOverlay, renderScene, type OverlayState, type SceneView } from './render';
import { pruneShapeCache, shapeCacheSize } from './shapes';
import { History, Store } from './store';
import { clearTextCaches, lineHeightPx } from './text';
import { TextEditor } from './textEditor';
import type { CurrentStyle, Pt, SceneElement, SceneFile, ToolType } from './types';
import { mapPreserving, randomId, truncate } from './util';

export type ReorderKind = 'front' | 'back' | 'forward' | 'backward';

/** Which style properties mean something for this kind of element. */
export function applicableStyles(el: SceneElement): Record<keyof CurrentStyle, boolean> {
  const shape = isShape(el);
  const linear = isLinear(el);
  return {
    strokeColor: true,
    opacity: true,
    backgroundColor: shape,
    fillStyle: shape,
    strokeWidth: !isAutoSized(el),
    strokeStyle: shape || linear,
    roughness: shape || linear,
    roundness: el.type === 'rectangle' || el.type === 'diamond' || linear,
    fontSize: hasFontSize(el),
    fontFamily: hasText(el),
    textAlign: el.type === 'text',
    startArrowhead: el.type === 'arrow',
    endArrowhead: el.type === 'arrow',
  };
}

/** Applies the parts of a style change that make sense for this kind of element. */
function styleElement(el: SceneElement, patch: Partial<CurrentStyle>): SceneElement {
  const applies = applicableStyles(el);
  const current = el as unknown as Record<string, unknown>;
  const changes: Record<string, unknown> = {};
  for (const key of Object.keys(patch) as (keyof CurrentStyle)[]) {
    if (applies[key] && patch[key] !== undefined && current[key] !== patch[key]) changes[key] = patch[key];
  }
  if (Object.keys(changes).length === 0) return el;
  const next = { ...el, ...changes } as SceneElement;
  if (next.type === 'text') return anchored(el, fitTextSize(next));
  if (next.type === 'formula') return anchored(el, fitFormulaSize(next));
  return isShape(next) ? growToFitLabel(next) : next;
}

/**
 * `after`, a re-measured copy of `before`, moved so that the point the
 * re-measuring kept in place (the edge text is aligned to, the corner of a
 * formula) also stays where it is on the canvas when the element is
 * rotated: it turns about its centre, and that has moved with its size.
 */
function anchored<T extends SceneElement>(before: SceneElement, after: T): T {
  if (!after.angle || (after.width === before.width && after.height === before.height)) return after;
  // The point with the same place in both boxes, as a share of each side.
  const share = (from: number, to: number, sizeFrom: number, sizeTo: number) =>
    sizeFrom === sizeTo ? 0 : (to - from) / (sizeFrom - sizeTo);
  const x = before.x + share(before.x, after.x, before.width, after.width) * before.width;
  const y = before.y + share(before.y, after.y, before.height, after.height) * before.height;
  const [fromX, fromY] = rotatePoint(x, y, ...elementCenter(before), before.angle);
  const [toX, toY] = rotatePoint(x, y, ...elementCenter(after), after.angle);
  return { ...after, x: after.x + fromX - toX, y: after.y + fromY - toY };
}

/**
 * The whiteboard itself: owns the drawing, the canvases it is painted on,
 * and every operation the toolbar, menus and shortcuts can perform on it.
 */
export class Editor {
  readonly store = new Store();
  readonly history = new History(this.store);
  readonly staticCanvas = document.createElement('canvas');
  /** Topmost canvas: draws selection chrome and receives pointer input. */
  readonly overlayCanvas = document.createElement('canvas');
  readonly textEditor: TextEditor;
  readonly formulaEditor: FormulaEditor;

  /** Transient editing chrome, set by the pointer handlers. */
  overlay: OverlayState = { marquee: null, bindTargetId: null };
  /** Elements the eraser has swept over in the current stroke. */
  erasing: ReadonlySet<string> = new Set();
  /** Last pointer position over the canvas in scene coordinates. */
  pointer: Pt | null = null;
  /** Shows a short message to the user; set by the UI layer. */
  notify: (message: string) => void = () => {};

  private readonly ctx: CanvasRenderingContext2D;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private readonly rc: RoughCanvas;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private frameRequested = false;
  private readonly frameListeners = new Set<() => void>();
  private clipboard: string | null = null;
  private formulaEngineRequested = false;

  constructor(readonly stage: HTMLElement) {
    this.staticCanvas.className = 'canvas canvas-static';
    this.overlayCanvas.className = 'canvas canvas-overlay';
    const textLayer = document.createElement('div');
    textLayer.className = 'text-layer';
    stage.append(this.staticCanvas, this.overlayCanvas, textLayer);

    this.ctx = this.staticCanvas.getContext('2d')!;
    this.overlayCtx = this.overlayCanvas.getContext('2d')!;
    this.rc = rough.canvas(this.staticCanvas);
    this.textEditor = new TextEditor(this, textLayer);
    this.formulaEditor = new FormulaEditor(this, textLayer);

    this.store.subscribe(() => this.requestFrame());
    // Whatever way a formula gets into the drawing (opened, pasted, undone back in), have the engine ready for it.
    let checked: readonly SceneElement[] | null = null;
    this.store.subscribe(() => {
      const { elements } = this.store;
      if (elements === checked) return;
      checked = elements;
      if (elements.some((el) => el.type === 'formula')) this.ensureFormulaEngine();
    });
    new ResizeObserver(() => this.resize()).observe(stage);
    this.resize();
  }

  // ------------------------------------------------------------- rendering

  private resize(): void {
    this.width = this.stage.clientWidth;
    this.height = this.stage.clientHeight;
    this.dpr = window.devicePixelRatio || 1;
    for (const canvas of [this.staticCanvas, this.overlayCanvas]) {
      canvas.width = Math.round(this.width * this.dpr);
      canvas.height = Math.round(this.height * this.dpr);
    }
    // Resizing a canvas clears it, so repaint now rather than a frame later.
    this.render();
  }

  /** Schedules a repaint; many calls in one frame paint once. */
  requestFrame(): void {
    if (this.frameRequested) return;
    this.frameRequested = true;
    requestAnimationFrame(() => {
      this.frameRequested = false;
      this.render();
      for (const listener of this.frameListeners) listener();
    });
  }

  /** Runs `listener` after each repaint, for UI that mirrors editor state. */
  onFrame(listener: () => void): void {
    this.frameListeners.add(listener);
  }

  private render(): void {
    const { app, elements } = this.store;
    const view = this.view();
    renderScene(this.ctx, this.rc, elements, view, {
      background: app.viewBackgroundColor,
      grid: app.gridEnabled,
      editingId: app.editingId,
      erasing: this.erasing,
    });
    renderOverlay(this.overlayCtx, this.store, view, this.overlay);
    if (shapeCacheSize() > elements.length * 2 + 200) pruneShapeCache(new Set(elements.map((el) => el.id)));
  }

  setOverlay(patch: Partial<OverlayState>): void {
    this.overlay = { ...this.overlay, ...patch };
    this.requestFrame();
  }

  setErasing(ids: ReadonlySet<string>): void {
    this.erasing = ids;
    this.requestFrame();
  }

  setCursor(cursor: string): void {
    this.overlayCanvas.style.cursor = cursor;
  }

  // ------------------------------------------------------------- viewport

  view(): SceneView {
    const { scrollX, scrollY, zoom } = this.store.app;
    return { width: this.width, height: this.height, dpr: this.dpr, scrollX, scrollY, zoom };
  }

  /** Converts a pointer event position to scene coordinates. */
  toScene(clientX: number, clientY: number): Pt {
    const rect = this.overlayCanvas.getBoundingClientRect();
    const { scrollX, scrollY, zoom } = this.store.app;
    return [(clientX - rect.left) / zoom - scrollX, (clientY - rect.top) / zoom - scrollY];
  }

  private viewCenter(): Pt {
    const { scrollX, scrollY, zoom } = this.store.app;
    return [this.width / 2 / zoom - scrollX, this.height / 2 / zoom - scrollY];
  }

  /** Sets the zoom, keeping the scene point under screen position `(sx, sy)` in place. */
  zoomTo(zoom: number, sx = this.width / 2, sy = this.height / 2): void {
    const { scrollX, scrollY, zoom: old } = this.store.app;
    const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    if (next === old) return;
    this.store.setApp({
      zoom: next,
      scrollX: scrollX + sx / next - sx / old,
      scrollY: scrollY + sy / next - sy / old,
    });
  }

  zoomIn(): void {
    this.zoomTo(Math.round((this.store.app.zoom + 0.1) * 10) / 10);
  }

  zoomOut(): void {
    this.zoomTo(Math.round((this.store.app.zoom - 0.1) * 10) / 10);
  }

  /** Fits the selection, or everything, in the viewport. */
  zoomToFit(): void {
    const selected = this.store.selected();
    const elements = selected.length ? selected : this.store.elements;
    if (elements.length === 0) {
      this.store.setApp({ zoom: 1, scrollX: 0, scrollY: 0 });
      return;
    }
    const [x1, y1, x2, y2] = commonBounds(elements);
    const margin = 80;
    const zoom = clamp(
      Math.min((this.width - margin * 2) / Math.max(x2 - x1, 1), (this.height - margin * 2) / Math.max(y2 - y1, 1)),
      MIN_ZOOM,
      1,
    );
    this.store.setApp({
      zoom,
      scrollX: this.width / 2 / zoom - (x1 + x2) / 2,
      scrollY: this.height / 2 / zoom - (y1 + y2) / 2,
    });
  }

  // ---------------------------------------------------------------- tools

  /** Gives the keyboard back to the text or formula being edited. False if nothing is. */
  resumeEditing(): boolean {
    return this.textEditor.focus() || this.formulaEditor.focus();
  }

  /** Whether `target` is the box the text or formula being edited is typed into. */
  isEditingBox(target: EventTarget | null): boolean {
    return this.textEditor.owns(target) || this.formulaEditor.owns(target);
  }

  /** Commits whatever is being typed into a text box or formula box. */
  finishEditing(): void {
    this.textEditor.finish();
    this.formulaEditor.finish();
  }

  setTool(tool: ToolType): void {
    this.finishEditing();
    if (tool === 'formula') this.ensureFormulaEngine();
    const keepSelection = tool === 'selection' || tool === 'hand';
    this.store.setApp(keepSelection ? { tool } : { tool, selectedIds: new Set() });
  }

  /** Records the current drawing as one undo step. */
  commit(): void {
    this.history.record();
  }

  /**
   * Records a style change as an undo step. One made while text is being typed
   * belongs to that edit, which is recorded when it ends: a step of its own
   * could be undone to a text that is still empty.
   */
  commitStyle(): void {
    if (!this.store.app.editingId) this.commit();
  }

  undo(): void {
    this.finishEditing();
    this.history.undo();
  }

  redo(): void {
    this.finishEditing();
    this.history.redo();
  }

  // ------------------------------------------------------------ selection

  /** Topmost element under a scene point. */
  elementAt(x: number, y: number): SceneElement | null {
    const { elements, app } = this.store;
    const tolerance = 8 / app.zoom;
    for (let i = elements.length - 1; i >= 0; i--) {
      if (hitTest(elements[i], x, y, tolerance)) return elements[i];
    }
    return null;
  }

  /** Ids that are selected together with `el`: its outermost group, or just itself. */
  groupMembers(el: SceneElement): string[] {
    const groupId = el.groupIds[el.groupIds.length - 1];
    if (!groupId) return [el.id];
    return this.store.elements.filter((other) => other.groupIds.includes(groupId)).map((other) => other.id);
  }

  /** Extends a set of ids so that groups are always selected whole. */
  expandToGroups(ids: Iterable<string>): Set<string> {
    const expanded = new Set<string>();
    for (const id of ids) {
      if (expanded.has(id)) continue;
      const el = this.store.get(id);
      if (el) for (const member of this.groupMembers(el)) expanded.add(member);
    }
    return expanded;
  }

  selectAll(): void {
    this.finishEditing();
    this.store.setApp({ tool: 'selection', selectedIds: new Set(this.store.elements.map((el) => el.id)) });
  }

  // -------------------------------------------------------------- editing

  /** Adds elements on top of the drawing and selects them. */
  insert(elements: readonly SceneElement[]): void {
    if (elements.length === 0) return;
    this.store.setElements([...this.store.elements, ...elements]);
    this.store.select(elements.map((el) => el.id));
    this.commit();
  }

  removeElements(ids: ReadonlySet<string>): void {
    if (ids.size === 0) return;
    const { store } = this;
    // Rebinding detaches arrows from shapes that no longer exist.
    store.setElements(rebindArrows(store.elements.filter((el) => !ids.has(el.id))));
    store.select([...store.app.selectedIds].filter((id) => !ids.has(id)));
    this.commit();
  }

  deleteSelected(): void {
    this.removeElements(this.store.app.selectedIds);
  }

  duplicateSelected(): void {
    const selected = this.store.selected();
    this.insert(cloneElements(selected).map((el) => translateElement(el, 12, 12)));
  }

  /** Moves the selection by a fixed amount, e.g. for the arrow keys. */
  nudge(dx: number, dy: number): void {
    const selected = this.store.selected();
    if (selected.length === 0) return;
    const originals = new Map(selected.map((el) => [el.id, el]));
    this.store.setElements(moveElements(this.store.elements, originals, dx, dy));
    this.commit();
  }

  /** Elements a style change applies to: the text being edited, else the selection. */
  styleTargets(): SceneElement[] {
    const editing = this.store.app.editingId ? this.store.get(this.store.app.editingId) : undefined;
    return editing ? [editing] : this.store.selected();
  }

  /** Applies a style change to the selection and makes it the default for new elements. */
  applyStyle(patch: Partial<CurrentStyle>, record = true): void {
    const { store } = this;
    store.setApp({ current: { ...store.app.current, ...patch } });
    const ids = new Set(this.styleTargets().map((el) => el.id));
    if (ids.size === 0) return;
    const styled = mapPreserving(store.elements, (el) => (ids.has(el.id) ? styleElement(el, patch) : el));
    store.setElements(rebindArrows(styled));
    if (record) this.commitStyle();
  }

  get canGroup(): boolean {
    const selected = this.store.selected();
    if (selected.length < 2) return false;
    // Already exactly one group: grouping again would do nothing useful.
    const outer = selected[0].groupIds[selected[0].groupIds.length - 1];
    return !outer || !selected.every((el) => el.groupIds[el.groupIds.length - 1] === outer);
  }

  get canUngroup(): boolean {
    return this.store.selected().some((el) => el.groupIds.length > 0);
  }

  group(): void {
    if (!this.canGroup) return;
    const { store } = this;
    const ids = store.app.selectedIds;
    const groupId = randomId();
    store.setElements(
      store.elements.map((el) => (ids.has(el.id) ? { ...el, groupIds: [...el.groupIds, groupId] } : el)),
    );
    this.commit();
  }

  ungroup(): void {
    const { store } = this;
    const ids = store.app.selectedIds;
    store.setElements(
      mapPreserving(store.elements, (el) =>
        ids.has(el.id) && el.groupIds.length ? { ...el, groupIds: el.groupIds.slice(0, -1) } : el,
      ),
    );
    this.commit();
  }

  /** Changes the stacking order of the selection. */
  reorder(kind: ReorderKind): void {
    const { store } = this;
    const ids = store.app.selectedIds;
    if (ids.size === 0) return;
    let next = [...store.elements];
    const isSelected = (el: SceneElement) => ids.has(el.id);
    if (kind === 'front') {
      next = [...next.filter((el) => !isSelected(el)), ...next.filter(isSelected)];
    } else if (kind === 'back') {
      next = [...next.filter(isSelected), ...next.filter((el) => !isSelected(el))];
    } else if (kind === 'forward') {
      for (let i = next.length - 2; i >= 0; i--) {
        if (isSelected(next[i]) && !isSelected(next[i + 1])) [next[i], next[i + 1]] = [next[i + 1], next[i]];
      }
    } else {
      for (let i = 1; i < next.length; i++) {
        if (isSelected(next[i]) && !isSelected(next[i - 1])) [next[i], next[i - 1]] = [next[i - 1], next[i]];
      }
    }
    store.setElements(next);
    this.commit();
  }

  // ----------------------------------------------------------------- text

  /**
   * Re-measures elements whose size depends on something that has just
   * finished loading. Not the user's doing, so not an undo step.
   */
  private refit(fit: (el: SceneElement) => SceneElement): void {
    const { store } = this;
    const before = store.elements;
    const refitted = mapPreserving(before, fit);
    if (refitted !== before) {
      this.untracked(() => {
        store.setElements(rebindArrows(refitted));
        this.history.amend(before, store.elements);
      });
    }
    this.requestFrame();
  }

  /**
   * Wraps a change that is not the user's doing, so whoever saves the
   * drawing can tell it apart from an edit. Set by the workspace wiring.
   */
  untracked: (change: () => void) => void = (change) => change();

  /** Re-measures all text. Called when fonts arrive: text measured before then was sized with a fallback font. */
  refitText(): void {
    clearTextCaches();
    this.refit((el) => (el.type === 'text' ? fitTextSize(el) : el));
  }

  /**
   * Starts loading the formula engine unless it is loaded or on its way. It
   * is a large piece of code, fetched only once a drawing has a formula or
   * the formula tool is picked. Formulas drawn before it arrives show their
   * source, and are typeset when it does.
   */
  ensureFormulaEngine(): void {
    if (this.formulaEngineRequested || isFormulaEngineLoaded()) return;
    this.formulaEngineRequested = true;
    loadFormulaEngine().then(
      () => this.refit((el) => (el.type === 'formula' ? fitFormulaSize(el) : el)),
      () => {
        // Allow another attempt the next time a formula is needed.
        this.formulaEngineRequested = false;
        this.notify('公式引擎加载失败，公式暂时显示为源码');
      },
    );
  }

  editText(id: string, selectAll = false): void {
    this.finishEditing();
    this.store.setApp({ tool: this.store.app.toolLocked ? this.store.app.tool : 'selection' });
    if (this.store.get(id)?.type === 'formula') this.formulaEditor.start(id);
    else this.textEditor.start(id, selectAll);
  }

  /** Starts a new text element with its first line centred on `y`. */
  createTextAt(x: number, y: number): void {
    const { store } = this;
    const { current } = store.app;
    const el = newText(x, y - lineHeightPx(current.fontSize, current.fontFamily) / 2, current);
    store.setElements([...store.elements, el]);
    this.editText(el.id);
  }

  /** Starts a new formula centred vertically on `y`, with its source box open. */
  createFormulaAt(x: number, y: number): void {
    const { store } = this;
    const el = newFormula(x, y, store.app.current);
    store.setElements([...store.elements, { ...el, y: y - el.height / 2 }]);
    this.editText(el.id);
  }

  // ------------------------------------------------------------ clipboard

  /** Serialises the selection for the clipboard; `null` if nothing is selected. */
  copySelection(): string | null {
    const selected = this.store.selected();
    if (selected.length === 0) return null;
    this.clipboard = serializeClipboard(selected);
    return this.clipboard;
  }

  cutSelection(): string | null {
    const text = this.copySelection();
    if (text) this.deleteSelected();
    return text;
  }

  get hasClipboard(): boolean {
    return this.clipboard !== null;
  }

  /**
   * Pastes clipboard text centred on the pointer. Drawings (ours or
   * Excalidraw's) are pasted as elements; any other text becomes a text
   * element. Without `text`, pastes what was last copied in this app.
   */
  paste(text: string | null = this.clipboard): void {
    if (!text) return;
    this.finishEditing();
    const { store } = this;
    const parsed = parseClipboard(text);
    let elements: SceneElement[];
    if (parsed) {
      elements = parsed.elements;
      if (parsed.skipped) this.notify(`已忽略 ${parsed.skipped} 个暂不支持的元素（图片、框架等）`);
      if (elements.length === 0) {
        if (!parsed.skipped) this.notify('剪贴板里没有可粘贴的图形');
        return;
      }
    } else {
      const plain = truncate(text.replace(/\r\n?/g, '\n').trim(), 20000);
      if (!plain) return;
      // Text that is one piece of delimited LaTeX math, as copied from a paper or a chat, is meant as a formula.
      const math = /^(?:\$\$([\s\S]+)\$\$|\\\[([\s\S]+)\\\]|\\\(([\s\S]+)\\\)|\$([^$\n]+)\$)$/.exec(plain);
      const latex = math?.slice(1).find((group) => group !== undefined)?.trim();
      elements = [latex ? newFormula(0, 0, store.app.current, latex) : newText(0, 0, store.app.current, plain)];
    }
    const [x1, y1, x2, y2] = commonBounds(elements);
    const [cx, cy] = this.pointer ?? this.viewCenter();
    const placed = cloneElements(elements).map((el) => translateElement(el, cx - (x1 + x2) / 2, cy - (y1 + y2) / 2));
    store.setApp({ tool: 'selection' });
    this.insert(placed);
  }

  // ---------------------------------------------------------------- scene

  sceneFile(): SceneFile {
    const { app, elements } = this.store;
    return {
      type: 'inkboard',
      version: elements.some((el) => el.type === 'formula') ? 2 : 1,
      elements: [...elements],
      appState: { viewBackgroundColor: app.viewBackgroundColor, gridEnabled: app.gridEnabled },
    };
  }

  /** Replaces the whole drawing, clearing selection and undo history. */
  loadScene(elements: readonly SceneElement[], options: { fileName?: string | null; background?: string; grid?: boolean } = {}): void {
    this.finishEditing();
    const { store } = this;
    store.setElements(elements);
    store.setApp({
      tool: 'selection',
      selectedIds: new Set(),
      editingId: null,
      fileName: options.fileName ?? null,
      viewBackgroundColor: options.background ?? store.app.viewBackgroundColor,
      gridEnabled: options.grid ?? store.app.gridEnabled,
    });
    this.history.reset();
    this.zoomToFit();
  }
}
