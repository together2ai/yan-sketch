import { DEFAULT_STYLE } from './constants';
import type { AppState, SceneElement } from './types';

export function defaultAppState(): AppState {
  return {
    tool: 'selection',
    toolLocked: false,
    scrollX: 0,
    scrollY: 0,
    zoom: 1,
    selectedIds: new Set(),
    editingId: null,
    theme: 'light',
    gridEnabled: false,
    viewBackgroundColor: '#ffffff',
    current: { ...DEFAULT_STYLE },
    fileName: null,
  };
}

/**
 * The drawing and the editor's view of it. Elements are immutable: every
 * change replaces the element (and the array), which keeps undo snapshots
 * cheap and lets renderers cache by identity.
 */
export class Store {
  elements: readonly SceneElement[] = [];
  app: AppState = defaultAppState();

  private byId: Map<string, SceneElement> | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  setElements(elements: readonly SceneElement[]): void {
    if (elements === this.elements) return;
    this.elements = elements;
    this.byId = null;
    this.emit();
  }

  setApp(patch: Partial<AppState>): void {
    this.app = { ...this.app, ...patch };
    this.emit();
  }

  get(id: string): SceneElement | undefined {
    this.byId ??= new Map(this.elements.map((el) => [el.id, el]));
    return this.byId.get(id);
  }

  /** Replaces the element with the same id. */
  replace(next: SceneElement): void {
    this.setElements(this.elements.map((el) => (el.id === next.id ? next : el)));
  }

  /** Selected elements, bottom-most first. */
  selected(): SceneElement[] {
    const ids = this.app.selectedIds;
    return ids.size ? this.elements.filter((el) => ids.has(el.id)) : [];
  }

  select(ids: Iterable<string>): void {
    this.setApp({ selectedIds: new Set(ids) });
  }
}

/**
 * Undo/redo as a stack of element-array snapshots. Because elements are
 * immutable, a snapshot is just a reference to the array at that moment.
 */
export class History {
  private undoStack: (readonly SceneElement[])[] = [];
  private redoStack: (readonly SceneElement[])[] = [];

  constructor(
    private readonly store: Store,
    private readonly limit = 300,
  ) {
    this.reset();
  }

  /** Forgets all history and takes the current drawing as the starting point. */
  reset(): void {
    this.undoStack = [this.store.elements];
    this.redoStack = [];
  }

  get canUndo(): boolean {
    return this.undoStack.length > 1;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** The drawing as it was last recorded. */
  get latest(): readonly SceneElement[] {
    return this.undoStack[this.undoStack.length - 1];
  }

  /**
   * Every drawing the history can still bring back: those to undo to, then
   * those to redo to. Only to be read: what they name must be kept.
   */
  snapshots(): readonly (readonly SceneElement[])[] {
    return [...this.undoStack, ...this.redoStack];
  }

  /** Whether the drawing is as it was last recorded: nothing in it is waiting to become a step. */
  get settled(): boolean {
    const top = this.latest;
    const current = this.store.elements;
    return top === current || (top.length === current.length && top.every((el, i) => el === current[i]));
  }

  /** Records the current drawing as an undo step, unless nothing changed. */
  record(): void {
    if (this.settled) return;
    const current = this.store.elements;
    this.undoStack.push(current);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }

  /**
   * Replaces the latest snapshot when it is `from`. For changes that are not
   * the user's doing (text re-measured once its font has loaded) and so must
   * neither become an undo step nor be lost by undoing back to this point.
   */
  amend(from: readonly SceneElement[], to: readonly SceneElement[]): boolean {
    const top = this.undoStack.length - 1;
    if (this.undoStack[top] !== from) return false;
    this.undoStack[top] = to;
    return true;
  }

  /** Undoes the latest step. Returns the drawing that step had produced, or `null` when there is nothing to undo. */
  undo(): readonly SceneElement[] | null {
    if (!this.canUndo) return null;
    const undone = this.undoStack.pop()!;
    this.redoStack.push(undone);
    this.restore(this.undoStack[this.undoStack.length - 1]);
    return undone;
  }

  /** Redoes the step undone last. Returns the drawing it produces, or `null` when there is nothing to redo. */
  redo(): readonly SceneElement[] | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(next);
    this.restore(next);
    return next;
  }

  private restore(elements: readonly SceneElement[]): void {
    const live = new Set(elements.map((el) => el.id));
    this.store.setElements(elements);
    this.store.select([...this.store.app.selectedIds].filter((id) => live.has(id)));
  }
}
