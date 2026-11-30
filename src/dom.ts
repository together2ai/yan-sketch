type Child = Node | string | null | undefined | false;

type Attrs = Record<string, string | number | boolean | EventListener | null | undefined>;

/**
 * Creates an element. `class`, `html` and `on*` attributes are handled
 * specially; boolean attributes are set when true and omitted when false.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = String(value);
    else if (key === 'html') el.innerHTML = String(value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

let host: HTMLElement = document.body;

/** Sets where dialogs and toasts are mounted (inside the themed app root). */
export function setDialogHost(el: HTMLElement): void {
  host = el;
}

export interface Modal {
  close(): void;
}

/** Opens a centred dialog. Escape or a click on the backdrop closes it. */
export function openModal(title: string, body: Node, onClose?: () => void): Modal {
  const close = () => {
    backdrop.remove();
    window.removeEventListener('keydown', onKey, true);
    onClose?.();
  };
  const onKey = (event: KeyboardEvent) => {
    // With dialogs stacked, Escape closes only the one on top.
    if (event.key !== 'Escape' || Array.from(host.querySelectorAll('.modal-backdrop')).pop() !== backdrop) return;
    event.stopPropagation();
    close();
  };
  const dialog = h(
    'div',
    { class: 'modal island', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', { class: 'modal-header' }, h('h2', {}, title), h('button', { class: 'icon-btn', title: '关闭', onclick: close }, '✕')),
    body,
  );
  const backdrop = h('div', { class: 'modal-backdrop' }, dialog);
  backdrop.addEventListener('pointerdown', (event) => {
    if (event.target === backdrop) close();
  });
  window.addEventListener('keydown', onKey, true);
  host.append(backdrop);
  return { close };
}

/** Asks a yes/no question; resolves to false if the dialog is dismissed. */
export function confirmDialog(message: string, confirmLabel: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    const confirm = h(
      'button',
      {
        class: 'btn btn-danger',
        onclick: () => {
          answer = true;
          modal.close();
        },
      },
      confirmLabel,
    );
    const body = h(
      'div',
      { class: 'modal-body' },
      h('p', {}, message),
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => modal.close() }, '取消'), confirm),
    );
    const modal = openModal('请确认', body, () => resolve(answer));
    confirm.focus();
  });
}

let toastTimer: number | undefined;

/**
 * Shows a short message at the bottom of the window, in place of the one
 * showing there. A `remark` is said only when nothing else is: it is not
 * worth cutting short a message the user has only just been given.
 */
export function toast(message: string, remark = false): void {
  const showing = host.querySelector('.toast');
  if (showing && remark) return;
  showing?.remove();
  const el = h('div', { class: 'toast', role: 'status' }, message);
  host.append(el);
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.remove(), 3200);
}
