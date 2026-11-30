/**
 * The workspace controller: what ends up in the folder, and what never does,
 * under every ordering of edits, saves, switches, failures and outside
 * changes. Runs against the real browser backend and a fake editor, on a
 * fake clock; see workspace.helpers.ts.
 */

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM } from '../src/constants';
import type { Editor } from '../src/editor';
import { MAX_PAGE_LEVEL, NO_PAGES, levelOf, parsePages, samePages, serializePages, settlePages, type PageTree } from '../src/pages';
import { PictureStore } from '../src/pictures';
import { Store } from '../src/store';
import { SCENE_VERSION, type SceneElement, type SceneFile } from '../src/types';
import {
  DEFAULT_STEM,
  JOURNAL_KEY,
  LEGACY_KEY,
  SESSION_KEY,
  Workspace,
  WsError,
  markOf,
  safeStem,
  stemOf,
  validateStem,
  type SceneHost,
  type WorkspaceBackend,
} from '../src/workspace';
import { BrowserBackend } from '../src/workspaceBrowser';
import { HOME_VIEW, MemoryStorage, Rig, advance, finish, idsIn, scene, useFakeClock, type RigOptions } from './workspace.helpers';

useFakeClock();

const A = 'a.inkboard';
const B = 'b.inkboard';
const UNTITLED = `${DEFAULT_STEM}.inkboard`;
const UNTITLED_2 = `${DEFAULT_STEM} 2.inkboard`;
const COPY_OF_A = 'a 冲突副本.inkboard';

/** Long enough for a pending autosave to have happened, short of the first retry. */
const A_MOMENT = 1000;
/** Long enough for anything still scheduled to have run, several times over. */
const A_LONG_TIME = 60_000;

/** Names in the sidebar's list, sorted. */
const listed = (r: Rig) => r.ws.state.files.map((file) => file.name).sort();

const bytes = (text: string) => new TextEncoder().encode(text).length;

describe('names', () => {
  test('stemOf strips the extension, whatever its case', () => {
    expect(stemOf('流程图.inkboard')).toBe('流程图');
    expect(stemOf('A.INKBOARD')).toBe('A');
    expect(stemOf('v1.2.inkboard')).toBe('v1.2');
    expect(stemOf('notes.txt')).toBe('notes.txt');
  });

  test('validateStem accepts ordinary names unchanged', () => {
    const good = ['流程图', 'a', 'v1.2', 'v1.2 final', 'My Board (final)', 'a-b_c (1)', '架构 🎨', 'con1', 'CONSOLE', 'com10', 'a.b.c', 'a..b', 'a'.repeat(200), '图'.repeat(66), '👍'.repeat(50)];
    for (const stem of good) expect(validateStem(stem), stem).toBe(stem);
  });

  test('validateStem trims and normalises to NFC', () => {
    expect(validateStem('  padded  ')).toBe('padded');
    expect(validateStem('e\u0301')).toBe('\u00e9');
  });

  test('validateStem rejects what a file system would not take, with a message to show', () => {
    const bad = [
      ...['', '   ', '.', '..', '.hidden', 'a.', 'trailing.'],
      ...['a/b', 'a\\b', '../a', '/etc/passwd', 'C:\\a', 'C:evil', 'a:b', 'a*b', 'what?', 'a"b', 'a<b', 'a>b', 'a|b'],
      ...['nul\0byte', 'new\nline', 'tab\tname', 'a\u007fb', 'a\u0085b'],
      ...['CON', 'con', 'Nul', 'Nul.txt', 'LPT1', 'lpt9.a.b', 'com9', 'COM1', 'aux ', 'aux.backup', 'nul .x'],
      ...['a'.repeat(201), '图'.repeat(67), '👍'.repeat(51)],
    ];
    for (const stem of bad) {
      let thrown: unknown;
      try {
        validateStem(stem);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, JSON.stringify(stem)).toBeInstanceOf(WsError);
      expect(thrown, JSON.stringify(stem)).toMatchObject({ kind: 'invalidName' });
      expect((thrown as WsError).message).not.toBe('');
    }
  });

  test('safeStem turns any text into a name the validator accepts', () => {
    expect(safeStem('a/b:c*d.excalidraw')).toBe('a b c d.excalidraw');
    expect(safeStem('from:elsewhere')).toBe('from elsewhere');
    expect(safeStem('  ..weird..  ')).toBe('weird');
    expect(safeStem('several \n lines\tof text')).toBe('several lines of text');
    for (const hopeless of ['', '...', '???', 'CON', 'nul.txt']) expect(safeStem(hopeless), hopeless).toBe(DEFAULT_STEM);

    // A long name is cut on a character boundary, leaving room for a " 999" suffix.
    const long = safeStem('图'.repeat(300));
    expect(long).toMatch(/^图+$/);
    expect(bytes(long)).toBeLessThanOrEqual(180);
    expect(bytes(safeStem('👍'.repeat(100))) % 4).toBe(0);

    for (const raw of ['a/b', ' x ', '.x.', 'COM1', 'a\u0000b', 'e\u0301', '图'.repeat(500), 'a'.repeat(999), '?'.repeat(999)]) {
      const stem = safeStem(raw);
      expect(validateStem(stem), JSON.stringify(raw)).toBe(stem);
    }
  });
});

describe('first run and migration', () => {
  test('nothing is listed, read or written before start', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    r.host.draw('early');
    await advance(A_LONG_TIME);
    expect(r.backend.calls).toEqual([]);
    expect(r.backend.callsOf('readPages')).toEqual([]);
    expect(r.ws.state).toMatchObject({ ready: false, files: [], current: null, status: 'saved' });
    expect(await r.onDisk(A)).toEqual(['1']);
  });

  test('an empty workspace starts as a drawing with no file; the first edit creates one', async () => {
    const r = new Rig();
    await r.start();
    expect(r.ws.state).toEqual({ ready: true, root: null, files: [], current: null, status: 'saved', error: null, unavailable: null, pages: NO_PAGES });
    await advance(A_LONG_TIME);
    expect(r.backend.calls).toEqual(['list:']);

    r.host.draw('a');
    expect(r.ws.state.status).toBe('dirty');
    await advance(A_MOMENT);
    expect(r.ws.state).toMatchObject({ current: UNTITLED, status: 'saved', error: null });
    expect(listed(r)).toEqual([UNTITLED]);
    expect(r.host.name).toBe(UNTITLED);
    expect(await r.onDisk(UNTITLED)).toEqual(['a']);
    expect(r.journal()).toBeNull();

    // From then on it is an ordinary file.
    r.host.draw('b');
    await advance(A_MOMENT);
    expect(await r.onDisk(UNTITLED)).toEqual(['a', 'b']);
    expect(await r.names()).toEqual([UNTITLED]);
    expect(r.backend.changes).toEqual([`create:${DEFAULT_STEM}`, `write:${UNTITLED}`]);
  });

  test('start lists the folder and opens the most recently modified drawing, writing nothing', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.seed('b', ['2']);
    await r.seed('c', ['3']);
    await r.editElsewhere(A, ['1', 'more']); // the oldest file, but the last one touched
    await r.start();
    expect(r.ws.state).toMatchObject({ ready: true, root: null, current: A, status: 'saved' });
    expect(listed(r)).toEqual([A, B, 'c.inkboard']);
    expect(r.host.ids).toEqual(['1', 'more']);
    expect(r.host.name).toBe(A);
    await advance(A_LONG_TIME);
    expect(r.backend.calls).toEqual(['list:', `read:${A}`]);
  });

  test('the workspace is not ready until the folder has been listed; the drawing opens after that', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    r.folder.delayMs = 20;
    const starting = r.ws.start();
    await advance(10);
    expect(r.ws.state).toMatchObject({ ready: false, files: [] });
    await advance(20);
    expect(r.ws.state).toMatchObject({ ready: true, current: null });
    expect(listed(r)).toEqual([A]);
    await advance(20);
    await finish(starting);
    expect(r.ws.state.current).toBe(A);
  });

  test('the next launch reopens the drawing that was open, not the newest, at the view it was left at', async () => {
    const first = new Rig();
    await first.seed('a', ['1']);
    await first.seed('b', ['2']);
    await first.start();
    expect(first.ws.state.current).toBe(B);
    await finish(first.ws.open(A));
    first.host.pan({ scrollX: 5, scrollY: 6, zoom: 0.5 });
    first.quit();

    const second = new Rig({ storage: first.storage });
    await second.start();
    expect(second.ws.state.current).toBe(A);
    expect(second.host.ids).toEqual(['1']);
    expect(second.host.view).toEqual({ scrollX: 5, scrollY: 6, zoom: 0.5 });
    await advance(A_LONG_TIME);
    expect(second.backend.changes).toEqual([]);
  });

  test('if the remembered drawing is gone, the most recent one opens instead', async () => {
    const first = new Rig();
    await first.seed('a', ['1']);
    await first.seed('b', ['2']);
    await first.seed('c', ['3']);
    await first.start();
    await finish(first.ws.open(A));
    first.quit();
    await first.removeElsewhere(A);

    const second = new Rig({ storage: first.storage });
    await second.start();
    expect(second.ws.state.current).toBe('c.inkboard');
    expect(second.toasts).toEqual([]);
  });

  test('a remembered session that cannot be read is ignored', async () => {
    for (const session of ['{broken', '"text"', JSON.stringify({ last: 5, views: null }), JSON.stringify({ last: 'ghost.inkboard', views: 'none' })]) {
      const r = new Rig();
      await r.seed('a', ['1']);
      await r.seed('b', ['2']);
      r.storage.setItem(SESSION_KEY, session);
      await r.start();
      expect(r.ws.state, session).toMatchObject({ ready: true, current: B, status: 'saved' });
      expect(r.host.view, session).toEqual(HOME_VIEW);
      expect(r.toasts, session).toEqual([]);
    }
  });

  test('the drawing autosaved by the version before the workspace becomes the first file', async () => {
    const storage = new MemoryStorage();
    storage.setItem(
      LEGACY_KEY,
      JSON.stringify({
        elements: [{ id: 'old1' }, { id: 'old2' }],
        app: { theme: 'dark', scrollX: 12, scrollY: 34, zoom: 2, viewBackgroundColor: '#fdf8f6', gridEnabled: true },
      }),
    );
    const r = new Rig({ storage });
    await r.start();
    // On screen at once, where it was.
    expect(r.host.ids).toEqual(['old1', 'old2']);
    expect(r.host.view).toEqual({ scrollX: 12, scrollY: 34, zoom: 2 });
    expect(storage.getItem(LEGACY_KEY)).toBeNull();

    await advance(A_MOMENT);
    expect(r.ws.state).toMatchObject({ current: UNTITLED, status: 'saved' });
    expect(r.host.name).toBe(UNTITLED);
    expect(await r.contentsOnDisk(UNTITLED)).toBe(scene(['old1', 'old2'], '#fdf8f6', true));
    expect(r.journal()).toBeNull();
    expect(r.backend.changes).toEqual([`create:${DEFAULT_STEM}`]);

    // The launch after that is an ordinary one.
    r.quit();
    const again = new Rig({ storage });
    await again.start();
    await advance(A_LONG_TIME);
    expect(again.ws.state.current).toBe(UNTITLED);
    expect(again.backend.changes).toEqual([]);
  });

  test('the app dying right after the migration loses nothing: the drawing is in the journal before the old copy goes', async () => {
    const storage = new MemoryStorage();
    storage.setItem(LEGACY_KEY, JSON.stringify({ elements: [{ id: 'old' }] }));
    const first = new Rig({ storage });
    await first.start();
    first.crash();

    const second = new Rig({ storage });
    await second.start();
    expect(second.host.ids).toEqual(['old']);
    await advance(A_MOMENT);
    expect(await second.onDisk(UNTITLED)).toEqual(['old']);
    expect(await second.names()).toEqual([UNTITLED]);
  });

  test('a migrated view that makes no sense is replaced by a safe one', async () => {
    const views: [unknown, unknown][] = [
      [{ scrollX: 'far', scrollY: null, zoom: 1e9 }, { scrollX: 0, scrollY: 0, zoom: 30 }],
      [{ scrollX: 1, scrollY: 2, zoom: 0 }, { scrollX: 1, scrollY: 2, zoom: 0.1 }],
      [{ zoom: 'big' }, { scrollX: 0, scrollY: 0, zoom: 1 }],
      [undefined, { scrollX: 0, scrollY: 0, zoom: 1 }],
    ];
    for (const [app, view] of views) {
      const storage = new MemoryStorage();
      storage.setItem(LEGACY_KEY, JSON.stringify({ elements: [{ id: 'old' }], app }));
      const r = new Rig({ storage });
      await r.start();
      expect(r.host.view, JSON.stringify(app)).toEqual(view);
      r.crash();
    }
  });

  test('an empty or unreadable old autosave creates nothing', async () => {
    for (const legacy of [JSON.stringify({ elements: [], app: {} }), JSON.stringify({ elements: 'many' }), 'null', '{broken']) {
      const storage = new MemoryStorage();
      storage.setItem(LEGACY_KEY, legacy);
      const r = new Rig({ storage });
      await r.start();
      await advance(A_LONG_TIME);
      expect(r.ws.state, legacy).toMatchObject({ ready: true, current: null, status: 'saved' });
      expect(r.backend.calls, legacy).toEqual(['list:']);
      expect(r.journal(), legacy).toBeNull();
    }
  });

  test('the migrated drawing does not replace a file that already has the default name', async () => {
    const storage = new MemoryStorage();
    storage.setItem(LEGACY_KEY, JSON.stringify({ elements: [{ id: 'old' }] }));
    const r = new Rig({ storage });
    await r.seed(DEFAULT_STEM, ['already here']);
    await r.start();
    await advance(A_MOMENT);
    expect(await r.onDisk(UNTITLED)).toEqual(['already here']);
    expect(await r.onDisk(UNTITLED_2)).toEqual(['old']);
    expect(r.ws.state.current).toBe(UNTITLED_2);
  });

  test('if the folder cannot take the migrated drawing, the journal keeps it for the next launch', async () => {
    const storage = new MemoryStorage();
    storage.setItem(LEGACY_KEY, JSON.stringify({ elements: [{ id: 'old' }] }));
    const first = new Rig({ storage });
    const down = new WsError('unavailable', '找不到工作区文件夹');
    first.backend.break('list', down);
    first.backend.break('create', down);
    await first.start();
    await advance(A_MOMENT);
    expect(first.host.ids).toEqual(['old']);
    expect(first.ws.state.status).toBe('error');
    // Gone from the old place only because it is in the new one.
    expect(storage.getItem(LEGACY_KEY)).toBeNull();
    expect(idsIn(first.journal()!.contents)).toEqual(['old']);
    first.crash();

    const second = new Rig({ storage });
    await second.start();
    await advance(A_MOMENT);
    expect(await second.onDisk(UNTITLED)).toEqual(['old']);
    expect(second.journal()).toBeNull();
  });

  test('unsaved edits of the last session come before the old autosave, which is migrated one launch later', async () => {
    const first = new Rig();
    await first.start();
    first.host.draw('recent');
    first.quit();
    first.storage.setItem(LEGACY_KEY, JSON.stringify({ elements: [{ id: 'old' }] }));

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_MOMENT);
    expect(await second.onDisk(UNTITLED)).toEqual(['recent']);
    expect(first.storage.getItem(LEGACY_KEY)).not.toBeNull();
    second.quit();

    const third = new Rig({ storage: first.storage });
    await third.start();
    await advance(A_MOMENT);
    expect(await third.onDisk(UNTITLED)).toEqual(['recent']);
    expect(await third.onDisk(UNTITLED_2)).toEqual(['old']);
    expect(first.storage.getItem(LEGACY_KEY)).toBeNull();
  });
});

describe('autosave', () => {
  test('an edit is saved once editing has paused for 600 ms', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.host.draw('1');
    expect(r.ws.state.status).toBe('dirty');
    await advance(400);
    r.host.draw('2'); // the pause starts over
    await advance(599);
    expect(r.backend.changes).toEqual([]);
    expect(r.ws.state.status).toBe('dirty');
    await advance(1);
    expect(r.backend.changes).toEqual([`write:${A}`]);

    expect(await finish(r.ws.flush())).toBe(true);
    expect(r.ws.state.status).toBe('saved');
    expect(await r.onDisk(A)).toEqual(['1', '2']);
    expect(r.backend.changes).toEqual([`write:${A}`]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('editing without a pause is saved every 10 s all the same', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    // A stroke every 500 ms never leaves a 600 ms pause: strokes at 0, 0.5, … 9.5 s.
    for (let i = 0; i < 20; i++) {
      r.host.draw(`s${i}`);
      await advance(i < 19 ? 500 : 499);
    }
    expect(r.backend.changes).toEqual([]);
    await advance(1);
    expect(r.backend.changes).toEqual([`write:${A}`]);
    expect(await finish(r.ws.flush())).toBe(true);
    expect(await r.onDisk(A)).toHaveLength(20);

    // The ten seconds count from the first unsaved edit: the next one waits for a pause again.
    r.host.draw('later');
    await advance(599);
    expect(r.backend.changes).toHaveLength(1);
    await advance(1);
    expect(r.backend.changes).toHaveLength(2);
  });

  test('undoing back to what is on disk does not rewrite the file', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.host.draw('2');
    r.host.setIds(['1']); // undo, before the save fired
    expect(r.ws.state.status).toBe('dirty');
    await advance(A_MOMENT);
    expect(r.backend.changes).toEqual([]);
    expect(r.ws.state.status).toBe('saved');

    r.host.draw('3');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['1', '3']);
  });

  test('erasing everything on purpose is an edit like any other', async () => {
    const r = new Rig();
    await r.seed('a', ['1', '2']);
    await r.start();
    r.host.setIds([]);
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual([]);
  });

  test('scrolling, zooming and other things a file does not store are not edits', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.host.pan({ scrollX: 100, scrollY: -50, zoom: 2 });
    r.host.setName('something else');
    expect(r.ws.state.status).toBe('saved');
    expect(vi.getTimerCount()).toBe(0);
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([]);
  });

  test('the canvas background and the grid are part of the file', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.host.setBackground('#fffce8');
    await advance(A_MOMENT);
    expect(await r.contentsOnDisk(A)).toBe(scene(['1'], '#fffce8', false));
    r.host.setGrid(true);
    await advance(A_MOMENT);
    expect(await r.contentsOnDisk(A)).toBe(scene(['1'], '#fffce8', true));
  });

  test('edits made during a save are saved by a second pass, with no conflict copy', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.delayMs = 20;
    r.host.draw('1');
    const saving = r.ws.flush();
    await advance(5);
    expect(r.ws.state.status).toBe('saving');
    r.host.draw('2'); // the write of "1" is in flight
    await advance(100);
    expect(await finish(saving)).toBe(true);
    expect(r.backend.changes).toEqual([`write:${A}`, `write:${A}`]);
    expect(r.ws.state.status).toBe('saved');
    expect(await r.onDisk(A)).toEqual(['1', '2']);
    expect(await r.names()).toEqual([A]);
    expect(r.toasts).toEqual([]);
  });

  test('edits made while the first file is being created go into that file', async () => {
    const r = new Rig();
    await r.start();
    r.folder.delayMs = 20;
    r.host.draw('1');
    const saving = r.ws.flush();
    await advance(5);
    r.host.draw('2');
    await advance(100);
    expect(await finish(saving)).toBe(true);
    expect(r.backend.changes).toEqual([`create:${DEFAULT_STEM}`, `write:${UNTITLED}`]);
    expect(await r.names()).toEqual([UNTITLED]);
    expect(await r.onDisk(UNTITLED)).toEqual(['1', '2']);
  });

  test('flush saves at once and tells whether the drawing is on disk', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    expect(await finish(r.ws.flush())).toBe(true);
    expect(r.backend.changes).toEqual([]);

    r.host.draw('1');
    expect(await finish(r.ws.flush())).toBe(true);
    expect(await r.onDisk(A)).toEqual(['1']);
    // The pending autosave went with it.
    expect(vi.getTimerCount()).toBe(0);
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([`write:${A}`]);
  });

  test('saveNow commits text being typed, saves at once and says so', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.host.draw('1');
    r.host.typing = 'half-typed';
    await finish(r.ws.saveNow());
    expect(await r.onDisk(A)).toEqual(['1', 'half-typed']);
    expect(r.toasts).toEqual(['已保存到“a”']);
    // It asks for what is typed to be saved, not for the writing to end: a note's panel stays open.
    expect(r.host.prepared).toBe(1);

    // With nothing to save it still confirms, without writing.
    await finish(r.ws.saveNow());
    expect(r.backend.changes).toEqual([`write:${A}`]);
    expect(r.toasts).toEqual(['已保存到“a”', '已保存到“a”']);
  });

  test('saveNow gives a drawing without a file one, even an empty drawing', async () => {
    const r = new Rig();
    await r.start();
    await finish(r.ws.saveNow());
    expect(r.ws.state.current).toBe(UNTITLED);
    expect(await r.onDisk(UNTITLED)).toEqual([]);
    expect(r.toasts).toEqual([`已保存到“${DEFAULT_STEM}”`]);
    await finish(r.ws.saveNow());
    expect(await r.names()).toEqual([UNTITLED]);
  });

  test('listeners hear the status change until they unsubscribe; a state object is never changed afterwards', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    const heard: string[] = [];
    const stop = r.ws.subscribe(() => {
      if (heard.at(-1) !== r.ws.state.status) heard.push(r.ws.state.status);
    });
    const before = r.ws.state;
    r.host.draw('1');
    await advance(A_MOMENT);
    expect(heard).toEqual(['dirty', 'saving', 'saved']);
    expect(before.status).toBe('saved');
    expect(before.files[0].rev).not.toBe(r.ws.state.files[0].rev);

    stop();
    r.host.draw('2');
    await advance(A_MOMENT);
    expect(heard).toEqual(['dirty', 'saving', 'saved']);
  });
});

