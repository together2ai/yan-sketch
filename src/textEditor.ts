import { rebindArrows } from './bindings';
import type { Editor } from './editor';
import { fitTextSize, growToFitLabel, hasText, isShape } from './elements';
import { lineHeightOf } from './fonts';
import { fontString, labelMaxWidth, lineHeightPx } from './text';
import type { FontFamily, SceneElement, ShapeElement, TextElement } from './types';
import { isComposing, keepsEditing } from './util';

/**
 * In-place text editing: a borderless textarea laid exactly over the text on
 * the canvas (same font, zoom and rotation), so typing looks like writing
 * straight onto the drawing. While it is open the canvas skips that text.
 */
export class TextEditor {
  private textarea: HTMLTextAreaElement | null = null;
  private elementId: string | null = null;
  /** Whether the box was opened on a shape that had no label: what is typed is its first. */
  private firstLabel = false;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly editor: Editor,
    private readonly layer: HTMLElement,
  ) {}

  get active(): boolean {
    return this.textarea !== null;
  }

  /** The font of the text box, while one is open. */
  get font(): FontFamily | null {
    const el = this.elementId ? this.editor.store.get(this.elementId) : undefined;
    return this.textarea && el && hasText(el) ? this.fontOf(el) : null;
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
    this.firstLabel = isShape(el) && el.text === '';
    store.setApp({ editingId: id, selectedIds: new Set() });

    textarea.addEventListener('input', () => this.onInput());
    textarea.addEventListener('blur', (event) => {
      if (!keepsEditing(event.relatedTarget)) this.finish();
    });
    textarea.addEventListener('keydown', (event) => {
      // Keys typed here are text, not canvas shortcuts.
      event.stopPropagation();
      if (isComposing(event)) return;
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

  /**
   * The font the text of `el` is typed in. A shape that had no label had no
   * font that showed: its first label is written in the font new text is
   * written in now, like the first text of anything else. That is settled
   * when the box opens, not by what it holds at the moment: a label keeps
   * its font while it is edited, also when the box is empty on the way
   * (cleared and brought back by the box's own undo, or replaced as a whole
   * through an input method).
   */
  private fontOf(el: ShapeElement | TextElement): FontFamily {
    return this.firstLabel ? this.editor.store.app.current.fontFamily : el.fontFamily;
  }

  /**
   * `el` with `text` as its label; `el` itself when that is its label
   * already, so that a box opened and closed again leaves nothing to undo.
   * A first label brings its font along.
   */
  private labelled(el: ShapeElement, text: string): ShapeElement {
    return text === el.text ? el : { ...el, text, fontFamily: this.fontOf(el) };
  }

  private onInput(): void {
    const { store } = this.editor;
    const el = this.elementId ? store.get(this.elementId) : undefined;
    if (!el || !hasText(el) || !this.textarea) return;
    const text = this.textarea.value;
    this.replace(el.type === 'text' ? fitTextSize({ ...el, text }) : this.labelled(el, text));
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
        this.replace(growToFitLabel(this.labelled(el, text)));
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
    const font = this.fontOf(el);
    style.font = fontString(el.fontSize, font);
    style.lineHeight = String(lineHeightOf(font));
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
      height = Math.max(textarea.scrollHeight, lineHeightPx(el.fontSize, font));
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
