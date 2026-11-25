import { rebindArrows } from './bindings';
import type { Editor } from './editor';
import { fitTextSize, growToFitLabel, hasText } from './elements';
import { lineHeightOf } from './fonts';
import { fontString, labelMaxWidth, lineHeightPx } from './text';
import type { SceneElement } from './types';
import { keepsEditing } from './util';

/**
 * In-place text editing: a borderless textarea laid exactly over the text on
 * the canvas (same font, zoom and rotation), so typing looks like writing
 * straight onto the drawing. While it is open the canvas skips that text.
 */
export class TextEditor {
  private textarea: HTMLTextAreaElement | null = null;
  private elementId: string | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly editor: Editor,
    private readonly layer: HTMLElement,
  ) {}

  get active(): boolean {
    return this.textarea !== null;
  }

  /** Opens the text box on a text element or a shape's label. */
  start(id: string, selectAll = false): void {
    this.finish();
    const { store } = this.editor;
    const el = store.get(id);
    if (!el || !hasText(el)) return;

    const textarea = document.createElement('textarea');
    textarea.className = 'text-editor';
    textarea.value = el.text;
    // One row, so `height: auto` measures the text rather than the default two rows.
    textarea.rows = 1;
    textarea.spellcheck = false;
    textarea.setAttribute('autocapitalize', 'off');
    textarea.wrap = el.type === 'text' ? 'off' : 'soft';
    this.layer.append(textarea);
    this.textarea = textarea;
    this.elementId = id;
    store.setApp({ editingId: id, selectedIds: new Set() });

    textarea.addEventListener('input', () => this.onInput());
    textarea.addEventListener('blur', (event) => {
      if (!keepsEditing(event.relatedTarget)) this.finish();
    });
    textarea.addEventListener('keydown', (event) => {
      // Keys typed here are text, not canvas shortcuts.
      event.stopPropagation();
      if (event.isComposing) return;
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) {
        event.preventDefault();
        this.finish();
      }
    });
    // Panning or zooming must carry the text box along with the canvas.
    this.unsubscribe = store.subscribe(() => this.layout());

    this.layout();
    textarea.focus({ preventScroll: true });
    if (selectAll) textarea.select();
    else textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  /** Gives the keyboard back to the text box. False if there is none. */
  focus(): boolean {
    this.textarea?.focus({ preventScroll: true });
    return this.textarea !== null;
  }

  /** Whether `target` is the text box. */
  owns(target: EventTarget | null): boolean {
    return target !== null && target === this.textarea;
  }

  /** Replaces the element being edited; arrows attached to it follow its new box. */
  private replace(next: SceneElement): void {
    const { store } = this.editor;
    store.setElements(rebindArrows(store.elements.map((el) => (el.id === next.id ? next : el))));
  }

  private onInput(): void {
    const { store } = this.editor;
    const el = this.elementId ? store.get(this.elementId) : undefined;
    if (!el || !hasText(el) || !this.textarea) return;
    const text = this.textarea.value;
    this.replace(el.type === 'text' ? fitTextSize({ ...el, text }) : { ...el, text });
  }

  /** Closes the text box and commits what was typed. Empty text elements are removed. */
  finish(): void {
    const textarea = this.textarea;
    const id = this.elementId;
    if (!textarea || !id) return;
    // Clear first: removing the textarea fires `blur`, which calls back in here.
    this.textarea = null;
    this.elementId = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    textarea.remove();

    const { store } = this.editor;
    const el = store.get(id);
    let kept = false;
    if (el && hasText(el)) {
      const text = textarea.value.replace(/\s+$/, '');
      if (el.type === 'text') {
        if (text.trim()) {
          this.replace(fitTextSize({ ...el, text }));
          kept = true;
        } else {
          store.setElements(rebindArrows(store.elements.filter((e) => e.id !== id)));
        }
      } else {
        this.replace(growToFitLabel({ ...el, text }));
        kept = true;
      }
    }
    store.setApp({ editingId: null, selectedIds: new Set(kept ? [id] : []) });
    this.editor.commit();
  }

  /** Positions and styles the textarea to coincide with the text on the canvas. */
  private layout(): void {
    const textarea = this.textarea;
    const el = this.elementId ? this.editor.store.get(this.elementId) : undefined;
    if (!textarea || !el || !hasText(el)) return;
    const { zoom, scrollX, scrollY } = this.editor.store.app;
    const style = textarea.style;
    style.font = fontString(el.fontSize, el.fontFamily);
    style.lineHeight = String(lineHeightOf(el.fontFamily));
    style.color = el.strokeColor;

    let width: number;
    let height: number;
    let left: number;
    let top: number;
    if (el.type === 'text') {
      // One spare pixel keeps the caret visible at the end of the widest line.
      width = Math.max(Math.ceil(el.width) + 1, el.fontSize * 0.6);
      height = Math.max(el.height, lineHeightPx(el.fontSize, el.fontFamily));
      const slack = width - el.width;
      left = el.x - (el.textAlign === 'center' ? slack / 2 : el.textAlign === 'right' ? slack : 0);
      top = el.y;
      style.whiteSpace = 'pre';
      style.textAlign = el.textAlign;
      style.width = `${width}px`;
      style.height = `${height}px`;
    } else {
      // A label wraps to the shape and stays centred in it as it grows.
      width = labelMaxWidth(el);
      style.whiteSpace = 'pre-wrap';
      style.textAlign = 'center';
      style.width = `${width}px`;
      style.height = 'auto';
      height = Math.max(textarea.scrollHeight, lineHeightPx(el.fontSize, el.fontFamily));
      style.height = `${height}px`;
      left = el.x + (el.width - width) / 2;
      top = el.y + (el.height - height) / 2;
    }

    style.left = `${(left + scrollX) * zoom}px`;
    style.top = `${(top + scrollY) * zoom}px`;
    // Scale from the top-left corner, rotate about the box centre.
    style.transform =
      `scale(${zoom}) translate(${width / 2}px, ${height / 2}px) ` +
      `rotate(${el.angle}rad) translate(${-width / 2}px, ${-height / 2}px)`;
  }
}