describe('opening, creating and importing', () => {
  test('opening and switching without drawing writes nothing and never shows anything as unsaved', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.seed('b', ['2']);
    const statuses = new Set<string>();
    r.ws.subscribe(() => statuses.add(r.ws.state.status));
    await r.start();
    await finish(r.ws.open(A));
    await finish(r.ws.open(B));
    await finish(r.ws.open(A));
    await finish(r.ws.refresh());
    expect(await finish(r.ws.flush())).toBe(true);
    r.host.pan({ scrollX: 9, scrollY: 9, zoom: 9 });
    r.ws.persistNow();
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([]);
    expect(r.journal()).toBeNull();
    expect([...statuses]).toEqual(['saved']);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(r.host.ids).toEqual(['1']);
    expect(r.host.name).toBe(A);
  });

  test('opening the drawing that is already open does nothing', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.backend.forgetCalls();
    await finish(r.ws.open(A));
    expect(r.backend.calls).toEqual([]);
    expect(r.host.loads).toBe(1);
  });

  test('switching saves pending edits to the old file first and leaves the new one untouched', async () => {
    const r = new Rig();
    const b = await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    r.host.draw('a1');
    await finish(r.ws.open(B));
    expect(r.backend.changes).toEqual([`write:${A}`]);
    expect(r.ws.state).toMatchObject({ current: B, status: 'saved' });
    expect(r.host.ids).toEqual(['b1']);
    expect(r.host.name).toBe(B);
    expect(await r.onDisk(A)).toEqual(['a1']);

    // The old drawing's pending autosave must not fire into the new file.
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([`write:${A}`]);
    expect((await finish(r.outside.read(B))).entry.rev).toBe(b.rev);
  });

  test('an edit made while the next file is being read still lands in the old file', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    r.folder.delayMs = 20;
    const opening = r.ws.open(B);
    await advance(10);
    expect(r.backend.calls.at(-1)).toBe(`read:${B}`);
    r.host.draw('late'); // still drawing on a
    await advance(100);
    await finish(opening);
    expect(r.backend.calls.slice(-2)).toEqual([`read:${B}`, `write:${A}`]);
    expect(r.ws.state.current).toBe(B);
    expect(r.host.ids).toEqual(['b1']);
    expect(await r.onDisk(A)).toEqual(['late']);

    await advance(A_LONG_TIME);
    expect(await r.onDisk(B)).toEqual(['b1']);
    expect(r.backend.changes).toEqual([`write:${A}`]);
  });

  test('text being typed is committed and saved before switching away', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    r.host.typing = 'label';
    await finish(r.ws.open(B));
    expect(await r.onDisk(A)).toEqual(['label']);
    expect(r.host.ids).toEqual(['b1']);
  });

  test('several clicks in a row are served in order and the last one stays open', async () => {
    const r = new Rig();
    for (const stem of ['a', 'b', 'c', 'd']) await r.seed(stem, [stem]);
    await r.start();
    r.folder.delayMs = 20;
    r.backend.forgetCalls();
    const clicks = Promise.all([r.ws.open(A), r.ws.open(B), r.ws.open('c.inkboard')]);
    await advance(500);
    await finish(clicks);
    expect(r.backend.calls).toEqual([`read:${A}`, `read:${B}`, 'read:c.inkboard']);
    expect(r.ws.state.current).toBe('c.inkboard');
    expect(r.host.ids).toEqual(['c']);
  });

  test('each drawing comes back at the view it was left at; one never seen is left to the editor', async () => {
    const r = new Rig();
    await r.seed('b', ['b']);
    await r.seed('a', ['a']);
    await r.start();
    r.host.pan({ scrollX: 100, scrollY: 200, zoom: 1.5 });
    await finish(r.ws.open(B));
    expect(r.host.view).toEqual(HOME_VIEW);
    r.host.pan({ scrollX: -5, scrollY: -6, zoom: 0.5 });
    await finish(r.ws.open(A));
    expect(r.host.view).toEqual({ scrollX: 100, scrollY: 200, zoom: 1.5 });
    await finish(r.ws.open(B));
    expect(r.host.view).toEqual({ scrollX: -5, scrollY: -6, zoom: 0.5 });
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([]);
  });

  test('a new drawing: the open one is saved first, the new one starts empty and clean', async () => {
    const r = new Rig();
    await r.start();
    r.host.draw('1');
    await finish(r.ws.create());
    expect(r.ws.state).toMatchObject({ current: UNTITLED_2, status: 'saved' });
    expect(listed(r)).toEqual([UNTITLED_2, UNTITLED]);
    expect(r.host.ids).toEqual([]);
    expect(r.host.name).toBe(UNTITLED_2);
    expect(await r.onDisk(UNTITLED)).toEqual(['1']);
    expect(await r.onDisk(UNTITLED_2)).toEqual([]);
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([`create:${DEFAULT_STEM}`, `create:${DEFAULT_STEM}`]);
  });

  test('new drawings never reuse a name', async () => {
    const r = new Rig();
    await r.seed(DEFAULT_STEM, ['keep me']);
    await r.start();
    await finish(r.ws.create());
    await finish(r.ws.create());
    expect(await r.names()).toEqual([`${DEFAULT_STEM} 2.inkboard`, `${DEFAULT_STEM} 3.inkboard`, UNTITLED]);
    expect(r.ws.state.current).toBe(`${DEFAULT_STEM} 3.inkboard`);
    expect(await r.onDisk(UNTITLED)).toEqual(['keep me']);
  });

  test('an edit made while the new file is being created belongs to the old drawing', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.delayMs = 20;
    const creating = r.ws.create();
    await advance(10);
    expect(r.backend.calls.at(-1)).toBe(`create:${DEFAULT_STEM}`);
    r.host.draw('late');
    await advance(200);
    await finish(creating);
    expect(r.ws.state.current).toBe(UNTITLED);
    expect(r.host.ids).toEqual([]);
    expect(await r.onDisk(A)).toEqual(['late']);
    expect(await r.onDisk(UNTITLED)).toEqual([]);
  });

  test('an imported drawing is added under a safe, free name and opened, replacing nothing', async () => {
    const r = new Rig();
    await r.seed('a', ['a1']);
    await r.start();
    r.host.draw('pending');

    await finish(r.ws.add('from:elsewhere', scene(['i1'])));
    expect(r.ws.state).toMatchObject({ current: 'from elsewhere.inkboard', status: 'saved' });
    expect(r.host.ids).toEqual(['i1']);
    expect(await r.onDisk(A)).toEqual(['a1', 'pending']);

    await finish(r.ws.add('a', scene(['i2'])));
    expect(r.ws.state.current).toBe('a 2.inkboard');
    expect(await r.onDisk('a 2.inkboard')).toEqual(['i2']);
    expect(await r.onDisk(A)).toEqual(['a1', 'pending']);

    await finish(r.ws.add('???', scene(['i3'])));
    expect(r.ws.state.current).toBe(UNTITLED);
    expect(listed(r)).toEqual(await r.names());

    // Opening what was just imported is not an edit of it.
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([`write:${A}`, 'create:from elsewhere', 'create:a', `create:${DEFAULT_STEM}`]);
    expect(r.toasts).toEqual([]);
  });
});

describe('failed saves and recovery', () => {
  test('a failed save keeps the edits in the journal, shows the failure once and retries until it works', async () => {
    const r = new Rig();
    const a = await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    r.host.pan({ scrollX: 3, scrollY: 4, zoom: 2 });
    r.host.draw('1');
    await advance(A_MOMENT);
    expect(r.ws.state).toMatchObject({ status: 'error', current: A });
    expect(r.ws.state.error).toContain('模拟的磁盘错误');
    expect(r.toasts).toEqual([expect.stringMatching(/^自动保存失败：.*模拟的磁盘错误。稍后会自动重试$/)]);
    // With the marks of what the file held when it was read, and of what was sent off and may have arrived all the same.
    expect(r.journal()).toEqual({ name: A, rev: a.rev, contents: scene(['1']), view: { scrollX: 3, scrollY: 4, zoom: 2 }, base: markOf(scene([])), sent: [markOf(scene(['1']))] });
    expect(await r.onDisk(A)).toEqual([]);

    // Drawing on: the journal follows, the failure stays on show, no second toast.
    r.host.draw('2');
    expect(r.ws.state.status).toBe('error');
    await advance(A_MOMENT);
    expect(idsIn(r.journal()!.contents)).toEqual(['1', '2']);
    expect(r.toasts).toHaveLength(1);
    expect(await finish(r.ws.flush())).toBe(false);

    r.folder.failWrites = false;
    await advance(20_000);
    expect(r.ws.state).toMatchObject({ status: 'saved', error: null, current: A });
    expect(await r.onDisk(A)).toEqual(['1', '2']);
    expect(r.journal()).toBeNull();
    expect(r.toasts.slice(1)).toEqual(['保存已恢复']);
    expect(await r.names()).toEqual([A]);
  });

  test('retries come 2 s, 4 s and 8 s after a failure, then every 10 s', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    const drawnAt = Date.now();
    r.host.draw('1');
    await advance(A_LONG_TIME);
    const attempts = r.backend.timesOf('write');
    expect(attempts[0] - drawnAt).toBe(600);
    // Each wait counts from the moment the failure was known, a moment after the attempt.
    const waits = attempts.slice(1).map((at, i) => Math.round((at - attempts[i]) / 100) / 10);
    expect(waits).toEqual([2, 4, 8, 10, 10, 10, 10]);
    expect(r.toasts).toHaveLength(1);
  });

  test('while failing, an edit retries after the usual pause and a flush at once; success starts over at 2 s', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('1');
    await advance(20_000); // by now the next retry is 10 s away
    const before = r.backend.timesOf('write').length;
    const readBefore = r.backend.timesOf('read').length;

    const editedAt = Date.now();
    r.host.draw('2');
    await advance(A_MOMENT);
    // After a write that was never answered the file is looked at first, and written right after.
    expect(r.backend.timesOf('read').slice(readBefore).map((at) => at - editedAt)).toEqual([600]);
    expect(r.backend.timesOf('write')).toHaveLength(before + 1);

    expect(await finish(r.ws.flush())).toBe(false);
    expect(r.backend.timesOf('write')).toHaveLength(before + 2);

    r.folder.failWrites = false;
    expect(await finish(r.ws.flush())).toBe(true);
    expect(await r.onDisk(A)).toEqual(['1', '2']);

    r.folder.failWrites = true;
    r.backend.forgetCalls();
    r.host.draw('3');
    await advance(5000);
    const [first, second] = r.backend.timesOf('write');
    expect(Math.round((second - first) / 100) / 10).toBe(2);
  });

  test('a new failure after a recovery is announced again', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('1');
    await advance(A_MOMENT);
    r.folder.failWrites = false;
    await advance(5000);
    expect(r.ws.state.status).toBe('saved');

    r.folder.failWrites = true;
    r.host.draw('2');
    await advance(A_MOMENT);
    expect(r.ws.state.status).toBe('error');
    expect(r.toasts).toEqual([expect.stringContaining('自动保存失败'), '保存已恢复', expect.stringContaining('自动保存失败')]);
  });

  test('a new failure is announced again also when the previous one ended by undoing the edit', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('2');
    await advance(A_MOMENT);
    expect(r.toasts).toHaveLength(1);
    r.host.setIds(['1']);
    await advance(A_MOMENT);
    expect(r.ws.state).toMatchObject({ status: 'saved', error: null });

    r.host.draw('3');
    await advance(A_MOMENT);
    expect(r.ws.state.status).toBe('error');
    expect(r.toasts).toHaveLength(2);
  });

  test('saveNow while the disk is failing retries at once and does not claim success', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('1');
    await finish(r.ws.saveNow());
    await finish(r.ws.saveNow());
    expect(r.backend.callsOf('write')).toHaveLength(2);
    // The autosave announces the first failure; asking again is answered each time.
    expect(r.toasts).toEqual([
      expect.stringContaining('自动保存失败'),
      expect.stringMatching(/^保存失败：.*模拟的磁盘错误$/),
      expect.stringMatching(/^保存失败：.*模拟的磁盘错误$/),
    ]);
    r.folder.failWrites = false;
    await finish(r.ws.saveNow());
    expect(r.toasts.at(-1)).toBe('已保存到“a”');
    expect(await r.onDisk(A)).toEqual(['1']);
  });

  test('switching away from a drawing that cannot be saved asks first; "no" keeps it open', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('precious');
    r.answer = false;
    await finish(r.ws.open(B));
    expect(r.questions).toEqual([expect.stringMatching(/^当前画板保存失败：.*仍要切换吗？未保存的修改将丢失。\|放弃修改$/)]);
    expect(r.ws.state.current).toBe(A);
    expect(r.host.ids).toEqual(['precious']);
    expect(idsIn(r.journal()!.contents)).toEqual(['precious']);

    // Nor is a new drawing started or a copy made over the unsaved one.
    await finish(r.ws.create());
    await finish(r.ws.add('import', scene(['i'])));
    await finish(r.ws.duplicate(A));
    expect(r.ws.state.current).toBe(A);
    expect(r.host.ids).toEqual(['precious']);
    expect(await r.names()).toEqual([A, B]);

    r.folder.failWrites = false;
    await finish(r.ws.open(B));
    expect(r.ws.state.current).toBe(B);
    expect(await r.onDisk(A)).toEqual(['precious']);
    expect(r.questions).toHaveLength(1);
  });

  test('…and "yes" drops the edits for good: no journal, no retry', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('given up');
    await finish(r.ws.open(B));
    expect(r.questions).toHaveLength(1);
    expect(r.ws.state).toMatchObject({ current: B, status: 'saved', error: null });
    expect(r.host.ids).toEqual(['b1']);
    expect(r.journal()).toBeNull();

    r.folder.failWrites = false;
    const attempts = r.backend.callsOf('write').length;
    await advance(A_LONG_TIME);
    expect(r.backend.callsOf('write')).toHaveLength(attempts);
    expect(await r.onDisk(A)).toEqual([]);
    expect(await r.onDisk(B)).toEqual(['b1']);

    // Nothing of the failed drawing's timing carries over: the next edit waits for a pause as usual.
    r.host.draw('b2');
    await advance(599);
    expect(r.backend.callsOf('write')).toHaveLength(attempts);
    await advance(1);
    expect(r.backend.callsOf('write').slice(attempts)).toEqual([B]);
  });

  test('agreeing to drop the edits drops nothing if the other drawing cannot be opened', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('2');
    await finish(r.ws.open('ghost.inkboard'));
    expect(r.questions).toHaveLength(1);
    expect(r.ws.state).toMatchObject({ current: A, status: 'error' });
    expect(r.host.ids).toEqual(['1', '2']);
    expect(idsIn(r.journal()!.contents)).toEqual(['1', '2']);

    r.folder.failWrites = false;
    await advance(A_LONG_TIME);
    expect(r.ws.state.status).toBe('saved');
    expect(await r.onDisk(A)).toEqual(['1', '2']);
  });

  test('edits that never reached the disk are picked up on the next launch', async () => {
    const first = new Rig();
    const a = await first.seed('a', ['1']);
    await first.start();
    first.host.draw('2');
    first.host.pan({ scrollX: 1, scrollY: 2, zoom: 3 });
    first.quit(); // before the autosave fired
    expect(await first.onDisk(A)).toEqual(['1']);
    expect(first.journal()).toEqual({ name: A, rev: a.rev, contents: scene(['1', '2']), view: { scrollX: 1, scrollY: 2, zoom: 3 }, base: markOf(scene(['1'])) });

    const second = new Rig({ storage: first.storage });
    await second.start();
    expect(second.ws.state.current).toBe(A);
    expect(second.host.ids).toEqual(['1', '2']);
    expect(second.host.name).toBe(A);
    expect(second.host.view).toEqual({ scrollX: 1, scrollY: 2, zoom: 3 });
    await advance(A_MOMENT);
    expect(second.ws.state.status).toBe('saved');
    expect(await second.onDisk(A)).toEqual(['1', '2']);
    expect(second.backend.changes).toEqual([`write:${A}`]);
    expect(second.journal()).toBeNull();
    expect(second.toasts).toEqual([]);
  });

  test('recovered edits are saved before another drawing is opened', async () => {
    const first = new Rig();
    await first.seed('b', ['b1']);
    await first.seed('a', ['1']);
    await first.start();
    first.host.draw('2');
    first.quit();

    const second = new Rig({ storage: first.storage });
    await second.start();
    await finish(second.ws.open(B));
    expect(second.ws.state).toMatchObject({ current: B, status: 'saved' });
    expect(second.host.ids).toEqual(['b1']);
    expect(await second.onDisk(A)).toEqual(['1', '2']);
    expect(second.journal()).toBeNull();
    await advance(A_LONG_TIME);
    expect(second.backend.changes).toEqual([`write:${A}`]);
  });

  test('a save that kept failing until the app died is recovered on the next launch', async () => {
    const first = new Rig();
    await first.seed('a', ['1']);
    await first.start();
    first.folder.failWrites = true;
    first.host.draw('2');
    await advance(5000);
    expect(first.ws.state.status).toBe('error');
    first.crash();

    const second = new Rig({ storage: first.storage });
    await second.start();
    expect(second.host.ids).toEqual(['1', '2']);
    await advance(A_MOMENT);
    expect(await second.onDisk(A)).toEqual(['1', '2']);
    expect(await second.names()).toEqual([A]);
    expect(second.journal()).toBeNull();
  });

  test('closing the window puts edits made since the last failed attempt in the journal too', async () => {
    const first = new Rig();
    await first.seed('a', ['1']);
    await first.start();
    first.folder.failWrites = true;
    first.host.draw('2');
    await advance(A_MOMENT);
    first.host.draw('3');
    first.quit();
    expect(idsIn(first.journal()!.contents)).toEqual(['1', '2', '3']);

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_MOMENT);
    expect(await second.onDisk(A)).toEqual(['1', '2', '3']);
  });

  test('recovered edits go beside a file that changed in the meantime', async () => {
    const first = new Rig();
    await first.seed('a', ['1']);
    await first.start();
    first.host.draw('mine');
    first.quit();
    await first.editElsewhere(A, ['1', 'theirs']);

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_MOMENT);
    expect(await second.onDisk(A)).toEqual(['1', 'theirs']);
    expect(await second.onDisk(COPY_OF_A)).toEqual(['1', 'mine']);
    expect(second.ws.state).toMatchObject({ current: COPY_OF_A, status: 'saved' });
    expect(second.host.ids).toEqual(['1', 'mine']);
    expect(second.journal()).toBeNull();
  });

  test('recovered edits put back a file that was removed in the meantime', async () => {
    const first = new Rig();
    await first.seed('a', ['1']);
    await first.start();
    first.host.draw('mine');
    first.quit();
    await first.removeElsewhere(A);

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_MOMENT);
    expect(await second.names()).toEqual([A]);
    expect(await second.onDisk(A)).toEqual(['1', 'mine']);
    expect(second.ws.state.current).toBe(A);
  });

  test('a journal left over from a save that did reach the disk causes no conflict copy', async () => {
    const first = new Rig();
    await first.seed('a', ['1']);
    await first.start();
    first.host.draw('2');
    first.ws.persistNow(); // quitting: the journal is written…
    const journal = first.storage.getItem(JOURNAL_KEY)!;
    expect(await finish(first.ws.flush())).toBe(true); // …the save succeeds and clears it…
    expect(first.journal()).toBeNull();
    first.storage.setItem(JOURNAL_KEY, journal); // …but storage only kept the first step
    first.crash();

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_MOMENT);
    expect(await second.names()).toEqual([A]);
    expect(second.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(second.journal()).toBeNull();
    expect(second.toasts).toEqual([]);

    // The revision it adopted is the current one: the next edit saves without a conflict.
    second.host.draw('3');
    await advance(A_MOMENT);
    expect(await second.onDisk(A)).toEqual(['1', '2', '3']);
    expect(await second.names()).toEqual([A]);
  });

  test('a drawing that never had a file is recovered into a new one', async () => {
    const first = new Rig();
    await first.start();
    first.host.draw('x');
    first.quit();
    expect(first.journal()).toMatchObject({ name: null, rev: null });

    const second = new Rig({ storage: first.storage });
    await second.seed('other', ['o']);
    await second.start();
    expect(second.host.ids).toEqual(['x']);
    await advance(A_MOMENT);
    expect(await second.onDisk(UNTITLED)).toEqual(['x']);
    expect(await second.onDisk('other.inkboard')).toEqual(['o']);
    expect(second.ws.state.current).toBe(UNTITLED);
  });

  test('a journal that cannot be read is dropped and the last drawing opens as usual', async () => {
    for (const journal of ['{broken', JSON.stringify({ name: A, rev: 'x' }), JSON.stringify({ name: A, rev: 'x', contents: '{"type":"nope"}' })]) {
      const r = new Rig();
      await r.seed('a', ['1']);
      r.storage.setItem(JOURNAL_KEY, journal);
      await r.start();
      await advance(A_LONG_TIME);
      expect(r.ws.state, journal).toMatchObject({ current: A, status: 'saved' });
      expect(r.host.ids, journal).toEqual(['1']);
      expect(r.backend.changes, journal).toEqual([]);
      expect(r.journal(), journal).toBeNull();
    }
  });

  test('a successful save never touches the journal, and closing with nothing unsaved leaves none', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    const setItem = vi.spyOn(r.storage, 'setItem');
    r.host.draw('1');
    await advance(A_MOMENT);
    expect(r.ws.state.status).toBe('saved');
    r.quit();
    expect(setItem.mock.calls.filter(([key]) => key === JOURNAL_KEY)).toEqual([]);
    expect(r.journal()).toBeNull();
  });

  test('quitting: the journal is written at once, the save that follows clears it, a save that fails leaves it', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.delayMs = 30;
    r.host.draw('last stroke');
    r.ws.persistNow();
    expect(idsIn(r.journal()!.contents)).toEqual(['last stroke']);
    expect(await finish(r.ws.flush())).toBe(true);
    expect(await r.onDisk(A)).toEqual(['last stroke']);
    expect(r.journal()).toBeNull();

    r.folder.failWrites = true;
    r.host.draw('unsaveable');
    r.ws.persistNow();
    expect(await finish(r.ws.flush())).toBe(false);
    expect(idsIn(r.journal()!.contents)).toEqual(['last stroke', 'unsaveable']);
    expect(await r.onDisk(A)).toEqual(['last stroke']);
  });

  test('a full storage costs the journal and the remembered view, never the save', async () => {
    const local = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      },
      removeItem: () => {},
    };
    const r = new Rig({ local });
    await r.seed('a', []);
    await r.start();
    expect(r.ws.state.current).toBe(A);
    r.folder.failWrites = true;
    r.host.draw('1');
    await advance(A_MOMENT);
    expect(r.ws.state.status).toBe('error');
    expect(() => r.ws.persistNow()).not.toThrow();
    r.folder.failWrites = false;
    await advance(5000);
    expect(r.ws.state.status).toBe('saved');
    expect(await r.onDisk(A)).toEqual(['1']);
  });

  test('an unavailable folder: drawing still works, is journalled, and is saved once the folder is back', async () => {
    const r = new Rig();
    const down = new WsError('unavailable', '找不到工作区文件夹');
    r.backend.break('list', down);
    r.backend.break('create', down);
    await r.start();
    expect(r.ws.state).toMatchObject({ ready: true, files: [], current: null, unavailable: '找不到工作区文件夹' });

    r.host.draw('1');
    await advance(A_MOMENT);
    expect(r.ws.state).toMatchObject({ status: 'error', error: '找不到工作区文件夹' });
    expect(r.journal()).toMatchObject({ name: null, contents: scene(['1']) });

    r.backend.mend('list');
    r.backend.mend('create');
    await finish(r.ws.refresh());
    expect(r.ws.state.unavailable).toBeNull();
    expect(await finish(r.ws.flush())).toBe(true);
    expect(await r.onDisk(UNTITLED)).toEqual(['1']);
    expect(listed(r)).toEqual([UNTITLED]);
    expect(r.journal()).toBeNull();
  });

  test('a folder that becomes unavailable later is reported; the open drawing stays', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.backend.break('list', new WsError('unavailable', '找不到工作区文件夹'));
    await finish(r.ws.refresh());
    expect(r.ws.state).toMatchObject({ unavailable: '找不到工作区文件夹', files: [], current: A, status: 'saved' });
    expect(r.host.ids).toEqual(['1']);

    r.backend.mend('list');
    await finish(r.ws.refresh());
    expect(r.ws.state.unavailable).toBeNull();
    expect(listed(r)).toEqual([A]);
    expect(r.host.loads).toBe(1);
  });

  test('edits made while the folder is unavailable go into the same file once it is back', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    const down = new WsError('unavailable', '找不到工作区文件夹');
    for (const method of ['list', 'read', 'write', 'create'] as const) r.backend.break(method, down);
    r.host.draw('mine');
    await advance(A_MOMENT);
    await finish(r.ws.refresh());
    expect(r.ws.state).toMatchObject({ unavailable: '找不到工作区文件夹', current: A, status: 'error' });
    expect(idsIn(r.journal()!.contents)).toEqual(['base', 'mine']);

    for (const method of ['list', 'read', 'write', 'create'] as const) r.backend.mend(method);
    await finish(r.ws.refresh());
    expect(r.host.ids).toEqual(['base', 'mine']);
    await advance(A_LONG_TIME);
    expect(r.ws.state).toMatchObject({ unavailable: null, current: A, status: 'saved' });
    expect(await r.onDisk(A)).toEqual(['base', 'mine']);
    expect(await r.names()).toEqual([A]);
    expect(r.host.loads).toBe(1);
  });
});

