import './styles.css';

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CommandId, Commands } from './commands';
import { confirmDialog, h, toast } from './dom';
import { attachFileDrop } from './dropFiles';
import { Editor } from './editor';
import { loadBaseFonts, onFontsLoaded } from './fonts';
import { restoreStyle } from './interop';
import { IS_TAURI, exportCopy, importScene, newScene, syncTitle } from './io';
import { attachKeyboard, shortcutJustHandled } from './keyboard';
import { choosePictures, insertPictureFiles } from './pictureIntake';
import { DESKTOP_LIMITS, SMALL_LIMITS, SPOOL_MAX_AGE_MS } from './pictures';
import { openPictureSpool } from './pictureSpool';
import { attachPointer } from './pointer';
import { sceneHost } from './sceneHost';
import { mountSidebar, type SortOrder } from './sidebar';
import { mountUI } from './ui';
import { debounce, isTyping } from './util';
import { JOURNAL_KEY, LEGACY_KEY, Workspace } from './workspace';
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

/** Whether the drawing left by the last session, if any, names pictures without their bytes. */
function journalNamesPictures(): boolean {
  try {
    // As the journal's text has it: the drawing is a string inside it, its quotes escaped.
    return localStorage.getItem(JOURNAL_KEY)?.includes('\\"absent\\"') ?? false;
  } catch {
    return false;
  }
}

async function start(): Promise<void> {
  const root = document.getElementById('app')!;
  const stage = h('div', { class: 'stage' });
  root.append(stage);

  // Where pictures are kept ahead of the journal is opened meanwhile, and waited for as briefly:
  // a resumed drawing asks it for its pictures. Without it, the app goes on with small pictures only.
  const opened = openPictureSpool();
  // A drawing to be resumed that only names some of its pictures finds them there: for that it is worth a longer
  // wait than a start otherwise is. Begun without it, its first save fails for want of them and says so.
  const opening = Promise.race([opened, new Promise<null>((resolve) => setTimeout(() => resolve(null), journalNamesPictures() ? 6000 : 1500))]);
  // Text is measured with the real fonts, so wait for them (briefly) before
  // a drawing is shown. Anything that arrives later triggers a re-measure.
  await Promise.race([loadBaseFonts(), new Promise((resolve) => setTimeout(resolve, 1500))]);
  const spool = await opening;

  const editor = new Editor(stage);
  const { store } = editor;
  const sidebarSettings = restoreSettings(editor);
  // Saved under the new key before the workspace migrates the old autosave away.
  saveSettings(editor, sidebarSettings);

  const backend = IS_TAURI ? tauriBackend : new BrowserBackend(localStorage);
  editor.pictures.spool = spool;
  // Large pictures only where a journal can leave them out, and where the board is a file rather than the browser's small store.
  editor.pictureLimits = backend.native && spool ? DESKTOP_LIMITS : SMALL_LIMITS;
  // Not open in time is not "none": a resumed drawing gives up no picture for want of it while it may still come,
  // and once it has, the app goes on as if it had been there from the start.
  if (!spool) {
    editor.pictures.expectSpool(opened, () => {
      if (backend.native) editor.pictureLimits = DESKTOP_LIMITS;
    });
  }
  const workspace = new Workspace(sceneHost(editor), backend, { storage: localStorage, toast, confirm: confirmDialog });
  // Handles for poking at the app from the dev console; not present in builds.
  if (import.meta.env.DEV) Object.assign(window, { editor, workspace, backend, spool });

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
  /**
   * A dialog is open over the canvas. The native menu stays usable then, but
   * what would change the drawing behind the dialog waits, as the canvas
   * shortcuts do: a dialog such as the export preview shows the drawing as it was.
   */
  const inDialog = () => document.querySelector('.modal-backdrop') !== null;
  commands = {
    new: () => void newScene(workspace),
    // Quick open: the sidebar's search box filters the drawings as you type.
    open: () => {
      showSidebar();
      sidebar.focusSearch();
    },
    import: () => void importScene(workspace, editor),
    // Not from the native menu: the file dialog opens only for a click or a key in the page itself.
    insert_image: () => (inDialog() ? undefined : choosePictures((files) => void insertPictureFiles(editor, files, null))),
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
    undo: () => (isTyping() ? void document.execCommand('undo') : inSidebar() || inDialog() ? undefined : editor.undo()),
    redo: () => (isTyping() ? void document.execCommand('redo') : inSidebar() || inDialog() ? undefined : editor.redo()),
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
    style_sketch: () => (inDialog() ? undefined : editor.setBoardStyle('sketch')),
    style_clean: () => (inDialog() ? undefined : editor.setBoardStyle('clean')),
    toggle_sidebar: () => {
      // The canvas moves under the drawing; the editor scrolls so the drawing stays where it was on screen.
      sidebar.toggle();
      saveSettings(editor, sidebar);
    },
  };

  // Opens what was last worked on (or recovers edits that never reached the
  // disk) before input is attached, so nothing can be drawn onto a canvas
  // that is about to be replaced.
  await workspace.start();
  // What the spool was last handed a month ago leaves it, but for the pictures of the board on screen.
  // Not at once: the first save of a resumed drawing asks the spool for its pictures first.
  setTimeout(() => void editor.pictures.spool?.sweep(new Set(editor.pictures.spoolKeys()), SPOOL_MAX_AGE_MS), 20_000);
  // The layout has settled and the drawing shows where it was left: from here on it stays put
  // in the window when the sidebar opens, closes or is dragged wider.
  editor.holdInWindow();

  const pointer = attachPointer(editor, ui);
  attachKeyboard(editor, pointer, ui, run);
  attachFileDrop(stage, editor, inDialog);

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
      // The drawings, and which of them is a sub-page of which.
      if (event.key?.startsWith('inkboard:ws:') || event.key === 'inkboard:pages:v1') void workspace.refresh();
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
