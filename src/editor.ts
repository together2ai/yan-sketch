import rough from 'roughjs';
import type { RoughCanvas } from 'roughjs/bin/canvas';
import { moveElements, rebindArrows } from './bindings';
import {
  boardStyleDefaults,
  boardStyleOf,
  boardStylePatch,
  showsCodeFont,
  type BoardStyle,
} from './boardStyle';
import { MAX_MARKDOWN_LENGTH, MAX_ZOOM, MIN_ZOOM } from './constants';
import {
  cloneElements,
  commonBounds,
  elementCenter,
  fitFormulaSize,
  fitMarkdownSize,
  fitTextSize,
  growToFitLabel,
  hasFontSize,
  hasText,
  hitTest,
  isAutoSized,
  isLinear,
  isShape,
  newFormula,
  newImage,
  newMarkdown,
  newText,
  sceneVersionOf,
  translateElement,
} from './elements';
import { FormulaEditor } from './formulaEditor';
import { isFormulaEngineLoaded, loadFormulaEngine } from './formula';
import { parseClipboard, serializeClipboard } from './interop';
import { looksLikeMarkdown, mathSource } from './markdown';
import { MarkdownEditor } from './markdownEditor';
import { markdownHasMath } from './markdownLayout';
import { clamp, rotatePoint } from './math';
import { canvasCodec, settleAgain, settlePictures, type SettleOptions, type SettledImport } from './pictureIntake';
import {
  MAX_CLIPBOARD_PICTURE_CHARS,
  NO_FILES,
  PictureStore,
  SMALL_LIMITS,
  budgetText,
  layoutPictures,
  pictureIds,
  type PictureCodec,
  type PictureLimits,
  type PictureRecord,
  type PreparedPicture,
  type SceneFiles,
} from './pictures';
import { PictureView } from './pictureView';
import { renderOverlay, renderScene, type OverlayState, type SceneView } from './render';
import { pruneShapeCache, shapeCacheSize } from './shapes';
import { History, Store } from './store';
import { clearTextCaches, lineHeightPx } from './text';
import { TextEditor } from './textEditor';
import type { CurrentStyle, Pt, SceneElement, SceneFile, ToolType } from './types';
import { mapPreserving, randomId, truncate } from './util';

export type ReorderKind = 'front' | 'back' | 'forward' | 'backward';

/** How far apart, in scene pixels, notes put on the drawing together are set down. */
const NOTE_STAGGER = 32;

/** The part of the style of new elements that a look of the whole drawing decides. */
type LookDefaults = Pick<CurrentStyle, 'roughness' | 'fontFamily'>;

function lookDefaults(current: CurrentStyle): LookDefaults {
  return { roughness: current.roughness, fontFamily: current.fontFamily };
}