describe('changes made elsewhere', () => {
  test('a file changed elsewhere is not overwritten: our version becomes a conflict copy', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    await r.editElsewhere(A, ['base', 'theirs']);
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['base', 'theirs']);
    expect(await r.onDisk(COPY_OF_A)).toEqual(['base', 'mine']);
    expect(r.ws.state).toMatchObject({ current: COPY_OF_A, status: 'saved' });
    expect(listed(r)).toContain(COPY_OF_A);
    expect(r.host.name).toBe(COPY_OF_A);
    expect(r.toasts).toEqual(['“a”已在别处被修改，你的版本已另存为“a 冲突副本”']);

    // Further edits go to the copy.
    r.host.draw('more');
    await advance(A_MOMENT);
    expect(await r.onDisk(COPY_OF_A)).toEqual(['base', 'mine', 'more']);
    expect(await r.onDisk(A)).toEqual(['base', 'theirs']);
    expect(await r.names()).toEqual([COPY_OF_A, A]);
  });

  test('two windows on one drawing: the second to save gets the copy, the first keeps the file', async () => {
    const mine = new Rig();
    await mine.seed('a', ['base']);
    await mine.start();
    const theirs = new Rig({ storage: mine.storage });
    await theirs.start();

    theirs.host.draw('theirs');
    expect(await finish(theirs.ws.flush())).toBe(true);
    mine.host.draw('mine');
    expect(await finish(mine.ws.flush())).toBe(true);
    expect(await mine.onDisk(A)).toEqual(['base', 'theirs']);
    expect(await mine.onDisk(COPY_OF_A)).toEqual(['base', 'mine']);

    // The first window sees a new neighbour, not a change to its own drawing.
    await finish(theirs.ws.refresh());
    expect(listed(theirs)).toEqual([COPY_OF_A, A]);
    expect(theirs.host.loads).toBe(1);
    theirs.host.draw('again');
    expect(await finish(theirs.ws.flush())).toBe(true);
    expect(await mine.onDisk(A)).toEqual(['base', 'theirs', 'again']);
  });

  test('the same contents written elsewhere cause no copy', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.draw('x');
    await r.rewriteElsewhere(A, scene(['base', 'x']));
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([A]);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(r.toasts).toEqual([]);

    r.host.draw('y');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['base', 'x', 'y']);
    expect(await r.names()).toEqual([A]);
  });

  test('if the conflict copy cannot be created the edits wait in the journal; the file is still not overwritten', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    await r.editElsewhere(A, ['theirs']);
    r.backend.break('create', new WsError('io', '磁盘已满'));
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(r.ws.state).toMatchObject({ current: A, status: 'error', error: '磁盘已满' });
    expect(idsIn(r.journal()!.contents)).toEqual(['base', 'mine']);
    expect(await r.onDisk(A)).toEqual(['theirs']);

    r.backend.mend('create');
    await advance(A_LONG_TIME);
    expect(r.ws.state).toMatchObject({ current: COPY_OF_A, status: 'saved' });
    expect(await r.onDisk(A)).toEqual(['theirs']);
    expect(await r.onDisk(COPY_OF_A)).toEqual(['base', 'mine']);
    expect(r.journal()).toBeNull();
  });

  test('refresh reloads a drawing that changed elsewhere when nothing is unsaved, keeping the view', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.pan({ scrollX: 40, scrollY: 50, zoom: 2 });
    await r.editElsewhere(A, ['base', 'theirs']);
    await finish(r.ws.refresh());
    expect(r.host.ids).toEqual(['base', 'theirs']);
    expect(r.host.view).toEqual({ scrollX: 40, scrollY: 50, zoom: 2 });
    expect(r.toasts).toEqual(['“a”已在别处修改，已重新载入']);
    expect(r.backend.changes).toEqual([]);

    // What was reloaded is the base of the next save: no false conflict.
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['base', 'theirs', 'mine']);
    expect(await r.names()).toEqual([A]);
  });

  test('refresh does not reload after our own save', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.draw('mine');
    await advance(A_MOMENT);
    await finish(r.ws.refresh());
    expect(r.host.loads).toBe(1);
    expect(r.toasts).toEqual([]);
    expect(r.backend.callsOf('read')).toEqual([A]);
  });

  test('refresh leaves a drawing with unsaved edits alone; the save then keeps both versions', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.draw('mine');
    await r.editElsewhere(A, ['theirs']);
    await finish(r.ws.refresh());
    expect(r.host.ids).toEqual(['base', 'mine']);
    expect(r.host.loads).toBe(1);

    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['theirs']);
    expect(await r.onDisk(COPY_OF_A)).toEqual(['base', 'mine']);
  });

  test('an edit made while the changed file is being re-read is kept, not replaced by the reload', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    await r.editElsewhere(A, ['theirs']);
    r.folder.delayMs = 20;
    const refreshing = r.ws.refresh();
    await advance(30);
    expect(r.backend.calls.at(-1)).toBe(`read:${A}`);
    r.host.draw('mine');
    await advance(100);
    await finish(refreshing);
    expect(r.host.ids).toEqual(['base', 'mine']);

    await advance(2000);
    expect(await r.onDisk(A)).toEqual(['theirs']);
    expect(await r.onDisk(COPY_OF_A)).toEqual(['base', 'mine']);
  });

  test('refresh shows files added and removed elsewhere', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.seed('b', []);
    await r.start();
    await r.seed('c', []);
    await r.removeElsewhere(A);
    expect(listed(r)).toEqual([A, B]);
    await finish(r.ws.refresh());
    expect(listed(r)).toEqual([B, 'c.inkboard']);
    expect(r.ws.state.current).toBe(B);
  });

  test('a file removed elsewhere is put back when there are unsaved edits', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', ['1']);
    await r.start();
    await r.removeElsewhere(A);
    r.host.draw('2');
    await finish(r.ws.refresh()); // sees it gone, but must not close a drawing with edits
    expect(r.ws.state.current).toBe(A);
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['1', '2']);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(r.backend.changes).toEqual([`write:${A}`, 'create:a']);
    expect(await r.names()).toEqual([A, B]);
  });

  test('a file removed elsewhere is closed when nothing is unsaved, and not brought back', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('c', ['c1']);
    await r.seed('a', ['1']);
    await r.start();
    await r.removeElsewhere(A);
    await finish(r.ws.refresh());
    // The most recently modified of what is left.
    expect(r.ws.state).toMatchObject({ current: 'c.inkboard', status: 'saved' });
    expect(r.host.ids).toEqual(['c1']);
    expect(r.toasts).toEqual(['“a”已不在工作区中']);
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([B, 'c.inkboard']);
    expect(r.backend.changes).toEqual([]);
  });

  test('…and if it was the only one, an empty drawing with no file is left', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    await r.removeElsewhere(A);
    await finish(r.ws.refresh());
    expect(r.ws.state).toMatchObject({ current: null, files: [], status: 'saved' });
    expect(r.host.ids).toEqual([]);
    expect(r.host.name).toBeNull();
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([]);

    r.host.draw('fresh');
    await advance(A_MOMENT);
    expect(await r.onDisk(UNTITLED)).toEqual(['fresh']);
    expect(await r.names()).toEqual([UNTITLED]);
  });

  test('an edit made while refresh is moving on from a removed file is not lost', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', ['1']);
    await r.start();
    await r.removeElsewhere(A);
    r.folder.delayMs = 20;
    const refreshing = r.ws.refresh();
    await advance(30);
    expect(r.backend.calls.at(-1)).toBe(`read:${B}`);
    r.host.draw('mine');
    await advance(100);
    await finish(refreshing);
    await advance(2000);
    // On disk, or at least still on screen waiting to be saved.
    expect([...(await r.idsOnDisk()), ...r.host.ids]).toContain('mine');
  });

  test('renaming the open drawing does not make the next save overwrite a change made elsewhere', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    await r.editElsewhere(A, ['base', 'theirs']);
    await finish(r.ws.rename(A, 'renamed'));
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(await r.idsOnDisk()).toEqual(expect.arrayContaining(['theirs', 'mine']));
  });

  test('renaming the open drawing with unsaved edits does not overwrite a change made elsewhere', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.draw('mine');
    await r.editElsewhere(A, ['base', 'theirs']);
    await finish(r.ws.rename(A, 'renamed'));
    r.host.draw('more');
    await advance(A_MOMENT);
    expect(await r.idsOnDisk()).toEqual(expect.arrayContaining(['theirs', 'mine', 'more']));
  });
});

describe('fixes from the review of races', () => {
  test('a file that was only touched elsewhere is not taken for a conflict', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.draw('mine');
    await advance(A_MOMENT);
    // Same bytes, new revision: what a sync client or `touch` does.
    await r.editElsewhere(A, ['base', 'mine']);
    r.host.draw('more');
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([A]);
    expect(await r.onDisk(A)).toEqual(['base', 'mine', 'more']);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(r.toasts).toEqual([]);
  });

  test('nor is a touched file that the editor would write otherwise than it found it', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    // The same drawing, written another way than the editor writes it: by an older version, say.
    const written = JSON.stringify(JSON.parse(scene(['base'])), null, 2);
    expect(written).not.toBe(scene(['base']));
    await r.rewriteElsewhere(A, written);
    await r.start();
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    // Same bytes, new revision.
    await r.rewriteElsewhere(A, written);
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([A]);
    expect(await r.onDisk(A)).toEqual(['base', 'mine']);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(r.toasts).toEqual([]);
    // What was really changed elsewhere after that is still kept apart.
    await r.editElsewhere(A, ['base', 'theirs']);
    r.host.draw('more');
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([COPY_OF_A, A]);
    expect(await r.onDisk(A)).toEqual(['base', 'theirs']);
  });

  test('a refresh finds a file that was only touched to be the drawing on screen still: nothing is loaded again', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    const loads = r.host.loads;
    await r.editElsewhere(A, ['base']);
    await finish(r.ws.refresh());
    expect(r.host.loads).toBe(loads);
    expect(r.toasts).toEqual([]);
    // Its new revision is the one the drawing goes by from here on: the next refresh has nothing to read.
    const reads = r.backend.callsOf('read').length;
    await finish(r.ws.refresh());
    expect(r.backend.callsOf('read')).toHaveLength(reads);
    // And the one to write over: the next edit is saved, not kept apart.
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([A]);
    expect(await r.onDisk(A)).toEqual(['base', 'mine']);
    expect(r.toasts).toEqual([]);
    // One that was changed is loaded again, and that is said.
    await r.editElsewhere(A, ['base', 'theirs']);
    await finish(r.ws.refresh());
    expect(r.host.loads).toBe(loads + 1);
    expect(r.toasts).toEqual(['“a”已在别处修改，已重新载入']);
  });

  test('after a relaunch with edits waiting, a file that was only touched meanwhile is written over, not kept apart', async () => {
    const first = new Rig();
    await first.seed('a', ['base']);
    await first.start();
    first.host.draw('mine');
    first.quit(); // before the autosave fired: the edit is in the journal only
    // Same bytes, new revision.
    await first.editElsewhere(A, ['base']);

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_LONG_TIME);
    expect(await second.names()).toEqual([A]);
    expect(await second.onDisk(A)).toEqual(['base', 'mine']);
    expect(second.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(second.toasts).toEqual([]);
  });

  test('nor after a second relaunch, when the save failed again in between', async () => {
    const first = new Rig();
    await first.seed('a', ['base']);
    await first.start();
    first.host.draw('mine');
    first.quit();
    await first.editElsewhere(A, ['base']);

    // The folder cannot be reached for the whole of the next session: the edits go back into the journal.
    const second = new Rig({ storage: first.storage });
    second.backend.write = async () => {
      throw new Error('offline');
    };
    await second.start();
    await advance(A_MOMENT);
    expect(second.ws.state.status).toBe('error');
    second.quit();

    const third = new Rig({ storage: first.storage });
    await third.start();
    await advance(A_LONG_TIME);
    expect(await third.names()).toEqual([A]);
    expect(await third.onDisk(A)).toEqual(['base', 'mine']);
    expect(third.toasts).toEqual([]);
  });

  test('after a relaunch with edits waiting, a file that was changed meanwhile is still kept apart', async () => {
    const first = new Rig();
    await first.seed('a', ['base']);
    await first.start();
    first.host.draw('mine');
    first.quit();
    await first.editElsewhere(A, ['base', 'theirs']);

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_LONG_TIME);
    expect(await second.names()).toEqual([COPY_OF_A, A]);
    expect(await second.onDisk(A)).toEqual(['base', 'theirs']);
    expect(await second.onDisk(COPY_OF_A)).toEqual(['base', 'mine']);
    expect(second.toasts).toEqual(['“a”已在别处被修改，你的版本已另存为“a 冲突副本”']);
  });

  test('a write of our own that arrived without an answer is not taken for a change elsewhere, by the next edit', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    // The first write reaches the folder, and then no answer comes back.
    const write = r.backend.write.bind(r.backend);
    let lost = 1;
    r.backend.write = async (name, contents, rev) => {
      const entry = await write(name, contents, rev);
      if (lost-- > 0) throw new Error('no answer');
      return entry;
    };
    r.host.draw('one');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['base', 'one']);
    expect(r.ws.state.status).toBe('error');
    // Another edit before the save is tried again.
    r.host.draw('two');
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([A]);
    expect(await r.onDisk(A)).toEqual(['base', 'one', 'two']);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(r.toasts).toEqual([expect.stringMatching(/^自动保存失败：no answer/), '保存已恢复']);
  });

  test('nor by the next launch, when the app was quit while the answer was still out', async () => {
    const first = new Rig();
    await first.seed('a', ['base']);
    await first.start();
    // The write reaches the folder, and the answer never comes.
    const write = first.backend.write.bind(first.backend);
    first.backend.write = async (name, contents, rev) => {
      await write(name, contents, rev);
      return new Promise<never>(() => undefined);
    };
    first.host.draw('one');
    await advance(A_MOMENT);
    expect(await first.onDisk(A)).toEqual(['base', 'one']);
    first.host.draw('two');
    first.quit();

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_LONG_TIME);
    expect(await second.names()).toEqual([A]);
    expect(await second.onDisk(A)).toEqual(['base', 'one', 'two']);
    expect(second.toasts).toEqual([]);
  });

  test('a write that the folder refused is not one that may have arrived: what is there instead was changed elsewhere', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.draw('one');
    // Changed elsewhere before the save: the write is refused, and the copy is made.
    await r.editElsewhere(A, ['base', 'theirs']);
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([COPY_OF_A, A]);
    // Later the file comes to hold what was refused then. It is still somebody else's.
    await finish(r.ws.open(A));
    r.host.draw('more');
    await r.editElsewhere(A, ['base', 'one']);
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['base', 'one']);
    expect((await r.names()).length).toBe(3);
  });

  test('once a save has gone through, only what it wrote counts as ours: an older state put back elsewhere is a change', async () => {
    // A write without an answer, then one that goes through.
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    const write = r.backend.write.bind(r.backend);
    let lost = 1;
    r.backend.write = async (name, contents, rev) => {
      const entry = await write(name, contents, rev);
      if (lost-- > 0) throw new Error('no answer');
      return entry;
    };
    r.host.draw('one');
    await advance(A_MOMENT);
    r.host.draw('two');
    await advance(A_LONG_TIME);
    expect(await r.onDisk(A)).toEqual(['base', 'one', 'two']);
    // Somebody puts the file back to what that first write had made of it.
    await r.editElsewhere(A, ['base', 'one']);
    r.host.draw('three');
    await advance(A_LONG_TIME);
    expect(await r.onDisk(A)).toEqual(['base', 'one']);
    expect(await r.names()).toEqual([COPY_OF_A, A]);

    // The same after a relaunch: what the file held before the edits that waited is ours only until they are saved.
    const first = new Rig();
    await first.seed('a', ['base']);
    await first.start();
    first.host.draw('mine');
    first.quit();
    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_LONG_TIME);
    expect(await second.onDisk(A)).toEqual(['base', 'mine']);
    await second.editElsewhere(A, ['base']);
    second.host.draw('more');
    await advance(A_LONG_TIME);
    expect(await second.onDisk(A)).toEqual(['base']);
    expect(await second.names()).toEqual([COPY_OF_A, A]);
  });

  test('a journal of an earlier version, or one with marks that are none, is taken up as before', async () => {
    const first = new Rig();
    const a = await first.seed('a', ['base']);
    first.local.setItem(JOURNAL_KEY, JSON.stringify({ name: A, rev: a.rev, contents: scene(['base', 'mine']), base: 7, sent: 'nothing' }));
    await first.start();
    await advance(A_LONG_TIME);
    expect(await first.onDisk(A)).toEqual(['base', 'mine']);
    expect(first.toasts).toEqual([]);
    // Without a mark there is nothing to know a touched file by: it is kept apart, as it always was.
    const second = new Rig();
    const b = await second.seed('a', ['base']);
    second.local.setItem(JOURNAL_KEY, JSON.stringify({ name: A, rev: b.rev, contents: scene(['base', 'mine']) }));
    await second.editElsewhere(A, ['base']);
    await second.start();
    await advance(A_LONG_TIME);
    expect(await second.names()).toEqual([COPY_OF_A, A]);
  });

  test('after a write that arrived without an answer, going back to what was saved is not taken for saved: the file is put right', async () => {
    for (const [first, undone] of [
      [['base'], ['base', 'keep']],
      [['base', 'keep', 'oops'], ['base', 'keep']],
    ]) {
      const r = new Rig();
      await r.seed('a', ['base', 'keep']);
      await r.start();
      const write = r.backend.write.bind(r.backend);
      let lost = 1;
      r.backend.write = async (name, contents, rev) => {
        const entry = await write(name, contents, rev);
        if (lost-- > 0) throw new Error('no answer');
        return entry;
      };
      // An element is erased (or drawn), and the write of that arrives unheard.
      r.host.setIds(first);
      await advance(A_MOMENT);
      expect(await r.onDisk(A)).toEqual(first);
      expect(r.ws.state.status).toBe('error');
      // The user undoes it: the screen is what the file was last known to hold, which it no longer does.
      r.host.setIds(undone);
      await advance(A_LONG_TIME);
      expect(r.ws.state).toMatchObject({ current: A, status: 'saved', error: null });
      expect(await r.onDisk(A)).toEqual(undone);
      expect(await r.names()).toEqual([A]);
      expect(r.journal()).toBeNull();
      // Nothing is taken for a change made elsewhere afterwards.
      await finish(r.ws.refresh());
      expect(r.host.ids).toEqual(undone);
      expect(r.toasts).toEqual([expect.stringMatching(/^自动保存失败：no answer/), '保存已恢复']);
    }
  });

  test('a write that arrived without an answer is not sent a second time when nothing was drawn since', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    const write = r.backend.write.bind(r.backend);
    let lost = 1;
    r.backend.write = async (name, contents, rev) => {
      const entry = await write(name, contents, rev);
      if (lost-- > 0) throw new Error('no answer');
      return entry;
    };
    r.host.draw('one');
    await advance(A_LONG_TIME);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(r.backend.timesOf('write')).toHaveLength(1);
    expect(r.toasts).toEqual([expect.stringMatching(/^自动保存失败：no answer/), '保存已恢复']);
    // What it knows of the file is what the file is: the next edit goes straight in.
    r.host.draw('two');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['base', 'one', 'two']);
    expect(r.backend.timesOf('write')).toHaveLength(2);
  });

  test('a file deleted elsewhere after a save of it failed is put back when saving works again', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(r.ws.state.status).toBe('error');
    await finish(r.outside.trash(A));
    r.folder.failWrites = false;
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([A]);
    expect(await r.onDisk(A)).toEqual(['base', 'mine']);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
  });

  test('the same when the folder cannot be read at first: the save waits, and says saved only once the file is right', async () => {
    const r = new Rig();
    await r.seed('a', ['base', 'keep']);
    await r.start();
    const write = r.backend.write.bind(r.backend);
    const read = r.backend.read.bind(r.backend);
    let lost = 1;
    let away = false;
    r.backend.write = async (name, contents, rev) => {
      if (away) throw new Error('offline');
      const entry = await write(name, contents, rev);
      if (lost-- > 0) throw new Error('no answer');
      return entry;
    };
    r.backend.read = async (name) => {
      if (away) throw new Error('offline');
      return read(name);
    };
    r.host.setIds(['base']);
    await advance(A_MOMENT);
    away = true;
    r.host.setIds(['base', 'keep']);
    await advance(30_000);
    expect(r.ws.state.status).toBe('error');
    expect(r.journal()?.contents).toBe(scene(['base', 'keep']));
    away = false;
    await advance(A_LONG_TIME);
    expect(r.ws.state.status).toBe('saved');
    expect(await r.onDisk(A)).toEqual(['base', 'keep']);
  });

  test('going back to what was saved after a save that never reached the folder writes nothing: the file is read and found as it was', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('one');
    await advance(A_MOMENT);
    // Touched meanwhile: it holds what it held, at another revision.
    await r.editElsewhere(A, ['base']);
    r.folder.failWrites = false;
    const writes = r.backend.timesOf('write').length;
    r.host.setIds(['base']);
    await advance(A_MOMENT);
    expect(r.ws.state.status).toBe('saved');
    expect(r.backend.timesOf('write')).toHaveLength(writes);
    // The revision it has now is the one known: the next edit goes straight in.
    r.host.draw('two');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['base', 'two']);
    expect(await r.names()).toEqual([A]);
  });

  test('however many saves fail after a write that arrived unheard, the file is still known for ours', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    const write = r.backend.write.bind(r.backend);
    const read = r.backend.read.bind(r.backend);
    let mode: 'lost' | 'away' | 'ok' = 'lost';
    r.backend.write = async (name, contents, rev) => {
      if (mode === 'away') throw new Error('offline');
      const entry = await write(name, contents, rev);
      if (mode === 'lost') throw new Error('no answer');
      return entry;
    };
    r.backend.read = async (name) => {
      if (mode === 'away') throw new Error('offline');
      return read(name);
    };
    r.host.draw('e0');
    expect(await finish(r.ws.flush())).toBe(false);
    mode = 'away';
    const drawn = ['base', 'e0'];
    for (let i = 1; i <= 8; i++) {
      r.host.draw(`e${i}`);
      drawn.push(`e${i}`);
      expect(await finish(r.ws.flush())).toBe(false);
    }
    // While the folder is away nothing more is sent, so nothing more is to be remembered.
    expect((r.journal() as { sent?: string[] }).sent).toEqual([markOf(scene(['base', 'e0']))]);
    mode = 'ok';
    r.host.draw('last');
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([A]);
    expect(await r.onDisk(A)).toEqual([...drawn, 'last']);
    expect(r.toasts).toEqual([expect.stringMatching(/^自动保存失败/), '保存已恢复']);
  });

  test('while only writing fails, each look at the file settles what was sent before: one mark is kept, not one a save', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.folder.failWrites = true;
    for (let i = 1; i <= 5; i++) {
      r.host.draw(`e${i}`);
      expect(await finish(r.ws.flush())).toBe(false);
      expect((r.journal() as { sent?: string[] }).sent).toEqual([markOf(r.journal()!.contents)]);
    }
    // The same once the file is gone: nothing that was sent can be what it holds.
    await finish(r.outside.trash(A));
    r.host.draw('e6');
    expect(await finish(r.ws.flush())).toBe(false);
    expect((r.journal() as { sent?: string[] }).sent).toEqual([markOf(r.journal()!.contents)]);
  });

  test('nor over many launches during which the folder takes no write', async () => {
    let rig = new Rig();
    await rig.seed('a', ['base']);
    await rig.start();
    const write = rig.backend.write.bind(rig.backend);
    rig.backend.write = async (name, contents, rev) => {
      await write(name, contents, rev);
      throw new Error('no answer');
    };
    rig.host.draw('e0');
    await advance(A_MOMENT);
    rig.quit();
    const drawn = ['base', 'e0'];
    for (let i = 1; i <= 6; i++) {
      rig = new Rig({ storage: rig.storage });
      rig.backend.write = async () => {
        throw new Error('offline');
      };
      await rig.start();
      rig.host.draw(`e${i}`);
      drawn.push(`e${i}`);
      await advance(A_MOMENT);
      rig.quit();
    }
    rig = new Rig({ storage: rig.storage });
    await rig.start();
    await advance(A_LONG_TIME);
    expect(await rig.names()).toEqual([A]);
    expect(await rig.onDisk(A)).toEqual(drawn);
    expect(rig.toasts).toEqual([]);
  });

  test('a touched file is not split off when it cannot be read once: the save fails and is tried again', async () => {
    for (const failure of [new WsError('io', 'file is locked'), new WsError('unavailable', 'no folder'), new Error('offline')]) {
      const r = new Rig();
      await r.seed('a', ['base']);
      await r.start();
      r.host.draw('mine');
      await r.editElsewhere(A, ['base']);
      const read = r.backend.read.bind(r.backend);
      let failing = 1;
      r.backend.read = async (name) => {
        if (failing-- > 0) throw failure;
        return read(name);
      };
      await advance(A_LONG_TIME);
      expect(await r.names()).toEqual([A]);
      expect(await r.onDisk(A)).toEqual(['base', 'mine']);
      expect(r.toasts).toEqual([expect.stringMatching(/^自动保存失败/), '保存已恢复']);
    }
  });

  test('a file that is gone by the time the refused write is looked into is put back', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.draw('mine');
    await r.editElsewhere(A, ['base', 'theirs']);
    const read = r.backend.read.bind(r.backend);
    r.backend.read = async (name) => {
      // Deleted between the write that was refused and the look at what it holds.
      await r.outside.trash(name);
      r.backend.read = read;
      return read(name);
    };
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([A]);
    expect(await r.onDisk(A)).toEqual(['base', 'mine']);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    // In the one save: no failure was shown on the way.
    expect(r.toasts).toEqual([]);
  });

  test('a journal left by a failed save is brought up to date by the save that goes through while edits keep coming', async () => {
    const first = new Rig();
    await first.seed('a', ['base']);
    await first.start();
    first.folder.failWrites = true;
    first.host.draw('one');
    await advance(A_MOMENT);
    expect(first.ws.state.status).toBe('error');
    first.folder.failWrites = false;
    first.folder.delayMs = 50;
    first.host.draw('two');
    // The file is looked at first (50 ms), then written (50 ms).
    await advance(680);
    // Drawn while that save is under way: it goes through, and another follows.
    first.host.draw('three');
    await advance(60);
    expect(await first.onDisk(A)).toEqual(['base', 'one', 'two']);
    expect(idsIn(first.journal()!.contents)).toEqual(['base', 'one', 'two', 'three']);
    first.crash();

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_LONG_TIME);
    expect(await second.names()).toEqual([A]);
    expect(await second.onDisk(A)).toEqual(['base', 'one', 'two', 'three']);
    expect(second.toasts).toEqual([]);
  });

  test('a new drawing whose file was made without an answer gets that file, not a second one', async () => {
    const r = new Rig();
    await r.start();
    const create = r.backend.create.bind(r.backend);
    let lost = 2;
    r.backend.create = async (stem, contents) => {
      const entry = await create(stem, contents);
      if (lost-- > 0) throw new Error('no answer');
      return entry;
    };
    r.host.draw('1');
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([UNTITLED]);
    r.host.draw('2');
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([UNTITLED]);
    expect(await r.onDisk(UNTITLED)).toEqual(['1', '2']);
    expect(r.ws.state).toMatchObject({ current: UNTITLED, status: 'saved' });
    expect(r.ws.state.files.map((file) => file.name)).toEqual([UNTITLED]);
    // Unchanged, it is taken as it is.
    const again = new Rig();
    await again.start();
    const make = again.backend.create.bind(again.backend);
    let once = 1;
    again.backend.create = async (stem, contents) => {
      const entry = await make(stem, contents);
      if (once-- > 0) throw new Error('no answer');
      return entry;
    };
    again.host.draw('1');
    await advance(A_LONG_TIME);
    expect(await again.names()).toEqual([UNTITLED]);
    expect(again.backend.timesOf('write')).toEqual([]);
    expect(again.ws.state).toMatchObject({ current: UNTITLED, status: 'saved' });
  });

  test('nor when the write that brings that file up to date arrives without an answer as well', async () => {
    const r = new Rig();
    await r.start();
    const create = r.backend.create.bind(r.backend);
    const write = r.backend.write.bind(r.backend);
    let lost = 1;
    let unheard = 1;
    r.backend.create = async (stem, contents) => {
      const entry = await create(stem, contents);
      if (lost-- > 0) throw new Error('no answer');
      return entry;
    };
    r.backend.write = async (name, contents, rev) => {
      const entry = await write(name, contents, rev);
      if (unheard-- > 0) throw new Error('no answer');
      return entry;
    };
    r.host.draw('1');
    await advance(A_MOMENT);
    r.host.draw('2');
    await advance(3000);
    expect(await r.onDisk(UNTITLED)).toEqual(['1', '2']);
    expect(r.ws.state.status).toBe('error');
    r.host.draw('3');
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([UNTITLED]);
    expect(await r.onDisk(UNTITLED)).toEqual(['1', '2', '3']);
    expect(r.ws.state).toMatchObject({ current: UNTITLED, status: 'saved' });
  });

  test('nor after a relaunch, when the app was quit while the answer was still out', async () => {
    const first = new Rig();
    await first.start();
    const create = first.backend.create.bind(first.backend);
    first.backend.create = async (stem, contents) => {
      await create(stem, contents);
      return new Promise<never>(() => undefined);
    };
    first.host.draw('1');
    await advance(A_MOMENT);
    expect(await first.names()).toEqual([UNTITLED]);
    first.host.draw('2');
    first.quit();

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_LONG_TIME);
    expect(await second.names()).toEqual([UNTITLED]);
    expect(await second.onDisk(UNTITLED)).toEqual(['1', '2']);
    expect(second.ws.state).toMatchObject({ current: UNTITLED, status: 'saved' });
  });

  test('a conflict copy made without an answer is the copy: no second and third one', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    const create = r.backend.create.bind(r.backend);
    let lost = 2;
    r.backend.create = async (stem, contents) => {
      const entry = await create(stem, contents);
      if (lost-- > 0) throw new Error('no answer');
      return entry;
    };
    r.host.draw('mine');
    await r.editElsewhere(A, ['base', 'theirs']);
    await advance(A_MOMENT);
    r.host.draw('more');
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([COPY_OF_A, A]);
    expect(await r.onDisk(A)).toEqual(['base', 'theirs']);
    expect(await r.onDisk(COPY_OF_A)).toEqual(['base', 'mine', 'more']);
    expect(r.ws.state).toMatchObject({ current: COPY_OF_A, status: 'saved' });
    expect(r.toasts.filter((toast) => toast.includes('冲突副本'))).toEqual(['“a”已在别处被修改，你的版本已另存为“a 冲突副本”']);
  });

  test('a copy made without an answer is not taken for the drawing itself when that has to be put back', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    const create = r.backend.create.bind(r.backend);
    let lost = 1;
    r.backend.create = async (stem, contents) => {
      const entry = await create(stem, contents);
      if (lost-- > 0) throw new Error('no answer');
      return entry;
    };
    r.host.draw('mine');
    await r.editElsewhere(A, ['base', 'theirs']);
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([COPY_OF_A, A]);
    // The drawing is deleted elsewhere before the save is tried again: it is put back under its own name.
    await finish(r.outside.trash(A));
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([COPY_OF_A, A]);
    expect(await r.onDisk(A)).toEqual(['base', 'mine']);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
  });

  test('after a relaunch, of several files that hold the same the newest is the one that was made', async () => {
    const first = new Rig();
    await first.start();
    // Two drawings put there elsewhere, unknown to this window: the second holds what is about to be drawn here.
    await first.seed(DEFAULT_STEM, ['x']);
    await first.seed(DEFAULT_STEM, ['1']);
    const create = first.backend.create.bind(first.backend);
    first.backend.create = async (stem, contents) => {
      await create(stem, contents);
      return new Promise<never>(() => undefined);
    };
    first.host.draw('1');
    await advance(A_MOMENT);
    const UNTITLED_3 = `${DEFAULT_STEM} 3.inkboard`;
    expect(await first.names()).toEqual([UNTITLED_2, UNTITLED_3, UNTITLED]);
    first.host.draw('2');
    first.quit();

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_LONG_TIME);
    expect(await second.names()).toEqual([UNTITLED_2, UNTITLED_3, UNTITLED]);
    expect(await second.onDisk(UNTITLED_2)).toEqual(['1']);
    expect(await second.onDisk(UNTITLED_3)).toEqual(['1', '2']);
    expect(second.ws.state).toMatchObject({ current: UNTITLED_3, status: 'saved' });
  });

  test('a file that was there before is never taken for the one that was made, whatever it holds', async () => {
    const r = new Rig();
    await r.start();
    // Another drawing of the name a new one gets, holding the very same: made elsewhere, and known here.
    await r.seed(DEFAULT_STEM, ['1']);
    await finish(r.ws.refresh());
    expect(r.ws.state.current).toBeNull();
    const create = r.backend.create.bind(r.backend);
    let lost = 1;
    r.backend.create = async (stem, contents) => {
      const entry = await create(stem, contents);
      if (lost-- > 0) throw new Error('no answer');
      return entry;
    };
    r.host.draw('1');
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([UNTITLED_2, UNTITLED]);
    // The older one is touched, and is now the newer of the two.
    await r.editElsewhere(UNTITLED, ['1']);
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([UNTITLED_2, UNTITLED]);
    expect(r.ws.state).toMatchObject({ current: UNTITLED_2, status: 'saved' });
    // A file of another name is not looked at either, nor one that holds something else.
    const other = new Rig();
    await other.start();
    const make = other.backend.create.bind(other.backend);
    let once = 1;
    other.backend.create = async (stem, contents) => {
      if (once-- > 0) throw new Error('offline');
      return make(stem, contents);
    };
    other.host.draw('1');
    await advance(A_MOMENT);
    await other.seed(`${DEFAULT_STEM} 草稿`, ['1']);
    await other.seed(DEFAULT_STEM, ['theirs']);
    await advance(A_LONG_TIME);
    expect(await other.names()).toEqual([UNTITLED_2, `${DEFAULT_STEM} 草稿.inkboard`, UNTITLED]);
    expect(await other.onDisk(UNTITLED)).toEqual(['theirs']);
    expect(other.ws.state).toMatchObject({ current: UNTITLED_2, status: 'saved' });
  });

  test('the second sum of a mark keeps texts apart over all that follows where they differ', () => {
    const tail = scene(Array.from({ length: 2500 }, (_, i) => `id${i}`));
    const sums = new Set<string>();
    for (let i = 0; i < 1200; i++) sums.add(markOf(`{"x":${100000 + i * 37},${tail}`).split('.')[2]);
    expect(sums.size).toBe(1200);
  });

  test('the mark of a text tells it from another, and is the same for the same text', () => {
    expect(markOf('')).toBe(markOf(''));
    expect(markOf(scene(['a']))).toBe(markOf(scene(['a'])));
    const marks = new Set(['', 'a', 'b', 'ab', 'ba', 'a ', ' a', 'aa', scene(['a']), scene(['b']), scene(['a', 'b']), scene(['b', 'a'])].map(markOf));
    expect(marks.size).toBe(12);
    // Many texts of one length that differ in one place or by a swap.
    const base = scene(Array.from({ length: 50 }, (_, i) => `id${i}`));
    const variants = new Set<string>([markOf(base)]);
    for (let i = 0; i < base.length - 1; i++) {
      variants.add(markOf(`${base.slice(0, i)}~${base.slice(i + 1)}`));
      if (base[i] !== base[i + 1]) variants.add(markOf(base.slice(0, i) + base[i + 1] + base[i] + base.slice(i + 2)));
    }
    const distinct = 1 + (base.length - 1) + [...base].slice(0, -1).filter((char, i) => char !== base[i + 1]).length;
    expect(variants.size).toBe(distinct);
  });

  test('creating or importing while the open drawing cannot be saved says why and reports it', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('1');
    await advance(A_MOMENT);
    expect(await finish(r.ws.create())).toBe(false);
    expect(await finish(r.ws.add('imported', scene(['x'])))).toBe(false);
    expect(r.toasts.slice(1)).toEqual(['当前画板尚未保存，请先解决保存问题', '当前画板尚未保存，请先解决保存问题']);
    expect(await r.names()).toEqual([A]);

    r.folder.failWrites = false;
    expect(await finish(r.ws.add('imported', scene(['x'])))).toBe(true);
    expect(r.ws.state.current).toBe('imported.inkboard');
    expect(await r.onDisk(A)).toEqual(['1']);
  });

  test('duplicating right after a conflict copies what is on screen', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.draw('mine');
    await r.editElsewhere(A, ['base', 'theirs']);
    await finish(r.ws.duplicate(A));
    expect(r.ws.state.current).toBe(COPY_OF_A);
    expect(await r.onDisk('a 冲突副本 副本.inkboard')).toEqual(['base', 'mine']);
    expect(await r.onDisk(A)).toEqual(['base', 'theirs']);
  });

  test('deleting right after a conflict removes the named file and keeps the open copy', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    r.host.draw('mine');
    await r.editElsewhere(A, ['base', 'theirs']);
    await finish(r.ws.remove(A));
    expect(await r.names()).toEqual([COPY_OF_A]);
    expect(r.ws.state).toMatchObject({ current: COPY_OF_A, status: 'saved' });
    expect(r.host.ids).toEqual(['base', 'mine']);
  });

  test('a change that is not the user\'s doing does not make the drawing unsaved', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.backend.forgetCalls();
    // Text re-measured when its font arrives: the drawing differs, nobody edited it.
    r.ws.untracked(() => r.host.setIds(['1', 'refit']));
    expect(r.ws.state.status).toBe('saved');
    await advance(A_LONG_TIME);
    expect(r.backend.callsOf('write')).toEqual([]);
    expect(await r.onDisk(A)).toEqual(['1']);

    // The next real edit saves the lot.
    r.host.draw('2');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['1', 'refit', '2']);
  });

  test('an untracked change that changes nothing costs nothing', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.host.draw('2');
    r.ws.untracked(() => {});
    // The pending edit is still pending, and still saved.
    expect(r.ws.state.status).toBe('dirty');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['1', '2']);
  });
});

