import './styles.css';

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CommandId, Commands } from './commands';
import { confirmDialog, h, toast } from './dom';
import { Editor } from './editor';
import { loadBaseFonts, onFontsLoaded } from './fonts';
import { restoreStyle } from './interop';
import { IS_TAURI, exportCopy, importScene, newScene, syncTitle } from './io';
import { attachKeyboard, shortcutJustHandled } from './keyboard';
import { attachPointer } from './pointer';
import { sceneHost } from './sceneHost';
import { mountSidebar, type SortOrder } from './sidebar';
import { mountUI } from './ui';
import { debounce, isTyping } from './util';
import { LEGACY_KEY, Workspace } from './workspace';
import { BrowserBackend } from './workspaceBrowser';
import { tauriBackend } from './workspaceTauri';

/**
 * Preferences that belong to the app rather than to a drawing. Drawings
 * themselves live in the workspace (see workspace.ts).
 */
const SETTINGS_KEY = 'inkboard:settings:v1';

/** Preferences of the sidebar, saved with the rest. */
interface SidebarSettings {
  open: boolean;
  sort: SortOrder;
}

/** Applies saved preferences and returns those of the sidebar. */
function restoreSettings(editor: Editor): SidebarSettings {
  let app: Record<string, unknown> = {};
  try {
    // Before the workspace existed, preferences were saved with the drawing.
    const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? 'null')?.app;
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') ?? legacy;
    if (typeof saved === 'object' && saved !== null) app = saved;
  } catch {
    // Damaged or unavailable storage: start with the defaults.
  }

  editor.store.setApp({
    theme: app.theme === 'dark' ? 'dark' : 'light',
    toolLocked: app.toolLocked === true,
    // Checked value by value: a stale or damaged setting must not reach the renderer.
    current: restoreStyle(app.current),
  });
  return { open: app.sidebarOpen !== false, sort: app.sidebarSort === 'name' ? 'name' : 'recent' };
}

function saveSettings(editor: Editor, sidebar: SidebarSettings): void {
  const { theme, toolLocked, current } = editor.store.app;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ theme, toolLocked, current, sidebarOpen: sidebar.open, sidebarSort: sidebar.sort }));
  } catch {
    // Storage full or unavailable: only preferences are lost.
  }
}