/** Which style properties mean something for this kind of element. */
export function applicableStyles(el: SceneElement): Record<keyof CurrentStyle, boolean> {
  const shape = isShape(el);
  const linear = isLinear(el);
  // A Markdown note is a document of its own, in its own colours and lines: of the styles
  // of a drawing only the size of its text and its opacity mean something to it.
  const note = el.type === 'markdown';
  // A picture shows what its bytes say: of the styles only its opacity means something to it.
  const picture = el.type === 'image';
  return {
    strokeColor: !note && !picture,
    opacity: true,
    backgroundColor: shape,
    fillStyle: shape,
    strokeWidth: !isAutoSized(el) && !note && !picture,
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
  if (next.type === 'markdown') return fitMarkdownSize(next);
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

/** Whether an element is typeset by the formula engine: a formula, and a note with math in it. */
function needsFormulaEngine(el: SceneElement): boolean {
  return el.type === 'formula' || (el.type === 'markdown' && markdownHasMath(el.source));
}

/** How often it is looked whether a pointer gesture is over, for what waits for that: nobody is told when it ends. */
const IDLE_CHECK_MS = 100;

/** Why something failed, in its own words, for a message. */
function reasonOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return typeof error === 'string' && error !== '' ? error : '未知错误';
}

/**
 * The whiteboard itself: owns the drawing, the canvases it is painted on,
 * and every operation the toolbar, menus and shortcuts can perform on it.
 */
export class Editor {
  readonly store = new Store();
  readonly history = new History(this.store);
  /** The bytes of the drawing's pictures, kept beside it. */
  readonly pictures = new PictureStore();
  /** Those pictures as they are painted. */
  readonly pictureView = new PictureView(this.pictures);
  /** How large a picture, and all pictures of a board together, may be here. Set at start. */
  pictureLimits: PictureLimits = SMALL_LIMITS;
  /** What decodes and re-encodes pictures taken in; `null`: the browser's. A seam for tests. */
  pictureCodec: PictureCodec | null = null;
  /** Counts the drawings put on screen: what was begun for one board (a picture being read) is not finished on another. */
  sceneEpoch = 0;
  readonly staticCanvas = document.createElement('canvas');
  /** Topmost canvas: draws selection chrome and receives pointer input. */
  readonly overlayCanvas = document.createElement('canvas');
  readonly textEditor: TextEditor;
  readonly formulaEditor: FormulaEditor;
  readonly markdownEditor: MarkdownEditor;

  /** Transient editing chrome, set by the pointer handlers. */
  overlay: OverlayState = { marquee: null, bindTargetId: null };
  /** Elements the eraser has swept over in the current stroke. */
  erasing: ReadonlySet<string> = new Set();
  /** Last pointer position over the canvas in scene coordinates. */
  pointer: Pt | null = null;
  /** A pointer gesture is under way: set by the pointer controller from press to release. */
  gesture = false;
  /**
   * Shows a short message to the user; set by the UI layer. A `remark` is
   * one that gives way to any message already showing.
   */
  notify: (message: string, remark?: boolean) => void = () => {};

  private readonly ctx: CanvasRenderingContext2D;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private readonly rc: RoughCanvas;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private frameRequested = false;
  private readonly frameListeners = new Set<() => void>();
  private clipboard: string | null = null;
  /** The pictures of what was last copied here: a copy whose bytes the clipboard did not take is still pasted in this window. */
  private clipboardFiles = new Map<string, PictureRecord>();
  private formulaEngineRequested = false;
  /** Where the stage's left edge is in the window, once the view is held to it (see `holdInWindow`). */
  private stageLeft: number | null = null;
  /**
   * What each switch of the drawing's look did to the style of new elements,
   * by the drawing the switch produced. The history holds drawings only;
   * with this, undoing or redoing a switch also puts that style back.
   */
  private readonly lookSteps = new WeakMap<readonly SceneElement[], { before: LookDefaults; after: LookDefaults }>();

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
    this.markdownEditor = new MarkdownEditor(this, textLayer);

    this.store.subscribe(() => this.requestFrame());
    // A picture's bytes arrive, or it is decoded, without the drawing changing.
    this.pictures.onChange = this.pictureView.onReady = () => this.requestFrame();
    // Whatever way a formula gets into the drawing (opened, pasted, undone back in, written into a note), have the
    // engine ready for it.
    let checked: readonly SceneElement[] | null = null;
    this.store.subscribe(() => {
      const { elements } = this.store;
      if (elements === checked) return;
      checked = elements;
      // Nothing is looked for once the engine is there: a note would be asked at every change of the drawing.
      if (!isFormulaEngineLoaded() && elements.some(needsFormulaEngine)) this.ensureFormulaEngine();
    });
    new ResizeObserver(() => this.resize()).observe(stage);
    this.resize();
  }

  // ------------------------------------------------------------- rendering

  private resize(): void {
    if (this.stageLeft !== null) {
      // The sidebar takes its room from the left of the stage: when it
      // opens, closes or is dragged wider, the stage's left edge moves. The
      // drawing stays where it is in the window, so the view scrolls by as much.
      const left = this.stage.getBoundingClientRect().left;
      if (left !== this.stageLeft) {
        const { scrollX, zoom } = this.store.app;
        this.store.setApp({ scrollX: scrollX - (left - this.stageLeft) / zoom });
        this.stageLeft = left;
      }
    }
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

  /**
   * From now on, keeps the drawing where it is in the window when the
   * stage moves under it. Called once the app has laid itself out and the
   * first drawing is on show with its saved view: until then the stage is
   * still finding its place, and that must not move the view.
   */
  holdInWindow(): void {
    this.stageLeft = this.stage.getBoundingClientRect().left;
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
      dark: app.theme === 'dark',
      pictures: this.pictureView,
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

  /** Gives the keyboard back to the text, formula or note being edited. False if nothing is. */
  resumeEditing(): boolean {
    return this.textEditor.focus() || this.formulaEditor.focus() || this.markdownEditor.focus();
  }

  /** Whether `target` is the box the text, formula or note being edited is typed into. */
  isEditingBox(target: EventTarget | null): boolean {
    return this.textEditor.owns(target) || this.formulaEditor.owns(target) || this.markdownEditor.owns(target);
  }

  /** Commits whatever is being typed into a text box, a formula box or a note's source. */
  finishEditing(): void {
    this.textEditor.finish();
    this.formulaEditor.finish();
    this.markdownEditor.finish();
  }

  /**
   * Whether the user is in the middle of something that must not be ended
   * for them: typing into a text box, a formula box or a note's source, or
   * a pointer gesture.
   */
  get busy(): boolean {
    return this.store.app.editingId !== null || this.gesture;
  }

  /**
   * Resolves once the user is seen to be in the middle of nothing (`busy`).
   * For what is ready only after a wait, a picture read from a file: put
   * on the drawing at once it would close the box being typed into, so
   * that the next keys run shortcuts, and make an undo step of half a
   * stroke. Something else may have been begun by the time the caller
   * runs: it asks `busy` again.
   */
  whenIdle(): Promise<void> {
    return new Promise((resolve) => {
      let timer = 0;
      const check = (): void => {
        if (this.busy) return;
        unsubscribe();
        window.clearInterval(timer);
        resolve();
      };
      // An edit ends with a change of the store. A gesture just ends: for that it is looked now and then.
      const unsubscribe = this.store.subscribe(check);
      timer = window.setInterval(check, IDLE_CHECK_MS);
      check();
    });
  }

  /**
   * Has the drawing hold what is being typed, for saving it. A text or a
   * formula box is closed for that, as by `finishEditing`. A note's source is
   * in the drawing at every key: its panel stays open, and saving in the
   * middle of writing is no end to the writing.
   */
  prepareToSave(): void {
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
    // What is being typed is in the drawing before it is a step: a note or a text just begun, say.
    const begun = !this.history.settled;
    const { latest } = this.history;
    this.finishEditing();
    // Ending the edit took that away again without a step (it was still empty): that was
    // the undo. Going on would take back the step before it as well.
    if (begun && this.history.latest === latest) return;
    const undone = this.history.undo();
    if (!undone) return;
    const look = this.lookSteps.get(undone);
    if (look) this.setLookDefaults(look.before);
    this.refitRestored();
  }

  redo(): void {
    this.finishEditing();
    const redone = this.history.redo();
    if (!redone) return;
    const look = this.lookSteps.get(redone);
    if (look) this.setLookDefaults(look.after);
    this.refitRestored();
  }

  private setLookDefaults(look: LookDefaults): void {
    this.store.setApp({ current: { ...this.store.app.current, ...look } });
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

  /** The look the drawing has as a whole, sketched or clean; `null` when it mixes both. */
  boardStyle(): BoardStyle | null {
    return boardStyleOf(this.store.elements, this.store.app.current);
  }

  /**
   * Gives the whole drawing one look, and makes it the look of what is drawn
   * next. Whatever is selected, every element changes: this is the drawing's
   * style, not the selection's. One undo step.
   */
  setBoardStyle(style: BoardStyle): void {
    this.finishEditing();
    const { store } = this;
    const before = store.elements;
    const was = store.app.current;
    store.setApp({ current: { ...was, ...boardStyleDefaults(style, was) } });
    const restyled = mapPreserving(before, (el) => styleElement(el, boardStylePatch(el, style)));
    if (restyled !== before) {
      store.setElements(rebindArrows(restyled));
      this.commit();
      this.lookSteps.set(store.elements, { before: lookDefaults(was), after: lookDefaults(store.app.current) });
    }
    // Said rather than left to be wondered about: such text looks the same after the switch.
    // As a remark only: a formula left with a mistake has just said so, however its box was closed.
    if (store.elements.some(showsCodeFont)) this.notify('等宽字体的文字保持不变', true);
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
        this.amendHistory(before);
      });
    }
    this.requestFrame();
  }

  /**
   * Has the drawing as it is now take the place of `before` in the history,
   * where `before` is its latest state: the change is no step of its own, and
   * is not lost by undoing back to this point.
   */
  private amendHistory(before: readonly SceneElement[]): void {
    if (!this.history.amend(before, this.store.elements)) return;
    const look = this.lookSteps.get(before);
    if (look) this.lookSteps.set(this.store.elements, look);
  }

  /**
   * Text sized as it measures now, kept where it is: the edge it is aligned
   * to stays put, also when the text is rotated.
   */
  private fitText = (el: SceneElement): SceneElement => (el.type === 'text' ? anchored(el, fitTextSize(el)) : el);

  /**
   * Re-measures the text and the notes of a drawing the history has just
   * brought back. Text may have been measured with a fallback font, and a
   * note with math before the formula engine was there, and no longer been
   * the latest state when the font or the engine arrived, so that nothing
   * corrected it.
   */
  private refitRestored(): void {
    this.refit((el) => (el.type === 'markdown' ? fitMarkdownSize(el) : this.fitText(el)));
  }

  /**
   * Wraps a change that is not the user's doing, so whoever saves the
   * drawing can tell it apart from an edit. Set by the workspace wiring.
   */
  untracked: (change: () => void) => void = (change) => change();

  /** Re-measures all text. Called when fonts arrive: text measured before then was sized with a fallback font. */
  refitText(): void {
    clearTextCaches();
    this.refit(this.fitText);
  }

  /**
   * Starts loading the formula engine unless it is loaded or on its way. It
   * is a large piece of code, fetched only once a drawing has a formula, a
   * note has math in it, or the formula tool is picked. Formulas drawn
   * before it arrives show their source, in a note too, and are typeset
   * when it does: a note with math is then as tall as its formulas make it.
   */
  ensureFormulaEngine(): void {
    if (this.formulaEngineRequested || isFormulaEngineLoaded()) return;
    this.formulaEngineRequested = true;
    loadFormulaEngine().then(
      () => this.refit((el) => (el.type === 'formula' ? fitFormulaSize(el) : el.type === 'markdown' ? fitMarkdownSize(el) : el)),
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
    const type = this.store.get(id)?.type;
    if (type === 'formula') this.formulaEditor.start(id);
    else if (type === 'markdown') this.markdownEditor.start(id);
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

  /** Starts a new Markdown note with its top-left corner at `(x, y)`, its source panel open. */
  createMarkdownAt(x: number, y: number): void {
    const { store } = this;
    const el = newMarkdown(x, y, store.app.current);
    store.setElements([...store.elements, el]);
    this.editText(el.id);
  }

  /**
   * Puts each of `sources` on the drawing as a Markdown note and selects
   * them: `.md` files dropped on the canvas. The first is centred on `at`
   * (a scene point) or on the pointer, each next one set down a little
   * further on. One undo step. Blank sources add nothing; one longer than a
   * note can be is cut. Returns how many notes were added and whether any
   * was cut.
   */
  insertMarkdown(sources: readonly string[], at: Pt | null = null): { added: number; cut: boolean } {
    const texts = sources.map((source) => source.replace(/\r\n?/g, '\n').trim()).filter((text) => text !== '');
    if (texts.length === 0) return { added: 0, cut: false };
    this.finishEditing();
    const [cx, cy] = at ?? this.pointer ?? this.viewCenter();
    const placed = texts.map((text, i) => {
      const el = newMarkdown(0, 0, this.store.app.current, truncate(text, MAX_MARKDOWN_LENGTH));
      return translateElement(el, cx + i * NOTE_STAGGER - el.width / 2, cy + i * NOTE_STAGGER - el.height / 2);
    });
    this.store.setApp({ tool: 'selection' });
    this.insert(placed);
    return { added: placed.length, cut: texts.some((text) => text.length > MAX_MARKDOWN_LENGTH) };
  }

  /**
   * Puts pictures on the drawing and selects them: files chosen, pasted or
   * dropped. Their bytes go into the table first, then one element each,
   * laid out together around `at` (a scene point) or the middle of the view.
   * One undo step.
   */
  insertPictures(pictures: readonly PreparedPicture[], at: Pt | null): void {
    if (pictures.length === 0) return;
    this.finishEditing();
    for (const { id, record, spooled } of pictures) this.pictures.add(id, record, spooled);
    const { store } = this;
    const { zoom } = store.app;
    const boxes = layoutPictures(pictures, this.width / zoom, this.height / zoom);
    const [cx, cy] = at ?? this.viewCenter();
    const placed = pictures.map(({ id }, i) => newImage(id, cx + boxes[i].x, cy + boxes[i].y, boxes[i].width, boxes[i].height));
    store.setApp({ tool: 'selection' });
    this.insert(placed);
    // Pictures deleted long ago stay for undo to find. Well past what a board may hold, those nothing can bring back go.
    if (this.pictures.totalChars() > 1.5 * this.pictureLimits.boardChars) {
      const live = new Set(pictureIds(store.elements));
      for (const drawing of this.history.snapshots()) for (const id of pictureIds(drawing)) live.add(id);
      this.pictures.prune(live);
    }
  }

  // ------------------------------------------------------------ clipboard

  /**
   * Serialises the selection for the clipboard; `null` if nothing is
   * selected. The bytes of its pictures go along, once each, unless they
   * are more than a clipboard takes: then they are only kept here.
   */
  copySelection(): string | null {
    const selected = this.store.selected();
    if (selected.length === 0) return null;
    const records = new Map<string, PictureRecord>();
    let chars = 0;
    for (const id of pictureIds(selected)) {
      const record = this.pictures.record(id);
      if (!record) continue;
      records.set(id, record);
      chars += record.dataURL.length;
    }
    this.clipboardFiles = records;
    const carried = chars <= MAX_CLIPBOARD_PICTURE_CHARS;
    if (!carried) this.notify('图片较大，剪贴板里没有带上图片数据：只能在当前窗口内粘贴', true);
    this.clipboard = serializeClipboard(selected, carried ? (id) => records.get(id) : undefined);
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
   * Excalidraw's) are pasted as elements, with the pictures they show; any
   * other text becomes a text element. Without `text`, pastes what was last
   * copied in this app.
   */
  paste(text: string | null = this.clipboard): void {
    if (!text) return;
    this.finishEditing();
    const at = this.pointer ?? this.viewCenter();
    const parsed = parseClipboard(text, this.pictureLimits);
    if (parsed) {
      const limits = this.pictureLimits;
      const epoch = this.sceneEpoch;
      /** How the pictures of the paste are seen to on the board as it is when this is asked. */
      const options = (): SettleOptions => {
        const shown = pictureIds(this.store.elements);
        return {
          limits,
          codec: this.pictureCodec ?? canvasCodec,
          // For a picture the text only names: this board's, else that of the last copy made here.
          have: (id) => this.pictures.record(id) ?? this.clipboardFiles.get(id),
          held: (id) => this.pictures.entry(id)?.dataURL,
          room: limits.boardChars - this.pictures.chars(shown),
          shown: new Set(shown),
        };
      };
      const settled = settlePictures(parsed, options());
      // At once, unless a picture had to be made first.
      if (settled instanceof Promise) void settled.then((made) => this.pasteSettled(made, parsed.skipped, at, epoch, options, true));
      else this.pasteSettled(settled, parsed.skipped, at, epoch, options, false);
      return;
    }
    const plain = truncate(text.replace(/\r\n?/g, '\n').trim(), MAX_MARKDOWN_LENGTH);
    if (!plain) return;
    // Text that is one piece of delimited LaTeX math, as copied from a paper or a chat, is meant as a formula. One
    // piece: with a closing mark in the middle it is several, and with text between them an answer to be read as a note.
    const math = /^(?:\$\$((?:(?!\$\$)[\s\S])+)\$\$|\\\[((?:(?!\\\])[\s\S])+)\\\]|\\\(((?:(?!\\\))[\s\S])+)\\\)|\$([^$\n]+)\$)$/.exec(plain);
    // What a chat wraps twice (`\[ … \]` inside `$$ … $$`) is the formula inside, as it is in a note.
    const latex = mathSource(math?.slice(1).find((group) => group !== undefined) ?? '');
    // Text laid out as Markdown (headings, lists, tables, fenced code, math among text) is meant to be read that way.
    const { current } = this.store.app;
    this.placePasted(
      [latex ? newFormula(0, 0, current, latex) : looksLikeMarkdown(plain) ? newMarkdown(0, 0, current, plain) : newText(0, 0, current, plain)],
      at,
    );
  }

  /**
   * Puts a pasted drawing on the canvas once its pictures are seen to, and
   * says what of it was left out. A picture new to the board is kept safe
   * before any element names it, as one inserted from a file is; without
   * such a picture, or a place to keep it, nothing is waited for. A paste
   * that had to wait, here or before it came here (`late`: a picture was
   * made first), goes in when the user is in the middle of nothing, its
   * pictures seen to once more (`options`) on the board as it is by then.
   */
  private pasteSettled(settled: SettledImport, skipped: number, at: Pt, epoch: number, options: () => SettleOptions, late: boolean): void {
    const { pictures } = this;
    const switched = (): boolean => {
      if (this.sceneEpoch === epoch) return false;
      this.notify('画板已切换，没有粘贴');
      return true;
    };
    // Making a picture takes a while: what was copied for one board is not pasted onto the next.
    if (switched()) return;
    const finish = ({ elements, files, dropped, over }: SettledImport, secured?: ReadonlyMap<string, boolean>): void => {
      // One message, the first there is to say: a second would only take the place of the first.
      let left: string | null = null;
      if (skipped) left = `已忽略 ${skipped} 个暂不支持的元素（框架、嵌入内容等）`;
      else if (dropped) left = `剪贴板里有 ${dropped} 张图片缺少数据，没有粘贴`;
      else if (over) left = `这个画板的图片已达上限（约 ${budgetText(this.pictureLimits)}），${over} 张没有插入`;
      if (elements.length === 0) {
        this.notify(left ?? '剪贴板里没有可粘贴的图形');
        return;
      }
      // As any paste made at once ends a text being typed. One that had to wait finds none: it waited for that as well.
      this.finishEditing();
      for (const [id, record] of files) pictures.add(id, record, secured?.get(id) ?? false);
      this.placePasted(elements, at);
      if (left) this.notify(left);
    };
    const { files } = settled;
    const kept = files.size > 0 && pictures.spool !== null;
    if (settled.elements.length === 0 || (!late && !kept)) {
      finish(settled);
      return;
    }
    void (async () => {
      const secured = new Map<string, boolean>();
      try {
        // Durable first: a journal only names a picture, so it must be where a resumed drawing finds it before anything names it.
        if (kept) for (const [id, record] of files) secured.set(id, await pictures.secure(id, record));
      } catch (error) {
        this.notify(`图片没有粘贴：无法写入本机的临时存储（${reasonOf(error)}）`);
        return;
      }
      if (switched()) return;
      // What is ready only now does not end what the user has begun meanwhile: it waits for the text to be typed, the stroke to be drawn.
      while (this.busy) {
        await this.whenIdle();
        if (switched()) return;
      }
      // Other pictures may have gone in since these were counted: once more, against the board as it is at this
      // moment. A picture that has to go by another id than it was kept safe under is not known to be safe under that one.
      finish(settleAgain(settled, options()), secured);
    })();
  }

  /** Copies of `elements` centred on `at`, selected, as one undo step. */
  private placePasted(elements: readonly SceneElement[], at: Pt): void {
    const [x1, y1, x2, y2] = commonBounds(elements);
    const [cx, cy] = at;
    const placed = cloneElements(elements).map((el) => translateElement(el, cx - (x1 + x2) / 2, cy - (y1 + y2) / 2));
    this.store.setApp({ tool: 'selection' });
    // What was copied may come back another size (a note is measured anew): its arrows end where its outline is now.
    this.insert(rebindArrows(placed));
  }

  // ---------------------------------------------------------------- scene

  sceneFile(): SceneFile {
    const { app, elements } = this.store;
    // The pictures the elements name, last: a drawing without any is written as it always was.
    const files = this.pictures.filesFor(elements);
    return {
      type: 'inkboard',
      version: sceneVersionOf(elements),
      elements: [...elements],
      appState: { viewBackgroundColor: app.viewBackgroundColor, gridEnabled: app.gridEnabled },
      ...(files ? { files } : {}),
    };
  }

  /** Replaces the whole drawing and the pictures it shows, clearing selection and undo history. */
  loadScene(
    elements: readonly SceneElement[],
    options: { fileName?: string | null; background?: string; grid?: boolean; files?: SceneFiles } = {},
  ): void {
    this.finishEditing();
    this.sceneEpoch++;
    // Before the elements: whoever hears of them finds the pictures they name.
    this.pictures.replace(options.files ?? NO_FILES, pictureIds(elements));
    const { store } = this;
    // Arrows end at the outlines as they are now: what a file says of a size is measured anew for some elements
    // (a note), and left alone they would only move with the next change, as a part of it.
    store.setElements(rebindArrows(elements));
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
    // Pictures that came with the drawing are put where a journal may leave them out. Not waited for.
    void this.pictures.mirror();
  }
}