describe('renaming', () => {
  test('renaming the open drawing saves it first; later saves follow the new name', async () => {
    const r = new Rig();
    await r.seed('b', []);
    await r.seed('a', []);
    await r.start();
    r.host.pan({ scrollX: 7, scrollY: 8, zoom: 3 });
    r.host.draw('1');
    await finish(r.ws.rename(A, '  新名字 '));
    expect(r.ws.state.current).toBe('新名字.inkboard');
    expect(r.host.name).toBe('新名字.inkboard');
    expect(listed(r)).toEqual([B, '新名字.inkboard']);
    expect(await r.onDisk('新名字.inkboard')).toEqual(['1']);

    r.host.draw('2');
    await advance(A_LONG_TIME);
    expect(await r.onDisk('新名字.inkboard')).toEqual(['1', '2']);
    // The old name must not come back.
    expect(await r.names()).toEqual([B, '新名字.inkboard']);
    expect(r.backend.changes).toEqual([`write:${A}`, `rename:${A}`, 'write:新名字.inkboard']);

    await finish(r.ws.open(B));
    await finish(r.ws.open('新名字.inkboard'));
    expect(r.host.view).toEqual({ scrollX: 7, scrollY: 8, zoom: 3 });
  });

  test('the next launch reopens the drawing under its new name', async () => {
    const first = new Rig();
    await first.seed('a', ['1']);
    await first.seed('b', ['2']);
    await first.start();
    await finish(first.ws.open(A));
    await finish(first.ws.rename(A, 'z'));
    first.crash();

    const second = new Rig({ storage: first.storage });
    await second.start();
    expect(second.ws.state.current).toBe('z.inkboard');
  });

  test('a taken or invalid name is refused, reported to the caller, and changes nothing', async () => {
    const r = new Rig();
    await r.seed('b', ['b']);
    await r.seed('a', ['a']);
    await r.start();
    await expect(finish(r.ws.rename(A, 'B'))).rejects.toMatchObject({ kind: 'nameTaken' });
    for (const stem of ['x/y', '..', '', 'con']) await expect(finish(r.ws.rename(A, stem)), stem).rejects.toMatchObject({ kind: 'invalidName' });
    await expect(finish(r.ws.rename('ghost.inkboard', 'c'))).rejects.toMatchObject({ kind: 'notFound' });
    expect(await r.names()).toEqual([A, B]);
    expect(await r.onDisk(B)).toEqual(['b']);
    expect(r.ws.state.current).toBe(A);
    expect(listed(r)).toEqual([A, B]);
    expect(r.toasts).toEqual([]);
    // Invalid names are caught before the backend is asked.
    expect(r.backend.callsOf('rename')).toEqual([A, 'ghost.inkboard']);
  });

  test('renaming to the same name does nothing; changing only the case works', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    await finish(r.ws.rename(A, 'a'));
    expect(r.ws.state.current).toBe(A);
    await finish(r.ws.rename(A, 'A'));
    expect(r.ws.state.current).toBe('A.inkboard');
    expect(r.host.name).toBe('A.inkboard');
    expect(listed(r)).toEqual(['A.inkboard']);
    r.host.draw('2');
    await advance(A_MOMENT);
    expect(await r.names()).toEqual(['A.inkboard']);
    expect(await r.onDisk('A.inkboard')).toEqual(['1', '2']);
  });

  test('renaming a drawing that is not open leaves the open one alone and takes the remembered view along', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    await finish(r.ws.open(B));
    r.host.pan({ scrollX: 7, scrollY: 8, zoom: 3 });
    await finish(r.ws.open(A));
    r.host.draw('1'); // pending while the other file is renamed

    await finish(r.ws.rename(B, 'c'));
    expect(r.backend.changes).toEqual([`rename:${B}`]);
    expect(r.ws.state).toMatchObject({ current: A, status: 'dirty' });
    expect(listed(r)).toEqual([A, 'c.inkboard']);
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['1']);

    await finish(r.ws.open('c.inkboard'));
    expect(r.host.ids).toEqual(['b1']);
    expect(r.host.view).toEqual({ scrollX: 7, scrollY: 8, zoom: 3 });
  });

  test('a rename asked for during a save waits for it; the old name does not come back', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.delayMs = 20;
    r.host.draw('1');
    const saving = r.ws.flush();
    await advance(5);
    r.host.draw('2');
    const renaming = r.ws.rename(A, 'z');
    await advance(500);
    expect(await finish(saving)).toBe(true);
    await finish(renaming);
    expect(r.backend.changes).toEqual([`write:${A}`, `write:${A}`, `rename:${A}`]);
    expect(r.ws.state).toMatchObject({ current: 'z.inkboard', status: 'saved' });

    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual(['z.inkboard']);
    expect(await r.onDisk('z.inkboard')).toEqual(['1', '2']);
  });

  test('an edit made while the file is being renamed is saved under the new name', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.delayMs = 20;
    const renaming = r.ws.rename(A, 'z');
    await advance(10);
    expect(r.backend.calls.at(-1)).toBe(`rename:${A}`);
    r.host.draw('late');
    await advance(100);
    await finish(renaming);
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual(['z.inkboard']);
    expect(await r.onDisk('z.inkboard')).toEqual(['late']);
  });

  test('the open drawing cannot be renamed while it cannot be saved', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('1');
    await expect(finish(r.ws.rename(A, 'z'))).rejects.toMatchObject({ kind: 'io', message: '当前画板尚未保存，暂时无法重命名' });
    expect(r.backend.callsOf('rename')).toEqual([]);
    expect(await r.names()).toEqual([A]);
    expect(r.ws.state.current).toBe(A);
  });
});

describe('deleting', () => {
  test('deleting the open drawing saves it, opens another, and never brings it back', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', ['a1']);
    await r.start();
    r.host.draw('a2'); // unsaved when the user deletes
    r.folder.delayMs = 20;
    const removing = r.ws.remove(A);
    await advance(50);
    expect(r.backend.calls.at(-1)).toBe(`read:${B}`);
    r.host.draw('late'); // on a canvas that is about to be replaced: not an edit of anything
    expect(r.ws.state.status).toBe('saved');
    await advance(100);
    await finish(removing);
    expect(r.questions).toEqual(['要永久删除“a”吗？此操作无法撤销。|删除']);
    // What goes to the trash is complete.
    expect(r.backend.changes).toEqual([`write:${A}`, `trash:${A}`]);
    expect(r.ws.state).toMatchObject({ current: B, status: 'saved' });
    expect(listed(r)).toEqual([B]);
    expect(r.host.ids).toEqual(['b1']);

    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([B]);
    expect(await r.onDisk(B)).toEqual(['b1']);
    expect(r.journal()).toBeNull();
  });

  test('after a delete, the drawing next in the list opens, or the one before it if it was the last', async () => {
    const r = new Rig();
    for (const stem of ['a', 'b', 'c', 'd']) await r.seed(stem, [stem]);
    await r.start();
    await finish(r.ws.open(B));
    await finish(r.ws.remove(B));
    expect(r.ws.state.current).toBe('c.inkboard');
    expect(r.host.ids).toEqual(['c']);

    await finish(r.ws.open('d.inkboard'));
    await finish(r.ws.remove('d.inkboard'));
    expect(r.ws.state.current).toBe('c.inkboard');
    expect(await r.names()).toEqual([A, 'c.inkboard']);
  });

  test('deleting the last drawing leaves an empty drawing with no file', async () => {
    const r = new Rig();
    await r.seed('only', ['x']);
    await r.start();
    await finish(r.ws.remove('only.inkboard'));
    expect(r.ws.state).toMatchObject({ current: null, files: [], status: 'saved' });
    expect(r.host.ids).toEqual([]);
    expect(r.host.name).toBeNull();
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([]);

    r.host.draw('fresh');
    await advance(A_MOMENT);
    expect(await r.names()).toEqual([UNTITLED]);
    expect(await r.onDisk(UNTITLED)).toEqual(['fresh']);
  });

  test('declining the confirmation deletes nothing', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.answer = false;
    await finish(r.ws.remove(A));
    expect(r.questions).toHaveLength(1);
    expect(r.backend.changes).toEqual([]);
    expect(r.ws.state.current).toBe(A);
    expect(await r.names()).toEqual([A]);
  });

  test('deleting a drawing that is not open leaves the open one and its unsaved edits alone', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    r.host.draw('1');
    await finish(r.ws.remove(B));
    expect(r.backend.changes).toEqual([`trash:${B}`]);
    expect(r.ws.state).toMatchObject({ current: A, status: 'dirty' });
    expect(listed(r)).toEqual([A]);
    expect(r.host.ids).toEqual(['1']);
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['1']);
    expect(await r.names()).toEqual([A]);
  });

  test('a delete asked for during a save waits for it, and the file stays deleted', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    r.folder.delayMs = 20;
    r.host.draw('1');
    const saving = r.ws.flush();
    await advance(5);
    r.host.draw('2');
    const removing = r.ws.remove(A);
    await advance(500);
    expect(await finish(saving)).toBe(true);
    await finish(removing);
    expect(r.backend.changes).toEqual([`write:${A}`, `write:${A}`, `trash:${A}`]);

    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([B]);
    expect(r.ws.state.current).toBe(B);
  });

  test('a drawing that cannot be saved can still be deleted, and the retry does not bring it back', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    r.folder.failWrites = true;
    r.host.draw('1');
    await advance(A_MOMENT);
    expect(r.ws.state.status).toBe('error');

    await finish(r.ws.remove(A));
    expect(r.ws.state).toMatchObject({ current: B, status: 'saved', error: null });
    expect(r.journal()).toBeNull();
    r.folder.failWrites = false;
    await advance(A_LONG_TIME);
    expect(await r.names()).toEqual([B]);
    expect(await r.onDisk(B)).toEqual(['b1']);
  });

  test('if the drawing to show next cannot be read, an empty one is shown and the unreadable file is left alone', async () => {
    const r = new Rig();
    await r.seedContents('bad', 'not a drawing');
    await r.seed('a', ['1']);
    await r.start();
    await finish(r.ws.remove(A));
    expect(r.ws.state.current).toBeNull();
    expect(r.host.ids).toEqual([]);
    expect(r.toasts).toEqual([expect.stringContaining('无法读取')]);
    r.host.draw('fresh');
    await advance(A_MOMENT);
    expect(await r.contentsOnDisk('bad.inkboard')).toBe('not a drawing');
    expect(await r.onDisk(UNTITLED)).toEqual(['fresh']);
  });

  test('a delete that fails is reported and the drawing stays open', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.backend.break('trash', new WsError('io', '无法移到废纸篓'));
    await finish(r.ws.remove(A));
    expect(r.toasts).toEqual(['无法移到废纸篓']);
    expect(r.ws.state.current).toBe(A);
    expect(listed(r)).toEqual([A]);
    expect(r.host.ids).toEqual(['1']);
    r.host.draw('2');
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['1', '2']);
  });

  test('the desktop asks about the trash, the browser about deleting for good', async () => {
    const desktop = new Rig({ native: true });
    await desktop.seed('草图', []);
    await desktop.start();
    expect(desktop.ws.native).toBe(true);
    await finish(desktop.ws.remove('草图.inkboard'));
    expect(desktop.questions).toEqual(['要把“草图”移到废纸篓吗？|移到废纸篓']);

    const browser = new Rig();
    await browser.seed('草图', []);
    await browser.start();
    expect(browser.ws.native).toBe(false);
    await finish(browser.ws.remove('草图.inkboard'));
    expect(browser.questions).toEqual(['要永久删除“草图”吗？此操作无法撤销。|删除']);
  });
});

describe('duplicating', () => {
  test('duplicate copies the open drawing with its unsaved edits and keeps the original open', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    r.host.draw('2');
    await finish(r.ws.duplicate(A));
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    expect(await r.onDisk(A)).toEqual(['1', '2']);
    expect(await r.onDisk('a 副本.inkboard')).toEqual(['1', '2']);

    await finish(r.ws.duplicate(A));
    expect(await r.names()).toEqual(['a 副本 2.inkboard', 'a 副本.inkboard', A]);
    expect(listed(r)).toEqual(['a 副本 2.inkboard', 'a 副本.inkboard', A]);
    expect(r.host.loads).toBe(1);
    expect(r.host.ids).toEqual(['1', '2']);
  });

  test('duplicating a drawing that is not open does not save or change the open one', async () => {
    const r = new Rig();
    await r.seed('b', ['b1']);
    await r.seed('a', []);
    await r.start();
    r.host.draw('1');
    await finish(r.ws.duplicate(B));
    expect(r.backend.changes).toEqual(['create:b 副本']);
    expect(r.ws.state).toMatchObject({ current: A, status: 'dirty' });
    expect(await r.onDisk('b 副本.inkboard')).toEqual(['b1']);
    await advance(A_MOMENT);
    expect(await r.onDisk(A)).toEqual(['1']);
  });

  test('the copy of an empty file is a readable empty drawing', async () => {
    const r = new Rig();
    await r.seedContents('blank', '');
    await r.seed('a', []);
    await r.start();
    await finish(r.ws.duplicate('blank.inkboard'));
    expect(await r.contentsOnDisk('blank 副本.inkboard')).toBe(scene([]));
    expect(await r.contentsOnDisk('blank.inkboard')).toBe('');
  });

  test('duplicating a file that is gone is reported and adds nothing', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    await finish(r.ws.duplicate('ghost.inkboard'));
    expect(r.toasts).toEqual([expect.stringContaining('ghost.inkboard')]);
    expect(await r.names()).toEqual([A]);
  });
});