async function start(): Promise<void> {
  const root = document.getElementById('app')!;
  const stage = h('div', { class: 'stage' });
  root.append(stage);

  // Text is measured with the real fonts, so wait for them (briefly) before
  // a drawing is shown. Anything that arrives later triggers a re-measure.
  await Promise.race([loadBaseFonts(), new Promise((resolve) => setTimeout(resolve, 1500))]);

  const editor = new Editor(stage);
  const { store } = editor;
  const sidebarSettings = restoreSettings(editor);
  // Saved under the new key before the workspace migrates the old autosave away.
  saveSettings(editor, sidebarSettings);

  const backend = IS_TAURI ? tauriBackend : new BrowserBackend(localStorage);
  const workspace = new Workspace(sceneHost(editor), backend, { storage: localStorage, toast, confirm: confirmDialog });
  // Handles for poking at the app from the dev console; not present in builds.
  if (import.meta.env.DEV) Object.assign(window, { editor, workspace, backend });

  let commands: Commands | null = null;
  const run = (id: CommandId) => commands?.[id]();
  const ui = mountUI(root, editor, run);
  const sidebar = mountSidebar(
    root,
    workspace,
    {
      openMenu: ui.openMenuAt,
      importFile: () => run('import'),
      toggleSidebar: () => run('toggle_sidebar'),
      preferencesChanged: () => saveSettings(editor, sidebar),
    },
    sidebarSettings,
  );
  /** The drawings are in the sidebar: bring it up for commands that work in it. */
  const showSidebar = () => {
    if (!sidebar.open) run('toggle_sidebar');
  };
  /** Focus is in the sidebar's list, where the Edit menu has nothing to act on. */
  const inSidebar = () => document.activeElement?.closest('.sidebar') != null;
  commands = {
    new: () => void newScene(workspace),
    // Quick open: the sidebar's search box filters the drawings as you type.
    open: () => {
      showSidebar();
      sidebar.focusSearch();
    },
    import: () => void importScene(workspace),
    rename: () => {
      showSidebar();
      sidebar.renameCurrent();
    },
    // Everything saves by itself; ⌘S saves right now and says so.
    save: () => void workspace.saveNow(),
    save_as: () => void exportCopy(editor),
    export: () => ui.openExportDialog(),
    help: () => ui.openHelp(),
    // From the native Edit menu. While a text field has focus these belong
    // to the field, so hand them to the browser's own text editing.
    undo: () => (isTyping() ? void document.execCommand('undo') : inSidebar() ? undefined : editor.undo()),
    redo: () => (isTyping() ? void document.execCommand('redo') : inSidebar() ? undefined : editor.redo()),
    select_all: () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement) focused.select();
      else if (!inSidebar()) editor.selectAll();
    },
    zoom_in: () => editor.zoomIn(),
    zoom_out: () => editor.zoomOut(),
    zoom_reset: () => editor.zoomTo(1),
    zoom_fit: () => editor.zoomToFit(),
    toggle_grid: () => store.setApp({ gridEnabled: !store.app.gridEnabled }),
    toggle_theme: () => store.setApp({ theme: store.app.theme === 'dark' ? 'light' : 'dark' }),
    toggle_sidebar: () => {
      const stageLeft = () => stage.getBoundingClientRect().left;
      const before = stageLeft();
      sidebar.toggle();
      // The canvas moved under the drawing; scroll so the drawing stays where it was on screen.
      store.setApp({ scrollX: store.app.scrollX - (stageLeft() - before) / store.app.zoom });
      saveSettings(editor, sidebar);
    },
  };

  // Opens what was last worked on (or recovers edits that never reached the
  // disk) before input is attached, so nothing can be drawn onto a canvas
  // that is about to be replaced.
  await workspace.start();

  const pointer = attachPointer(editor, ui);
  attachKeyboard(editor, pointer, ui, run);

  store.subscribe(debounce(() => saveSettings(editor, sidebar), 400));
  // Closing or reloading: there is no time to wait for the disk, so pending
  // edits go to the journal and are picked up on the next launch.
  window.addEventListener('pagehide', () => workspace.persistNow());
  window.addEventListener('beforeunload', () => workspace.persistNow());
  // Leaving the window is a good moment to save; coming back, to notice
  // files that changed in the meantime.
  window.addEventListener('blur', () => void workspace.flush());
  window.addEventListener('focus', () => void workspace.refresh());
  // In the browser the "folder" is localStorage, which other tabs can change.
  if (!IS_TAURI) {
    window.addEventListener('storage', (event) => {
      if (event.key?.startsWith('inkboard:ws:')) void workspace.refresh();
    });
  }
  const title = () => syncTitle(editor, workspace);
  editor.onFrame(title);
  workspace.subscribe(title);
  title();

  // Fonts that finish loading later change text metrics. The explicit
  // listener covers faces we asked for; `loadingdone` covers those the
  // browser fetched on its own (for the text box) and is not reliable alone.
  // Re-measuring is not an edit: it must not mark the drawing unsaved.
  editor.untracked = (change) => workspace.untracked(change);
  onFontsLoaded(() => editor.refitText());
  document.fonts.addEventListener('loadingdone', () => editor.refitText());

  // Keep the page itself from zooming; the canvas handles zoom.
  document.addEventListener(
    'wheel',
    (event) => {
      if (event.ctrlKey || event.metaKey) event.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener('gesturestart', (event) => event.preventDefault());

  if (IS_TAURI) {
    // Items of the native application menu arrive as events carrying a command id.
    void listen<string>('menu', (event) => {
      if (shortcutJustHandled()) return;
      if (commands && event.payload in commands) commands[event.payload as CommandId]();
    });
    // Quit and the window's close button ask first, so the last edits reach
    // the disk. If the disk is slow they are in the journal already.
    void listen('quit-requested', async () => {
      editor.finishEditing();
      workspace.persistNow();
      await Promise.race([workspace.flush().catch(() => false), new Promise((resolve) => setTimeout(resolve, 3000))]);
      await invoke('quit_app');
    });
    // The webview's own right-click menu (Reload, Inspect…) has no place in the app.
    document.addEventListener('contextmenu', (event) => event.preventDefault());
  }
}

void start();
