/** The few things the workspace needs from the editor, as `Workspace` expects them. */

import { MAX_ZOOM, MIN_ZOOM } from './constants';
import type { Editor } from './editor';
import { restoreElements } from './interop';
import { SCENE_VERSION, type SceneFile } from './types';
import type { SceneHost, View } from './workspace';

/** Files are pretty-printed, as "save" always did, so they diff well. */
const toText = (scene: SceneFile) => JSON.stringify(scene, null, 2);

export function sceneHost(editor: Editor): SceneHost {
  const { store } = editor;
  return {
    subscribe: (listener) => void store.subscribe(listener),
    // Exactly what `sceneFile()` writes. Selection, zoom, theme… are not in the file.
    snapshot: () => [store.elements, store.app.viewBackgroundColor, store.app.gridEnabled],
    serialize: () => toText(editor.sceneFile()),
    emptyContents: () => toText({ ...editor.sceneFile(), elements: [] }),
    load(contents, name) {
      // Parse everything before touching the editor: a file that cannot be
      // read must leave the open drawing as it is.
      let background: string | undefined;
      let grid: boolean | undefined;
      let elements: ReturnType<typeof restoreElements> = [];
      if (contents.trim()) {
        let scene: Record<string, unknown>;
        try {
          scene = JSON.parse(contents);
        } catch {
          throw new Error('无法读取：文件不是有效的 JSON');
        }
        if (typeof scene !== 'object' || scene === null || scene.type !== 'inkboard') throw new Error('无法读取：不是墨序画板文件');
        // A newer format may hold things this build would drop, and then overwrite the file without them.
        if (typeof scene.version === 'number' && scene.version > SCENE_VERSION) {
          throw new Error('无法打开：该文件由更新版本的墨序创建，请升级后再打开');
        }
        const appState = (typeof scene.appState === 'object' && scene.appState !== null ? scene.appState : {}) as Record<string, unknown>;
        if (typeof appState.viewBackgroundColor === 'string') background = appState.viewBackgroundColor;
        if (typeof appState.gridEnabled === 'boolean') grid = appState.gridEnabled;
        elements = restoreElements(scene.elements);
      }
      // A new drawing must not inherit the previous file's canvas settings by accident.
      editor.loadScene(elements, { fileName: name, background: background ?? '#ffffff', grid: grid ?? false });
    },
    setName: (name) => store.setApp({ fileName: name }),
    finishEditing: () => editor.finishEditing(),
    getView: () => ({ scrollX: store.app.scrollX, scrollY: store.app.scrollY, zoom: store.app.zoom }),
    setView(view: View) {
      const finite = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
      store.setApp({
        scrollX: finite(view.scrollX, 0),
        scrollY: finite(view.scrollY, 0),
        zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, finite(view.zoom, 1))),
      });
    },
  };
}
