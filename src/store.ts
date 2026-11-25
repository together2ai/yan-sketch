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

  /** Records the current drawing as an undo step, unless nothing changed. */
  record(): void {
    const top = this.undoStack[this.undoStack.length - 1];
    const current = this.store.elements;
    if (top === current || (top.length === current.length && top.every((el, i) => el === current[i]))) return;
    this.undoStack.push(current);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }

  /**
   * Replaces the latest snapshot when it is `from`. For changes that are not
   * the user's doing (text re-measured once its font has loaded) and so must
   * neither become an undo step nor be lost by undoing back to this point.
   */
  amend(from: readonly SceneElement[], to: readonly SceneElement[]): void {
    const top = this.undoStack.length - 1;
    if (this.undoStack[top] === from) this.undoStack[top] = to;
  }

  undo(): boolean {
    if (!this.canUndo) return false;
    this.redoStack.push(this.undoStack.pop()!);
    this.restore(this.undoStack[this.undoStack.length - 1]);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(next);
    this.restore(next);
    return true;
  }

  private restore(elements: readonly SceneElement[]): void {
    const live = new Set(elements.map((el) => el.id));
    this.store.setElements(elements);
    this.store.select([...this.store.app.selectedIds].filter((id) => live.has(id)));
  }
}