describe('files that must never be overwritten', () => {
  test('a file the app cannot read, or that is missing, is reported; the open drawing stays and stays saveable', async () => {
    const r = new Rig();
    const foreign = JSON.stringify({ type: 'something-else', elements: [] });
    await r.seedContents('foreign', foreign);
    await r.seedContents('broken', 'not json');
    await r.seed('a', ['1']);
    await r.start();
    const reports: [string, RegExp][] = [
      ['foreign.inkboard', /无法读取：不是砚图画板文件/],
      ['broken.inkboard', /无法读取：文件不是有效的 JSON/],
      ['ghost.inkboard', /找不到 ghost\.inkboard/],
    ];
    for (const [name, report] of reports) {
      await finish(r.ws.open(name));
      expect(r.toasts.at(-1), name).toMatch(report);
      expect(r.ws.state, name).toMatchObject({ current: A, status: 'saved' });
      expect(r.host.ids, name).toEqual(['1']);
      expect(r.host.name, name).toBe(A);
    }

    r.host.draw('2');
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([`write:${A}`]);
    expect(await r.onDisk(A)).toEqual(['1', '2']);
    expect(await r.contentsOnDisk('foreign.inkboard')).toBe(foreign);
    expect(await r.contentsOnDisk('broken.inkboard')).toBe('not json');
    expect(await r.names()).toEqual([A, 'broken.inkboard', 'foreign.inkboard']);
  });

  test('a file that cannot be read at launch is not opened; what is drawn then goes to a new file', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.seedContents('bad', 'not a drawing');
    await r.start();
    expect(r.toasts).toEqual([expect.stringContaining('无法读取')]);
    expect(r.ws.state).toMatchObject({ ready: true, current: null, status: 'saved' });
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([]);

    r.host.draw('x');
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([`create:${DEFAULT_STEM}`]);
    expect(await r.contentsOnDisk('bad.inkboard')).toBe('not a drawing');
    expect(await r.onDisk(A)).toEqual(['1']);
    expect(await r.onDisk(UNTITLED)).toEqual(['x']);
  });

  test('the empty canvas left by a failed read is never saved over the file', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    r.backend.break('read', new WsError('io', '读取 a.inkboard 失败'));
    await r.start();
    expect(r.toasts).toEqual(['读取 a.inkboard 失败']);
    expect(r.ws.state.current).toBeNull();
    expect(r.host.ids).toEqual([]);
    r.backend.mend('read');

    await finish(r.ws.saveNow());
    r.host.draw('x');
    await advance(A_LONG_TIME);
    expect(await r.onDisk(A)).toEqual(['1']);
    expect(await r.onDisk(UNTITLED)).toEqual(['x']);
    expect(r.backend.callsOf('write')).toEqual([UNTITLED]);
  });

  test('something drawn while the first file is still being read is not written into that file, and is not lost', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    r.folder.delayMs = 20;
    const starting = r.ws.start();
    await advance(30);
    expect(r.backend.calls.at(-1)).toBe(`read:${A}`);
    r.host.draw('early');
    await advance(A_MOMENT);
    await finish(starting);
    await advance(A_LONG_TIME);
    expect(r.ws.state.current).toBe(A);
    expect(r.host.ids).toEqual(['1']);
    expect(await r.onDisk(A)).toEqual(['1']);
    expect(await r.idsOnDisk()).toContain('early');
  });

  test('an empty (zero-byte) file opens as an empty drawing and is written only once it is edited', async () => {
    const r = new Rig();
    await r.seedContents('blank', '');
    await r.start();
    expect(r.ws.state).toMatchObject({ current: 'blank.inkboard', status: 'saved' });
    expect(r.host.ids).toEqual([]);
    await advance(A_LONG_TIME);
    expect(r.backend.changes).toEqual([]);
    expect(await r.contentsOnDisk('blank.inkboard')).toBe('');

    r.host.draw('1');
    await advance(A_MOMENT);
    expect(await r.onDisk('blank.inkboard')).toEqual(['1']);
  });

  test('a file that became unreadable elsewhere is not reloaded and not overwritten', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    await r.rewriteElsewhere(A, 'garbage');
    await finish(r.ws.refresh());
    expect(r.toasts).toEqual([expect.stringContaining('无法读取')]);
    expect(r.ws.state.current).toBe(A);
    expect(r.host.ids).toEqual(['1']);

    r.host.draw('2');
    await advance(A_MOMENT);
    expect(await r.contentsOnDisk(A)).toBe('garbage');
    expect(await r.onDisk(COPY_OF_A)).toEqual(['1', '2']);
  });
});

describe('changing the folder', () => {
  /** Another folder holding one drawing per stem, the last the most recent. */
  async function anotherFolder(stems: readonly string[]): Promise<BrowserBackend> {
    const folder = new BrowserBackend(new MemoryStorage());
    for (const stem of stems) {
      await advance(1);
      await finish(folder.create(stem, scene([`${stem}1`])));
    }
    return folder;
  }
  const namesIn = async (folder: BrowserBackend) => (await finish(folder.list())).files.map((file) => file.name).sort();
  const idsAt = async (folder: BrowserBackend, name: string) => idsIn((await finish(folder.read(name))).contents);

  test('the open drawing is saved in the old folder, then the most recent drawing of the new one opens', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    const there = await anotherFolder(['x', 'y']);
    r.backend.picked = { root: '/Users/me/画板', folder: there };
    r.host.typing = 'last word';
    await finish(r.ws.changeFolder());
    expect(r.backend.changes).toEqual([`write:${A}`]);
    expect(r.backend.calls.indexOf(`write:${A}`)).toBeLessThan(r.backend.calls.indexOf('pickRoot:'));
    expect(await r.onDisk(A)).toEqual(['last word']);
    expect(r.ws.state).toMatchObject({ root: '/Users/me/画板', current: 'y.inkboard', status: 'saved', unavailable: null });
    expect(listed(r)).toEqual(['x.inkboard', 'y.inkboard']);
    expect(r.host.ids).toEqual(['y1']);

    r.host.draw('2');
    await advance(A_MOMENT);
    expect(await idsAt(there, 'y.inkboard')).toEqual(['y1', '2']);
    expect(await r.names()).toEqual([A]);
  });

  test('a view remembered in the old folder is not applied to a drawing of the same name in the new one', async () => {
    const r = new Rig();
    await r.seed('b', []);
    await r.seed('a', []);
    await r.start();
    r.host.pan({ scrollX: 7, scrollY: 8, zoom: 3 });
    await finish(r.ws.open(B));
    r.backend.picked = { root: '/new', folder: await anotherFolder(['b', 'a']) };
    await finish(r.ws.changeFolder());
    expect(r.ws.state.current).toBe(A);
    expect(r.host.ids).toEqual(['a1']);
    expect(r.host.view).toEqual(HOME_VIEW);
  });

  test('cancelling the dialog changes nothing', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    await finish(r.ws.changeFolder());
    expect(r.backend.callsOf('pickRoot')).toHaveLength(1);
    expect(r.ws.state).toMatchObject({ root: null, current: A });
    expect(r.host.ids).toEqual(['1']);
    expect(r.host.loads).toBe(1);
  });

  test('an empty new folder leaves an empty drawing with no file', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.start();
    const there = await anotherFolder([]);
    r.backend.picked = { root: '/empty', folder: there };
    await finish(r.ws.changeFolder());
    expect(r.ws.state).toMatchObject({ root: '/empty', files: [], current: null, status: 'saved' });
    expect(r.host.ids).toEqual([]);
    await advance(A_LONG_TIME);
    expect(await namesIn(there)).toEqual([]);
    expect(await r.onDisk(A)).toEqual(['1']);
  });

  test('a drawing edited while the dialog was open is kept, as a new drawing in the new folder', async () => {
    const r = new Rig();
    await r.seed('a', ['base']);
    await r.start();
    const there = await anotherFolder(['x']);
    r.backend.picked = { root: '/new', folder: there };
    r.backend.dialogMs = 100;
    const changing = r.ws.changeFolder();
    await advance(50);
    r.host.draw('during');
    await advance(A_MOMENT);
    await finish(changing);
    expect(r.host.ids).toEqual(['base', 'during']);
    expect(r.ws.state).toMatchObject({ root: '/new', current: UNTITLED, status: 'saved' });
    expect(await idsAt(there, UNTITLED)).toEqual(['base', 'during']);
    expect(await idsAt(there, 'x.inkboard')).toEqual(['x1']);
    expect(await r.onDisk(A)).toEqual(['base']);
  });

  test('a drawing that cannot be saved in the old folder is carried into the new one', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    const there = await anotherFolder(['x']);
    r.backend.picked = { root: '/new', folder: there };
    r.folder.failWrites = true;
    r.host.draw('1');
    await finish(r.ws.changeFolder());
    await advance(A_MOMENT);
    // The folder that fails is the one to get away from: the way out stays open.
    expect(r.backend.callsOf('pickRoot')).toHaveLength(1);
    expect(r.ws.state).toMatchObject({ root: '/new', current: UNTITLED, status: 'saved', error: null });
    expect(await idsAt(there, UNTITLED)).toEqual(['1']);
    expect(await idsAt(there, 'x.inkboard')).toEqual(['x1']);
    expect(r.journal()).toBeNull();
  });

  test('cancelling the folder dialog while the drawing cannot be saved changes nothing', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.start();
    r.backend.picked = null;
    r.folder.failWrites = true;
    r.host.draw('1');
    await finish(r.ws.changeFolder());
    expect(r.backend.callsOf('pickRoot')).toHaveLength(1);
    expect(r.ws.state).toMatchObject({ current: A, status: 'error' });
    expect(idsIn(r.journal()!.contents)).toEqual(['1']);
  });
});

describe('revealing', () => {
  test('reveal asks the backend and reports a failure', async () => {
    const r = new Rig();
    await finish(r.ws.reveal(A));
    await finish(r.ws.reveal(null));
    expect(r.backend.calls).toEqual([`reveal:${A}`, 'reveal:']);
    r.backend.break('reveal', new WsError('io', '无法在访达中显示'));
    await finish(r.ws.reveal(A));
    expect(r.toasts).toEqual(['无法在访达中显示']);
  });
});

// ---------------------------------------------------------------- sub-pages

const C = 'c.inkboard';
const D = 'd.inkboard';
const E = 'e.inkboard';
const TOO_DEEP = '最多只能有 4 级子页';
const UNDER_ITSELF = '不能把画板移到它自己的子页下面';

/** A page tree with `.inkboard` taken off every name: `{ b: 'a' }` reads "b is a sub-page of a". */
const byStem = (pages: PageTree) => Object.fromEntries(Object.entries(pages.parents).map(([child, parent]) => [stemOf(child), stemOf(parent)]));
/** The tree the sidebar is given, and the boards folded in it. */
const shown = (r: Rig) => byStem(r.ws.state.pages);
const folded = (r: Rig) => r.ws.state.pages.collapsed.map(stemOf);
/** The tree the folder holds. */
const stored = async (r: Rig) => byStem(await r.pagesOnDisk());
const storedFolded = async (r: Rig) => (await r.pagesOnDisk()).collapsed.map(stemOf);

/**
 * A started window over the boards a, b, c, d and e, with the given tree
 * stored beside them. e is the most recent, so it is the one open.
 */
async function family(parents: Record<string, string> = {}, collapsed: readonly string[] = [], options: RigOptions = {}): Promise<Rig> {
  const r = new Rig(options);
  for (const stem of ['a', 'b', 'c', 'd', 'e']) await r.seed(stem, [stem]);
  if (Object.keys(parents).length > 0) await r.seedPages(parents, collapsed);
  await r.start();
  return r;
}

describe('the page tree at launch and on refresh', () => {
  test('a workspace with no tree stored has no sub-pages, and no tree is stored for it', async () => {
    const r = new Rig();
    await r.seed('a', ['1']);
    await r.seed('b', ['2']);
    // Before the folder has been listed there is nothing to move.
    expect(r.ws.state.pages).toBe(NO_PAGES);
    expect(r.ws.movePage(B, A)).toBe(false);

    await r.start();
    expect(r.ws.state.pages).toBe(NO_PAGES);
    expect(r.backend.callsOf('readPages')).toHaveLength(1);
    await advance(A_LONG_TIME);
    expect(r.backend.pagesWritten).toEqual([]);
    expect(await r.pagesTextOnDisk()).toBeNull();
    expect(r.toasts).toEqual([]);
  });

  test('the stored tree arrives with the list of files, not after it', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.seed('b', []);
    await r.seedPages({ b: 'a' }, ['a']);
    r.folder.delayMs = 20;
    const withFiles = new Set<string>();
    r.ws.subscribe(() => {
      if (r.ws.state.files.length > 0) withFiles.add(JSON.stringify(shown(r)));
    });
    const starting = r.ws.start();
    await advance(10);
    // Asked for while the folder is being listed.
    expect(r.backend.calls).toEqual(['list:']);
    expect(r.backend.callsOf('readPages')).toHaveLength(1);
    await advance(20);
    expect(r.ws.state.ready).toBe(true);
    expect(shown(r)).toEqual({ b: 'a' });
    expect(folded(r)).toEqual(['a']);
    await advance(100);
    await finish(starting);
    expect([...withFiles]).toEqual(['{"b":"a"}']);
  });

  test('a stored tree that fits the files is shown as it is and not written back', async () => {
    const r = await family({ b: 'a', c: 'b', d: 'a' }, ['b']);
    expect(shown(r)).toEqual({ b: 'a', c: 'b', d: 'a' });
    expect(folded(r)).toEqual(['b']);
    expect([A, B, C, D, E].map((name) => levelOf(r.ws.state.pages, name))).toEqual([1, 2, 3, 2, 1]);
    await advance(A_LONG_TIME);
    expect(r.backend.pagesWritten).toEqual([]);
    expect(r.backend.changes).toEqual([]);
  });

  test('entries for files that are gone are dropped, their sub-pages move up, and the corrected tree is stored', async () => {
    const r = new Rig();
    for (const stem of ['a', 'c', 'd']) await r.seed(stem, []);
    await r.seedPages({ b: 'a', c: 'b', d: 'c', ghost: 'a' }, ['a', 'b', 'c', 'ghost']);
    await r.start();
    expect(shown(r)).toEqual({ c: 'a', d: 'c' });
    expect(folded(r)).toEqual(['a', 'c']);
    expect(await stored(r)).toEqual({ c: 'a', d: 'c' });
    expect(await storedFolded(r)).toEqual(['a', 'c']);
    expect(r.backend.pagesWritten).toHaveLength(1);
    expect(r.toasts).toEqual([]);

    // The launch after that has nothing left to correct.
    r.quit();
    const again = new Rig({ storage: r.storage });
    await again.start();
    expect(shown(again)).toEqual({ c: 'a', d: 'c' });
    expect(again.backend.pagesWritten).toEqual([]);
  });

  test('a tree edited by hand into a circle or a fifth level is straightened out and stored', async () => {
    const r = new Rig();
    for (const stem of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) await r.seed(stem, []);
    await r.seedPages({ b: 'a', c: 'b', d: 'c', e: 'd', f: 'g', g: 'f' }, ['e', 'f']);
    await r.start();
    const pages = r.ws.state.pages;
    expect(shown(r)).toMatchObject({ b: 'a', c: 'b', d: 'c', e: 'c' });
    expect(['f.inkboard', 'g.inkboard'].map((name) => levelOf(pages, name)).sort()).toEqual([1, 2]);
    for (const file of r.ws.state.files) expect(levelOf(pages, file.name)).toBeLessThanOrEqual(MAX_PAGE_LEVEL);
    expect(await stored(r)).toEqual(shown(r));
  });

  test('text that is not a tree reads as no sub-pages and stays where it is until there is a tree to store', async () => {
    for (const text of ['{broken', '[]', 'null', JSON.stringify({ parents: { [B]: A } })]) {
      const r = new Rig();
      await r.seed('a', []);
      await r.seed('b', []);
      await r.seedPagesText(text);
      await r.start();
      expect(r.ws.state.pages, text).toBe(NO_PAGES);
      expect(r.toasts, text).toEqual([]);
      await finish(r.ws.refresh());
      expect(await r.pagesTextOnDisk(), text).toBe(text);

      expect(r.ws.movePage(B, A), text).toBe(true);
      await r.idle();
      expect(await stored(r), text).toEqual({ b: 'a' });
    }
  });

  test('a tree that cannot be read counts as none; sub-pages work all the same and the next change is stored', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.seed('b', []);
    await r.seedPages({ b: 'a' });
    r.backend.break('readPages', new WsError('io', '读取 .inkboard-pages.json 失败'));
    await r.start();
    expect(r.ws.state).toMatchObject({ ready: true, current: B, unavailable: null });
    expect(r.ws.state.pages).toBe(NO_PAGES);
    expect(r.toasts).toEqual([]);

    expect(r.ws.movePage(A, B)).toBe(true);
    await r.idle();
    expect(await stored(r)).toEqual({ a: 'b' });
    // Still unreadable at the next refresh: what the session knows stays.
    await finish(r.ws.refresh());
    expect(shown(r)).toEqual({ a: 'b' });
    expect(r.toasts).toEqual([]);
  });

  test('with a backend that cannot store a tree, sub-pages last for the session', async () => {
    const r = new Rig({ pages: false });
    for (const stem of ['a', 'b', 'c']) await r.seed(stem, []);
    await r.seedPages({ b: 'a' }); // there, but out of this backend's reach
    await r.start();
    expect(r.ws.state.pages).toBe(NO_PAGES);

    expect(r.ws.movePage(C, A)).toBe(true);
    expect(r.ws.movePage(B, C)).toBe(true);
    r.ws.setPageCollapsed(A, true);
    await r.idle();
    await finish(r.ws.refresh());
    expect(shown(r)).toEqual({ c: 'a', b: 'c' });
    expect(folded(r)).toEqual(['a']);
    expect(r.ws.movePage(A, B)).toBe(false);

    await finish(r.ws.rename(C, 'z'));
    expect(shown(r)).toEqual({ z: 'a', b: 'z' });
    await finish(r.ws.remove('z.inkboard'));
    expect(shown(r)).toEqual({ b: 'a' });
    expect(await finish(r.ws.createSubpage(B))).toBe(true);
    expect(shown(r)).toEqual({ b: 'a', [DEFAULT_STEM]: 'b' });
    expect(r.toasts).toEqual([UNDER_ITSELF]);
    expect(r.backend.callsOf('readPages')).toEqual([]);
    expect(r.backend.callsOf('writePages')).toEqual([]);

    // The next launch knows nothing of it.
    r.quit();
    const again = new Rig({ storage: r.storage, pages: false });
    await again.start();
    expect(again.ws.state.pages).toBe(NO_PAGES);
  });

  test('refresh shows a tree changed by another window', async () => {
    const mine = await family({ b: 'a' });
    const theirs = new Rig({ storage: mine.storage });
    await theirs.start();
    expect(theirs.ws.movePage(C, B)).toBe(true);
    theirs.ws.setPageCollapsed(A, true);
    await theirs.idle();

    expect(shown(mine)).toEqual({ b: 'a' });
    await finish(mine.ws.refresh());
    expect(shown(mine)).toEqual({ b: 'a', c: 'b' });
    expect(folded(mine)).toEqual(['a']);
    expect(mine.backend.pagesWritten).toEqual([]);
  });

  test('the tree on show is replaced only when it says something else', async () => {
    const r = await family({ b: 'a' }, ['a']);
    const before = r.ws.state.pages;
    await finish(r.ws.refresh());
    await finish(r.ws.open(A));
    r.host.draw('x');
    await advance(A_MOMENT);
    await finish(r.ws.rename(E, 'z'));
    await finish(r.ws.duplicate(D));
    await finish(r.ws.create());
    await finish(r.ws.remove(C));
    // The same tree, written by another program in another order.
    await r.seedPagesText(JSON.stringify({ collapsed: [A], parents: { [B]: A }, version: 1 }));
    await finish(r.ws.refresh());
    expect(r.ws.movePage(B, A)).toBe(true);
    r.ws.setPageCollapsed(A, true);
    r.ws.setPageCollapsed(D, true);
    await r.idle();
    expect(r.ws.state.pages).toBe(before);
    expect(r.backend.pagesWritten).toEqual([]);

    r.ws.setPageCollapsed(A, false);
    expect(r.ws.state.pages).not.toBe(before);
    expect(before.collapsed).toEqual([A]);
  });

  test('a file removed elsewhere leaves the tree at the next refresh, and its sub-pages move up', async () => {
    const r = await family({ b: 'a', c: 'b', d: 'b' });
    await r.removeElsewhere(B);
    expect(shown(r)).toEqual({ b: 'a', c: 'b', d: 'b' });
    await finish(r.ws.refresh());
    expect(shown(r)).toEqual({ c: 'a', d: 'a' });
    expect(await stored(r)).toEqual({ c: 'a', d: 'a' });
  });

  test('a file that appears from elsewhere is a top-level board', async () => {
    const r = await family({ b: 'a' });
    const before = r.ws.state.pages;
    await r.seed('new', []);
    await finish(r.ws.refresh());
    expect(listed(r)).toContain('new.inkboard');
    expect(levelOf(r.ws.state.pages, 'new.inkboard')).toBe(1);
    expect(r.ws.state.pages).toBe(before);
    expect(r.backend.pagesWritten).toEqual([]);
  });

  test('while the folder cannot be listed the tree is kept as it is, in memory and in the folder', async () => {
    const r = await family({ b: 'a' }, ['a']);
    r.backend.break('list', new WsError('unavailable', '找不到工作区文件夹'));
    await finish(r.ws.refresh());
    expect(r.ws.state).toMatchObject({ files: [], unavailable: '找不到工作区文件夹' });
    expect(shown(r)).toEqual({ b: 'a' });
    expect(r.backend.pagesWritten).toEqual([]);

    r.backend.mend('list');
    await finish(r.ws.refresh());
    expect(r.ws.state.unavailable).toBeNull();
    expect(shown(r)).toEqual({ b: 'a' });
    expect(folded(r)).toEqual(['a']);
    expect(await stored(r)).toEqual({ b: 'a' });
    expect(r.backend.pagesWritten).toEqual([]);
  });

  test('a board deleted elsewhere while it has unsaved edits keeps its place and its sub-pages when the save puts it back', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await finish(r.ws.open(B));
    await r.removeElsewhere(B);
    r.host.draw('mine');
    await finish(r.ws.refresh());
    expect(r.ws.state.current).toBe(B);
    expect(shown(r)).toEqual({ b: 'a', c: 'b' });

    await advance(A_MOMENT);
    expect(await r.onDisk(B)).toEqual(['b', 'mine']);
    expect(shown(r)).toEqual({ b: 'a', c: 'b' });
    await finish(r.ws.refresh());
    expect(shown(r)).toEqual({ b: 'a', c: 'b' });
    expect(await stored(r)).toEqual({ b: 'a', c: 'b' });
    expect(r.backend.pagesWritten).toEqual([]);
  });

  test('…and so does one whose edits waited in the journal while its file was deleted between two launches', async () => {
    const first = await family({ b: 'a', c: 'b' });
    await finish(first.ws.open(B));
    first.host.draw('unsaved');
    first.quit();
    await first.removeElsewhere(B);

    const second = new Rig({ storage: first.storage });
    await second.start();
    expect(second.host.ids).toEqual(['b', 'unsaved']);
    expect(shown(second)).toEqual({ b: 'a', c: 'b' });
    await advance(A_MOMENT);
    expect(await second.onDisk(B)).toEqual(['b', 'unsaved']);
    expect(shown(second)).toEqual({ b: 'a', c: 'b' });
    expect(await stored(second)).toEqual({ b: 'a', c: 'b' });
    expect(second.backend.pagesWritten).toEqual([]);
  });

  test('…and one that is edited while refresh is already reading another board to show in its place', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await finish(r.ws.open(B));
    await r.removeElsewhere(B);
    r.folder.delayMs = 20;
    const refreshing = r.ws.refresh();
    await advance(30);
    // The folder has been listed, without b; the board to show instead is on its way.
    expect(r.backend.calls.at(-1)).toBe(`read:${E}`);
    r.host.draw('late');
    await advance(500);
    await finish(refreshing);
    r.folder.delayMs = 0;
    expect(r.ws.state.current).toBe(B);
    expect(shown(r)).toEqual({ b: 'a', c: 'b' });

    await advance(3 * A_MOMENT);
    await r.idle();
    expect(await r.onDisk(B)).toEqual(['b', 'late']);
    expect(r.ws.state).toMatchObject({ current: B, status: 'saved' });
    expect(shown(r)).toEqual({ b: 'a', c: 'b' });
    expect(await stored(r)).toEqual({ b: 'a', c: 'b' });
    expect(r.backend.pagesWritten).toEqual([]);
    expect(r.toasts).toEqual([]);
  });

  test('the open board deleted elsewhere, with nothing unsaved, leaves the tree when refresh closes it', async () => {
    const r = await family({ b: 'a', c: 'b', d: 'b' }, ['b']);
    await finish(r.ws.open(B));
    await r.removeElsewhere(B);
    await finish(r.ws.refresh());
    expect(r.toasts).toEqual(['“b”已不在工作区中']);
    expect(r.ws.state.current).toBe(E);
    expect(shown(r)).toEqual({ c: 'a', d: 'a' });
    expect(folded(r)).toEqual([]);
    expect(await stored(r)).toEqual({ c: 'a', d: 'a' });
    expect(r.backend.pagesWritten).toHaveLength(1);
  });

  test('a board whose unsaved edits are given up after its file went gives up its place too, and the tree fits the list again', async () => {
    const r = await family({ b: 'a', c: 'b', e: 'd' });
    await finish(r.ws.open(B));
    await r.removeElsewhere(B);
    r.host.draw('mine');
    r.backend.break('create', new WsError('io', '磁盘已满'));
    await finish(r.ws.refresh());
    // Kept for now: the next save would put the file back.
    expect(shown(r)).toEqual({ b: 'a', c: 'b', e: 'd' });

    // That save fails; the user switches away and agrees to lose the edits.
    await finish(r.ws.open(A));
    expect(r.questions).toHaveLength(1);
    expect(r.ws.state).toMatchObject({ current: A, status: 'saved' });
    r.backend.mend('create');
    await r.idle();
    await advance(A_LONG_TIME);
    expect(r.journal()).toBeNull();
    expect(listed(r)).toEqual([A, C, D, E]);
    expect(await r.names()).toEqual([A, C, D, E]);
    expect(shown(r)).toEqual({ c: 'a', e: 'd' });
    expect(await stored(r)).toEqual({ c: 'a', e: 'd' });

    // a > c > d > e is four levels: it fits, now that b no longer counts.
    expect(r.ws.movePage(D, C)).toBe(true);
    expect(r.toasts).not.toContain(TOO_DEEP);
    expect(shown(r)).toEqual({ c: 'a', d: 'c', e: 'd' });
  });

  test('…and so does one whose journal turns out to be unreadable at the next launch', async () => {
    const first = await family({ b: 'a', c: 'b', e: 'd' });
    await finish(first.ws.open(B));
    first.host.draw('unsaved');
    first.quit();
    await first.removeElsewhere(B);
    first.local.setItem(JOURNAL_KEY, JSON.stringify({ ...first.journal(), contents: '{not a drawing' }));

    const second = new Rig({ storage: first.storage });
    await second.start();
    await second.idle();
    expect(second.journal()).toBeNull();
    expect(second.ws.state.current).toBe(E);
    expect(listed(second)).toEqual([A, C, D, E]);
    expect(shown(second)).toEqual({ c: 'a', e: 'd' });
    expect(await stored(second)).toEqual({ c: 'a', e: 'd' });
    expect(second.ws.movePage(D, C)).toBe(true);
    expect(second.toasts).toEqual([]);
  });

  test('…or one whose journal names a file but is resumed as a new drawing', async () => {
    const first = await family({ b: 'a', c: 'b' });
    await finish(first.ws.open(B));
    first.host.draw('unsaved');
    first.quit();
    await first.removeElsewhere(B);
    // As an older or damaged journal might read: a name, but no revision to write it back to.
    first.local.setItem(JOURNAL_KEY, JSON.stringify({ ...first.journal(), rev: null }));

    const second = new Rig({ storage: first.storage });
    await second.start();
    await advance(A_MOMENT);
    expect(second.ws.state.current).toBe(UNTITLED);
    expect(await second.onDisk(UNTITLED)).toEqual(['b', 'unsaved']);
    expect(shown(second)).toEqual({ c: 'a' });
    expect(await stored(second)).toEqual({ c: 'a' });
  });
});

