import { invoke } from '@tauri-apps/api/core';
import { toast } from './dom';
import type { Editor } from './editor';
import { canvasToBlob, renderToCanvas, renderToSvg, sceneTexts, type ExportOptions } from './export';
import { embeddedFontCss } from './fontEmbed';
import { loadFontsFor } from './fonts';
import { fromExcalidraw, restoreElements } from './interop';
import type { SceneElement, SceneFile } from './types';
import { stemOf, type Workspace } from './workspace';

/** True inside the desktop app, false when the page runs in a plain browser. */
export const IS_TAURI = '__TAURI_INTERNALS__' in window;

const DEFAULT_NAME = '未命名画板';

// Shortcuts can reach us twice (webview and native menu); one dialog at a time.
let dialogOpen = false;

async function withDialog(action: () => Promise<void>): Promise<void> {
  if (dialogOpen) return;
  dialogOpen = true;
  try {
    await action();
  } catch (error) {
    toast(typeof error === 'string' ? error : error instanceof Error ? error.message : '操作失败');
  } finally {
    dialogOpen = false;
  }
}

function baseName(editor: Editor): string {
  return (editor.store.app.fileName ?? DEFAULT_NAME).replace(/\.(inkboard|excalidraw|json)$/i, '');
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Lets the user pick a file in the browser; resolves to `null` if they cancel. */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

interface ParsedScene {
  elements: SceneElement[];
  background?: string;
  grid?: boolean;
  skipped: number;
}

/** Parses the text of a saved drawing, ours or Excalidraw's. */
function parseScene(text: string): ParsedScene {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('无法读取：文件不是有效的 JSON');
  }
  const scene = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const appState = (typeof scene.appState === 'object' && scene.appState !== null ? scene.appState : {}) as Record<string, unknown>;
  const background = typeof appState.viewBackgroundColor === 'string' ? appState.viewBackgroundColor : undefined;
  if (scene.type === 'inkboard') {
    return {
      elements: restoreElements(scene.elements),
      background,
      grid: typeof appState.gridEnabled === 'boolean' ? appState.gridEnabled : undefined,
      skipped: 0,
    };
  }
  if (scene.type === 'excalidraw') return { ...fromExcalidraw(scene.elements), background };
  throw new Error('无法读取：不是砚图或 Excalidraw 画板文件');
}

/** Creating a drawing; guarded like the dialogs because ⌘N can arrive twice. */
export function newScene(workspace: Workspace): Promise<void> {
  return withDialog(async () => {
    await workspace.create();
  });
}

/**
 * Copies a drawing from anywhere on disk (ours or Excalidraw's) into the
 * workspace as a new file and opens it. The original is never written to.
 */
export function importScene(workspace: Workspace): Promise<void> {
  return withDialog(async () => {
    let name: string;
    let contents: string;
    if (IS_TAURI) {
      const opened = await invoke<{ name: string; contents: string } | null>('open_scene');
      if (!opened) return;
      ({ name, contents } = opened);
    } else {
      const file = await pickFile('.inkboard,.excalidraw,.json,application/json');
      if (!file) return;
      name = file.name;
      contents = await file.text();
    }
    const scene = parseScene(contents);
    const file: SceneFile = {
      type: 'inkboard',
      version: scene.elements.some((el) => el.type === 'formula') ? 2 : 1,
      elements: scene.elements,
      appState: { viewBackgroundColor: scene.background ?? '#ffffff', gridEnabled: scene.grid ?? false },
    };
    const added = await workspace.add(name.replace(/\.(inkboard|excalidraw|json)$/i, ''), JSON.stringify(file, null, 2));
    if (added && scene.skipped) toast(`已导入，忽略了 ${scene.skipped} 个暂不支持的元素（图片、框架等）`);
  });
}

/** Saves a copy of the open drawing outside the workspace. The open file stays the same. */
export function exportCopy(editor: Editor): Promise<void> {
  return withDialog(async () => {
    editor.finishEditing();
    const contents = JSON.stringify(editor.sceneFile(), null, 2);
    const suggestedName = `${baseName(editor)}.inkboard`;
    if (IS_TAURI) {
      const saved = await invoke<{ name: string } | null>('save_scene', { contents, suggestedName });
      if (saved) toast(`已导出“${saved.name}”`);
    } else {
      download(new Blob([contents], { type: 'application/json' }), suggestedName);
    }
  });
}

/** Elements an export covers: the selection if there is one, else the whole drawing. */
export function exportTargets(editor: Editor): readonly SceneElement[] {
  const selected = editor.store.selected();
  return selected.length ? selected : editor.store.elements;
}

/**
 * Saves the drawing (or the selection) as an image. With `embedFonts`, an
 * SVG carries the font files it uses, so it looks the same on any machine.
 */
export function exportImage(editor: Editor, format: 'png' | 'svg', options: ExportOptions, embedFonts = true): Promise<void> {
  return withDialog(async () => {
    const elements = exportTargets(editor);
    if (elements.length === 0) throw new Error('画板是空的，没有可导出的内容');
    const texts = sceneTexts(elements);
    let blob: Blob;
    if (format === 'png') {
      // Text outside the viewport may never have been painted, so its fonts may not be loaded yet.
      await loadFontsFor(texts);
      blob = await canvasToBlob(renderToCanvas(elements, options));
    } else {
      const fontCss = embedFonts ? await embeddedFontCss(texts) : '';
      blob = new Blob([renderToSvg(elements, options, fontCss)], { type: 'image/svg+xml' });
    }
    const suggestedName = `${baseName(editor)}.${format}`;
    if (IS_TAURI) {
      const saved = await invoke<{ name: string } | null>('export_file', {
        suggestedName,
        extension: format,
        dataBase64: await blobToBase64(blob),
      });
      if (saved) toast(`已导出 ${saved.name}`);
    } else {
      download(blob, suggestedName);
    }
  });
}

export async function copyImage(editor: Editor, options: ExportOptions): Promise<void> {
  const elements = exportTargets(editor);
  if (elements.length === 0) {
    toast('画板是空的，没有可复制的内容');
    return;
  }
  try {
    // Passing a promise keeps the write inside the click's user activation in Safari/WebKit.
    const blob = loadFontsFor(sceneTexts(elements)).then(() => canvasToBlob(renderToCanvas(elements, options)));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('图片已复制到剪贴板');
  } catch {
    toast('无法写入剪贴板，请改用“保存 PNG”');
  }
}

let lastTitle = '';

/** Keeps the window title showing the open drawing, and a mark while a save is failing. */
export function syncTitle(editor: Editor, workspace: Workspace): void {
  const name = stemOf(editor.store.app.fileName ?? DEFAULT_NAME);
  const title = `${workspace.state.status === 'error' ? '● ' : ''}${name} — 砚图 · YanSketch`;
  if (title === lastTitle) return;
  lastTitle = title;
  document.title = title;
  if (IS_TAURI) void invoke('set_window_title', { title }).catch(() => {});
}
