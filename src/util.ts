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
/**
 * True while an input method is composing: the key is the input method's.
 * That includes the Enter that confirms a candidate, which WebKit delivers
 * after the composition has ended, recognisable only by key code 229.
 */
export function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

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

/** The bytes base64 text stands for; `null` when it is no base64. */
export function base64ToBytes(text: string): Uint8Array | null {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Base64 of text encoded as UTF-8 (plain `btoa` only accepts Latin-1). */
export function textToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

/**
 * `text` without the characters XML cannot hold (control characters other
 * than tab and line breaks, lone surrogates, the two non-characters), so
 * that a document built from it can be read back.
 */
export function xmlSafe(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

/** Cuts text to at most `max` UTF-16 units without leaving half of a surrogate pair at the end. */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
}