describe('the page tree with two windows on one folder', () => {
  /** A second window on the folder of `mine`, started, with its own editor and its own backend. */
  async function secondWindow(mine: Rig): Promise<Rig> {
    const theirs = new Rig({ storage: mine.storage });
    await theirs.start();
    return theirs;
  }

  test('a refresh that sees a board renamed before the other window has stored its tree does not cost the board its place', async () => {
    const mine = await family({ b: 'a', c: 'b' }, ['b']);
    const theirs = await secondWindow(mine);
    mine.folder.delayMs = 10;
    theirs.folder.delayMs = 7;
    const renaming = mine.ws.rename(B, 'z');
    await advance(10);
    // The file has its new name already; the tree that goes with it is still on its way.
    expect(mine.storage.getItem('inkboard:ws:v1:z.inkboard')).not.toBeNull();
    expect(byStem(parsePages(mine.storage.getItem('inkboard:pages:v1')))).toEqual({ b: 'a', c: 'b' });
    // This is when the other window hears of the change and looks at the folder.
    const refreshing = theirs.ws.refresh();
    await advance(200);
    await finish(renaming);
    await finish(refreshing);
    mine.folder.delayMs = 0;
    theirs.folder.delayMs = 0;
    await finish(mine.ws.refresh());

    for (const window of [mine, theirs]) {
      expect(shown(window)).toEqual({ z: 'a', c: 'z' });
      expect(folded(window)).toEqual(['z']);
      expect(window.toasts).toEqual([]);
    }
    expect(await stored(mine)).toEqual({ z: 'a', c: 'z' });
    expect(await storedFolded(mine)).toEqual(['z']);
    // Whichever of the two trees reached the folder first: the correction did not cost the renamed board its place.
    expect(theirs.backend.pagesWritten.map(byStem)).toEqual([{ c: 'a' }]);
  });

  test('…nor when the renamed board was the one open in the window that refreshes', async () => {
    const mine = await family({ b: 'a', c: 'b' }, ['b']);
    const theirs = await secondWindow(mine);
    await finish(theirs.ws.open(B));
    mine.folder.delayMs = 10;
    theirs.folder.delayMs = 7;
    const renaming = mine.ws.rename(B, 'z');
    await advance(10);
    const refreshing = theirs.ws.refresh();
    await advance(200);
    await finish(renaming);
    await finish(refreshing);
    mine.folder.delayMs = 0;
    theirs.folder.delayMs = 0;

    // Its board is gone as far as it can tell; where the board went is the other window's to say.
    expect(theirs.toasts).toEqual(['“b”已不在工作区中']);
    expect(theirs.ws.state.current).not.toBe(B);
    expect(shown(theirs)).toEqual({ z: 'a', c: 'z' });
    expect(await stored(mine)).toEqual({ z: 'a', c: 'z' });
    expect(await storedFolded(mine)).toEqual(['z']);
    expect(theirs.backend.pagesWritten.map(byStem)).toEqual([{ c: 'a' }]);
  });

  test('a correction is given up for the tree another program stored while it was being made', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await r.removeElsewhere(B);
    r.folder.delayMs = 20;
    const refreshing = r.ws.refresh();
    await advance(30);
    // Listed without b and corrected on show; the correction is on its way to the folder,
    // which takes it only over the tree that was corrected.
    expect(shown(r)).toEqual({ c: 'a' });
    expect(r.backend.callsOf('readPages')).toHaveLength(2);
    await r.seedPages({ c: 'a', d: 'c' }, ['c']);
    await advance(500);
    await finish(refreshing);
    r.folder.delayMs = 0;
    expect(shown(r)).toEqual({ c: 'a', d: 'c' });
    expect(folded(r)).toEqual(['c']);
    expect(await stored(r)).toEqual({ c: 'a', d: 'c' });
    expect(await storedFolded(r)).toEqual(['c']);
    // The correction was handed over, refused, and not handed over again.
    expect(r.backend.pagesWritten.map(byStem)).toEqual([{ c: 'a' }]);
    expect(r.toasts).toEqual([]);
  });

  test('…and if that tree needs correcting as well, it is corrected and stored in the same breath', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await r.removeElsewhere(B);
    r.folder.delayMs = 20;
    const refreshing = r.ws.refresh();
    await advance(30);
    // The other program has not heard that b is gone either.
    await r.seedPages({ b: 'a', c: 'b', d: 'b' });
    await advance(500);
    await finish(refreshing);
    r.folder.delayMs = 0;
    expect(shown(r)).toEqual({ c: 'a', d: 'a' });
    expect(await stored(r)).toEqual({ c: 'a', d: 'a' });
    // The first correction was refused; the one made to the tree found there went through.
    expect(r.backend.pagesWritten.map(byStem)).toEqual([{ c: 'a' }, { c: 'a', d: 'a' }]);
  });

  test('a change made here is made on top of what another window stored meanwhile: neither is lost', async () => {
    const mine = await family({ b: 'a' });
    const theirs = await secondWindow(mine);
    expect(theirs.ws.movePage(C, A)).toBe(true);
    theirs.ws.setPageCollapsed(A, true);
    await theirs.idle();
    // Not refreshed: this window has not seen that.
    expect(mine.ws.movePage(D, B)).toBe(true);
    await mine.idle();
    expect(await stored(mine)).toEqual({ b: 'a', c: 'a', d: 'b' });
    expect(await storedFolded(mine)).toEqual(['a']);
    // It shows what it stored, the other window's change with its own.
    expect(shown(mine)).toEqual({ b: 'a', c: 'a', d: 'b' });
    expect(folded(mine)).toEqual(['a']);
    expect(mine.toasts).toEqual([]);
    // Read at the start, and once more when its tree was refused.
    expect(mine.backend.callsOf('readPages')).toHaveLength(2);
    expect(mine.backend.pagesWritten.map(byStem)).toEqual([{ b: 'a', d: 'b' }, { b: 'a', c: 'a', d: 'b' }]);
    await finish(theirs.ws.refresh());
    expect(shown(theirs)).toEqual({ b: 'a', c: 'a', d: 'b' });
    // Having only looked, the other window stored nothing more than its own change.
    expect(theirs.backend.pagesWritten).toHaveLength(1);
  });

  test('a change the other window has made as well is in the folder already: it is not stored again', async () => {
    const mine = await family({ b: 'a' });
    const theirs = await secondWindow(mine);
    expect(theirs.ws.movePage(C, A)).toBe(true);
    await theirs.idle();
    expect(mine.ws.movePage(C, A)).toBe(true);
    await mine.idle();
    expect(await stored(mine)).toEqual({ b: 'a', c: 'a' });
    // Handed over once, refused, and found to be there.
    expect(mine.backend.pagesWritten).toHaveLength(1);
    // The next change goes straight in, over the tree that was found.
    expect(mine.ws.movePage(D, A)).toBe(true);
    await mine.idle();
    expect(await stored(mine)).toEqual({ b: 'a', c: 'a', d: 'a' });
    expect(mine.backend.pagesWritten).toHaveLength(2);
    expect(mine.backend.callsOf('readPages')).toHaveLength(2);
  });

  test('two windows that go on changing the tree without looking keep every change of both', async () => {
    const mine = await family({});
    const theirs = await secondWindow(mine);
    expect(mine.ws.movePage(B, A)).toBe(true);
    await mine.idle();
    expect(theirs.ws.movePage(C, A)).toBe(true);
    await theirs.idle();
    expect(mine.ws.movePage(D, B)).toBe(true);
    mine.ws.setPageCollapsed(A, true);
    await mine.idle();
    expect(theirs.ws.movePage(E, C)).toBe(true);
    theirs.ws.setPageCollapsed(C, true);
    await theirs.idle();
    expect(await stored(mine)).toEqual({ b: 'a', c: 'a', d: 'b', e: 'c' });
    expect(await storedFolded(mine)).toEqual(['a', 'c']);
    // Each has taken up what the other had stored by its own last write.
    expect(shown(theirs)).toEqual({ b: 'a', c: 'a', d: 'b', e: 'c' });
    expect(shown(mine)).toEqual({ b: 'a', c: 'a', d: 'b' });
    await finish(mine.ws.refresh());
    expect(shown(mine)).toEqual({ b: 'a', c: 'a', d: 'b', e: 'c' });
    expect([...mine.toasts, ...theirs.toasts]).toEqual([]);
  });

  test('what both windows changed about one board is as the window that stored last has it, also where it took it away', async () => {
    const mine = await family({ d: 'a', e: 'a' }, ['a']);
    const theirs = await secondWindow(mine);
    expect(theirs.ws.movePage(D, B)).toBe(true);
    expect(theirs.ws.movePage(E, B)).toBe(true);
    await theirs.idle();
    // This window moves the one elsewhere, makes the other a board of its own, and unfolds what the other left folded.
    expect(mine.ws.movePage(D, C)).toBe(true);
    expect(mine.ws.movePage(E, null)).toBe(true);
    mine.ws.setPageCollapsed(A, false);
    await mine.idle();
    expect(await stored(mine)).toEqual({ d: 'c' });
    expect(await storedFolded(mine)).toEqual([]);
  });

  test('changes that make a circle between them are settled, not stored as one', async () => {
    const mine = await family({});
    const theirs = await secondWindow(mine);
    expect(theirs.ws.movePage(A, B)).toBe(true);
    await theirs.idle();
    expect(mine.ws.movePage(B, A)).toBe(true);
    await mine.idle();
    // One of the two keeps its place under the other: the tree is one again.
    const tree = await stored(mine);
    expect([{ a: 'b' }, { b: 'a' }]).toContainEqual(tree);
    expect(shown(mine)).toEqual(tree);
    await finish(theirs.ws.refresh());
    expect(shown(theirs)).toEqual(tree);
    expect([...mine.toasts, ...theirs.toasts]).toEqual([]);
  });

  test('the first tree of a folder is stored by one window, and the other makes its change on top of it', async () => {
    const mine = await family({});
    const theirs = await secondWindow(mine);
    expect(await mine.pagesTextOnDisk()).toBeNull();
    // Both hand their tree over before either has arrived.
    mine.folder.delayMs = 10;
    theirs.folder.delayMs = 10;
    expect(mine.ws.movePage(B, A)).toBe(true);
    expect(theirs.ws.movePage(D, C)).toBe(true);
    await advance(500);
    await mine.idle();
    await theirs.idle();
    expect(await stored(mine)).toEqual({ b: 'a', d: 'c' });
  });

  test('a tree that cannot be read after the write was refused is written over: there is nothing to go by', async () => {
    const mine = await family({ b: 'a' });
    const theirs = await secondWindow(mine);
    expect(theirs.ws.movePage(C, A)).toBe(true);
    await theirs.idle();
    expect(mine.ws.movePage(D, B)).toBe(true);
    mine.backend.break('readPages', new WsError('io', '读不出来'));
    await mine.idle();
    expect(await stored(mine)).toEqual({ b: 'a', d: 'b' });
    expect(mine.toasts).toEqual([]);
  });

  test('a change made here while a correction is on its way is stored on top of what another program stored at that moment', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await r.removeElsewhere(B);
    r.folder.delayMs = 20;
    const refreshing = r.ws.refresh();
    await advance(30);
    expect(shown(r)).toEqual({ c: 'a' });
    expect(r.ws.movePage(D, C)).toBe(true);
    // Another program stores a tree at the same moment.
    await r.seedPages({ e: 'a' });
    await advance(500);
    await finish(refreshing);
    r.folder.delayMs = 0;
    // What was changed and corrected here, and what the other program put there.
    expect(shown(r)).toEqual({ c: 'a', d: 'c', e: 'a' });
    expect(await stored(r)).toEqual({ c: 'a', d: 'c', e: 'a' });
    expect(r.backend.pagesWritten.map(byStem)).toEqual([{ c: 'a' }, { c: 'a', d: 'c', e: 'a' }]);
  });

  test('a correction that could not be stored waits while the folder cannot be listed, and is made again when it can', async () => {
    const r = new Rig();
    for (const stem of ['a', 'c', 'd']) await r.seed(stem, []);
    await r.seedPages({ b: 'a', c: 'b' });
    r.backend.break('writePages', new WsError('io', '磁盘已满'));
    await r.start();
    expect(shown(r)).toEqual({ c: 'a' });
    expect(r.toasts).toEqual(['子页结构没有保存：磁盘已满']);
    r.backend.mend('writePages');

    r.backend.break('list', new WsError('unavailable', '找不到工作区文件夹'));
    const attempts = r.backend.pagesWritten.length;
    await finish(r.ws.refresh());
    expect(r.ws.state.unavailable).toBe('找不到工作区文件夹');
    expect(shown(r)).toEqual({ c: 'a' });
    expect(r.backend.pagesWritten).toHaveLength(attempts);
    expect(await stored(r)).toEqual({ b: 'a', c: 'b' });

    // Meanwhile another program files d under c. That is the tree to correct now.
    await r.seedPages({ b: 'a', c: 'b', d: 'c' });
    r.backend.mend('list');
    await finish(r.ws.refresh());
    expect(shown(r)).toEqual({ c: 'a', d: 'c' });
    expect(await stored(r)).toEqual({ c: 'a', d: 'c' });
    expect(r.toasts).toHaveLength(1);
  });

  test('a correction is stored without asking again when the folder’s tree cannot be read a second time', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await r.removeElsewhere(B);
    r.folder.delayMs = 20;
    const refreshing = r.ws.refresh();
    await advance(10);
    // The first reading is under way and will arrive; the next one will not.
    r.backend.break('readPages', new WsError('io', '读取失败'));
    await advance(500);
    await finish(refreshing);
    r.folder.delayMs = 0;
    expect(await stored(r)).toEqual({ c: 'a' });
    expect(r.toasts).toEqual([]);
  });
});

describe('the page tree when the folder changes', () => {
  /** Another folder with one board per stem and, if given, a stored tree (by stem). */
  async function anotherFolder(stems: readonly string[], parents: Record<string, string> = {}): Promise<BrowserBackend> {
    const folder = new BrowserBackend(new MemoryStorage());
    for (const stem of stems) {
      await advance(1);
      await finish(folder.create(stem, scene([`${stem}1`])));
    }
    const named = Object.fromEntries(Object.entries(parents).map(([child, parent]) => [`${child}.inkboard`, `${parent}.inkboard`]));
    if (stems.length > 0 && Object.keys(named).length > 0) await finish(folder.writePages(serializePages({ parents: named, collapsed: [] })));
    return folder;
  }
  const treeIn = async (folder: BrowserBackend) => byStem(parsePages(await finish(folder.readPages())));

  test('another folder brings its own tree, made to fit its files; the old folder keeps its own', async () => {
    const r = await family({ b: 'a' });
    const there = await anotherFolder(['x', 'y', 'z'], { y: 'x', z: 'gone', gone: 'y' });
    r.backend.picked = { root: '/new', folder: there };
    await finish(r.ws.changeFolder());
    expect(r.ws.state).toMatchObject({ root: '/new', current: 'z.inkboard' });
    expect(shown(r)).toEqual({ y: 'x', z: 'y' });
    expect(await treeIn(there)).toEqual({ y: 'x', z: 'y' });
    expect(await stored(r)).toEqual({ b: 'a' });
    // The corrected tree was stored over the one that folder held, in one go: not over what the old folder held.
    expect(r.backend.pagesWritten.map(byStem)).toEqual([{ y: 'x', z: 'y' }]);

    // From here on changes go to the new folder.
    expect(r.ws.movePage('z.inkboard', null)).toBe(true);
    await r.idle();
    expect(await treeIn(there)).toEqual({ y: 'x' });
    expect(await stored(r)).toEqual({ b: 'a' });
  });

  test('a folder with no tree stored starts without sub-pages, even if its files are called the same', async () => {
    const r = await family({ b: 'a', c: 'b' }, ['a']);
    const there = await anotherFolder(['a', 'b', 'c']);
    r.backend.picked = { root: '/new', folder: there };
    await finish(r.ws.changeFolder());
    expect(shown(r)).toEqual({});
    expect(folded(r)).toEqual([]);
    await advance(A_LONG_TIME);
    expect(await finish(there.readPages())).toBeNull();
    expect(await stored(r)).toEqual({ b: 'a', c: 'b' });
  });

  test('a tree kept only in memory, or one that cannot be read in the new folder, is not carried along either', async () => {
    const memory = await family({}, [], { pages: false });
    expect(memory.ws.movePage(B, A)).toBe(true);
    memory.backend.picked = { root: '/new', folder: await anotherFolder(['a', 'b'], { a: 'b' }) };
    await finish(memory.ws.changeFolder());
    expect(shown(memory)).toEqual({});

    const unreadable = await family({ b: 'a' });
    const there = await anotherFolder(['a', 'b'], { a: 'b' });
    unreadable.backend.picked = { root: '/new', folder: there };
    unreadable.backend.break('readPages', new WsError('io', '读取失败'));
    await finish(unreadable.ws.changeFolder());
    expect(shown(unreadable)).toEqual({});
    expect(await treeIn(there)).toEqual({ a: 'b' });
  });

  test('cancelling the folder dialog leaves the tree alone', async () => {
    const r = await family({ b: 'a' });
    const before = r.ws.state.pages;
    await finish(r.ws.changeFolder());
    expect(r.ws.state.pages).toBe(before);
    expect(r.backend.pagesWritten).toEqual([]);
  });

  test('a change the old folder did not take is not stored in the new one', async () => {
    const r = await family({ b: 'a' });
    r.folder.failWrites = true;
    expect(r.ws.movePage(C, A)).toBe(true);
    await r.idle();
    expect(r.toasts).toEqual(['子页结构没有保存：模拟的磁盘错误']);

    const there = await anotherFolder(['a', 'b', 'c']);
    r.backend.picked = { root: '/new', folder: there };
    await finish(r.ws.changeFolder());
    expect(shown(r)).toEqual({});
    await advance(A_LONG_TIME);
    expect(await finish(there.readPages())).toBeNull();
    expect(r.toasts).toHaveLength(1);
  });

  test('a change made just before the dialog opens is stored in the old folder, not carried along', async () => {
    const r = await family();
    const there = await anotherFolder(['a', 'b']);
    r.backend.picked = { root: '/new', folder: there };
    r.folder.delayMs = 20;
    r.host.draw('1');
    const changing = r.ws.changeFolder();
    await advance(10);
    // The open drawing is still being saved; the dialog comes after that.
    expect(r.backend.calls.at(-1)).toBe(`write:${E}`);
    expect(r.ws.movePage(B, A)).toBe(true);
    await advance(500);
    await finish(changing);
    r.folder.delayMs = 0;
    expect(await stored(r)).toEqual({ b: 'a' });
    expect(await finish(there.readPages())).toBeNull();
    expect(shown(r)).toEqual({});
  });

  test('…and so is one made while the old folder is still being given an earlier change', async () => {
    const r = await family();
    const there = await anotherFolder(['a', 'b']);
    r.backend.picked = { root: '/new', folder: there };
    r.folder.delayMs = 20;
    expect(r.ws.movePage(B, A)).toBe(true);
    const changing = r.ws.changeFolder();
    await advance(10);
    expect(r.ws.movePage(C, A)).toBe(true);
    await advance(20);
    // The tree is being stored as it was a moment ago; the dialog is not open yet.
    expect(r.backend.pagesWritten.map(byStem)).toEqual([{ b: 'a' }, { b: 'a', c: 'a' }]);
    expect(r.backend.calls).not.toContain('pickRoot:');
    expect(r.ws.movePage(D, A)).toBe(true);
    await advance(500);
    await finish(changing);
    r.folder.delayMs = 0;
    expect(r.ws.state.root).toBe('/new');
    expect(await stored(r)).toEqual({ b: 'a', c: 'a', d: 'a' });
    expect(await finish(there.readPages())).toBeNull();
    expect(shown(r)).toEqual({});
    expect(r.toasts).toEqual([]);
  });

  test('while the folder dialog is open the tree cannot be changed: the change would have no folder to go to', async () => {
    const r = await family({ d: 'c' });
    const there = await anotherFolder(['x', 'y']);
    there.delayMs = 20;
    r.backend.picked = { root: '/new', folder: there };
    r.backend.dialogMs = 1000;
    const before = r.ws.state.pages;
    const changing = r.ws.changeFolder();
    await advance(100);
    expect(r.backend.calls.at(-1)).toBe('pickRoot:');
    expect(r.ws.movePage(B, A)).toBe(false);
    r.ws.setPageCollapsed(C, true);
    expect(r.ws.state.pages).toBe(before);
    expect(r.toasts).toEqual(['正在更换文件夹，暂时无法移动画板']);
    // Where the board already is, there is nothing to refuse.
    expect(r.ws.movePage(D, C)).toBe(true);

    // The dialog has been answered; the new folder's tree is still being read, the list on show is the old one.
    await advance(930);
    expect(r.backend.callsOf('readPages')).toHaveLength(2);
    expect(r.ws.state.root).toBeNull();
    expect(r.ws.movePage(B, A)).toBe(false);
    expect(r.toasts).toHaveLength(2);

    await advance(2000);
    await finish(changing);
    await r.idle();
    there.delayMs = 0;
    expect(r.ws.state.root).toBe('/new');
    expect(await stored(r)).toEqual({ d: 'c' });
    expect(await storedFolded(r)).toEqual([]);
    expect(await finish(there.readPages())).toBeNull();
    expect(shown(r)).toEqual({});
    expect(r.backend.pagesWritten).toEqual([]);

    // In the new folder the tree can be changed again.
    expect(r.ws.movePage('y.inkboard', 'x.inkboard')).toBe(true);
    await r.idle();
    expect(await treeIn(there)).toEqual({ y: 'x' });
  });

  test('…and it can be changed again as soon as the dialog is cancelled', async () => {
    const r = await family();
    r.backend.dialogMs = 1000;
    const changing = r.ws.changeFolder();
    await advance(100);
    expect(r.ws.movePage(B, A)).toBe(false);
    await advance(2000);
    await finish(changing);
    expect(shown(r)).toEqual({});
    expect(r.backend.pagesWritten).toEqual([]);

    expect(r.ws.movePage(B, A)).toBe(true);
    r.ws.setPageCollapsed(A, true);
    await r.idle();
    expect(await stored(r)).toEqual({ b: 'a' });
    expect(await storedFolded(r)).toEqual(['a']);
    expect(r.toasts).toHaveLength(1);
  });
});

