import { invoke } from '@tauri-apps/api/core';
import { toast } from './dom';
import type { Editor } from './editor';
import { canvasToBlob, renderToCanvas, renderToSvg, sceneTexts, type ExportOptions } from './export';
import { sceneVersionOf } from './elements';
import { embeddedFontCss } from './fontEmbed';
import { loadFontsFor } from './fonts';
import { fromExcalidraw, restoreElements, type ImportResult } from './interop';
import { canvasCodec, settlePictures } from './pictureIntake';
import { pictureIds, readSceneFiles, type PictureLimits, type PictureSource } from './pictures';
import type { SceneElement, SceneFile, SceneFileRecord } from './types';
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

/** Longest text read as a drawing at all: no board that large can be saved. */
const MAX_IMPORT_CHARS = 64 << 20;
/** Longest board made of a drawing from elsewhere: it is still to grow, and to be saved. */
const MAX_IMPORTED_CHARS = 60 << 20;
const TOO_LARGE_TO_IMPORT = '文件太大，无法导入';

/**
 * A drawing read from a file. A board of ours comes with its pictures as
 * its file has them, to the letter; an Excalidraw drawing as an import,
 * its pictures still to be seen to (`settlePictures`).
 */
type ParsedScene =
  | { ours: true; elements: SceneElement[]; files: Map<string, SceneFileRecord>; background?: string; grid?: boolean }
  | ({ ours: false; background?: string } & ImportResult);

/** Parses the text of a saved drawing, ours or Excalidraw's. `limits` say which pictures of a foreign one are stored as they are. */
function parseScene(text: string, limits: PictureLimits): ParsedScene {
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
    const elements = restoreElements(scene.elements);
    // Pictures of a board of ours were made here once: they are not looked into again, and what this build
    // cannot show is kept all the same. An element whose picture the file lacks stays, as a missing picture.
    const { held } = readSceneFiles(scene.files);
    const files = new Map<string, SceneFileRecord>();
    for (const id of pictureIds(elements)) {
      const record = held.get(id);
      if (record) files.set(id, record);
    }
    return { ours: true, elements, files, background, grid: typeof appState.gridEnabled === 'boolean' ? appState.gridEnabled : undefined };
  }
  if (scene.type === 'excalidraw') return { ours: false, ...fromExcalidraw(scene.elements, scene.files, limits), background };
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
 * The pictures of an Excalidraw drawing are made into ones a board stores
 * on the way, within the limits `editor` has for pictures here.
 */
export function importScene(workspace: Workspace, editor: Editor): Promise<void> {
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
    if (contents.length > MAX_IMPORT_CHARS) throw new Error(TOO_LARGE_TO_IMPORT);
    const scene = parseScene(contents, editor.pictureLimits);
    let { elements } = scene;
    let pictures: ReadonlyMap<string, SceneFileRecord> = scene.files;
    let dropped = 0;
    if (!scene.ours) {
      const settled = await settlePictures(scene, { limits: editor.pictureLimits, codec: editor.pictureCodec ?? canvasCodec });
      ({ elements, dropped } = settled);
      pictures = settled.files;
    }
    // As a board is saved: the pictures its elements name, by id, after everything else.
    const files: Record<string, SceneFileRecord> = {};
    let any = false;
    for (const id of pictureIds(elements)) {
      const record = pictures.get(id);
      if (!record) continue;
      files[id] = { mimeType: record.mimeType, dataURL: record.dataURL };
      any = true;
    }
    const file: SceneFile = {
      type: 'inkboard',
      version: sceneVersionOf(elements),
      elements,
      appState: { viewBackgroundColor: scene.background ?? '#ffffff', gridEnabled: (scene.ours ? scene.grid : undefined) ?? false },
      ...(any ? { files } : {}),
    };
    const text = JSON.stringify(file, null, 2);
    if (text.length > MAX_IMPORTED_CHARS) throw new Error(TOO_LARGE_TO_IMPORT);
    const added = await workspace.add(name.replace(/\.(inkboard|excalidraw|json)$/i, ''), text);
    if (!added) return;
    const skipped = scene.ours ? 0 : scene.skipped;
    if (skipped) toast(`已导入，忽略了 ${skipped} 个暂不支持的元素（框架、嵌入内容等）`);
    else if (dropped) toast(`有 ${dropped} 张图片无法读取，已忽略`);
  });
}

/** Saves a copy of the open drawing outside the workspace. The open file stays the same. */
export function exportCopy(editor: Editor): Promise<void> {
  return withDialog(async () => {
    editor.finishEditing();
    // A drawing taken up again with pictures it only names has not got them back yet: a copy made now would never have them.
    if (editor.pictures.lacking() > 0) throw new Error('图片数据还没有取回，暂时无法导出画板文件');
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
    const pictures = options.pictures ?? editor.pictureView;
    const ids = pictureIds(elements);
    // A picture outside the viewport may never have been painted, so it may not be decoded yet.
    const decoded = editor.pictureView.whenReady(ids);
    let blob: Blob;
    if (format === 'png') {
      // Text outside the viewport may never have been painted, so its fonts may not be loaded yet.
      await Promise.all([loadFontsFor(texts), decoded]);
      blob = await canvasToBlob(renderToCanvas(elements, { ...options, pictures }));
    } else {
      const [fontCss] = await Promise.all([embedFonts ? embeddedFontCss(texts) : '', decoded]);
      blob = new Blob([renderToSvg(elements, { ...options, pictures }, fontCss)], { type: 'image/svg+xml' });
    }
    const unshown = unshownPictures(pictures, ids);
    const suggestedName = `${baseName(editor)}.${format}`;
    if (IS_TAURI) {
      const saved = await invoke<{ name: string } | null>('export_file', {
        suggestedName,
        extension: format,
        dataBase64: await blobToBase64(blob),
      });
      if (!saved) return;
      toast(`已导出 ${saved.name}`);
    } else {
      download(blob, suggestedName);
    }
    // Said last, in place of the file's name: the file is there, and not all of the drawing is in it.
    if (unshown > 0) toast(unshownMessage(unshown));
  });
}

/** How many of the pictures `ids` an image just made shows a grey box for. */
function unshownPictures(pictures: PictureSource, ids: readonly string[]): number {
  return ids.filter((id) => pictures.look(id).state !== 'ready').length;
}

const unshownMessage = (count: number): string => `有 ${count} 张图片无法显示，导出中以占位框代替`;

export async function copyImage(editor: Editor, options: ExportOptions): Promise<void> {
  const elements = exportTargets(editor);
  if (elements.length === 0) {
    toast('画板是空的，没有可复制的内容');
    return;
  }
  try {
    const pictures = options.pictures ?? editor.pictureView;
    const ids = pictureIds(elements);
    let unshown = 0;
    // Passing a promise keeps the write inside the click's user activation in Safari/WebKit:
    // fonts and pictures are waited for inside it, never before the write.
    const blob = Promise.all([loadFontsFor(sceneTexts(elements)), editor.pictureView.whenReady(ids)]).then(() => {
      const canvas = renderToCanvas(elements, { ...options, pictures });
      unshown = unshownPictures(pictures, ids);
      return canvasToBlob(canvas);
    });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast(unshown > 0 ? unshownMessage(unshown) : '图片已复制到剪贴板');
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
