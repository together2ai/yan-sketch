import type { RunCommand } from './commands';
import { GRID_SIZE } from './constants';
import type { Editor } from './editor';
import { hasText } from './elements';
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
      if (selected.length !== 1 || !(hasText(selected[0]) || selected[0].type === 'formula')) return false;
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
    const tool = TOOL_KEYS[key];
    if (tool) {
      editor.setTool(tool);
      return true;
    }
    return false;
  }

  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    // Don't steal keys from an open dialog.
    if (document.querySelector('.modal-backdrop')) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const mod = IS_MAC ? event.metaKey : event.ctrlKey;
    let handled = mod && !event.altKey && onAppKey(event, key);
    if (!handled && !isTyping()) {
      if (mod) handled = onModKey(event, key);
      else if (!event.metaKey && !event.ctrlKey && !event.altKey) handled = onPlainKey(event, key);
    }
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
    const text = event.clipboardData?.getData('text/plain');
    if (!text) return;
    editor.paste(text);
    event.preventDefault();
  });
}