describe('moving and folding pages', () => {
  test('movePage makes a board a sub-page at once and stores the tree in the background', async () => {
    const r = await family();
    let heard = 0;
    r.ws.subscribe(() => heard++);
    expect(r.ws.movePage(B, A)).toBe(true);
    // On show before anything has been waited for.
    expect(shown(r)).toEqual({ b: 'a' });
    expect(heard).toBe(1);
    expect(r.backend.pagesWritten).toEqual([]);

    await r.idle();
    expect(await stored(r)).toEqual({ b: 'a' });
    expect(r.backend.pagesWritten).toHaveLength(1);
    // The drawings have nothing to do with it.
    expect(r.backend.changes).toEqual([]);
    expect(r.ws.state).toMatchObject({ current: E, status: 'saved' });
    expect(r.journal()).toBeNull();
    expect(r.toasts).toEqual([]);

    r.quit();
    const again = new Rig({ storage: r.storage });
    await again.start();
    expect(shown(again)).toEqual({ b: 'a' });
    expect(again.backend.pagesWritten).toEqual([]);
  });

  test('a board takes its sub-pages along, and can go back to the top level', async () => {
    const r = await family({ c: 'b', d: 'c' });
    expect(r.ws.movePage(B, A)).toBe(true);
    expect(shown(r)).toEqual({ b: 'a', c: 'b', d: 'c' });
    expect([A, B, C, D].map((name) => levelOf(r.ws.state.pages, name))).toEqual([1, 2, 3, 4]);

    expect(r.ws.movePage(C, null)).toBe(true);
    expect(shown(r)).toEqual({ b: 'a', d: 'c' });
    await r.idle();
    expect(await stored(r)).toEqual({ b: 'a', d: 'c' });
  });

  test('a move that would make a fifth level is refused and says so', async () => {
    const r = await family({ b: 'a', c: 'b', e: 'd' });
    const before = r.ws.state.pages;
    // d would fit under c, but it brings e along.
    expect(r.ws.movePage(D, C)).toBe(false);
    expect(r.ws.movePage(E, C)).toBe(true);
    expect(r.ws.movePage(D, E)).toBe(false);
    expect(r.toasts).toEqual([TOO_DEEP, TOO_DEEP]);
    expect(shown(r)).toEqual({ b: 'a', c: 'b', e: 'c' });
    expect(before.parents).toEqual({ [B]: A, [C]: B, [E]: D });
  });

  test('a board cannot be moved under itself or under one of its sub-pages', async () => {
    const r = await family({ b: 'a', c: 'b' });
    const before = r.ws.state.pages;
    expect(r.ws.movePage(A, A)).toBe(false);
    expect(r.ws.movePage(A, B)).toBe(false);
    expect(r.ws.movePage(A, C)).toBe(false);
    expect(r.toasts).toEqual([UNDER_ITSELF, UNDER_ITSELF, UNDER_ITSELF]);
    expect(r.ws.state.pages).toBe(before);
    await r.idle();
    expect(r.backend.pagesWritten).toEqual([]);
  });

  test('moving a board to where it already is does nothing and says nothing', async () => {
    const r = await family({ b: 'a' });
    const before = r.ws.state.pages;
    let heard = 0;
    r.ws.subscribe(() => heard++);
    expect(r.ws.movePage(B, A)).toBe(true);
    expect(r.ws.movePage(C, null)).toBe(true);
    expect(r.ws.state.pages).toBe(before);
    expect(heard).toBe(0);
    await r.idle();
    expect(r.toasts).toEqual([]);
    expect(r.backend.pagesWritten).toEqual([]);
  });

  test('a board that is not in the list cannot be moved, and nothing can be moved under it', async () => {
    const r = await family({ b: 'a' });
    const before = r.ws.state.pages;
    expect(r.ws.movePage('ghost.inkboard', A)).toBe(false);
    expect(r.ws.movePage(C, 'ghost.inkboard')).toBe(false);
    expect(r.ws.movePage('ghost.inkboard', null)).toBe(false);
    expect(r.ws.state.pages).toBe(before);
    expect(r.toasts).toEqual([]);
  });

  test('moving a board under a folded parent unfolds it, so the board stays in sight', async () => {
    const r = await family({ b: 'a', d: 'c' }, ['a', 'c']);
    expect(r.ws.movePage(E, A)).toBe(true);
    expect(folded(r)).toEqual(['c']);
    await r.idle();
    expect(await storedFolded(r)).toEqual(['c']);
  });

  test('folding is stored with the tree and comes back at the next launch', async () => {
    const r = await family({ b: 'a', d: 'c' });
    r.ws.setPageCollapsed(A, true);
    expect(folded(r)).toEqual(['a']);
    expect(shown(r)).toEqual({ b: 'a', d: 'c' });
    r.ws.setPageCollapsed(C, true);
    r.ws.setPageCollapsed(A, false);
    expect(folded(r)).toEqual(['c']);
    await r.idle();
    expect(await storedFolded(r)).toEqual(['c']);

    r.quit();
    const again = new Rig({ storage: r.storage });
    await again.start();
    expect(folded(again)).toEqual(['c']);
  });

  test('a board without sub-pages has nothing to fold; folding what is folded changes nothing', async () => {
    const r = await family({ b: 'a' }, ['a']);
    const before = r.ws.state;
    let heard = 0;
    r.ws.subscribe(() => heard++);
    r.ws.setPageCollapsed(B, true);
    r.ws.setPageCollapsed(E, true);
    r.ws.setPageCollapsed('ghost.inkboard', true);
    r.ws.setPageCollapsed(A, true);
    r.ws.setPageCollapsed(E, false);
    expect(r.ws.state).toBe(before);
    expect(heard).toBe(0);
    await r.idle();
    expect(r.backend.pagesWritten).toEqual([]);
  });

  test('a parent that loses its last sub-page is no longer folded', async () => {
    const r = await family({ b: 'a', c: 'a' }, ['a']);
    expect(r.ws.movePage(B, null)).toBe(true);
    expect(folded(r)).toEqual(['a']);
    expect(r.ws.movePage(C, null)).toBe(true);
    expect(folded(r)).toEqual([]);
    // Nor does it come back folded when it gets a sub-page again.
    expect(r.ws.movePage(C, A)).toBe(true);
    expect(folded(r)).toEqual([]);
  });

  test('changes made in quick succession are stored together, as the tree they add up to', async () => {
    const r = await family();
    r.folder.delayMs = 20;
    expect(r.ws.movePage(B, A)).toBe(true);
    expect(r.ws.movePage(C, B)).toBe(true);
    r.ws.setPageCollapsed(A, true);
    expect(r.ws.movePage(D, C)).toBe(true);
    await advance(500);
    r.folder.delayMs = 0;
    expect(await stored(r)).toEqual({ b: 'a', c: 'b', d: 'c' });
    expect(await storedFolded(r)).toEqual(['a']);
    expect(r.backend.pagesWritten).toHaveLength(1);
  });

  test('a change made while a write is under way is stored by the next one', async () => {
    const r = await family();
    r.folder.delayMs = 20;
    expect(r.ws.movePage(B, A)).toBe(true);
    await advance(10);
    expect(r.backend.pagesWritten).toHaveLength(1);
    expect(r.ws.movePage(C, A)).toBe(true);
    await advance(500);
    r.folder.delayMs = 0;
    expect(await stored(r)).toEqual({ b: 'a', c: 'a' });
    expect(r.backend.pagesWritten.map(byStem)).toEqual([{ b: 'a' }, { b: 'a', c: 'a' }]);
  });

  test('a change made while the folder is being re-read is not undone by what was read', async () => {
    const r = await family({ b: 'a' });
    r.folder.delayMs = 20;
    const refreshing = r.ws.refresh();
    await advance(10);
    expect(r.ws.movePage(C, A)).toBe(true);
    await advance(500);
    await finish(refreshing);
    r.folder.delayMs = 0;
    expect(shown(r)).toEqual({ b: 'a', c: 'a' });
    await r.idle();
    expect(await stored(r)).toEqual({ b: 'a', c: 'a' });
  });
});

describe('creating a sub-page', () => {
  test('createSubpage saves the open drawing, then creates an empty board under the parent and opens it', async () => {
    const r = await family({ b: 'a' });
    r.host.draw('pending');
    expect(await finish(r.ws.createSubpage(B))).toBe(true);
    expect(r.ws.state).toMatchObject({ current: UNTITLED, status: 'saved' });
    expect(r.host.ids).toEqual([]);
    expect(r.host.name).toBe(UNTITLED);
    expect(shown(r)).toEqual({ b: 'a', [DEFAULT_STEM]: 'b' });
    expect(levelOf(r.ws.state.pages, UNTITLED)).toBe(3);
    expect(await r.onDisk(E)).toEqual(['e', 'pending']);
    expect(await r.onDisk(UNTITLED)).toEqual([]);
    expect(r.backend.changes).toEqual([`write:${E}`, `create:${DEFAULT_STEM}`]);
    expect(await stored(r)).toEqual({ b: 'a', [DEFAULT_STEM]: 'b' });

    // The next one gets the next free name, like any new board.
    expect(await finish(r.ws.createSubpage(B))).toBe(true);
    expect(r.ws.state.current).toBe(UNTITLED_2);
    expect(shown(r)).toEqual({ b: 'a', [DEFAULT_STEM]: 'b', [`${DEFAULT_STEM} 2`]: 'b' });
    expect(r.toasts).toEqual([]);
  });

  test('the parent is unfolded, so the new sub-page can be seen', async () => {
    const r = await family({ b: 'a', d: 'c' }, ['a', 'c']);
    expect(await finish(r.ws.createSubpage(A))).toBe(true);
    expect(folded(r)).toEqual(['c']);
    expect(await storedFolded(r)).toEqual(['c']);
  });

  test('a board at level 4 cannot have sub-pages: it is said and nothing is created', async () => {
    const r = await family({ b: 'a', c: 'b', d: 'c' });
    const before = r.ws.state.pages;
    r.host.draw('pending');
    expect(await finish(r.ws.createSubpage(D))).toBe(false);
    expect(r.toasts).toEqual([TOO_DEEP]);
    expect(r.backend.changes).toEqual([]);
    expect(r.ws.state).toMatchObject({ current: E, status: 'dirty' });
    expect(r.host.ids).toEqual(['e', 'pending']);
    expect(r.ws.state.pages).toBe(before);
    expect(await r.names()).toEqual([A, B, C, D, E]);

    // One level up there is room.
    expect(await finish(r.ws.createSubpage(C))).toBe(true);
    expect(levelOf(r.ws.state.pages, UNTITLED)).toBe(MAX_PAGE_LEVEL);
  });

  test('a parent that is not in the list is reported and nothing is created', async () => {
    const r = await family();
    expect(await finish(r.ws.createSubpage('ghost.inkboard'))).toBe(false);
    expect(r.toasts).toEqual(['“ghost”已不在工作区中']);
    expect(r.backend.changes).toEqual([]);
  });

  test('while the open drawing cannot be saved no sub-page is created, as with any new board', async () => {
    const r = await family({ b: 'a' });
    r.backend.break('write', new WsError('io', '磁盘已满'));
    r.host.draw('1');
    await advance(A_MOMENT);
    expect(await finish(r.ws.createSubpage(A))).toBe(false);
    expect(r.toasts.slice(1)).toEqual(['当前画板尚未保存，请先解决保存问题']);
    expect(shown(r)).toEqual({ b: 'a' });
    expect(await r.names()).toEqual([A, B, C, D, E]);
  });

  test('a parent that sinks to level 4 while the file is being created cannot take it: the new board is a top-level one, and it is said why', async () => {
    const r = await family({ b: 'a', c: 'b' });
    r.folder.delayMs = 20;
    const creating = r.ws.createSubpage(D);
    await advance(10);
    expect(r.backend.calls.at(-1)).toBe(`create:${DEFAULT_STEM}`);
    expect(r.ws.movePage(D, C)).toBe(true);
    await advance(500);
    // Created and opened all the same: there is no taking the file back.
    expect(await finish(creating)).toBe(true);
    r.folder.delayMs = 0;
    expect(r.ws.state.current).toBe(UNTITLED);
    expect(shown(r)).toEqual({ b: 'a', c: 'b', d: 'c' });
    expect(levelOf(r.ws.state.pages, UNTITLED)).toBe(1);
    expect(r.toasts).toEqual([TOO_DEEP]);
    await r.idle();
    expect(await stored(r)).toEqual({ b: 'a', c: 'b', d: 'c' });
  });

  test('…and one moved meanwhile, but to where there is room, still takes it', async () => {
    const r = await family({ b: 'a' });
    r.folder.delayMs = 20;
    const creating = r.ws.createSubpage(D);
    await advance(10);
    expect(r.ws.movePage(D, B)).toBe(true);
    await advance(500);
    expect(await finish(creating)).toBe(true);
    r.folder.delayMs = 0;
    expect(shown(r)).toEqual({ b: 'a', d: 'b', [DEFAULT_STEM]: 'd' });
    expect(levelOf(r.ws.state.pages, UNTITLED)).toBe(MAX_PAGE_LEVEL);
    expect(r.toasts).toEqual([]);
  });

  test('a new board that gets the name of its parent, because that one was deleted elsewhere, is a top-level one, and it is said why', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await r.removeElsewhere(B);
    // Not refreshed: b is still in the list, and asked to take an import that happens to be called b.
    expect(await finish(r.ws.add('b', scene(['new']), B))).toBe(true);
    expect(r.ws.state.current).toBe(B);
    expect(shown(r)).toEqual({ c: 'a' });
    expect(r.toasts).toEqual(['“b”已不在工作区中']);
  });

  test('an import can be filed under a board in the same way', async () => {
    const r = await family({ b: 'a' }, ['a']);
    expect(await finish(r.ws.add('from:elsewhere', scene(['i1']), B))).toBe(true);
    expect(r.ws.state.current).toBe('from elsewhere.inkboard');
    expect(r.host.ids).toEqual(['i1']);
    expect(shown(r)).toEqual({ b: 'a', 'from elsewhere': 'b' });
    expect(folded(r)).toEqual(['a']);
    expect(await finish(r.ws.add('deep', scene([]), 'from elsewhere.inkboard'))).toBe(true);
    expect(await finish(r.ws.add('deeper', scene([]), 'deep.inkboard'))).toBe(false);
    expect(r.toasts).toEqual([TOO_DEEP]);
  });

  test('a new board, an import and the first save of a new drawing are top-level boards', async () => {
    const r = await family({ b: 'a' });
    const before = r.ws.state.pages;
    await finish(r.ws.open(B));
    await finish(r.ws.create());
    await finish(r.ws.add('imported', scene(['i1'])));
    expect(r.ws.state.pages).toBe(before);
    expect(r.backend.pagesWritten).toEqual([]);

    const empty = new Rig();
    await empty.start();
    empty.host.draw('1');
    await advance(A_MOMENT);
    expect(empty.ws.state.current).toBe(UNTITLED);
    expect(empty.ws.state.pages).toBe(NO_PAGES);
  });
});

describe('sub-pages when boards are renamed, deleted and copied', () => {
  test('a renamed board keeps its parent, its sub-pages and its fold', async () => {
    const r = await family({ b: 'a', c: 'b', d: 'b' }, ['a', 'b']);
    await finish(r.ws.rename(B, 'middle'));
    expect(shown(r)).toEqual({ middle: 'a', c: 'middle', d: 'middle' });
    expect(folded(r)).toEqual(['a', 'middle']);
    expect(await stored(r)).toEqual({ middle: 'a', c: 'middle', d: 'middle' });
    expect(await storedFolded(r)).toEqual(['a', 'middle']);

    await finish(r.ws.rename(A, 'top'));
    await finish(r.ws.rename(D, 'leaf'));
    expect(shown(r)).toEqual({ middle: 'top', c: 'middle', leaf: 'middle' });
    expect(folded(r)).toEqual(['top', 'middle']);
    expect(await stored(r)).toEqual(shown(r));
    expect(r.toasts).toEqual([]);
  });

  test('renaming the open board with unsaved edits keeps it where it is in the tree', async () => {
    const r = await family({ e: 'a', d: 'e' });
    r.host.draw('1');
    await finish(r.ws.rename(E, 'renamed'));
    expect(r.ws.state.current).toBe('renamed.inkboard');
    expect(shown(r)).toEqual({ renamed: 'a', d: 'renamed' });
    expect(await r.onDisk('renamed.inkboard')).toEqual(['e', '1']);
  });

  test('a rename that is refused leaves the tree alone', async () => {
    const r = await family({ b: 'a' });
    const before = r.ws.state.pages;
    await expect(finish(r.ws.rename(B, 'A'))).rejects.toMatchObject({ kind: 'nameTaken' });
    await expect(finish(r.ws.rename(B, 'x/y'))).rejects.toMatchObject({ kind: 'invalidName' });
    await finish(r.ws.rename(B, 'b'));
    expect(r.ws.state.pages).toBe(before);
    expect(r.backend.pagesWritten).toEqual([]);
  });

  test('deleting a board moves its sub-pages up to where it was; none of them is deleted', async () => {
    const r = await family({ b: 'a', c: 'b', d: 'b', e: 'c' }, ['b']);
    await finish(r.ws.remove(B));
    expect(shown(r)).toEqual({ c: 'a', d: 'a', e: 'c' });
    expect(folded(r)).toEqual([]);
    expect(await r.names()).toEqual([A, C, D, E]);
    expect(r.backend.changes).toEqual([`trash:${B}`]);
    expect(await stored(r)).toEqual({ c: 'a', d: 'a', e: 'c' });
    expect(r.ws.state.current).toBe(E);
  });

  test('the sub-pages of a deleted top-level board become top-level boards', async () => {
    const r = await family({ b: 'a', c: 'a', d: 'b' }, ['a']);
    await finish(r.ws.remove(A));
    expect(shown(r)).toEqual({ d: 'b' });
    expect(folded(r)).toEqual([]);
    expect([B, C].map((name) => levelOf(r.ws.state.pages, name))).toEqual([1, 1]);
    expect(await stored(r)).toEqual({ d: 'b' });
  });

  test('deleting the open board with sub-pages opens another and leaves the sub-pages in the tree', async () => {
    const r = await family({ e: 'a', d: 'e', c: 'e' });
    r.host.draw('last');
    await finish(r.ws.remove(E));
    expect(await r.names()).toEqual([A, B, C, D]);
    expect(r.ws.state.current).not.toBe(E);
    expect(shown(r)).toEqual({ d: 'a', c: 'a' });
    expect(await stored(r)).toEqual({ d: 'a', c: 'a' });
  });

  test('the question says that the sub-pages are kept, on the desktop and in the browser', async () => {
    const desktop = await family({ b: 'a' }, [], { native: true });
    await finish(desktop.ws.remove(A));
    expect(desktop.questions).toEqual(['要把“a”移到废纸篓吗？它的子页会保留。|移到废纸篓']);

    const browser = await family({ b: 'a' });
    await finish(browser.ws.remove(A));
    // b has none any more, nor had c.
    await finish(browser.ws.remove(B));
    await finish(browser.ws.remove(C));
    expect(browser.questions).toEqual(['要永久删除“a”吗？此操作无法撤销。它的子页会保留。|删除', '要永久删除“b”吗？此操作无法撤销。|删除', '要永久删除“c”吗？此操作无法撤销。|删除']);
  });

  test('declining the question, or a delete that fails, leaves the tree as it was', async () => {
    const r = await family({ b: 'a', c: 'b' }, ['a']);
    const before = r.ws.state.pages;
    r.answer = false;
    await finish(r.ws.remove(B));
    r.answer = true;
    r.backend.break('trash', new WsError('io', '无法移到废纸篓'));
    await finish(r.ws.remove(B));
    expect(r.toasts).toEqual(['无法移到废纸篓']);
    expect(r.ws.state.pages).toBe(before);
    expect(r.backend.pagesWritten).toEqual([]);
    expect(await r.names()).toEqual([A, B, C, D, E]);
  });

  test('a copy is listed next to its original, without the original’s sub-pages', async () => {
    const r = await family({ b: 'a', c: 'b', d: 'c' }, ['a']);
    await finish(r.ws.duplicate(B));
    expect(shown(r)).toEqual({ b: 'a', c: 'b', d: 'c', 'b 副本': 'a' });
    expect(folded(r)).toEqual(['a']);
    // At the deepest level too: a sibling is never deeper than its original.
    await finish(r.ws.duplicate(D));
    expect(shown(r)['d 副本']).toBe('c');
    expect(levelOf(r.ws.state.pages, 'd 副本.inkboard')).toBe(MAX_PAGE_LEVEL);
    // And at the top.
    await finish(r.ws.duplicate(A));
    expect(levelOf(r.ws.state.pages, 'a 副本.inkboard')).toBe(1);
    expect(await stored(r)).toEqual({ b: 'a', c: 'b', d: 'c', 'b 副本': 'a', 'd 副本': 'c' });
  });

  test('a conflict copy is listed next to the board it was split from, which keeps its sub-pages', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await finish(r.ws.open(B));
    await r.editElsewhere(B, ['theirs']);
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(r.ws.state.current).toBe('b 冲突副本.inkboard');
    expect(shown(r)).toEqual({ b: 'a', c: 'b', 'b 冲突副本': 'a' });
    expect(await stored(r)).toEqual({ b: 'a', c: 'b', 'b 冲突副本': 'a' });
    expect(r.toasts).toEqual(['“b”已在别处被修改，你的版本已另存为“b 冲突副本”']);
  });

  test('…also when the folder could not be listed for a while and the list has not come back yet', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await finish(r.ws.open(B));
    r.backend.break('list', new WsError('unavailable', '找不到工作区文件夹'));
    await finish(r.ws.refresh());
    r.backend.mend('list');
    expect(r.ws.state.files).toEqual([]);

    await r.editElsewhere(B, ['theirs']);
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(r.ws.state.current).toBe('b 冲突副本.inkboard');
    expect(listed(r)).toEqual(['b 冲突副本.inkboard']);
    expect(shown(r)).toEqual({ b: 'a', c: 'b', 'b 冲突副本': 'a' });

    await finish(r.ws.refresh());
    await r.idle();
    expect(listed(r)).toEqual([A, 'b 冲突副本.inkboard', B, C, D, E]);
    expect(shown(r)).toEqual({ b: 'a', c: 'b', 'b 冲突副本': 'a' });
    expect(await stored(r)).toEqual({ b: 'a', c: 'b', 'b 冲突副本': 'a' });
  });

  test('a copy of a sub-page of the open board is listed under it even while that board’s file is gone and waits for its save', async () => {
    const r = await family({ b: 'a', c: 'b' });
    await finish(r.ws.open(B));
    await r.removeElsewhere(B);
    r.host.draw('mine');
    await finish(r.ws.refresh());
    expect(listed(r)).toEqual([A, C, D, E]);
    await finish(r.ws.duplicate(C));
    expect(shown(r)).toEqual({ b: 'a', c: 'b', 'c 副本': 'b' });
    await advance(A_LONG_TIME);
    expect(await r.onDisk(B)).toEqual(['b', 'mine']);
    expect(await stored(r)).toEqual({ b: 'a', c: 'b', 'c 副本': 'b' });
  });

  test('a file created by a save appears in the list once, already in its place', async () => {
    const r = await family({ b: 'a' });
    await finish(r.ws.open(B));
    await r.editElsewhere(B, ['theirs']);
    const copy = 'b 冲突副本.inkboard';
    const lists = new Set<unknown>();
    const levels = new Set<number>();
    r.ws.subscribe(() => {
      if (!listed(r).includes(copy)) return;
      lists.add(r.ws.state.files);
      levels.add(levelOf(r.ws.state.pages, copy));
    });
    r.host.draw('mine');
    await advance(A_MOMENT);
    expect(r.ws.state.current).toBe(copy);
    expect([...levels]).toEqual([2]);
    expect(lists.size).toBe(1);
  });

  test('a board put back under another name, because its own was taken meanwhile, keeps its place and its sub-pages', async () => {
    const r = await family({ b: 'a', c: 'b' }, ['b']);
    await finish(r.ws.open(B));
    r.host.draw('mine');
    // Renamed elsewhere, and only in case: the old name is gone and cannot be had again.
    await finish(r.outside.rename(B, 'B'));
    await advance(A_MOMENT);
    expect(r.ws.state).toMatchObject({ current: 'b 2.inkboard', status: 'saved' });
    expect(shown(r)).toEqual({ 'b 2': 'a', c: 'b 2' });
    expect(folded(r)).toEqual(['b 2']);
    expect(await stored(r)).toEqual({ 'b 2': 'a', c: 'b 2' });

    // The file that was renamed elsewhere turns up as a board of its own.
    await finish(r.ws.refresh());
    expect(listed(r)).toContain('B.inkboard');
    expect(levelOf(r.ws.state.pages, 'B.inkboard')).toBe(1);
    expect(shown(r)).toEqual({ 'b 2': 'a', c: 'b 2' });
  });

  test('what the tree said about a file that is gone does not stick to a new file of the same name', async () => {
    const r = await family({ b: 'a', c: 'b' }, ['b']);
    await r.removeElsewhere(B);
    // Not refreshed: the tree still has b under a, with c below it.
    expect(await finish(r.ws.add('b', scene(['new'])))).toBe(true);
    expect(r.ws.state.current).toBe(B);
    expect(shown(r)).toEqual({ c: 'a' });
    expect(folded(r)).toEqual([]);
    expect(await stored(r)).toEqual({ c: 'a' });
  });

  test('…nor to the file a new drawing gets with its first save', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.seed(DEFAULT_STEM, ['old']);
    await r.seedContents('unreadable', 'not a drawing');
    await r.seedPages({ [DEFAULT_STEM]: 'a' });
    await r.start();
    // The newest file could not be opened: an empty drawing with no file is on screen.
    expect(r.ws.state.current).toBeNull();
    expect(shown(r)).toEqual({ [DEFAULT_STEM]: 'a' });

    await r.removeElsewhere(UNTITLED);
    r.host.draw('new');
    await advance(A_MOMENT);
    expect(r.ws.state.current).toBe(UNTITLED);
    expect(await r.onDisk(UNTITLED)).toEqual(['new']);
    expect(shown(r)).toEqual({});
    expect(await stored(r)).toEqual({});
  });

  test('whatever is done, in whatever order, the tree on show fits the list, and the folder ends up holding it', async () => {
    // Random numbers that are the same on every run, in whole 32-bit numbers and from the high bits.
    let state = 20_261_126;
    const roll = (sides: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      return (state >>> 16) % sides;
    };
    for (let round = 0; round < 40; round++) {
      const r = await family({ b: 'a', c: 'b', e: 'd' }, ['a']);
      const trail: string[] = [];
      const expectToFit = () => {
        const pages = r.ws.state.pages;
        const boards = r.ws.state.files.map((file) => file.name);
        // The open drawing keeps its place while its file is gone and its save is still to come.
        if (r.ws.state.current) boards.push(r.ws.state.current);
        expect(settlePages(pages, boards), `round ${round}, after ${trail.join(' ')}`).toBe(pages);
      };
      for (let step = 0; step < 40; step++) {
        const names = listed(r);
        const pick = () => names[roll(names.length)] ?? A;
        const move = () => r.ws.movePage(pick(), roll(4) === 0 ? null : pick());
        const act = roll(13);
        // Now and then a page is moved while the operation is still under way.
        const meanwhile = roll(4) === 0;
        trail.push(meanwhile ? `${act}*` : `${act}`);
        r.folder.delayMs = meanwhile ? 5 : 0;
        let operation: Promise<unknown> | null = null;
        if (act === 0) operation = r.ws.open(pick());
        else if (act === 1) r.host.draw(`${round}.${step}`);
        else if (act === 2) operation = r.ws.createSubpage(pick());
        else if (act === 3) operation = r.ws.add(`import ${step}`, scene([`i${step}`]), roll(2) === 0 ? null : pick());
        else if (act === 4) operation = r.ws.rename(pick(), `renamed ${round}.${step}`).catch(() => {});
        else if (act === 5) operation = r.ws.remove(pick());
        else if (act === 6) operation = r.ws.duplicate(pick());
        else if (act === 7) operation = r.ws.refresh();
        else if (act === 8) r.ws.setPageCollapsed(pick(), roll(2) === 0);
        else if (act === 9) {
          // Another program deletes a board, now and then the one that is open.
          const onDisk = await r.names();
          const victim = roll(3) === 0 ? r.ws.state.current : onDisk[roll(onDisk.length)];
          if (victim && onDisk.includes(victim)) await r.removeElsewhere(victim);
        } else if (act === 10) {
          // The disk fills up, or has room again: neither drawings nor the tree can be written meanwhile.
          r.folder.failWrites = roll(3) === 0;
        } else move();
        if (operation) {
          if (meanwhile) {
            await advance(1 + roll(12));
            move();
            expectToFit();
          }
          await finish(operation);
        }
        r.folder.delayMs = 0;
        expectToFit();
      }
      r.folder.failWrites = false;
      await advance(A_LONG_TIME);
      await finish(r.ws.refresh());
      await r.idle();
      const pages = r.ws.state.pages;
      expect(settlePages(pages, await r.names()), `round ${round}: ${trail.join(' ')}`).toBe(pages);
      expect(samePages(await r.pagesOnDisk(), pages), `round ${round}: ${trail.join(' ')}`).toBe(true);
      r.crash();
    }
  });
});

