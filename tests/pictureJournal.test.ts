/**
 * Pictures across saves and launches: no save and no relaunch loses the
 * bytes of a picture an element still names.
 *
 * The real `Workspace` and the real scene host, over a stand-in for the
 * editor that has the real store, history and table of pictures; the real
 * browser backend, recorded and breakable; a small storage with a quota for
 * the journal; a spool in memory. Everything runs on the fake clock (see
 * workspace.helpers.ts). A "launch" is a new window over the same folder,
 * the same small storage and the same spool.
 *
 * Nothing decodes a picture: the bytes only begin as files of their kind do
 * (picture.helpers.ts).
 */

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Editor } from '../src/editor';
import { openPictureSpool } from '../src/pictureSpool';
import { MemorySpool, NO_FILES, PictureStore, pictureIds, pictureMark, spoolKey, usableKind, type PictureSpool, type SceneFiles } from '../src/pictures';
import { History, Store } from '../src/store';
import type { SceneElement, SceneFile, SceneFileRecord } from '../src/types';
import { DEFAULT_STEM, JOURNAL_KEY, Workspace, WsError, type SceneHost } from '../src/workspace';
import { BrowserBackend } from '../src/workspaceBrowser';
import { imageEl, jpegBytes, pngBytes, urlOf } from './picture.helpers';
import { MemoryStorage, RecordingBackend, advance, finish, useFakeClock } from './workspace.helpers';

useFakeClock();

type Elements = typeof import('../src/elements');

let els: Elements;
let sceneHost: (editor: Editor) => SceneHost;

beforeAll(async () => {
  // text.ts makes a canvas to measure with as it is imported; node has no document.
  const context = { font: '', measureText: (text: string) => ({ width: text.length * 10 }) };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
  if (typeof navigator === 'undefined') vi.stubGlobal('navigator', { platform: '' });
  els = await import('../src/elements');
  ({ sceneHost } = await import('../src/sceneHost'));
});

