import { bindableAt, makeBinding, moveElements, rebindArrows } from './bindings';
import { GRID_SIZE, MIN_PICTURE_SIZE } from './constants';
import type { Editor } from './editor';
import {
  cloneElements,
  commonBounds,
  isTyped,
  hitTest,
  isAutoSized,
  isLinear,
  isShape,
  isWithin,
  newFreedraw,
  newLinear,
  newShape,
  scenePoints,
  toLocal,
  withScenePoints,
} from './elements';
import { clamp, distToSegment, snap, snapAngle } from './math';
import { linearHandles, type LinearHandle } from './render';
import {
  cursorForHandle,
  FRAME_PADDING,
  getHandles,
  handleAnchor,
  handleAt,
  isPointInFrame,
  resizeGroup,
  resizeSingle,
  rotateElements,
  selectionFrame,
  settleAfterResize,
  type CornerHandle,
  type HandleType,
} from './transform';
import type { Bounds, LinearElement, Pt, SceneElement, ShapeElement } from './types';
import { IS_MAC } from './util';

/** What the pointer is doing between press and release. */
type Drag =
  | { kind: 'pan'; lastX: number; lastY: number }
  | { kind: 'marquee'; start: Pt; base: ReadonlySet<string> }
  | {
      kind: 'move';
      start: Pt;
      originals: Map<string, SceneElement>;
      moved: boolean;
      /** Element under the pointer at press, if any. */
      hit: SceneElement | null;
      wasSelected: boolean;
      /** Alt was held: drag a copy and leave the originals in place. */
      duplicate: boolean;
    }
  | { kind: 'resize'; handle: Exclude<HandleType, 'rotate'>; originals: SceneElement[]; bounds: Bounds; offset: Pt }
  | { kind: 'rotate'; originals: SceneElement[]; center: Pt; startAngle: number }
  | { kind: 'point'; id: string; index: number; moved: boolean; inserted: boolean }
  | { kind: 'create'; id: string; start: Pt }
  | { kind: 'draw'; id: string; points: Pt[]; pressures: number[] }
  | { kind: 'erase'; last: Pt; ids: Set<string> }
  | { kind: 'text'; at: Pt }
  | { kind: 'formula'; at: Pt }
  | { kind: 'markdown'; at: Pt };

export interface PointerHooks {
  openContextMenu(clientX: number, clientY: number): void;
  closePopups(): void;
}

export interface PointerController {
  /** Holding Space turns any tool into the hand tool. */
  setSpaceDown(down: boolean): void;
}

const ERASER_CURSOR =
  `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22'>` +
  `<circle cx='11' cy='11' r='8' fill='white' fill-opacity='.7' stroke='%23444' stroke-width='1.5'/></svg>") 11 11, auto`;

const DRAG_THRESHOLD = 3;
/** How soon, in milliseconds, and how near, in pixels of the window, a second click makes a double click of the first. */
const DOUBLE_CLICK_MS = 700;
const DOUBLE_CLICK_REACH = 6;

