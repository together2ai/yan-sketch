import type { RunCommand } from './commands';
import { GRID_SIZE } from './constants';
import type { Editor } from './editor';
import { isTyped } from './elements';
import { pasteClipboard, pastedPictures } from './pictureIntake';
import type { PointerController, PointerHooks } from './pointer';
import type { ToolType } from './types';
import { IS_MAC, isTyping } from './util';

const TOOL_KEYS: Record<string, ToolType> = {
  h: 'hand',
  v: 'selection',
  '1': 'selection',
  r: 'rectangle',
  '2': 'rectangle',
  d: 'diamond',
  '3': 'diamond',
  o: 'ellipse',
  '4': 'ellipse',
  a: 'arrow',
  '5': 'arrow',
  l: 'line',
  '6': 'line',
  p: 'freedraw',
  '7': 'freedraw',
  t: 'text',
  '8': 'text',
  f: 'formula',
  '9': 'formula',
  m: 'markdown',
  e: 'eraser',
  '0': 'eraser',
};

const ARROW_KEYS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

let shortcutHandledAt = -Infinity;

/**
 * True right after the webview handled a keyboard shortcut. Some platforms
 * also deliver the same key press to the native menu; its command must then
 * be ignored, or an undo would run twice.
 */
export function shortcutJustHandled(): boolean {
  return performance.now() - shortcutHandledAt < 150;
}

export function attachKeyboard(editor: Editor, pointer: PointerController, hooks: PointerHooks, run: RunCommand): void {
  const { store } = editor;

  /**
   * Commands of the app as a whole (with Cmd or Ctrl held). Unlike the
   * canvas shortcuts they work wherever the focus is: in a text box, the
   * sidebar's search box or a name being edited.
   */
  function onAppKey(event: KeyboardEvent, key: string): boolean {
    const shift = event.shiftKey;
    if (event.code === 'Backslash') {
      run('toggle_sidebar');
      return true;
    }
    switch (key) {
      case 's':
        run(shift ? 'save_as' : 'save');
        return true;
      case 'o':
        run(shift ? 'import' : 'open');
        return true;
      case 'n':
        run('new');
        return true;
      case 'e':
        if (!shift) return false;
        run('export');
        return true;
    }
    return false;
  }

  /** Canvas shortcuts with Cmd (macOS) or Ctrl held. Returns whether the key was handled. */
  function onModKey(event: KeyboardEvent, key: string): boolean {
    const shift = event.shiftKey;
    switch (event.code) {
      case 'BracketRight':
        editor.reorder(shift ? 'front' : 'forward');
        return true;
      case 'BracketLeft':
        editor.reorder(shift ? 'back' : 'backward');
        return true;
      case 'Equal':
      case 'NumpadAdd':
        run('zoom_in');
        return true;
      case 'Minus':
      case 'NumpadSubtract':
        run('zoom_out');
        return true;
      case 'Digit0':
      case 'Numpad0':
        run('zoom_reset');
        return true;
      case 'Quote':
        run('toggle_grid');
        return true;
    }
    switch (key) {
      case 'z':
        if (shift) editor.redo();
        else editor.undo();
        return true;
      case 'y':
        editor.redo();
        return true;
      case 'a':
        editor.selectAll();
        return true;
      case 'd':
        editor.duplicateSelected();
        return true;
      case 'g':
        if (shift) editor.ungroup();
        else editor.group();
        return true;
      case 'Backspace':
      case 'Delete':
        editor.deleteSelected();
        return true;
    }
    return false;
  }

  function onPlainKey(event: KeyboardEvent, key: string): boolean {
    if (key === 'Escape') {
      hooks.closePopups();
      store.setApp({ tool: 'selection', selectedIds: new Set() });
      return true;
    }
    if (key === 'Backspace' || key === 'Delete') {
      editor.deleteSelected();
      return true;
    }
    if (key === ' ') {
      pointer.setSpaceDown(true);
      return true;
    }
    if (key === 'F2') {
      run('rename');
      return true;
    }
    if (key === 'Enter') {
      const selected = store.selected();
      if (selected.length !== 1 || !isTyped(selected[0])) return false;
      editor.editText(selected[0].id);
      return true;
    }
    const direction = ARROW_KEYS[key];
    if (direction) {
      const step = store.app.gridEnabled ? GRID_SIZE : event.shiftKey ? 10 : 1;
      editor.nudge(direction[0] * step, direction[1] * step);
      return true;
    }
    if (event.shiftKey) {
      if (event.code === 'Digit1') {
        run('zoom_fit');
        return true;
      }
      if (key === '?') {
        run('help');
        return true;
      }
      return false;
    }
    if (key === 'q') {
      store.setApp({ toolLocked: !store.app.toolLocked });
      return true;
    }
    // Not a tool: a picture is chosen from files, not drawn.
    if (key === 'i') {
      run('insert_image');
      return true;
    }
    const tool = TOOL_KEYS[key];
    if (tool) {
      editor.setTool(tool);
      return true;
    }
    return false;
  }

  /** The key of an event as the shortcuts name it, and whether the platform's command key is held with it. */
  const keyOf = (event: KeyboardEvent) => ({
    key: event.key.length === 1 ? event.key.toLowerCase() : event.key,
    mod: IS_MAC ? event.metaKey : event.ctrlKey,
  });
  /** Whether a key is not for the shortcuts at all: an input method has it, or a dialog is open. */
  const notOurs = (event: KeyboardEvent): boolean => event.isComposing || document.querySelector('.modal-backdrop') !== null;

  // The app's own commands are heard on the way down, before whatever has the
  // keyboard: a box that text is typed into keeps its keys from the canvas,
  // and would keep these with them.
  window.addEventListener(
    'keydown',
    (event) => {
      if (notOurs(event)) return;
      const { key, mod } = keyOf(event);
      if (mod && !event.altKey && onAppKey(event, key)) {
        event.preventDefault();
        shortcutHandledAt = performance.now();
      }
    },
    true,
  );

  window.addEventListener('keydown', (event) => {
    // That includes a command of the app, handled on its way down.
    if (event.defaultPrevented || notOurs(event) || isTyping()) return;
    const { key, mod } = keyOf(event);
    const handled = mod ? onModKey(event, key) : !event.metaKey && !event.ctrlKey && !event.altKey && onPlainKey(event, key);
    if (handled) {
      event.preventDefault();
      shortcutHandledAt = performance.now();
    }
  });

  window.addEventListener('keyup', (event) => {
    if (event.key === ' ') pointer.setSpaceDown(false);
  });
  window.addEventListener('blur', () => pointer.setSpaceDown(false));

  // Clipboard: the system events work the same in a browser and in the
  // desktop webview, where the native Edit menu triggers them.
  document.addEventListener('copy', (event) => {
    if (isTyping()) return;
    const text = editor.copySelection();
    if (!text) return;
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
  });
  document.addEventListener('cut', (event) => {
    if (isTyping()) return;
    const text = editor.cutSelection();
    if (!text) return;
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
  });
  document.addEventListener('paste', (event) => {
    if (isTyping()) return;
    const data = event.clipboardData;
    if (!data) return;
    // A drawing, else the pictures the clipboard holds (a screenshot, a copied image or file), else text.
    // In which other forms the text is there tells text that was copied as text from the name of a picture.
    const forms = { html: data.getData('text/html'), rtf: Array.from(data.types ?? []).includes('text/rtf') };
    if (pasteClipboard(editor, data.getData('text/plain'), pastedPictures(data), forms)) event.preventDefault();
  });
}
