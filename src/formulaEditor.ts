import { rebindArrows } from './bindings';
import { h, toast } from './dom';
import type { Editor } from './editor';
import { elementBounds, fitFormulaSize } from './elements';
import { formulaError, isFormulaEngineLoaded, loadFormulaEngine, MAX_LATEX_LENGTH } from './formula';
import type { FormulaElement } from './types';
import { isComposing, keepsEditing } from './util';

/** Common building blocks, inserted at the cursor. The label is what the button shows. */
const SNIPPETS: { label: string; title: string; latex: string }[] = [
  { label: 'a⁄b', title: '分数', latex: '\\frac{a}{b}' },
  { label: 'x²', title: '上标', latex: '^{2}' },
  { label: 'xᵢ', title: '下标', latex: '_{i}' },
  { label: '√', title: '根号', latex: '\\sqrt{x}' },
  { label: '∑', title: '求和', latex: '\\sum_{i=1}^{n}' },
  { label: '∫', title: '积分', latex: '\\int_{a}^{b}' },
  { label: 'lim', title: '极限', latex: '\\lim_{x \\to 0}' },
  { label: '[ ]', title: '矩阵', latex: '\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}' },
  { label: '{', title: '分段函数', latex: '\\begin{cases} a, & x > 0 \\\\ b, & x \\le 0 \\end{cases}' },
  { label: 'α', title: '希腊字母 alpha', latex: '\\alpha' },
  { label: 'π', title: '圆周率', latex: '\\pi' },
  { label: '∞', title: '无穷', latex: '\\infty' },
  { label: '≤', title: '小于等于', latex: '\\le' },
  { label: '≠', title: '不等于', latex: '\\ne' },
  { label: '×', title: '乘号', latex: '\\times' },
  { label: '→', title: '箭头', latex: '\\to' },
];

const HINT = 'Enter 完成 · Shift+Enter 换行';

/**
 * Editing a formula's LaTeX source: a small panel docked beside the formula
 * while the canvas keeps drawing the typeset result, which serves as the
 * live preview. What is being typed only reaches the element while it
 * typesets, so a half-written command never blanks the preview, and an edit
 * that ends invalid falls back to the last good source.
 */
