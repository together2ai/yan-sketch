/**
 * The workspace controller: what ends up in the folder, and what never does,
 * under every ordering of edits, saves, switches, failures and outside
 * changes. Runs against the real browser backend and a fake editor, on a
 * fake clock; see workspace.helpers.ts.
 */

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM } from '../src/constants';
import type { Editor } from '../src/editor';
import { Store } from '../src/store';
import { SCENE_VERSION, type SceneElement, type SceneFile } from '../src/types';
import {
  DEFAULT_STEM,
  JOURNAL_KEY,
  LEGACY_KEY,
  SESSION_KEY,
  Workspace,
  WsError,
  safeStem,
  stemOf,
  validateStem,
  type SceneHost,
} from '../src/workspace';
import { BrowserBackend } from '../src/workspaceBrowser';
import { HOME_VIEW, MemoryStorage, Rig, advance, finish, idsIn, scene, useFakeClock } from './workspace.helpers';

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
    expect(r.ws.state).toMatchObject({ ready: false, files: [], current: null, status: 'saved' });
    expect(await r.onDisk(A)).toEqual(['1']);
  });

  test('an empty workspace starts as a drawing with no file; the first edit creates one', async () => {
    const r = new Rig();
    await r.start();
    expect(r.ws.state).toEqual({ ready: true, root: null, files: [], current: null, status: 'saved', error: null, unavailable: null });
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
    expect(r.journal()).toEqual({ name: A, rev: a.rev, contents: scene(['1']), view: { scrollX: 3, scrollY: 4, zoom: 2 } });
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

    const editedAt = Date.now();
    r.host.draw('2');
    await advance(A_MOMENT);
    expect(r.backend.timesOf('write').slice(before).map((at) => at - editedAt)).toEqual([600]);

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
    expect(first.journal()).toEqual({ name: A, rev: a.rev, contents: scene(['1', '2']), view: { scrollX: 1, scrollY: 2, zoom: 3 } });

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
      ['foreign.inkboard', /无法读取：不是墨序画板文件/],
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
    const stub: Pick<Editor, 'store' | 'sceneFile' | 'loadScene' | 'finishEditing'> = {
      store,
      finishEditing: () => void finished++,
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
    return { store, host: sceneHost(stub as Editor), finished: () => finished };
  }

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
    expect(w.toasts).toEqual(['无法读取：不是墨序画板文件']);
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