export function attachPointer(editor: Editor, hooks: PointerHooks): PointerController {
  const canvas = editor.overlayCanvas;
  const { store } = editor;
  let drag: Drag | null = null;
  let spaceDown = false;
  /**
   * The last click of the formula or Markdown tool on the canvas: when it
   * was, where in the window, the edit it opened, and how to do it over.
   * A second click right after it makes it a double click, which is to
   * leave the source box open that the first click opened.
   */
  let toolClick = { time: -Infinity, x: 0, y: 0, editing: null as string | null, again: (): void => undefined };

  /** Whether a press is the second of a double click begun with the formula or Markdown tool, its source box still open. */
  const repeatsToolClick = (event: MouseEvent): boolean =>
    performance.now() - toolClick.time < DOUBLE_CLICK_MS &&
    Math.hypot(event.clientX - toolClick.x, event.clientY - toolClick.y) <= DOUBLE_CLICK_REACH &&
    toolClick.editing !== null &&
    store.app.editingId === toolClick.editing;

  const gridSnap = (p: Pt): Pt => (store.app.gridEnabled ? [snap(p[0], GRID_SIZE), snap(p[1], GRID_SIZE)] : p);

  const replaceMany = (next: readonly SceneElement[]) => {
    const byId = new Map(next.map((el) => [el.id, el]));
    store.setElements(rebindArrows(store.elements.map((el) => byId.get(el.id) ?? el)));
  };

  function linearHandleAt(line: LinearElement, pt: Pt): LinearHandle | null {
    const radius = 9 / store.app.zoom;
    let best: LinearHandle | null = null;
    let bestDistance = radius;
    for (const handle of linearHandles(line, store.app.zoom)) {
      // Real points win over the insert-a-point handles between them.
      const distance = Math.hypot(handle.x - pt[0], handle.y - pt[1]) + (handle.kind === 'mid' ? radius / 2 : 0);
      if (distance <= bestDistance) {
        best = handle;
        bestDistance = distance;
      }
    }
    return best;
  }

  /**
   * The shape whose label a click at `pt` should edit: the click has to land
   * near its middle, so text can still be placed freely inside big shapes.
   */
  function labelTargetAt(pt: Pt): ShapeElement | null {
    let best: ShapeElement | null = null;
    for (const el of store.elements) {
      if (!isShape(el)) continue;
      const [lx, ly] = toLocal(el, pt[0], pt[1]);
      const zoneX = clamp(el.width * 0.25, Math.min(el.width / 2, 40), 100);
      const zoneY = clamp(el.height * 0.25, Math.min(el.height / 2, 30), 70);
      if (Math.abs(lx - el.width / 2) > zoneX || Math.abs(ly - el.height / 2) > zoneY) continue;
      // Of nested shapes, the smallest is the one the click was aimed at.
      if (!best || el.width * el.height <= best.width * best.height) best = el;
    }
    return best;
  }

  function hoverCursor(pt: Pt): string {
    const { tool, zoom } = store.app;
    if (spaceDown || tool === 'hand') return 'grab';
    if (tool === 'text') return 'text';
    if (tool === 'eraser') return ERASER_CURSOR;
    if (tool !== 'selection') return 'crosshair';
    const selected = store.selected();
    if (selected.length === 1 && isLinear(selected[0]) && linearHandleAt(selected[0], pt)) return 'pointer';
    const frame = selectionFrame(selected);
    if (frame) {
      const handle = handleAt(getHandles(frame, zoom), pt[0], pt[1], zoom);
      if (handle) return cursorForHandle(handle.type, frame.angle);
    }
    if (editor.elementAt(pt[0], pt[1])) return 'move';
    if (frame && isPointInFrame(frame, pt[0], pt[1], FRAME_PADDING / zoom)) return 'move';
    return 'default';
  }

  // ------------------------------------------------------------------ press

  function moveDrag(pt: Pt, hit: SceneElement | null, wasSelected: boolean, event: PointerEvent): Drag {
    return {
      kind: 'move',
      start: pt,
      originals: new Map(store.selected().map((el) => [el.id, el])),
      moved: false,
      hit,
      wasSelected,
      duplicate: event.altKey,
    };
  }

  function startSelectionDrag(pt: Pt, event: PointerEvent): Drag {
    const { zoom } = store.app;
    const selected = store.selected();

    if (selected.length === 1 && isLinear(selected[0])) {
      const line = selected[0];
      const handle = linearHandleAt(line, pt);
      if (handle) {
        if (handle.kind === 'mid') {
          const pts = scenePoints(line);
          pts.splice(handle.index, 0, [handle.x, handle.y]);
          store.replace(withScenePoints(line, pts));
        }
        return { kind: 'point', id: line.id, index: handle.index, moved: false, inserted: handle.kind === 'mid' };
      }
    }

    const frame = selectionFrame(selected);
    if (frame) {
      const handle = handleAt(getHandles(frame, zoom), pt[0], pt[1], zoom);
      if (handle?.type === 'rotate') {
        const center: Pt = [frame.x + frame.width / 2, frame.y + frame.height / 2];
        return {
          kind: 'rotate',
          originals: selected,
          center,
          startAngle: Math.atan2(pt[1] - center[1], pt[0] - center[0]),
        };
      }
      if (handle) {
        // Remember where on the handle it was grabbed so the edge does not jump to the pointer.
        const anchor = handleAnchor(frame, handle.type);
        return {
          kind: 'resize',
          handle: handle.type as Exclude<HandleType, 'rotate'>,
          originals: selected,
          bounds: commonBounds(selected),
          offset: [pt[0] - anchor[0], pt[1] - anchor[1]],
        };
      }
    }

    const hit = editor.elementAt(pt[0], pt[1]);
    if (hit) {
      const wasSelected = store.app.selectedIds.has(hit.id);
      if (!wasSelected) {
        const members = editor.groupMembers(hit);
        store.select(event.shiftKey ? [...store.app.selectedIds, ...members] : members);
      }
      return moveDrag(pt, hit, wasSelected, event);
    }
    // Empty space inside the selection frame still drags the selection.
    if (frame && isPointInFrame(frame, pt[0], pt[1], FRAME_PADDING / zoom)) return moveDrag(pt, null, true, event);

    const base: ReadonlySet<string> = event.shiftKey ? store.app.selectedIds : new Set();
    if (!event.shiftKey) store.select([]);
    return { kind: 'marquee', start: pt, base };
  }

  function eraseAlong(erase: Extract<Drag, { kind: 'erase' }>, pt: Pt): void {
    const tolerance = 6 / store.app.zoom;
    const distance = Math.hypot(pt[0] - erase.last[0], pt[1] - erase.last[1]);
    // Sample the path since the last event so fast strokes do not skip over thin lines.
    const steps = Math.max(1, Math.ceil(distance / tolerance));
    let changed = false;
    for (let i = 0; i <= steps; i++) {
      const x = erase.last[0] + ((pt[0] - erase.last[0]) * i) / steps;
      const y = erase.last[1] + ((pt[1] - erase.last[1]) * i) / steps;
      for (const el of store.elements) {
        if (!erase.ids.has(el.id) && hitTest(el, x, y, tolerance)) {
          erase.ids.add(el.id);
          changed = true;
        }
      }
    }
    erase.last = pt;
    if (changed) editor.setErasing(new Set(erase.ids));
  }

  function begin(event: PointerEvent, next: Drag): void {
    drag = next;
    // Until the release: what is ready only after a wait (a picture being read) is not put in the middle of this.
    editor.gesture = true;
    try {
      // Capture keeps the drag alive when the pointer leaves the canvas.
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone (e.g. lifted mid-event); the drag then
      // simply ends when the pointer is released over the canvas.
    }
  }

  function onPointerDown(event: PointerEvent): void {
    if (drag) return;
    // Not a press on the canvas, which would end the edit the first click began.
    if (repeatsToolClick(event)) return;
    hooks.closePopups();
    // The keyboard leaves whatever has it first: a size typed for the text being edited
    // is then applied while the edit is still open, and is recorded with it as one step.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    editor.finishEditing();
    const pt = editor.toScene(event.clientX, event.clientY);
    editor.pointer = pt;
    const { tool, current } = store.app;

    if (event.button === 1 || (event.button === 0 && (spaceDown || tool === 'hand'))) {
      begin(event, { kind: 'pan', lastX: event.clientX, lastY: event.clientY });
      editor.setCursor('grabbing');
      return;
    }
    // Right click, and Ctrl+click on macOS, open the context menu instead.
    if (event.button !== 0 || (IS_MAC && event.ctrlKey)) return;

    switch (tool) {
      case 'selection':
        begin(event, startSelectionDrag(pt, event));
        break;
      case 'rectangle':
      case 'diamond':
      case 'ellipse': {
        const start = gridSnap(pt);
        const el = newShape(tool, start[0], start[1], current);
        store.setElements([...store.elements, el]);
        begin(event, { kind: 'create', id: el.id, start });
        break;
      }
      case 'line':
      case 'arrow': {
        const start = gridSnap(pt);
        let el = newLinear(tool, start[0], start[1], current);
        if (tool === 'arrow') {
          const target = bindableAt(store.elements, pt[0], pt[1]);
          if (target) el = { ...el, startBinding: makeBinding(target, pt[0], pt[1]) };
        }
        store.setElements([...store.elements, el]);
        begin(event, { kind: 'create', id: el.id, start });
        break;
      }
      case 'freedraw': {
        const el = newFreedraw(pt[0], pt[1], current, event.pointerType !== 'pen');
        store.setElements([...store.elements, el]);
        begin(event, { kind: 'draw', id: el.id, points: [pt], pressures: [event.pressure] });
        break;
      }
      case 'text':
        begin(event, { kind: 'text', at: pt });
        break;
      case 'formula':
        begin(event, { kind: 'formula', at: pt });
        break;
      case 'markdown':
        begin(event, { kind: 'markdown', at: pt });
        break;
      case 'eraser': {
        const erase: Drag = { kind: 'erase', last: pt, ids: new Set() };
        begin(event, erase);
        eraseAlong(erase, pt);
        break;
      }
    }
  }

  // ------------------------------------------------------------------- drag

  function dragCreate(current: Extract<Drag, { kind: 'create' }>, pt: Pt, event: PointerEvent): void {
    const el = store.get(current.id);
    if (!el) return;
    const [sx, sy] = current.start;
    if (isLinear(el)) {
      let end = gridSnap(pt);
      if (event.shiftKey) end = snapAngle(current.start, end);
      let next = withScenePoints(el, [current.start, end]);
      let target = el.type === 'arrow' ? bindableAt(store.elements, pt[0], pt[1]) : null;
      // Both ends on the same shape would collapse the arrow.
      if (target && el.startBinding?.elementId === target.id) target = null;
      if (el.type === 'arrow') next = { ...next, endBinding: target ? makeBinding(target, pt[0], pt[1]) : null };
      editor.setOverlay({ bindTargetId: target?.id ?? null });
      replaceMany([next]);
      return;
    }
    const end = gridSnap(pt);
    let w = end[0] - sx;
    let h = end[1] - sy;
    if (event.shiftKey) {
      const side = Math.max(Math.abs(w), Math.abs(h));
      w = side * (w < 0 ? -1 : 1);
      h = side * (h < 0 ? -1 : 1);
    }
    store.replace(
      event.altKey
        ? { ...el, x: sx - Math.abs(w), y: sy - Math.abs(h), width: Math.abs(w) * 2, height: Math.abs(h) * 2 }
        : { ...el, x: Math.min(sx, sx + w), y: Math.min(sy, sy + h), width: Math.abs(w), height: Math.abs(h) },
    );
  }

  function dragPoint(current: Extract<Drag, { kind: 'point' }>, pt: Pt, event: PointerEvent): void {
    const line = store.get(current.id);
    if (!line || !isLinear(line)) return;
    current.moved = true;
    const pts = scenePoints(line);
    const last = pts.length - 1;
    let p = gridSnap(pt);
    if (event.shiftKey) p = snapAngle(pts[current.index === 0 ? 1 : current.index - 1], p);
    pts[current.index] = p;
    let next = withScenePoints(line, pts);

    let target = null;
    if (line.type === 'arrow' && (current.index === 0 || current.index === last)) {
      target = bindableAt(store.elements, pt[0], pt[1]);
      const otherEnd = current.index === 0 ? line.endBinding : line.startBinding;
      if (target && otherEnd?.elementId === target.id) target = null;
      const binding = target ? makeBinding(target, pt[0], pt[1]) : null;
      next = current.index === 0 ? { ...next, startBinding: binding } : { ...next, endBinding: binding };
    }
    editor.setOverlay({ bindTargetId: target?.id ?? null });
    replaceMany([next]);
  }

  function onPointerMove(event: PointerEvent): void {
    const pt = editor.toScene(event.clientX, event.clientY);
    editor.pointer = pt;
    if (!drag) {
      editor.setCursor(hoverCursor(pt));
      return;
    }
    const { zoom } = store.app;

    switch (drag.kind) {
      case 'pan': {
        const { scrollX, scrollY } = store.app;
        store.setApp({
          scrollX: scrollX + (event.clientX - drag.lastX) / zoom,
          scrollY: scrollY + (event.clientY - drag.lastY) / zoom,
        });
        drag.lastX = event.clientX;
        drag.lastY = event.clientY;
        break;
      }
      case 'marquee': {
        const bounds: Bounds = [
          Math.min(drag.start[0], pt[0]),
          Math.min(drag.start[1], pt[1]),
          Math.max(drag.start[0], pt[0]),
          Math.max(drag.start[1], pt[1]),
        ];
        const inside = store.elements.filter((el) => isWithin(el, bounds)).map((el) => el.id);
        store.select(editor.expandToGroups([...drag.base, ...inside]));
        editor.setOverlay({ marquee: bounds });
        break;
      }
      case 'move': {
        let dx = pt[0] - drag.start[0];
        let dy = pt[1] - drag.start[1];
        if (!drag.moved) {
          if (Math.hypot(dx, dy) * zoom < DRAG_THRESHOLD) return;
          drag.moved = true;
          if (drag.duplicate) {
            const copies = cloneElements([...drag.originals.values()]);
            store.setElements([...store.elements, ...copies]);
            store.select(copies.map((el) => el.id));
            drag.originals = new Map(copies.map((el) => [el.id, el]));
          }
        }
        if (event.shiftKey) {
          // Constrain to the dominant axis.
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        if (store.app.gridEnabled) {
          const first = drag.originals.values().next().value;
          if (first && dx) dx = snap(first.x + dx, GRID_SIZE) - first.x;
          if (first && dy) dy = snap(first.y + dy, GRID_SIZE) - first.y;
        }
        store.setElements(moveElements(store.elements, drag.originals, dx, dy));
        break;
      }
      case 'resize': {
        const px = pt[0] - drag.offset[0];
        const py = pt[1] - drag.offset[1];
        if (drag.originals.length === 1) {
          const orig = drag.originals[0];
          const [sx, sy] = orig.angle ? [px, py] : gridSnap([px, py]);
          // Shift means the other thing for a picture: it keeps its shape unless asked to stretch.
          const picture = orig.type === 'image';
          const next = resizeSingle(orig, drag.handle, sx, sy, {
            keepAspect: isAutoSized(orig) || (picture ? !event.shiftKey : event.shiftKey),
            fromCenter: event.altKey,
            // A picture stops at its smallest size rather than lose its shape to a side of nothing.
            minSide: picture ? MIN_PICTURE_SIZE : 0,
          });
          replaceMany([next]);
        } else {
          replaceMany(resizeGroup(drag.originals, drag.bounds, drag.handle as CornerHandle, px, py, event.altKey));
        }
        break;
      }
      case 'rotate': {
        const [cx, cy] = drag.center;
        let delta = Math.atan2(pt[1] - cy, pt[0] - cx) - drag.startAngle;
        if (event.shiftKey) {
          const base = drag.originals.length === 1 ? drag.originals[0].angle : 0;
          delta = snap(base + delta, Math.PI / 12) - base;
        }
        replaceMany(rotateElements(drag.originals, cx, cy, delta));
        break;
      }
      case 'point':
        dragPoint(drag, pt, event);
        break;
      case 'create':
        dragCreate(drag, pt, event);
        break;
      case 'draw': {
        const el = store.get(drag.id);
        if (!el || el.type !== 'freedraw') return;
        // Coalesced events carry the samples the browser batched into this one.
        const coalesced = event.getCoalescedEvents?.() ?? [];
        for (const sample of coalesced.length ? coalesced : [event]) {
          const p = editor.toScene(sample.clientX, sample.clientY);
          const prev = drag.points[drag.points.length - 1];
          if (p[0] === prev[0] && p[1] === prev[1]) continue;
          drag.points.push(p);
          drag.pressures.push(sample.pressure);
        }
        store.replace({
          ...withScenePoints(el, drag.points),
          pressures: el.simulatePressure ? [] : [...drag.pressures],
        });
        break;
      }
      case 'erase':
        eraseAlong(drag, pt);
        break;
      case 'text':
      case 'formula':
      case 'markdown':
        break;
    }
  }

  // ---------------------------------------------------------------- release

  function finishCreate(current: Extract<Drag, { kind: 'create' }>): void {
    editor.setOverlay({ bindTargetId: null });
    const el = store.get(current.id);
    if (!el) return;
    const size = isLinear(el) ? Math.hypot(el.width, el.height) : Math.max(el.width, el.height);
    if (size * store.app.zoom < 4) {
      // A click without a drag draws nothing.
      store.setElements(store.elements.filter((other) => other.id !== el.id));
      return;
    }
    if (!store.app.toolLocked) store.setApp({ tool: 'selection', selectedIds: new Set([el.id]) });
    editor.commit();
  }

  function finishPointDrag(current: Extract<Drag, { kind: 'point' }>): void {
    editor.setOverlay({ bindTargetId: null });
    const line = store.get(current.id);
    if (line && isLinear(line)) {
      const pts = scenePoints(line);
      const i = current.index;
      if (i > 0 && i < pts.length - 1) {
        const [a, p, b] = [pts[i - 1], pts[i], pts[i + 1]];
        const bend = distToSegment(p[0], p[1], a[0], a[1], b[0], b[1]);
        // A point added but never dragged, or a bend pulled straight again, goes away.
        if ((current.inserted && !current.moved) || bend * store.app.zoom < 5) {
          pts.splice(i, 1);
          replaceMany([withScenePoints(line, pts)]);
        }
      }
    }
    editor.commit();
  }

  function finishTextClick(at: Pt): void {
    const hit = editor.elementAt(at[0], at[1]);
    if (hit?.type === 'text' || hit?.type === 'formula' || hit?.type === 'markdown') {
      editor.editText(hit.id);
      return;
    }
    const container = labelTargetAt(at);
    if (container) editor.editText(container.id);
    else editor.createTextAt(at[0], at[1]);
  }

  function finishFormulaClick(at: Pt, event: MouseEvent): void {
    const hit = editor.elementAt(at[0], at[1]);
    if (hit?.type === 'formula') editor.editText(hit.id);
    else editor.createFormulaAt(at[0], at[1]);
    toolClick = { time: performance.now(), x: event.clientX, y: event.clientY, editing: store.app.editingId, again: () => finishFormulaClick(at, event) };
  }

  function finishMarkdownClick(at: Pt, event: MouseEvent): void {
    const hit = editor.elementAt(at[0], at[1]);
    if (hit?.type === 'markdown') editor.editText(hit.id);
    else editor.createMarkdownAt(at[0], at[1]);
    toolClick = { time: performance.now(), x: event.clientX, y: event.clientY, editing: store.app.editingId, again: () => finishMarkdownClick(at, event) };
  }

  function onPointerUp(event: PointerEvent): void {
    const current = drag;
    if (!current) return;
    drag = null;
    // With the drag, so that nothing below can leave it up: what waits for the gesture to end would wait for ever.
    editor.gesture = false;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);

    switch (current.kind) {
      case 'pan':
        break;
      case 'marquee':
        editor.setOverlay({ marquee: null });
        break;
      case 'move':
        if (current.moved) {
          editor.commit();
        } else if (current.hit && current.wasSelected) {
          // A plain click on an already-selected element narrows the
          // selection to it; with Shift it removes it instead.
          const members = editor.groupMembers(current.hit);
          if (event.shiftKey) {
            const ids = new Set(store.app.selectedIds);
            for (const id of members) ids.delete(id);
            store.select(ids);
          } else {
            store.select(members);
          }
        }
        break;
      case 'resize': {
        const resized = current.originals.map((orig) => store.get(orig.id)).filter((el) => el !== undefined);
        replaceMany(resized.map(settleAfterResize));
        editor.commit();
        break;
      }
      case 'rotate':
      case 'draw':
        editor.commit();
        break;
      case 'point':
        finishPointDrag(current);
        break;
      case 'create':
        finishCreate(current);
        break;
      case 'erase':
        editor.setErasing(new Set());
        editor.removeElements(current.ids);
        break;
      case 'text':
        finishTextClick(current.at);
        break;
      case 'formula':
        finishFormulaClick(current.at, event);
        break;
      case 'markdown':
        finishMarkdownClick(current.at, event);
        break;
    }
    editor.setCursor(hoverCursor(editor.toScene(event.clientX, event.clientY)));
  }

  // ----------------------------------------------------------- other input

  function onDoubleClick(event: MouseEvent): void {
    if (store.app.tool !== 'selection') return;
    // A double click made with the formula or Markdown tool: its first click
    // opened the source panel and returned to the selection tool, so this
    // event looks like "double click on empty canvas" and would start a text
    // instead. Where the second press ended the edit all the same (the box
    // lost the keyboard to it), the click is done over: the box is open.
    if (performance.now() - toolClick.time < DOUBLE_CLICK_MS) {
      if (store.app.editingId === null) toolClick.again();
      return;
    }
    const pt = editor.toScene(event.clientX, event.clientY);
    const hit = editor.elementAt(pt[0], pt[1]);
    if (hit) {
      if (isTyped(hit)) editor.editText(hit.id);
      return;
    }
    const container = labelTargetAt(pt);
    if (container) editor.editText(container.id);
    else editor.createTextAt(pt[0], pt[1]);
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault();
    const { zoom, scrollX, scrollY } = store.app;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    if (event.ctrlKey || event.metaKey) {
      // Trackpad pinches arrive as small Ctrl+wheel deltas; cap mouse-wheel notches.
      const rect = canvas.getBoundingClientRect();
      const delta = clamp(event.deltaY * unit, -25, 25);
      editor.zoomTo(zoom * Math.exp(-delta * 0.01), event.clientX - rect.left, event.clientY - rect.top);
    } else {
      let dx = event.deltaX * unit;
      let dy = event.deltaY * unit;
      if (event.shiftKey && !dx) {
        dx = dy;
        dy = 0;
      }
      store.setApp({ scrollX: scrollX - dx / zoom, scrollY: scrollY - dy / zoom });
    }
    editor.pointer = editor.toScene(event.clientX, event.clientY);
  }

  function onContextMenu(event: MouseEvent): void {
    event.preventDefault();
    if (drag) return;
    editor.finishEditing();
    const pt = editor.toScene(event.clientX, event.clientY);
    editor.pointer = pt;
    const hit = editor.elementAt(pt[0], pt[1]);
    if (hit) {
      if (!store.app.selectedIds.has(hit.id)) {
        store.setApp({ tool: 'selection', selectedIds: new Set(editor.groupMembers(hit)) });
      }
    } else {
      const frame = selectionFrame(store.selected());
      if (!frame || !isPointInFrame(frame, pt[0], pt[1], FRAME_PADDING / store.app.zoom)) store.select([]);
    }
    hooks.openContextMenu(event.clientX, event.clientY);
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('dblclick', onDoubleClick);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  // Middle-button drag pans; stop the browser's own auto-scroll.
  canvas.addEventListener('mousedown', (event) => {
    // Nor does the second press of a double click with the formula or Markdown tool take
    // the keyboard from the source box the first one opened.
    if (event.button === 1 || repeatsToolClick(event)) event.preventDefault();
  });

  // Safari and macOS webviews report trackpad pinches as gesture events
  // rather than Ctrl+wheel.
  let gestureStartZoom = 1;
  canvas.addEventListener('gesturestart', (event) => {
    event.preventDefault();
    gestureStartZoom = store.app.zoom;
  });
  canvas.addEventListener('gesturechange', (event) => {
    event.preventDefault();
    const gesture = event as Event & { scale?: number; clientX?: number; clientY?: number };
    const rect = canvas.getBoundingClientRect();
    editor.zoomTo(
      gestureStartZoom * (gesture.scale ?? 1),
      (gesture.clientX ?? rect.left + rect.width / 2) - rect.left,
      (gesture.clientY ?? rect.top + rect.height / 2) - rect.top,
    );
  });
  canvas.addEventListener('gestureend', (event) => event.preventDefault());

  return {
    setSpaceDown(down: boolean): void {
      if (spaceDown === down) return;
      spaceDown = down;
      if (!drag) editor.setCursor(down ? 'grab' : editor.pointer ? hoverCursor(editor.pointer) : 'default');
    },
  };
}