export class FormulaEditor {
  private panel: HTMLElement | null = null;
  private input: HTMLTextAreaElement | null = null;
  private status: HTMLElement | null = null;
  private elementId: string | null = null;
  /** Latest source known to typeset; what the element holds. */
  private lastValid = '';
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly editor: Editor,
    private readonly layer: HTMLElement,
  ) {}

  get active(): boolean {
    return this.panel !== null;
  }

  /** Gives the keyboard back to the source box. False if there is none. */
  focus(): boolean {
    this.input?.focus({ preventScroll: true });
    return this.input !== null;
  }

  /** Whether `target` is the source box. */
  owns(target: EventTarget | null): boolean {
    return target !== null && target === this.input;
  }

  private target(): FormulaElement | undefined {
    const el = this.elementId ? this.editor.store.get(this.elementId) : undefined;
    return el?.type === 'formula' ? el : undefined;
  }

  /** Puts `latex` on the formula being edited; arrows attached to it follow its new box. */
  private apply(latex: string): void {
    const current = this.target();
    if (!current || current.latex === latex) return;
    const next = fitFormulaSize({ ...current, latex });
    const { store } = this.editor;
    store.setElements(rebindArrows(store.elements.map((el) => (el.id === next.id ? next : el))));
  }

  start(id: string): void {
    this.finish();
    const { store } = this.editor;
    const el = store.get(id);
    if (!el || el.type !== 'formula') return;

    const input = h('textarea', {
      class: 'formula-input',
      rows: 1,
      spellcheck: 'false',
      placeholder: '输入 LaTeX，例如 E = mc^2',
      maxlength: MAX_LATEX_LENGTH,
      autocapitalize: 'off',
      autocorrect: 'off',
      'aria-label': '公式的 LaTeX 源码',
    });
    input.value = el.latex;
    const status = h('div', { class: 'formula-status', role: 'status' }, HINT);
    const snippets = h(
      'div',
      { class: 'formula-snippets' },
      ...SNIPPETS.map(({ label, title, latex }) =>
        h('button', { class: 'formula-snippet', title: `${title}  ${latex}`, 'aria-label': title, onclick: () => this.insert(latex) }, label),
      ),
    );
    const panel = h('div', { class: 'formula-editor island' }, input, snippets, status);
    // Clicking a snippet or the panel itself must not blur the text box, which would end the edit.
    panel.addEventListener('mousedown', (event) => {
      if (event.target !== input) event.preventDefault();
    });
    this.layer.append(panel);
    this.panel = panel;
    this.input = input;
    this.status = status;
    this.elementId = id;
    // Source loaded from a file may itself be invalid; then there is nothing good to fall back to.
    this.lastValid = formulaError(el.latex) ? '' : el.latex;
    store.setApp({ editingId: id, selectedIds: new Set() });

    input.addEventListener('input', () => this.onInput());
    input.addEventListener('blur', (event) => {
      if (!keepsEditing(event.relatedTarget)) this.finish();
    });
    input.addEventListener('keydown', (event) => {
      // Keys typed here are LaTeX, not canvas shortcuts.
      event.stopPropagation();
      // The Enter that picks a candidate of an input method is not the one that finishes the formula.
      if (isComposing(event)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        this.finish();
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        // Enter on a formula that does not typeset keeps the editor open to fix it.
        if (this.draftError()) this.panel?.classList.add('invalid');
        else this.finish();
      }
    });
    this.unsubscribe = store.subscribe(() => this.layout());

    if (!isFormulaEngineLoaded()) {
      status.textContent = '正在加载公式引擎…';
      void loadFormulaEngine().then(
        () => this.onInput(),
        () => {
          if (this.status) this.status.textContent = '公式引擎加载失败，请重试';
        },
      );
    }
    this.layout();
    input.focus({ preventScroll: true });
    input.select();
  }

  /** Why the text in the box does not typeset, or `null` when it does (or cannot be checked yet). */
  private draftError(): string | null {
    const draft = this.input?.value ?? '';
    return draft.trim() ? formulaError(draft) : null;
  }

  private onInput(): void {
    const { input, status, panel } = this;
    if (!input || !status || !panel) return;
    const error = this.draftError();
    if (!error) {
      this.lastValid = input.value;
      this.apply(input.value);
    }
    panel.classList.toggle('invalid', error !== null);
    status.textContent = error ? `公式有误：${error}` : isFormulaEngineLoaded() ? HINT : '正在加载公式引擎…';
    this.layout();
  }

  /** Replaces the selection in the text box with `latex`. */
  private insert(latex: string): void {
    const input = this.input;
    if (!input) return;
    // What follows is typed into the source: the keyboard comes back from wherever it was,
    // such as the font size field.
    input.focus({ preventScroll: true });
    input.setRangeText(latex, input.selectionStart, input.selectionEnd, 'end');
    this.onInput();
  }

  /** Closes the panel and commits the formula. One left empty is removed. */
  finish(): void {
    const { panel, input } = this;
    const id = this.elementId;
    if (!panel || !input || !id) return;
    const error = this.draftError();
    const latex = (error ? this.lastValid : input.value).trim();
    // Clear first: removing the panel fires `blur`, which calls back in here.
    this.panel = this.input = this.status = null;
    this.elementId = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    panel.remove();

    const { store } = this.editor;
    const el = store.get(id);
    let kept = false;
    if (el?.type === 'formula') {
      if (latex) {
        const next = fitFormulaSize({ ...el, latex });
        store.setElements(rebindArrows(store.elements.map((other) => (other.id === id ? next : other))));
        kept = true;
      } else {
        store.setElements(rebindArrows(store.elements.filter((other) => other.id !== id)));
      }
    }
    if (error) toast(kept ? `公式有误，已保留上一次的内容（${error}）` : `公式有误，未插入（${error}）`);
    store.setApp({ editingId: null, selectedIds: new Set(kept ? [id] : []) });
    this.editor.commit();
  }

  /** Docks the panel under the formula (above it near the bottom edge), following pan and zoom. */
  private layout(): void {
    const { panel, input } = this;
    const el = this.target();
    if (!panel || !input || !el) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`;

    const { zoom, scrollX, scrollY } = this.editor.store.app;
    const [x1, y1, x2, y2] = elementBounds(el);
    const margin = 8;
    const gap = 12;
    const centre = ((x1 + x2) / 2 + scrollX) * zoom;
    const top = (y1 + scrollY) * zoom;
    const bottom = (y2 + scrollY) * zoom;
    const { offsetWidth: width, offsetHeight: height } = panel;
    const { clientWidth: stageWidth, clientHeight: stageHeight } = this.layer;
    const below = bottom + gap;
    const fitsBelow = below + height <= stageHeight - margin;
    const y = fitsBelow ? below : Math.max(margin, top - gap - height);
    const x = Math.min(Math.max(margin, centre - width / 2), Math.max(margin, stageWidth - width - margin));
    panel.style.left = `${x}px`;
    panel.style.top = `${Math.min(y, Math.max(margin, stageHeight - height - margin))}px`;
  }
}