afterAll(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------- pictures

const png = (width: number, height: number, filler: number) => urlOf(pngBytes(width, height, filler), 'image/png');
const record = (dataURL: string, mimeType = 'image/png'): SceneFileRecord => ({ mimeType, dataURL });
/** How a journal names the picture `dataURL` without its bytes. */
const named = (dataURL: string, mimeType = 'image/png') => ({ mimeType, absent: pictureMark(dataURL) });

/** Two small pictures. */
const RED = png(40, 30, 300);
const GREEN = urlOf(jpegBytes(400), 'image/jpeg');
/** One that alone makes a board's text longer than a journal takes whole while it can name pictures instead. */
const BIG = png(1600, 1200, 800_000);
const JOURNAL_WHOLE_MAX = 1_000_000;

// ---------------------------------------------------------------- the folder

const NAME = `${DEFAULT_STEM}.inkboard`;
const CONFLICT_COPY = `${DEFAULT_STEM} 冲突副本.inkboard`;
const DUPLICATE = `${DEFAULT_STEM} 副本.inkboard`;

/** Long enough for a pending autosave to have happened, short of the first retry. */
const A_MOMENT = 1000;
/** Long enough for every retry there is to have been made more than once. */
const A_LONG_TIME = 30_000;

/** `localStorage` with only so much room: what would take it over `quota` chars in all is refused, as a browser refuses it. */
class QuotaStorage extends MemoryStorage {
  quota = Infinity;

  override setItem(key: string, value: string): void {
    let used = key.length + value.length;
    for (let i = 0; i < this.length; i++) {
      const other = this.key(i)!;
      if (other !== key) used += other.length + this.getItem(other)!.length;
    }
    if (used > this.quota) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    super.setItem(key, value);
  }
}

/** What outlives a window: the folder, the small storage the journal is kept in, and the spool. */
interface World {
  folder: MemoryStorage;
  local: QuotaStorage;
  spool: MemorySpool | null;
}

function world(spool: MemorySpool | null = new MemorySpool()): World {
  return { folder: new MemoryStorage(), local: new QuotaStorage(), spool };
}

/** A rectangle as a file gives it back, key for key, so that what is written of it is written the same after a relaunch. */
function rect(id: string): SceneElement {
  return {
    id,
    x: 10,
    y: 20,
    width: 100,
    height: 50,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    roundness: 'round',
    seed: 7,
    groupIds: [],
    type: 'rectangle',
    text: '',
    fontSize: 20,
    fontFamily: 'hand',
    textAlign: 'center',
  };
}

/** A board's text as a file holds it. */
function boardText(elements: readonly SceneElement[], files?: Record<string, unknown>): string {
  const scene = {
    type: 'inkboard',
    version: els.sceneVersionOf(elements),
    elements,
    appState: { viewBackgroundColor: '#ffffff', gridEnabled: false },
    ...(files ? { files } : {}),
  };
  return JSON.stringify(scene, null, 2);
}

interface WrittenScene {
  version: number;
  elements: { id: string; type: string; fileId?: string }[];
  files?: Record<string, { mimeType?: string; dataURL?: string; absent?: string }>;
}

const sceneOf = (text: string) => JSON.parse(text) as WrittenScene;
const idsOf = (text: string) => sceneOf(text).elements.map((el) => el.id);

/** A board's text with its pictures cut short: to compare, and to show where two differ. */
const brief = (text: string) => text.replace(/[A-Za-z0-9+/=]{200,}/g, (run) => `${run.slice(0, 12)}…(${run.length})`);

/** To the letter, without a megabyte of base64 in the report when they differ. */
function expectSameText(actual: string, expected: string): void {
  expect(brief(actual)).toBe(brief(expected));
  expect(actual === expected, 'the texts differ inside a picture').toBe(true);
}

// ---------------------------------------------------------------- the editor

/**
 * The parts of `Editor` the scene host uses, over the real store, history and
 * table of pictures, written as `Editor` has them; and what a user does there.
 */
function editorStub(spool: PictureSpool | null) {
  const store = new Store();
  const history = new History(store);
  const pictures = new PictureStore();
  pictures.spool = spool;
  const stub: Pick<Editor, 'store' | 'pictures' | 'sceneFile' | 'loadScene' | 'finishEditing' | 'prepareToSave'> = {
    store,
    pictures,
    finishEditing: () => {},
    prepareToSave: () => {},
    sceneFile(): SceneFile {
      const { app, elements } = store;
      const files = pictures.filesFor(elements);
      return {
        type: 'inkboard',
        version: els.sceneVersionOf(elements),
        elements: [...elements],
        appState: { viewBackgroundColor: app.viewBackgroundColor, gridEnabled: app.gridEnabled },
        ...(files ? { files } : {}),
      };
    },
    loadScene(elements: readonly SceneElement[], options: { fileName?: string | null; background?: string; grid?: boolean; files?: SceneFiles } = {}): void {
      pictures.replace(options.files ?? NO_FILES, pictureIds(elements));
      store.setElements(elements);
      store.setApp({
        selectedIds: new Set(),
        fileName: options.fileName ?? null,
        viewBackgroundColor: options.background ?? store.app.viewBackgroundColor,
        gridEnabled: options.grid ?? store.app.gridEnabled,
      });
      history.reset();
      // Fitting the drawing into the window moves the view.
      store.setApp({ scrollX: 0, scrollY: 0, zoom: 1 });
      void pictures.mirror();
    },
  };

  /** A change by the user: one undo step. */
  const change = (elements: readonly SceneElement[]): void => {
    store.setElements(elements);
    history.record();
  };

  return {
    store,
    history,
    pictures,
    host: sceneHost(stub as Editor),
    /**
     * A picture is put on the drawing the way the intake does it: into the spool
     * first, then into the table, and only then is there an element naming it.
     */
    async insert(id: string, dataURL: string, elementId = `el-${id}`): Promise<void> {
      const kind = usableKind(dataURL);
      if (!kind) throw new Error('not a picture a board stores');
      const spooled = await pictures.secure(id, { mimeType: kind, dataURL });
      pictures.add(id, { mimeType: kind, dataURL }, spooled);
      change([...store.elements, imageEl(id, { id: elementId })]);
    },
    draw: (id: string) => change([...store.elements, rect(id)]),
    remove: (elementId: string) => change(store.elements.filter((el) => el.id !== elementId)),
    undo: () => void history.undo(),
    redo: () => void history.redo(),
  };
}

// ---------------------------------------------------------------- a window

/** One launch of the app: a workspace over the folder, with the stand-in editor. */
function launch(w: World) {
  const editor = editorStub(w.spool);
  /** The real backend under the workspace; set `delayMs` and `failWrites` on it. */
  const disk = new BrowserBackend(w.folder);
  const backend = new RecordingBackend(disk);
  const toasts: string[] = [];
  const hearers: ((message: string) => void)[] = [];
  const ws = new Workspace(editor.host, backend, {
    storage: w.local,
    toast: (message) => {
      toasts.push(message);
      for (const hear of hearers) hear(message);
    },
    confirm: async () => true,
  });
  return {
    ...editor,
    disk,
    backend,
    ws,
    toasts,
    onToast: (hear: (message: string) => void) => void hearers.push(hear),
    start: () => finish(ws.start()),
    /** The toasts that say `part`. */
    said: (part: string) => toasts.filter((message) => message.includes(part)),
    /** The window closes: the page has its last, synchronous word, and nothing of this launch runs any more. */
    quit(): void {
      ws.persistNow();
      vi.clearAllTimers();
    },
    /** The app dies without a last word. */
    crash(): void {
      vi.clearAllTimers();
    },
  };
}

/** Another program working in the same folder. */
const outside = (w: World) => new BrowserBackend(w.folder);

async function textOf(w: World, name: string): Promise<string> {
  return (await finish(outside(w).read(name))).contents;
}

async function namesIn(w: World): Promise<string[]> {
  return (await finish(outside(w).list())).files.map((file) => file.name).sort();
}

/** Another program replaces what a file holds. */
async function rewriteElsewhere(w: World, name: string, contents: string): Promise<void> {
  // Later than the write it replaces, as another program's would be.
  await advance(5);
  const { entry } = await finish(outside(w).read(name));
  await finish(outside(w).write(name, contents, entry.rev));
}

function journalOf(w: World): { name: string | null; rev: string | null; contents: string; sent?: string[] } | null {
  const stored = w.local.getItem(JOURNAL_KEY);
  return stored === null ? null : JSON.parse(stored);
}

/**
 * A session that ends with an edit the folder never took: a board with
 * `pictures` is saved, then `r1` is drawn while writes fail, and the app is
 * quit. Gives the file as it was saved and the whole text of the drawing as
 * it was left.
 */
async function leftUnsaved(w: World, pictures: Record<string, string> = { big: BIG }) {
  const a = launch(w);
  await a.start();
  for (const [id, dataURL] of Object.entries(pictures)) await a.insert(id, dataURL);
  await advance(A_MOMENT);
  expect(a.ws.state).toMatchObject({ current: NAME, status: 'saved' });
  const saved = await textOf(w, NAME);
  a.disk.failWrites = true;
  a.draw('r1');
  await advance(A_MOMENT);
  expect(a.ws.state.status).toBe('error');
  const whole = a.host.serialize();
  a.quit();
  expectSameText(await textOf(w, NAME), saved);
  return { a, saved, whole };
}

// ------------------------------------------------------------------- tests

describe('a board with pictures, from one launch to the next', () => {
  test('a small board whose save failed is journalled whole, and the next launch saves that text byte for byte', async () => {
    const w = world();
    const { a, whole } = await leftUnsaved(w, { red: RED, green: GREEN });
    expect(sceneOf(whole).files).toEqual({ green: record(GREEN, 'image/jpeg'), red: record(RED) });
    // The journal needs nothing else to be resumed from.
    expect(journalOf(w)!.contents).toBe(whole);
    expect(a.said('临时备份')).toEqual([]);

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expect(await textOf(w, NAME)).toBe(whole);
    expect(await namesIn(w)).toEqual([NAME]);
    expect(journalOf(w)).toBeNull();
    expect(b.toasts).toEqual([]);
  });

  test('a large board whose save failed is journalled with its pictures only named, and comes back complete', async () => {
    const w = world();
    const { a, saved, whole } = await leftUnsaved(w, { big: BIG, red: RED });
    expect(whole.length).toBeGreaterThan(JOURNAL_WHOLE_MAX);
    const journal = journalOf(w)!;
    expect(journal.contents).not.toContain('base64,');
    expect(journal.contents.length).toBeLessThan(5000);
    expect(sceneOf(journal.contents).files).toEqual({ big: named(BIG), red: named(RED) });
    expect(idsOf(journal.contents)).toEqual(['el-big', 'el-red', 'r1']);
    // Every picture it names is in the spool: there is nothing to warn of.
    expect(a.said('临时备份')).toEqual([]);

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    const text = await textOf(w, NAME);
    expectSameText(text, whole);
    // Every record is what it was in the file before.
    expect(sceneOf(text).files).toEqual(sceneOf(saved).files);
    expect(sceneOf(text).files).toEqual({ big: record(BIG), red: record(RED) });
    expect(await namesIn(w)).toEqual([NAME]);
    expect(journalOf(w)).toBeNull();
    expect(b.toasts).toEqual([]);
  });

  test('a picture added while saves fail is in the file after a relaunch with the folder back', async () => {
    const w = world();
    const a = launch(w);
    await a.start();
    a.draw('r1');
    await advance(A_MOMENT);
    expect(a.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    a.disk.failWrites = true;
    await a.insert('big', BIG);
    await advance(A_MOMENT);
    expect(a.ws.state.status).toBe('error');
    // A second one, and the app is quit before a save was even tried for it.
    await a.insert('red', RED);
    a.quit();
    // In no file, and not in the journal either: it names them, and the spool has had them since before they were drawn.
    expect(idsOf(await textOf(w, NAME))).toEqual(['r1']);
    expect(journalOf(w)!.contents).not.toContain('base64,');
    expect(sceneOf(journalOf(w)!.contents).files).toEqual({ big: named(BIG), red: named(RED) });
    expect(w.spool!.puts).toEqual([spoolKey('big', pictureMark(BIG)), spoolKey('red', pictureMark(RED))]);

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    const written = sceneOf(await textOf(w, NAME));
    expect(written.elements.map((el) => el.id)).toEqual(['r1', 'el-big', 'el-red']);
    expect(written.files).toEqual({ big: record(BIG), red: record(RED) });
    expect(journalOf(w)).toBeNull();
    expect(b.toasts).toEqual([]);
  });

  test('the same for a drawing that never had a file, because the folder was not there', async () => {
    const w = world();
    const a = launch(w);
    const down = new WsError('unavailable', '找不到工作区文件夹');
    a.backend.break('list', down);
    a.backend.break('create', down);
    await a.start();
    await a.insert('big', BIG);
    a.draw('r1');
    await advance(A_MOMENT);
    expect(a.ws.state).toMatchObject({ current: null, status: 'error' });
    a.quit();
    expect(await namesIn(w)).toEqual([]);
    expect(journalOf(w)).toMatchObject({ name: null, rev: null });
    expect(journalOf(w)!.contents).not.toContain('base64,');

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expect(await namesIn(w)).toEqual([NAME]);
    const written = sceneOf(await textOf(w, NAME));
    expect(written.elements.map((el) => el.id)).toEqual(['el-big', 'r1']);
    expect(written.files).toEqual({ big: record(BIG) });
    expect(b.said('没能找回')).toEqual([]);
  });

  test('such a drawing has no file to ask: with the spool empty its pictures are given up at once, and that is said', async () => {
    const w = world();
    const a = launch(w);
    const down = new WsError('unavailable', '找不到工作区文件夹');
    a.backend.break('list', down);
    a.backend.break('create', down);
    await a.start();
    await a.insert('big', BIG);
    a.draw('r1');
    await advance(A_MOMENT);
    a.quit();
    w.spool!.items.clear();

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expect(b.backend.callsOf('read')).toEqual([]);
    const written = sceneOf(await textOf(w, NAME));
    expect(written.elements.map((el) => el.id)).toEqual(['el-big', 'r1']);
    expect('files' in written).toBe(false);
    expect(b.toasts).toEqual(['有 1 张图片的数据没能找回（原文件已被删除或在别处改动）']);
  });

  test('with the spool empty at the relaunch and the file intact, the file gives the bytes back', async () => {
    const w = world();
    const { whole } = await leftUnsaved(w);
    // The spool has lost everything; the file is where it was.
    w.spool!.items.clear();

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expectSameText(await textOf(w, NAME), whole);
    expect(b.toasts).toEqual([]);
    expect(journalOf(w)).toBeNull();
    // What the file gave is put where the next journal may leave it out.
    await b.pictures.mirror();
    expect([...w.spool!.items.keys()]).toEqual([spoolKey('big', pictureMark(BIG))]);
    expect(b.pictures.entry('big')!.spooled).toBe(true);
  });

  test('the file is read for that only when the spool does not have the pictures', async () => {
    for (const emptied of [false, true]) {
      const w = world();
      const a = launch(w);
      await a.start();
      await a.insert('big', BIG);
      await advance(A_MOMENT);
      // Quit before the autosave ran: no write is out, so nothing but the pictures could want the file read.
      a.draw('r1');
      const whole = a.host.serialize();
      a.quit();
      expect(journalOf(w)!.contents).not.toContain('base64,');
      if (emptied) w.spool!.items.clear();

      const b = launch(w);
      await b.start();
      await advance(A_MOMENT);
      expect(b.ws.state, String(emptied)).toMatchObject({ current: NAME, status: 'saved' });
      expectSameText(await textOf(w, NAME), whole);
      expect(b.backend.callsOf('read'), String(emptied)).toEqual(emptied ? [NAME] : []);
      expect(b.backend.changes, String(emptied)).toEqual([`write:${NAME}`]);
    }
  });

  test('while the file cannot be read and the spool is empty, nothing at all is written; then the file comes back complete', async () => {
    const w = world();
    await leftUnsaved(w);
    w.spool!.items.clear();

    const b = launch(w);
    b.backend.break('read', new WsError('io', '读不了'));
    await b.start();
    await advance(A_LONG_TIME);
    expect(b.backend.changes).toEqual([]);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'error', error: '读不了' });
    // Said once, however often it is tried again.
    expect(b.toasts).toEqual(['自动保存失败：读不了。稍后会自动重试']);
    expect(b.pictures.lacking()).toBe(1);

    // An edit meanwhile is journalled, and the journal still names the picture.
    b.draw('r2');
    await advance(A_MOMENT);
    const journal = journalOf(w)!;
    expect(idsOf(journal.contents)).toEqual(['el-big', 'r1', 'r2']);
    expect(sceneOf(journal.contents).files).toEqual({ big: named(BIG) });
    await advance(A_LONG_TIME);
    expect(b.backend.changes).toEqual([]);
    expect(b.ws.state.status).toBe('error');

    b.backend.mend('read');
    await advance(A_LONG_TIME);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    const written = sceneOf(await textOf(w, NAME));
    expect(written.elements.map((el) => el.id)).toEqual(['el-big', 'r1', 'r2']);
    expect(written.files).toEqual({ big: record(BIG) });
    expect(b.toasts).toEqual(['自动保存失败：读不了。稍后会自动重试', '保存已恢复']);
    expect(b.backend.changes).toEqual([`write:${NAME}`]);
    expect(await namesIn(w)).toEqual([NAME]);
    expect(journalOf(w)).toBeNull();
  });

  test('a file changed elsewhere between the launches is left as it is, and the copy set beside it is complete', async () => {
    const w = world();
    const { whole } = await leftUnsaved(w);
    // Theirs no longer has the picture: the copy's bytes can only come from the spool.
    const theirs = boardText([rect('theirs')]);
    await rewriteElsewhere(w, NAME, theirs);

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: CONFLICT_COPY, status: 'saved' });
    expect(await namesIn(w)).toEqual([CONFLICT_COPY, NAME].sort());
    expect(await textOf(w, NAME)).toBe(theirs);
    expectSameText(await textOf(w, CONFLICT_COPY), whole);
    expect(b.toasts).toEqual([`“${DEFAULT_STEM}”已在别处被修改，你的版本已另存为“${DEFAULT_STEM} 冲突副本”`]);
    expect(journalOf(w)).toBeNull();
  });

  test('with the spool empty as well, a changed file that still holds the picture gives it to the copy', async () => {
    const w = world();
    const { saved, whole } = await leftUnsaved(w);
    const scene = JSON.parse(saved) as { elements: SceneElement[] };
    scene.elements.push(rect('theirs'));
    const theirs = JSON.stringify(scene, null, 2);
    await rewriteElsewhere(w, NAME, theirs);
    w.spool!.items.clear();

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: CONFLICT_COPY, status: 'saved' });
    expectSameText(await textOf(w, NAME), theirs);
    expectSameText(await textOf(w, CONFLICT_COPY), whole);
    expect(b.said('没能找回')).toEqual([]);
  });

  test('a file deleted elsewhere is put back complete', async () => {
    const w = world();
    const { whole } = await leftUnsaved(w);
    await finish(outside(w).trash(NAME));

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expect(await namesIn(w)).toEqual([NAME]);
    expectSameText(await textOf(w, NAME), whole);
    // The pictures came from the spool: there was no file to ask, and none was needed.
    expect(b.toasts).toEqual([]);
    expect(journalOf(w)).toBeNull();
  });

  test('deleted elsewhere and the spool empty as well: it is put back with its elements, and the loss is said', async () => {
    const w = world();
    await leftUnsaved(w, { big: BIG, red: RED });
    await finish(outside(w).trash(NAME));
    w.spool!.items.clear();

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expect(await namesIn(w)).toEqual([NAME]);
    const text = await textOf(w, NAME);
    const written = sceneOf(text);
    expect(written.elements.map((el) => [el.id, el.type, el.fileId])).toEqual([
      ['el-big', 'image', 'big'],
      ['el-red', 'image', 'red'],
      ['r1', 'rectangle', undefined],
    ]);
    // A file never names a picture without its bytes.
    expect('files' in written).toBe(false);
    expect(text).not.toContain('absent');
    expect(written.version).toBe(4);
    expect(b.toasts).toEqual(['有 2 张图片的数据没能找回（原文件已被删除或在别处改动）']);
    expect(b.pictures.lacking()).toBe(0);
  });

  test('a write that arrived without an answer before the app was quit is not made again: one file, complete', async () => {
    const w = world();
    const a = launch(w);
    await a.start();
    await a.insert('big', BIG);
    await a.insert('red', RED);
    await advance(A_MOMENT);
    expect(a.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    // The write reaches the folder, and the answer never comes.
    const write = a.backend.write.bind(a.backend);
    a.backend.write = async (name, contents, rev) => {
      await write(name, contents, rev);
      return new Promise<never>(() => undefined);
    };
    a.draw('r1');
    await advance(A_MOMENT);
    expect(a.ws.state.status).toBe('saving');
    const whole = a.host.serialize();
    expectSameText(await textOf(w, NAME), whole);
    a.quit();
    expect(journalOf(w)!.contents).not.toContain('base64,');
    expect(journalOf(w)!.sent).toHaveLength(1);

    const b = launch(w);
    await b.start();
    await advance(A_LONG_TIME);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    // The drawing with its pictures back is, to the letter, what that write put there.
    expect(b.backend.changes).toEqual([]);
    expect(await namesIn(w)).toEqual([NAME]);
    expectSameText(await textOf(w, NAME), whole);
    expect(journalOf(w)).toBeNull();
    expect(b.toasts).toEqual([]);
  });

  test('a picture deleted, saved, and brought back by undo is written with its bytes again', async () => {
    const w = world();
    const a = launch(w);
    await a.start();
    await a.insert('big', BIG);
    a.draw('r1');
    await advance(A_MOMENT);
    const withPicture = await textOf(w, NAME);
    expect(sceneOf(withPicture).files).toEqual({ big: record(BIG) });

    a.remove('el-big');
    await advance(A_MOMENT);
    expect(a.ws.state.status).toBe('saved');
    expect(await textOf(w, NAME)).toBe(boardText([rect('r1')]));
    a.undo();
    await advance(A_MOMENT);
    expect(a.ws.state.status).toBe('saved');
    expectSameText(await textOf(w, NAME), withPicture);

    // Once more, and this time the save after the undo fails and the app is quit.
    a.remove('el-big');
    await advance(A_MOMENT);
    expect(await textOf(w, NAME)).toBe(boardText([rect('r1')]));
    a.disk.failWrites = true;
    a.undo();
    await advance(A_MOMENT);
    expect(a.ws.state.status).toBe('error');
    a.quit();
    // The file does not have the picture any more: it is named, and the spool has it.
    expect(sceneOf(journalOf(w)!.contents).files).toEqual({ big: named(BIG) });

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expectSameText(await textOf(w, NAME), withPicture);
    expect(b.toasts).toEqual([]);
  });

  test('a journal that can no longer be written is left after a failed save, and removed once a save went through', async () => {
    const w = world();
    const a = launch(w);
    await a.start();
    await a.insert('big', BIG);
    await advance(A_MOMENT);
    a.disk.failWrites = true;
    a.draw('r1');
    await advance(A_MOMENT);
    expect(a.ws.state.status).toBe('error');
    const older = w.local.getItem(JOURNAL_KEY)!;
    expect(idsOf(journalOf(w)!.contents)).toEqual(['el-big', 'r1']);

    // No room for any journal from here on. A save that fails leaves the one there is: it is still newer than the file.
    w.local.quota = 0;
    a.draw('r2');
    await advance(A_LONG_TIME);
    expect(a.ws.state.status).toBe('error');
    a.ws.persistNow();
    expect(w.local.getItem(JOURNAL_KEY)).toBe(older);

    // Saves work again, and an edit arrives while one is under way.
    a.disk.failWrites = false;
    a.disk.delayMs = 50;
    const writes = a.backend.callsOf('write').length;
    void a.ws.flush();
    await advance(10);
    a.draw('r3');
    // Until that save is through and the next one has begun.
    for (let waited = 0; a.backend.callsOf('write').length < writes + 2; waited += 5) {
      expect(waited).toBeLessThan(1000);
      await advance(5);
    }
    // The journal spoke of the file as it was before that save, and could not be brought up to date: it is gone.
    expect(w.local.getItem(JOURNAL_KEY)).toBeNull();
    a.crash();

    // So the next launch opens the file as that save left it, and sets no copy of an older drawing beside it.
    const b = launch(w);
    await b.start();
    await advance(A_LONG_TIME);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expect(b.store.elements.map((el) => el.id)).toEqual(['el-big', 'r1', 'r2']);
    expect(b.pictures.has('big')).toBe(true);
    expect(await namesIn(w)).toEqual([NAME]);
    expect(b.backend.changes).toEqual([]);
    expect(b.toasts).toEqual([]);
  });

  test('a duplicate and a conflict copy carry the pictures', async () => {
    const w = world();
    const a = launch(w);
    await a.start();
    await a.insert('big', BIG);
    await a.insert('red', RED);
    await advance(A_MOMENT);
    const text = await textOf(w, NAME);
    expect(sceneOf(text).files).toEqual({ big: record(BIG), red: record(RED) });

    await finish(a.ws.duplicate(NAME));
    expect(await namesIn(w)).toEqual([DUPLICATE, NAME].sort());
    expectSameText(await textOf(w, DUPLICATE), text);

    // Changed elsewhere while it is open here: this window's next save is set beside it, whole.
    const theirs = boardText([rect('theirs')]);
    await rewriteElsewhere(w, NAME, theirs);
    a.draw('r1');
    await advance(A_MOMENT);
    expect(a.ws.state).toMatchObject({ current: CONFLICT_COPY, status: 'saved' });
    expect(await textOf(w, NAME)).toBe(theirs);
    const copy = await textOf(w, CONFLICT_COPY);
    expect(idsOf(copy)).toEqual(['el-big', 'el-red', 'r1']);
    expect(sceneOf(copy).files).toEqual({ big: record(BIG), red: record(RED) });
    expectSameText(await textOf(w, DUPLICATE), text);
  });

  test('a file that names a picture without its bytes opens, saves the next edit, and loses nothing else', async () => {
    const w = world();
    // Not something the app writes: made by hand, or by a build that went wrong.
    const crafted = boardText([imageEl('ghost', { id: 'el-ghost' }), imageEl('red', { id: 'el-red', x: 300 }), rect('r1')], {
      ghost: named(BIG),
      red: record(RED),
    });
    await finish(outside(w).create('crafted', crafted));

    const a = launch(w);
    await a.start();
    expect(a.ws.state).toMatchObject({ current: 'crafted.inkboard', status: 'saved' });
    expect(a.store.elements.map((el) => el.id)).toEqual(['el-ghost', 'el-red', 'r1']);
    // Opening it writes nothing.
    await advance(A_LONG_TIME);
    expect(a.backend.changes).toEqual([]);
    expect(await textOf(w, 'crafted.inkboard')).toBe(crafted);

    a.draw('r2');
    await advance(A_MOMENT);
    expect(a.ws.state).toMatchObject({ current: 'crafted.inkboard', status: 'saved' });
    const text = await textOf(w, 'crafted.inkboard');
    const written = sceneOf(text);
    expect(written.elements.map((el) => el.id)).toEqual(['el-ghost', 'el-red', 'r1', 'r2']);
    expect(written.files).toEqual({ red: record(RED) });
    expect(text).not.toContain('absent');
    expect(a.toasts).toEqual(['有 1 张图片的数据没能找回（原文件已被删除或在别处改动）']);
    expect(a.pictures.lacking()).toBe(0);

    // And it goes on as any board does.
    a.draw('r3');
    await advance(A_MOMENT);
    expect(a.ws.state.status).toBe('saved');
    expect(idsOf(await textOf(w, 'crafted.inkboard'))).toEqual(['el-ghost', 'el-red', 'r1', 'r2', 'r3']);
    expect(a.toasts).toHaveLength(1);
    expect(await namesIn(w)).toEqual(['crafted.inkboard']);
  });

  test('without a spool, a large board that does not fit the journal is journalled by name, which is said once; the file gives the bytes back', async () => {
    const w = world(null);
    const a = launch(w);
    await a.start();
    await a.insert('big', BIG);
    expect(a.pictures.entry('big')!.spooled).toBe(false);
    await advance(A_MOMENT);
    expect(a.ws.state).toMatchObject({ current: NAME, status: 'saved' });

    // With room, the whole text is journalled, bytes and all, and there is nothing to say.
    a.disk.failWrites = true;
    a.draw('r1');
    await advance(A_MOMENT);
    expect(a.ws.state.status).toBe('error');
    expectSameText(journalOf(w)!.contents, a.host.serialize());
    expect(a.said('临时备份')).toEqual([]);

    // Without: the pictures are named although nothing but the file has them.
    w.local.quota = 100_000;
    a.draw('r2');
    await advance(A_MOMENT);
    expect(journalOf(w)!.contents).not.toContain('base64,');
    expect(sceneOf(journalOf(w)!.contents).files).toEqual({ big: named(BIG) });
    expect(a.said('临时备份')).toEqual(['有 1 张图片放不进临时备份：保存恢复之前请不要退出']);
    a.draw('r3');
    await advance(A_LONG_TIME);
    expect(idsOf(journalOf(w)!.contents)).toEqual(['el-big', 'r1', 'r2', 'r3']);
    // Not said again for as long as it is the same journal.
    expect(a.said('临时备份')).toHaveLength(1);

    // A save goes through and the journal is done with; the next one that has to name them says so again.
    a.disk.failWrites = false;
    await advance(A_LONG_TIME);
    expect(a.ws.state.status).toBe('saved');
    expect(journalOf(w)).toBeNull();
    a.disk.failWrites = true;
    a.draw('r4');
    await advance(A_MOMENT);
    a.quit();
    expect(idsOf(journalOf(w)!.contents)).toEqual(['el-big', 'r1', 'r2', 'r3', 'r4']);
    expect(sceneOf(journalOf(w)!.contents).files).toEqual({ big: named(BIG) });
    expect(a.said('临时备份')).toEqual(['有 1 张图片放不进临时备份：保存恢复之前请不要退出', '有 1 张图片放不进临时备份：保存恢复之前请不要退出']);

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    const written = sceneOf(await textOf(w, NAME));
    expect(written.elements.map((el) => el.id)).toEqual(['el-big', 'r1', 'r2', 'r3', 'r4']);
    expect(written.files).toEqual({ big: record(BIG) });
    expect(b.toasts).toEqual([]);
    expect(journalOf(w)).toBeNull();
  });

  test('quitting while pictures are still to be taken back never journals the drawing whole: their names survive that launch', async () => {
    const w = world();
    await leftUnsaved(w);
    w.spool!.items.clear();

    // The second launch cannot read the file, so it cannot take the picture back, and is quit.
    const b = launch(w);
    b.backend.break('read', new WsError('io', '读不了'));
    await b.start();
    await advance(A_MOMENT);
    expect(b.pictures.lacking()).toBe(1);
    b.draw('r2');
    // Whole, the drawing would be short now, and would not so much as name the picture.
    const whole = b.host.serialize();
    expect(whole.length).toBeLessThan(JOURNAL_WHOLE_MAX);
    expect(whole).not.toContain('"files"');
    b.quit();
    const journal = journalOf(w)!;
    expect(journal.contents).not.toBe(whole);
    expect(idsOf(journal.contents)).toEqual(['el-big', 'r1', 'r2']);
    expect(sceneOf(journal.contents).files).toEqual({ big: named(BIG) });
    expect(b.backend.changes).toEqual([]);

    const c = launch(w);
    await c.start();
    await advance(A_MOMENT);
    expect(c.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    const written = sceneOf(await textOf(w, NAME));
    expect(written.elements.map((el) => el.id)).toEqual(['el-big', 'r1', 'r2']);
    expect(written.files).toEqual({ big: record(BIG) });
    expect(c.toasts).toEqual([]);
  });
});