describe('a page tree that cannot be stored', () => {
  test('the failure is reported once, the change stays on show, and a refresh does not undo it', async () => {
    const r = await family({ b: 'a' });
    r.backend.break('writePages', new WsError('io', '磁盘已满'));
    expect(r.ws.movePage(C, A)).toBe(true);
    await r.idle();
    expect(r.toasts).toEqual(['子页结构没有保存：磁盘已满']);
    expect(shown(r)).toEqual({ b: 'a', c: 'a' });
    expect(await stored(r)).toEqual({ b: 'a' });

    // Whatever happens next ends with another try, without another word.
    const attempts = r.backend.pagesWritten.length;
    await finish(r.ws.refresh());
    await finish(r.ws.open(A));
    expect(r.backend.pagesWritten.length).toBe(attempts + 2);
    expect(shown(r)).toEqual({ b: 'a', c: 'a' });
    expect(r.toasts).toHaveLength(1);

    r.backend.mend('writePages');
    await finish(r.ws.refresh());
    expect(await stored(r)).toEqual({ b: 'a', c: 'a' });
    expect(shown(r)).toEqual({ b: 'a', c: 'a' });
    expect(r.toasts).toHaveLength(1);
    // And then it is left alone.
    const written = r.backend.pagesWritten.length;
    await finish(r.ws.refresh());
    expect(r.backend.pagesWritten).toHaveLength(written);
  });

  test('every change that cannot be stored is reported, each once', async () => {
    const r = await family();
    r.folder.failWrites = true;
    expect(r.ws.movePage(B, A)).toBe(true);
    await r.idle();
    expect(r.ws.movePage(C, A)).toBe(true);
    await r.idle();
    await finish(r.ws.refresh());
    await finish(r.ws.refresh());
    expect(r.toasts).toEqual(['子页结构没有保存：模拟的磁盘错误', '子页结构没有保存：模拟的磁盘错误']);
    expect(await r.pagesTextOnDisk()).toBeNull();

    r.folder.failWrites = false;
    r.ws.setPageCollapsed(A, true);
    await r.idle();
    expect(await stored(r)).toEqual({ b: 'a', c: 'a' });
    expect(await storedFolded(r)).toEqual(['a']);
    expect(r.toasts).toHaveLength(2);

    // After a success, the next failure is news again.
    r.folder.failWrites = true;
    r.ws.setPageCollapsed(A, false);
    await r.idle();
    expect(r.toasts).toHaveLength(3);
    expect(folded(r)).toEqual([]);
  });

  test('boards can still be renamed, deleted and created, and the tree on show follows them', async () => {
    const r = await family({ b: 'a', c: 'b' });
    r.backend.break('writePages', new WsError('io', '文件夹是只读的'));
    await finish(r.ws.rename(B, 'z'));
    await finish(r.ws.remove(A));
    expect(await finish(r.ws.createSubpage('z.inkboard'))).toBe(true);
    expect(shown(r)).toEqual({ c: 'z', [DEFAULT_STEM]: 'z' });
    expect(await r.names()).toEqual([C, D, E, 'z.inkboard', UNTITLED].sort());
    expect(r.ws.state.current).toBe(UNTITLED);
    expect(r.toasts).toEqual(Array(3).fill('子页结构没有保存：文件夹是只读的'));
    expect(await stored(r)).toEqual({ b: 'a', c: 'b' });

    r.backend.mend('writePages');
    await r.idle();
    expect(await stored(r)).toEqual({ c: 'z', [DEFAULT_STEM]: 'z' });
  });

  test('a corrected tree that cannot be written back is still the one on show', async () => {
    const r = new Rig();
    await r.seed('a', []);
    await r.seed('c', []);
    await r.seedPages({ b: 'a', c: 'b' });
    r.backend.break('writePages', new WsError('io', '磁盘已满'));
    await r.start();
    expect(shown(r)).toEqual({ c: 'a' });
    expect(r.toasts).toEqual(['子页结构没有保存：磁盘已满']);
    await finish(r.ws.refresh());
    await finish(r.ws.refresh());
    expect(r.toasts).toHaveLength(1);
    expect(await stored(r)).toEqual({ b: 'a', c: 'b' });

    r.backend.mend('writePages');
    await finish(r.ws.refresh());
    expect(await stored(r)).toEqual({ c: 'a' });
  });
});

describe('the page tree on the desktop backend', () => {
  let tauriBackend: WorkspaceBackend;
  /** What the webview asked of the Rust side, which is played here by one stored text. */
  const invoked: { command: string; args: unknown }[] = [];
  let onDisk: string | null = null;
  let refusal: unknown = null;

  beforeAll(async () => {
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: async (command: string, args?: { text?: string }) => {
        invoked.push({ command, args });
        if (refusal) throw refusal;
        if (command === 'ws_write_pages') onDisk = args?.text ?? null;
        // `Option<String>` and `()` both arrive as null.
        return command === 'ws_read_pages' ? onDisk : null;
      },
    }));
    ({ tauriBackend } = await import('../src/workspaceTauri'));
  });

  afterAll(() => {
    vi.doUnmock('@tauri-apps/api/core');
  });

  test('it is read and written through the two commands registered in lib.rs', async () => {
    expect(await tauriBackend.readPages?.()).toBeNull();
    await tauriBackend.writePages?.('{"version":1}');
    expect(await tauriBackend.readPages?.()).toBe('{"version":1}');
    expect(invoked).toEqual([
      { command: 'ws_read_pages', args: undefined },
      { command: 'ws_write_pages', args: { text: '{"version":1}', conditional: false, expected: null } },
      { command: 'ws_read_pages', args: undefined },
    ]);
    // Over a tree that is expected there, or over none: the Rust side is told which.
    await tauriBackend.writePages?.('{}', '{"version":1}');
    await tauriBackend.writePages?.('{"version":1}', null);
    expect(invoked.slice(3)).toEqual([
      { command: 'ws_write_pages', args: { text: '{}', conditional: true, expected: '{"version":1}' } },
      { command: 'ws_write_pages', args: { text: '{"version":1}', conditional: true, expected: null } },
    ]);
  });

  test('a refusal by the Rust side arrives as a WsError with its kind and message', async () => {
    refusal = { kind: 'invalid', message: '子页结构太大，无法保存' };
    await expect(tauriBackend.writePages?.('{}')).rejects.toBeInstanceOf(WsError);
    await expect(tauriBackend.writePages?.('{}')).rejects.toMatchObject({ kind: 'invalid', message: '子页结构太大，无法保存' });
    await expect(tauriBackend.readPages?.()).rejects.toMatchObject({ kind: 'invalid' });
    refusal = null;
    expect(onDisk).toBe('{"version":1}');
  });
});

describe('the scene host over the editor', () => {
  let sceneHost: (editor: Editor) => SceneHost;

  beforeAll(async () => {
    // text.ts makes a canvas to measure with as it is imported; node has no document.
    const context = { font: '', measureText: (text: string) => ({ width: text.length * 10 }) };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    if (typeof navigator === 'undefined') vi.stubGlobal('navigator', { platform: '' });
    ({ sceneHost } = await import('../src/sceneHost'));
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  function rectangle(id: string): SceneElement {
    return {
      id,
      type: 'rectangle',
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
      text: '',
      fontSize: 20,
      fontFamily: 'hand',
      textAlign: 'center',
    };
  }

  const fileOf = (elements: readonly unknown[], background = '#ffffff', grid = false, version = 1) =>
    JSON.stringify({ type: 'inkboard', version, elements, appState: { viewBackgroundColor: background, gridEnabled: grid } });

  /** The parts of `Editor` the scene host uses, over the real store. */
  function editorStub() {
    const store = new Store();
    let finished = 0;
    let prepared = 0;
    const stub: Pick<Editor, 'store' | 'pictures' | 'sceneFile' | 'loadScene' | 'finishEditing' | 'prepareToSave'> = {
      store,
      pictures: new PictureStore(),
      finishEditing: () => void finished++,
      prepareToSave: () => void prepared++,
      sceneFile: (): SceneFile => ({
        type: 'inkboard',
        version: 1,
        elements: [...store.elements],
        appState: { viewBackgroundColor: store.app.viewBackgroundColor, gridEnabled: store.app.gridEnabled },
      }),
      loadScene(elements: readonly SceneElement[], options: { fileName?: string | null; background?: string; grid?: boolean } = {}): void {
        store.setElements(elements);
        store.setApp({
          selectedIds: new Set(),
          fileName: options.fileName ?? null,
          viewBackgroundColor: options.background ?? store.app.viewBackgroundColor,
          gridEnabled: options.grid ?? store.app.gridEnabled,
        });
        // Fitting the drawing into the window moves the view.
        store.setApp({ scrollX: 0, scrollY: 0, zoom: 1 });
      },
    };
    return { store, host: sceneHost(stub as Editor), finished: () => finished, prepared: () => prepared };
  }

  test('preparing to save and finishing an edit are passed on as what they are', () => {
    const { host, finished, prepared } = editorStub();
    host.prepareToSave();
    expect([prepared(), finished()]).toEqual([1, 0]);
    host.finishEditing();
    expect([prepared(), finished()]).toEqual([1, 1]);
  });

  const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((item, i) => item === b[i]);

  test('serialize writes the drawing as an indented scene file; emptyContents keeps only the canvas settings', () => {
    const { store, host } = editorStub();
    store.setElements([rectangle('r1'), rectangle('r2')]);
    store.setApp({ viewBackgroundColor: '#fffce8', gridEnabled: true, scrollX: 99, theme: 'dark' });
    const text = host.serialize();
    expect(JSON.parse(text)).toEqual({
      type: 'inkboard',
      version: 1,
      elements: [rectangle('r1'), rectangle('r2')],
      appState: { viewBackgroundColor: '#fffce8', gridEnabled: true },
    });
    expect(text).toContain('\n  "type": "inkboard"');
    expect(JSON.parse(host.emptyContents())).toEqual({ type: 'inkboard', version: 1, elements: [], appState: { viewBackgroundColor: '#fffce8', gridEnabled: true } });
  });

  test('load puts a saved drawing back as it was', () => {
    const { store, host } = editorStub();
    store.setElements([rectangle('stale')]);
    host.load(fileOf([rectangle('r1'), rectangle('r2')], '#fffce8', true), 'a.inkboard');
    expect(store.elements).toEqual([rectangle('r1'), rectangle('r2')]);
    expect(store.app).toMatchObject({ fileName: 'a.inkboard', viewBackgroundColor: '#fffce8', gridEnabled: true });
    expect(JSON.parse(host.serialize())).toEqual(JSON.parse(fileOf([rectangle('r1'), rectangle('r2')], '#fffce8', true)));
  });

  test('an empty file, or one without canvas settings, loads with the default canvas, not the previous file’s', () => {
    for (const contents of ['', '  \n', JSON.stringify({ type: 'inkboard', elements: [] })]) {
      const { store, host } = editorStub();
      store.setElements([rectangle('stale')]);
      store.setApp({ viewBackgroundColor: '#fffce8', gridEnabled: true });
      host.load(contents, 'blank.inkboard');
      expect(store.elements, contents).toEqual([]);
      expect(store.app, contents).toMatchObject({ fileName: 'blank.inkboard', viewBackgroundColor: '#ffffff', gridEnabled: false });
    }
  });

  test('a file that cannot be read throws and leaves the editor untouched', () => {
    const { store, host } = editorStub();
    store.setElements([rectangle('kept')]);
    const { elements, app } = store;
    const unreadable = ['not json', '{"type":"inkboard"', 'null', '42', '[]', JSON.stringify({ elements: [] }), JSON.stringify({ type: 'excalidraw', elements: [] })];
    for (const contents of unreadable) {
      expect(() => host.load(contents, 'x.inkboard'), contents).toThrow(/无法读取/);
      expect(store.elements, contents).toBe(elements);
      expect(store.app, contents).toBe(app);
    }
  });

  test('a file in a newer format is refused; the newest known one is read', () => {
    const { store, host } = editorStub();
    store.setElements([rectangle('kept')]);
    const { elements, app } = store;
    expect(() => host.load(fileOf([rectangle('r1')], '#ffffff', false, SCENE_VERSION + 1), 'future.inkboard')).toThrow(/更新版本/);
    expect(store.elements).toBe(elements);
    expect(store.app).toBe(app);

    host.load(fileOf([rectangle('r1')], '#ffffff', false, SCENE_VERSION), 'current.inkboard');
    expect(store.elements).toEqual([rectangle('r1')]);
  });

  test('the snapshot changes exactly when something a file stores changes', () => {
    const { store, host } = editorStub();
    store.setElements([rectangle('r1')]);
    let before = host.snapshot();
    store.setApp({ scrollX: 5, scrollY: 6, zoom: 2, theme: 'dark', fileName: 'x.inkboard', tool: 'rectangle', selectedIds: new Set(['r1']) });
    expect(same(before, host.snapshot())).toBe(true);

    const changes = [
      () => store.setElements([rectangle('r1'), rectangle('r2')]),
      () => store.replace({ ...rectangle('r1'), x: 500 }),
      () => store.setApp({ viewBackgroundColor: '#fffce8' }),
      () => store.setApp({ gridEnabled: true }),
    ];
    for (const change of changes) {
      before = host.snapshot();
      change();
      expect(same(before, host.snapshot()), String(change)).toBe(false);
    }
  });

  test('the view is read from the editor and applied to it, made safe', () => {
    const { store, host } = editorStub();
    host.setView({ scrollX: 7, scrollY: 8, zoom: 3 });
    expect(store.app).toMatchObject({ scrollX: 7, scrollY: 8, zoom: 3 });
    expect(host.getView()).toEqual({ scrollX: 7, scrollY: 8, zoom: 3 });
    host.setView({ scrollX: Number.NaN, scrollY: Number.POSITIVE_INFINITY, zoom: 1e9 });
    expect(host.getView()).toEqual({ scrollX: 0, scrollY: 0, zoom: MAX_ZOOM });
    host.setView({ scrollX: 1, scrollY: 2, zoom: 0 });
    expect(host.getView()).toEqual({ scrollX: 1, scrollY: 2, zoom: MIN_ZOOM });
  });

  test('setName, finishEditing and subscribe reach the editor', () => {
    const { store, host, finished } = editorStub();
    let heard = 0;
    host.subscribe(() => heard++);
    host.setName('b.inkboard');
    expect(store.app.fileName).toBe('b.inkboard');
    host.finishEditing();
    expect(finished()).toBe(1);
    store.setElements([rectangle('r1')]);
    expect(heard).toBe(2);
  });

  /** A workspace over the real scene host and the real browser backend. */
  function realWindow(storage = new MemoryStorage()) {
    const { store, host } = editorStub();
    const backend = new BrowserBackend(storage);
    const toasts: string[] = [];
    const ws = new Workspace(host, backend, { storage, toast: (message) => void toasts.push(message), confirm: async () => true });
    const contentsOf = async (name: string) => (await finish(backend.read(name))).contents;
    return { store, backend, ws, toasts, storage, contentsOf };
  }

  test('with the real host, a drawing is saved as a scene file and comes back unchanged without being rewritten', async () => {
    const first = realWindow();
    await finish(first.ws.start());
    first.store.setElements([rectangle('r1')]);
    first.store.setApp({ viewBackgroundColor: '#fffce8' });
    first.store.setApp({ scrollX: 30, zoom: 2 }); // not an edit
    await advance(A_MOMENT);
    expect(first.ws.state).toMatchObject({ current: UNTITLED, status: 'saved' });
    const saved = await first.contentsOf(UNTITLED);
    expect(JSON.parse(saved)).toEqual(JSON.parse(fileOf([rectangle('r1')], '#fffce8')));

    const second = realWindow(first.storage);
    await finish(second.ws.start());
    expect(second.store.elements).toEqual([rectangle('r1')]);
    expect(second.store.app).toMatchObject({ fileName: UNTITLED, viewBackgroundColor: '#fffce8', gridEnabled: false });
    await advance(A_LONG_TIME);
    expect(await second.contentsOf(UNTITLED)).toBe(saved);
    expect(second.ws.state.status).toBe('saved');
  });

  test('with the real host, a file that is not a drawing is not opened and never written', async () => {
    const w = realWindow();
    const foreign = JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'e1', type: 'rectangle' }] });
    await finish(w.backend.create('foreign', foreign));
    await finish(w.ws.start());
    expect(w.ws.state.current).toBeNull();
    expect(w.toasts).toEqual(['无法读取：不是砚图画板文件']);
    w.store.setElements([rectangle('r1')]);
    await advance(A_LONG_TIME);
    expect(await w.contentsOf('foreign.inkboard')).toBe(foreign);
    expect(w.ws.state.current).toBe(UNTITLED);
  });

  test('with the real host, a file in a newer format is not opened, so it is never rewritten in an older one', async () => {
    const w = realWindow();
    const future = JSON.stringify({
      type: 'inkboard',
      version: SCENE_VERSION + 1,
      elements: [rectangle('r1'), { id: 'h1', type: 'hologram', depth: 3 }],
      appState: { viewBackgroundColor: '#ffffff', gridEnabled: false },
      layers: [{ id: 'l1', elements: ['r1', 'h1'] }],
    });
    await finish(w.backend.create('future', future));
    await finish(w.ws.start());
    expect(w.ws.state.current).toBeNull();
    expect(w.toasts).toEqual([expect.stringContaining('更新版本')]);
    w.store.setElements([...w.store.elements, rectangle('r2')]);
    await advance(A_LONG_TIME);
    expect(await w.contentsOf('future.inkboard')).toBe(future);
    expect(w.ws.state.current).toBe(UNTITLED);
  });
});
