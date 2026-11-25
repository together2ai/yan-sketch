const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let id = '';
  for (const byte of bytes) id += ID_ALPHABET[byte % ID_ALPHABET.length];
  return id;
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: number | undefined;
  return (...args: A) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), ms);
  };
}

export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Whether text being edited stays open when the keyboard focus moves to
 * `target`: a control that styles what is being typed, and takes the focus
 * to do so.
 */
export function keepsEditing(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-keeps-editing]') !== null;
}

/** True when keyboard input is going to a text field rather than the canvas. */
export function isTyping(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement || el.isContentEditable) return true;
  if (el instanceof HTMLInputElement) return !['range', 'color', 'checkbox', 'button'].includes(el.type);
  return false;
}

/**
 * Maps `items` through `fn`, returning the original array when nothing
 * changed so callers can detect no-ops by identity.
 */
export function mapPreserving<T>(items: readonly T[], fn: (item: T) => T): readonly T[] {
  let changed = false;
  const next = items.map((item) => {
    const mapped = fn(item);
    if (mapped !== item) changed = true;
    return mapped;
  });
  return changed ? next : items;
}

/** Base64 of raw bytes, in chunks so large inputs do not overflow the argument list. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Base64 of text encoded as UTF-8 (plain `btoa` only accepts Latin-1). */
export function textToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

/** Cuts text to at most `max` UTF-16 units without leaving half of a surrogate pair at the end. */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
}