describe('a spool that is late, fails, does not answer or refuses', () => {
  const NOT_READ = '自动保存失败：暂时无法读取本机的临时存储。稍后会自动重试';
  const GIVEN_UP = '有 1 张图片的数据没能找回（原文件已被删除或在别处改动）';

  /**
   * A session that leaves a journal naming two pictures: `big`, which the file has, and `red`, put on the
   * drawing while writes failed, which only the spool has. Gives the whole text of the drawing as it was left.
   */
  async function leftNamed(w: World): Promise<string> {
    const a = launch(w);
    await a.start();
    await a.insert('big', BIG);
    await advance(A_MOMENT);
    expect(a.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    a.disk.failWrites = true;
    await a.insert('red', RED);
    await advance(A_MOMENT);
    expect(a.ws.state.status).toBe('error');
    const whole = a.host.serialize();
    a.quit();
    expect(sceneOf(journalOf(w)!.contents).files).toEqual({ big: named(BIG), red: named(RED) });
    expect(sceneOf(await textOf(w, NAME)).files).toEqual({ big: record(BIG) });
    expect(w.spool!.items.has(spoolKey('red', pictureMark(RED)))).toBe(true);
    return whole;
  }

  /** A launch that begins without the spool: it is still being opened, as `opening` says. */
  function launchBefore(w: World, opening: Promise<PictureSpool | null>) {
    const b = launch({ ...w, spool: null });
    b.pictures.expectSpool(opening);
    return b;
  }

  test('a spool that opens only after the launch is asked before anything is given up or written', async () => {
    const w = world();
    const whole = await leftNamed(w);

    // Two seconds in, when the first save has long been tried.
    const b = launchBefore(w, new Promise((resolve) => setTimeout(() => resolve(w.spool), 2000)));
    await b.start();
    await advance(A_MOMENT);
    // The file gave what it has. The picture only the spool has is not given up: nothing is written, as after a save that failed.
    expect(b.backend.changes).toEqual([]);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'error' });
    expect(b.toasts).toEqual([NOT_READ]);
    expect([b.pictures.has('big'), b.pictures.isLacking('red')]).toEqual([true, true]);
    expect(sceneOf(journalOf(w)!.contents).files).toMatchObject({ red: named(RED) });

    await advance(A_LONG_TIME);
    expect(b.pictures.spool).toBe(w.spool);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expectSameText(await textOf(w, NAME), whole);
    expect(b.toasts).toEqual([NOT_READ, '保存已恢复']);
    expect(b.backend.changes).toEqual([`write:${NAME}`]);
    expect(journalOf(w)).toBeNull();
    // What the file gave before the spool was there is in it now.
    expect(b.pictures.entry('big')!.spooled).toBe(true);
  });

  test('a quit while it is still being waited for leaves the journal naming the picture: the next launch has it', async () => {
    const w = world();
    const whole = await leftNamed(w);

    const b = launchBefore(w, new Promise(() => undefined));
    await b.start();
    await advance(A_MOMENT);
    b.draw('r1');
    await advance(A_MOMENT);
    b.quit();
    expect(b.backend.changes).toEqual([]);
    expect(idsOf(journalOf(w)!.contents)).toEqual(['el-big', 'el-red', 'r1']);
    expect(sceneOf(journalOf(w)!.contents).files).toMatchObject({ red: named(RED) });

    const c = launch(w);
    await c.start();
    await advance(A_MOMENT);
    expect(c.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    const written = sceneOf(await textOf(w, NAME));
    expect(written.elements.map((el) => el.id)).toEqual(['el-big', 'el-red', 'r1']);
    expect(written.files).toEqual(sceneOf(whole).files);
    expect(c.toasts).toEqual([]);
  });

  test('an opening that never answers is waited for half a minute and no longer: then the picture is given up, and that is said', async () => {
    const w = world();
    await leftNamed(w);

    const b = launchBefore(w, new Promise(() => undefined));
    await b.start();
    await advance(20_000);
    expect(b.backend.changes).toEqual([]);
    expect(b.ws.state.status).toBe('error');
    expect(b.toasts).toEqual([NOT_READ]);

    await advance(A_LONG_TIME);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    const written = sceneOf(await textOf(w, NAME));
    expect(written.elements.map((el) => el.id)).toEqual(['el-big', 'el-red']);
    expect(written.files).toEqual({ big: record(BIG) });
    expect(b.toasts).toEqual([NOT_READ, GIVEN_UP, '保存已恢复']);
    expect(journalOf(w)).toBeNull();
  });

  test('a spool whose read fails once is asked again, not taken to hold nothing', async () => {
    const w = world();
    const whole = await leftNamed(w);
    const get = w.spool!.get.bind(w.spool);
    let failures = 1;
    w.spool!.get = (keys) => (failures-- > 0 ? Promise.reject(new Error('aborted')) : get(keys));

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.backend.changes).toEqual([]);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'error' });
    expect(b.toasts).toEqual([NOT_READ]);
    expect(b.pictures.isLacking('red')).toBe(true);

    await advance(A_LONG_TIME);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expectSameText(await textOf(w, NAME), whole);
    expect(b.toasts).toEqual([NOT_READ, '保存已恢复']);
    expect(b.backend.changes).toEqual([`write:${NAME}`]);
    expect(journalOf(w)).toBeNull();
  });

  test('one whose every read fails is asked a few times; then saving goes on without what only it had, and that is said', async () => {
    const w = world();
    await leftNamed(w);
    const get = vi.fn(() => Promise.reject(new Error('aborted')));
    w.spool!.get = get;

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.backend.changes).toEqual([]);
    expect(b.toasts).toEqual([NOT_READ]);

    await advance(A_LONG_TIME);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expect(get).toHaveBeenCalledTimes(4);
    expect(sceneOf(await textOf(w, NAME)).files).toEqual({ big: record(BIG) });
    expect(b.toasts).toEqual([NOT_READ, GIVEN_UP, '保存已恢复']);
    expect(b.backend.changes).toEqual([`write:${NAME}`]);
  });

  test('a read that is never answered does not keep the save waiting for ever: the file gives the pictures it has', async () => {
    const w = world();
    const { whole } = await leftUnsaved(w);
    w.spool!.get = () => new Promise(() => undefined);

    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect(b.ws.state.status).not.toBe('saved');
    expect(b.backend.changes).toEqual([]);
    await advance(A_LONG_TIME);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    expectSameText(await textOf(w, NAME), whole);
    expect(b.toasts).toEqual([]);
    expect(journalOf(w)).toBeNull();
  });

  test('nor what waits behind it: it is said as a save that failed, tried again, and in the end the picture is given up', async () => {
    const w = world();
    await leftNamed(w);
    await finish(outside(w).create('other', boardText([rect('theirs')])));
    w.spool!.get = () => new Promise(() => undefined);

    const b = launch(w);
    await b.start();
    await advance(10_000);
    // Not waiting in silence: the picture only the spool may have is held on to, and that is on show.
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'error', error: '暂时无法读取本机的临时存储' });
    expect(b.toasts).toEqual([NOT_READ]);
    expect(b.backend.changes).toEqual([]);
    expect(b.pictures.isLacking('red')).toBe(true);

    // An edit meanwhile is journalled once the try under way has ended, with the picture still named.
    b.draw('r1');
    await advance(5000);
    expect(idsOf(journalOf(w)!.contents)).toEqual(['el-big', 'el-red', 'r1']);
    expect(sceneOf(journalOf(w)!.contents).files).toMatchObject({ red: named(RED) });
    expect(b.backend.changes).toEqual([]);

    await advance(A_LONG_TIME);
    expect(b.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    const written = sceneOf(await textOf(w, NAME));
    expect(written.elements.map((el) => el.id)).toEqual(['el-big', 'el-red', 'r1']);
    expect(written.files).toEqual({ big: record(BIG) });
    expect(b.toasts).toEqual([NOT_READ, GIVEN_UP, '保存已恢复']);
    // And whatever is asked for next is answered.
    await finish(b.ws.open('other.inkboard'));
    expect(b.ws.state).toMatchObject({ current: 'other.inkboard', status: 'saved' });
  });

  test('pictures a refusing spool did not take when their board was opened are put there once it takes them', async () => {
    const w = world();
    const a = launch(w);
    await a.start();
    await a.insert('big', BIG);
    await a.insert('red', RED);
    await advance(A_MOMENT);
    expect(a.ws.state).toMatchObject({ current: NAME, status: 'saved' });
    a.quit();
    expect(journalOf(w)).toBeNull();
    w.spool!.items.clear();

    // Full, for a moment, just when the board is opened.
    w.spool!.failing = new Error('full');
    const b = launch(w);
    await b.start();
    await advance(A_MOMENT);
    expect([b.pictures.entry('big')!.spooled, b.pictures.entry('red')!.spooled]).toEqual([false, false]);
    w.spool!.failing = null;
    await advance(A_LONG_TIME);
    expect([b.pictures.entry('big')!.spooled, b.pictures.entry('red')!.spooled]).toEqual([true, true]);
    expect([...w.spool!.items.keys()].sort()).toEqual([spoolKey('big', pictureMark(BIG)), spoolKey('red', pictureMark(RED))].sort());

    // So a journal with no room for their bytes names them safely, and there is nothing to warn of.
    b.disk.failWrites = true;
    w.local.quota = 100_000;
    b.draw('r1');
    await advance(A_MOMENT);
    expect(b.ws.state.status).toBe('error');
    expect(sceneOf(journalOf(w)!.contents).files).toEqual({ big: named(BIG), red: named(RED) });
    expect(b.said('临时备份')).toEqual([]);
  });
});

describe('a long run of everything at once', () => {
  /** A generator of numbers in [0, 1) that gives the same ones every time (mulberry32). */
  function seeded(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Five hundred things happening to one folder, picked by `seed`: pictures and
   * rectangles drawn, deleted, undone and redone; writes that fail and a folder
   * that cannot be read, for a while; the app quit, or killed, and launched
   * again; another program saving over the open board, or deleting it; and,
   * if `forgetful`, a spool that at times loses all it had. Every text a
   * window hands to the folder is looked at on its way there.
   */
  async function longRun(seed: number, forgetful: boolean) {
    const random = seeded(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
    const pool = new Map<string, string>(Array.from({ length: 8 }, (_, i) => [`p${i}`, png(16 + i, 16, 400 + 150 * i)]));
    const poolIds = [...pool.keys()];

    const w = world();
    // Little room: a journal that holds pictures seldom fits, one that names them does.
    w.local.quota = 6000;
    const down = new WsError('io', '读不了');
    let failing = false;
    let unreadable = false;
    let step = 0;
    let made = 0;
    const problems: string[] = [];
    /** The elements whose picture a toast has said is lost: only these may be written without its bytes. */
    const excused = new Set<string>();
    const seen = { writes: 0, namedJournals: 0, resumed: 0, said: 0 };

    function open() {
      const win = launch(w);
      win.disk.failWrites = failing;
      win.disk.delayMs = pick([0, 0, 0, 200]);
      if (unreadable) win.backend.break('read', down);
      win.onToast((message) => {
        if (!message.includes('没能找回')) return;
        seen.said++;
        // Also those a step of undo can still bring back.
        for (const drawing of [win.store.elements, ...win.history.snapshots()]) {
          for (const el of drawing) if (el.type === 'image' && !win.pictures.has(el.fileId)) excused.add(el.id);
        }
      });
      const check = (contents: string): void => {
        seen.writes++;
        if (win.pictures.lacking() > 0) problems.push(`step ${step}: written while pictures were still to be taken back`);
        const scene = sceneOf(contents);
        for (const el of scene.elements) {
          if (el.type !== 'image' || el.fileId === undefined || excused.has(el.id)) continue;
          if (scene.files?.[el.fileId]?.dataURL !== pool.get(el.fileId)) problems.push(`step ${step}: ${el.id} written without the bytes of ${el.fileId}`);
        }
      };
      const { backend } = win;
      const write = backend.write.bind(backend);
      backend.write = (name, contents, rev) => {
        check(contents);
        return write(name, contents, rev);
      };
      const create = backend.create.bind(backend);
      backend.create = (stem, contents) => {
        check(contents);
        return create(stem, contents);
      };
      return win;
    }

    let win = open();
    await win.start();
    for (step = 1; step <= 500; step++) {
      const roll = random();
      const { elements } = win.store;
      const current = win.ws.state.current;
      if (elements.length > 8) win.remove(pick(elements).id);
      else if (roll < 0.22) {
        const id = pick(poolIds);
        await win.insert(id, pool.get(id)!, `e${++made}`);
      } else if (roll < 0.34) win.draw(`e${++made}`);
      else if (roll < 0.44) {
        if (elements.length > 0) win.remove(pick(elements).id);
      } else if (roll < 0.52) win.undo();
      else if (roll < 0.57) win.redo();
      else if (roll < 0.66) {
        failing = !failing;
        win.disk.failWrites = failing;
      } else if (roll < 0.69) {
        unreadable = !unreadable;
        if (unreadable) win.backend.break('read', down);
        else win.backend.mend('read');
      } else if (roll < 0.83) {
        // Mostly quit; now and then killed, with whatever journal the last failed save left.
        if (random() < 0.2) win.crash();
        else win.quit();
        const journal = journalOf(w);
        if (journal) seen.resumed++;
        if (journal?.contents.includes('"absent"')) seen.namedJournals++;
        win = open();
        await win.start();
      } else if (roll < 0.89) {
        // Another program saves a drawing of its own over the open board.
        if (current !== null && (await namesIn(w)).includes(current)) {
          const id = pick(poolIds);
          await rewriteElsewhere(w, current, boardText([rect(`t${++made}`), imageEl(id, { id: `t${++made}` })], { [id]: record(pool.get(id)!) }));
        }
      } else if (roll < 0.91) {
        if (current !== null && (await namesIn(w)).includes(current)) await finish(outside(w).trash(current));
      } else if (roll < 0.93) {
        if (forgetful) w.spool!.items.clear();
      }
      await advance(pick([0, 0, 40, 700, 700, 2500, 11_000]));
    }

    // The folder is well again, for one more launch.
    failing = unreadable = false;
    win.quit();
    win = open();
    await win.start();
    await advance(A_LONG_TIME);
    expect(win.ws.state.status).toBe('saved');
    expect(win.pictures.lacking()).toBe(0);
    for (const el of win.store.elements) {
      if (el.type === 'image' && !excused.has(el.id)) expect(win.pictures.entry(el.fileId)?.dataURL, el.id).toBe(pool.get(el.fileId));
    }
    return { problems, seen, excused };
  }

  test('with a spool that keeps what it is given, whatever is written to the folder has the bytes of every picture it names', async () => {
    const { problems, seen, excused } = await longRun(20261128, false);
    expect(problems).toEqual([]);
    // Nothing was ever given up, so there was nothing to say.
    expect([seen.said, excused.size]).toEqual([0, 0]);
    // The run went where it was meant to go.
    expect(seen.writes).toBeGreaterThan(40);
    expect(seen.resumed).toBeGreaterThan(10);
    expect(seen.namedJournals).toBeGreaterThan(5);
  });

  test('with one that forgets, a picture is written without its bytes only after its loss was said', async () => {
    const { problems, seen } = await longRun(7, true);
    expect(problems).toEqual([]);
    expect(seen.said).toBeGreaterThan(0);
    expect(seen.writes).toBeGreaterThan(40);
    expect(seen.namedJournals).toBeGreaterThan(5);
  });
});

/**
 * A stand-in for IndexedDB with only what the spool asks of it: one database whose requests are answered in
 * turn, a microtask each, before their transaction completes. A transaction can be made to abort instead,
 * once its requests were answered, and the connection to be closed as another build asking for it closes it.
 */
function standInIndexedDB() {
  const stores = new Map<string, Map<string, unknown>>();
  let aborting = false;
  let closed = false;
  interface Asked {
    result?: unknown;
    onsuccess?: () => void;
  }
  const db = {
    onversionchange: null as (() => void) | null,
    close: () => void (closed = true),
    createObjectStore: (name: string) => void stores.set(name, new Map()),
    transaction() {
      if (closed) throw new DOMException('The database connection is closing.', 'InvalidStateError');
      const fails = aborting;
      aborting = false;
      const jobs: (() => void)[] = [];
      const ask = (answer: () => unknown): Asked => {
        const request: Asked = {};
        jobs.push(() => {
          request.result = answer();
          request.onsuccess?.();
        });
        return request;
      };
      const tx = {
        error: null as DOMException | null,
        oncomplete: null as (() => void) | null,
        onabort: null as ((event: { target: unknown }) => void) | null,
        onerror: null as ((event: { target: unknown }) => void) | null,
        objectStore(name: string) {
          const items = stores.get(name)!;
          return {
            get: (key: string) => ask(() => items.get(key)),
            count: (key: string) => ask(() => (items.has(key) ? 1 : 0)),
            put: (value: unknown, key: string) => ask(() => void items.set(key, value)),
          };
        },
      };
      const turn = (): void => {
        const job = jobs.shift();
        if (job) {
          job();
          queueMicrotask(turn);
        } else if (fails) {
          tx.error = new DOMException('The transaction was aborted.', 'AbortError');
          tx.onabort?.({ target: tx });
        } else tx.oncomplete?.();
      };
      queueMicrotask(turn);
      return tx;
    },
  };
  const factory = {
    open() {
      const request: { result?: typeof db; onupgradeneeded?: () => void; onsuccess?: () => void } = {};
      queueMicrotask(() => {
        request.result = db;
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
  return {
    factory: factory as unknown as IDBFactory,
    /** The next transaction aborts. */
    abortNext: () => void (aborting = true),
    /** Another build asks for the database: this window gives up its connection. */
    takeAway: () => db.onversionchange?.(),
  };
}

describe('the spool in the webview', () => {
  test('what is put is there to get, and what was never put is left out', async () => {
    const spool = (await openPictureSpool(standInIndexedDB().factory))!;
    await spool.put('a', record(RED));
    await spool.put('b', record(GREEN, 'image/jpeg'));
    expect([...(await spool.get(['b', 'zz', 'a']))]).toEqual([
      ['b', record(GREEN, 'image/jpeg')],
      ['a', record(RED)],
    ]);
    expect((await spool.get([])).size).toBe(0);
  });

  test('a read that fails says so: it is not taken for “not there”', async () => {
    const idb = standInIndexedDB();
    const spool = (await openPictureSpool(idb.factory))!;
    await spool.put('a', record(RED));
    // Aborted, after it had read what there was.
    idb.abortNext();
    await expect(spool.get(['a'])).rejects.toThrow('aborted');
    // The next one goes through.
    expect([...(await spool.get(['a']))]).toEqual([['a', record(RED)]]);
    // A connection that was given up can be asked nothing.
    idb.takeAway();
    await expect(spool.get(['a'])).rejects.toThrow('closing');
  });

  test('where there is no IndexedDB, or it cannot be opened, there is no spool, and nothing is thrown', async () => {
    vi.stubGlobal('indexedDB', undefined);
    expect(await openPictureSpool()).toBeNull();

    const refusing = {
      open: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    };
    expect(await openPictureSpool(refusing as unknown as IDBFactory)).toBeNull();

    for (const event of ['onerror', 'onblocked'] as const) {
      const request: { onerror?: () => void; onblocked?: () => void } = {};
      const answering = {
        open: () => {
          queueMicrotask(() => request[event]?.());
          return request;
        },
      };
      expect(await openPictureSpool(answering as unknown as IDBFactory), event).toBeNull();
    }
  });
});
