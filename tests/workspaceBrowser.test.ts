/**
 * The localStorage backend, checked against the contract the workspace
 * relies on: names are validated, a file is never replaced by accident, and
 * a write needs the revision last seen.
 */

import { describe, expect, test, vi } from 'vitest';
import { WsError, type FileEntry, type WsErrorKind } from '../src/workspace';
import { BrowserBackend } from '../src/workspaceBrowser';
import { MemoryStorage, advance, finish, useFakeClock } from './workspace.helpers';

useFakeClock();

/** A storage that can run out of room. */
class LimitedStorage extends MemoryStorage {
  full = false;

  override setItem(key: string, value: string): void {
    if (this.full) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    super.setItem(key, value);
  }
}

function setup(storage: MemoryStorage = new MemoryStorage()) {
  return { storage, backend: new BrowserBackend(storage) };
}

/** Expects `operation` to fail with a `WsError` of the given kind that carries a message. */
async function expectFailure(operation: Promise<unknown>, kind: WsErrorKind): Promise<void> {
  const error = await finish(operation).then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(WsError);
  expect(error).toMatchObject({ kind });
  expect((error as WsError).message).not.toBe('');
}

const namesIn = async (backend: BrowserBackend) => (await finish(backend.list())).files.map((file) => file.name).sort();
const contentsOf = async (backend: BrowserBackend, name: string) => (await finish(backend.read(name))).contents;

describe('creating', () => {
  test('create stores the contents as `name.inkboard` and describes the file', async () => {
    const { backend } = setup();
    const entry = await finish(backend.create('草图', '{"a":1}'));
    expect(entry).toEqual({ name: '草图.inkboard', mtimeMs: Date.now(), size: 7, rev: expect.any(String) });
    expect(await finish(backend.read('草图.inkboard'))).toEqual({ entry, contents: '{"a":1}' });
  });

  test('a taken name is never replaced: the new file becomes "name 2", "name 3", …', async () => {
    const { backend } = setup();
    const names: string[] = [];
    for (const contents of ['first', 'second', 'third']) names.push((await finish(backend.create('图', contents))).name);
    expect(names).toEqual(['图.inkboard', '图 2.inkboard', '图 3.inkboard']);
    expect(await contentsOf(backend, '图.inkboard')).toBe('first');
    expect(await contentsOf(backend, '图 2.inkboard')).toBe('second');
    // A gap left by a deleted file is filled again.
    await finish(backend.trash('图 2.inkboard'));
    expect((await finish(backend.create('图', 'fourth'))).name).toBe('图 2.inkboard');
  });

  test('names that differ only in case or in Unicode normalisation count as taken', async () => {
    const { backend } = setup();
    await finish(backend.create('Plan', 'one'));
    expect((await finish(backend.create('plan', 'two'))).name).toBe('plan 2.inkboard');
    // "é" as e + combining accent, then precomposed.
    expect((await finish(backend.create('é', 'three'))).name).toBe('é.inkboard');
    expect((await finish(backend.create('é', 'four'))).name).toBe('é 2.inkboard');
    expect(await contentsOf(backend, 'Plan.inkboard')).toBe('one');
  });

  test('the name is trimmed', async () => {
    const { backend } = setup();
    expect((await finish(backend.create('  padded  ', ''))).name).toBe('padded.inkboard');
  });

  test('an invalid name is refused and nothing is stored', async () => {
    const { backend, storage } = setup();
    const bad = ['', '   ', '.', '..', '.hidden', 'a.', 'a/b', 'a\\b', '../a', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\nb', 'a\0b', 'CON', 'nul', 'LPT1', 'aux.txt', '图'.repeat(67)];
    for (const stem of bad) await expectFailure(backend.create(stem, 'x'), 'invalidName');
    expect(storage.length).toBe(0);
  });

  test('an empty file is stored and reads as an empty string', async () => {
    const { backend } = setup();
    const entry = await finish(backend.create('blank', ''));
    expect(entry.size).toBe(0);
    expect(await contentsOf(backend, 'blank.inkboard')).toBe('');
  });
});

describe('listing and reading', () => {
  test('list returns the stored drawings and nothing else kept in the same storage', async () => {
    const { backend, storage } = setup();
    storage.setItem('inkboard:journal:v1', '{"contents":"x"}');
    storage.setItem('inkboard:settings:v1', '{}');
    storage.setItem('unrelated', 'value');
    storage.setItem('a.inkboard', 'not ours either');
    expect(await finish(backend.list())).toEqual({ root: null, files: [] });

    // Nor do foreign keys take names away.
    const a = await finish(backend.create('a', 'one'));
    expect(a.name).toBe('a.inkboard');
    const b = await finish(backend.create('b', 'three'));
    const info = await finish(backend.list());
    expect(info.root).toBeNull();
    expect(info.files).toEqual([a, b]);
  });

  test('list follows writes, renames and deletions', async () => {
    const { backend } = setup();
    const a = await finish(backend.create('a', 'one'));
    await finish(backend.create('b', 'two'));
    const written = await finish(backend.write('a.inkboard', 'longer', a.rev));
    const renamed = await finish(backend.rename('b.inkboard', 'c'));
    await finish(backend.create('d', ''));
    await finish(backend.trash('d.inkboard'));
    const { files } = await finish(backend.list());
    expect([...files].sort((x, y) => x.name.localeCompare(y.name))).toEqual([written, renamed]);
  });

  test('reading a file that does not exist fails with notFound', async () => {
    const { backend } = setup();
    await expectFailure(backend.read('ghost.inkboard'), 'notFound');
  });

  test('two backends on one storage see each other’s files, like two tabs', async () => {
    const { backend, storage } = setup();
    const other = new BrowserBackend(storage);
    const entry = await finish(other.create('shared', 'x'));
    expect((await finish(backend.list())).files).toEqual([entry]);
    expect(await contentsOf(backend, 'shared.inkboard')).toBe('x');
  });
});

describe('revisions', () => {
  test('write replaces the contents and returns a new revision', async () => {
    const { backend } = setup();
    const created = await finish(backend.create('a', 'old'));
    const written = await finish(backend.write('a.inkboard', 'new contents', created.rev));
    expect(written).toMatchObject({ name: 'a.inkboard', size: 12 });
    expect(written.rev).not.toBe(created.rev);
    expect(await finish(backend.read('a.inkboard'))).toEqual({ entry: written, contents: 'new contents' });
  });

  test('a write with a stale revision fails with conflict and leaves the file alone', async () => {
    const { backend } = setup();
    const created = await finish(backend.create('a', 'old'));
    const written = await finish(backend.write('a.inkboard', 'theirs', created.rev));
    await expectFailure(backend.write('a.inkboard', 'mine', created.rev), 'conflict');
    await expectFailure(backend.write('a.inkboard', 'mine', 'made-up'), 'conflict');
    expect(await finish(backend.read('a.inkboard'))).toEqual({ entry: written, contents: 'theirs' });
  });

  test('a write from another tab makes this tab’s revision stale', async () => {
    const { backend, storage } = setup();
    const other = new BrowserBackend(storage);
    const created = await finish(backend.create('a', 'base'));
    await finish(other.write('a.inkboard', 'theirs', created.rev));
    await expectFailure(backend.write('a.inkboard', 'mine', created.rev), 'conflict');
    expect(await contentsOf(backend, 'a.inkboard')).toBe('theirs');
  });

  test('every write changes the revision, even with the same length within the same millisecond', async () => {
    const { backend } = setup();
    let entry: FileEntry = await finish(backend.create('a', 'aaaa'));
    const revs = [entry.rev];
    const times = [entry.mtimeMs];
    for (const contents of ['bbbb', 'cccc', 'aaaa']) {
      // The fake clock stands still: only the backend can make these differ.
      entry = await finish(backend.write('a.inkboard', contents, entry.rev));
      revs.push(entry.rev);
      times.push(entry.mtimeMs);
    }
    expect(new Set(revs).size).toBe(4);
    expect(times).toEqual([...times].sort((x, y) => x - y));
    expect(new Set(times).size).toBe(4);
  });

  test('the revision still changes when the system clock is set back', async () => {
    const { backend } = setup();
    const created = await finish(backend.create('a', 'aaaa'));
    vi.setSystemTime(Date.now() - 3_600_000);
    const written = await finish(backend.write('a.inkboard', 'bbbb', created.rev));
    expect(written.rev).not.toBe(created.rev);
    expect(written.mtimeMs).toBeGreaterThan(created.mtimeMs);
  });

  test('a write to a file that is gone fails with notFound and does not bring it back', async () => {
    const { backend } = setup();
    const created = await finish(backend.create('a', 'x'));
    await finish(backend.trash('a.inkboard'));
    await expectFailure(backend.write('a.inkboard', 'y', created.rev), 'notFound');
    await expectFailure(backend.write('never.inkboard', 'y', 'any'), 'notFound');
    expect(await namesIn(backend)).toEqual([]);
  });
});

describe('renaming', () => {
  test('rename moves the file to the new name; its revision stays good for the next write', async () => {
    const { backend } = setup();
    const created = await finish(backend.create('a', 'contents'));
    const renamed = await finish(backend.rename('a.inkboard', '  新名字 '));
    expect(renamed).toEqual({ ...created, name: '新名字.inkboard' });
    expect(await namesIn(backend)).toEqual(['新名字.inkboard']);
    expect(await contentsOf(backend, '新名字.inkboard')).toBe('contents');
    await expectFailure(backend.read('a.inkboard'), 'notFound');
    await finish(backend.write('新名字.inkboard', 'more', renamed.rev));
    expect(await contentsOf(backend, '新名字.inkboard')).toBe('more');
  });

  test('rename never replaces another file, also when the names differ only in case', async () => {
    const { backend } = setup();
    await finish(backend.create('a', 'one'));
    await finish(backend.create('b', 'two'));
    await expectFailure(backend.rename('a.inkboard', 'b'), 'nameTaken');
    await expectFailure(backend.rename('a.inkboard', 'B'), 'nameTaken');
    expect(await namesIn(backend)).toEqual(['a.inkboard', 'b.inkboard']);
    expect(await contentsOf(backend, 'a.inkboard')).toBe('one');
    expect(await contentsOf(backend, 'b.inkboard')).toBe('two');
  });

  test('renaming a file to its own name changes nothing; changing only the case works', async () => {
    const { backend } = setup();
    const created = await finish(backend.create('a', 'one'));
    expect(await finish(backend.rename('a.inkboard', 'a'))).toEqual(created);
    expect(await finish(backend.rename('a.inkboard', 'A'))).toEqual({ ...created, name: 'A.inkboard' });
    expect(await namesIn(backend)).toEqual(['A.inkboard']);
    expect(await contentsOf(backend, 'A.inkboard')).toBe('one');
  });

  test('rename refuses invalid names and files that do not exist', async () => {
    const { backend } = setup();
    await finish(backend.create('a', 'one'));
    for (const stem of ['', 'x/y', '..', '.x', 'con', 'a:b']) await expectFailure(backend.rename('a.inkboard', stem), 'invalidName');
    await expectFailure(backend.rename('ghost.inkboard', 'b'), 'notFound');
    expect(await namesIn(backend)).toEqual(['a.inkboard']);
  });
});

describe('deleting', () => {
  test('trash removes the file and frees its name', async () => {
    const { backend } = setup();
    await finish(backend.create('a', 'one'));
    await finish(backend.create('b', 'two'));
    await finish(backend.trash('a.inkboard'));
    expect(await namesIn(backend)).toEqual(['b.inkboard']);
    await expectFailure(backend.read('a.inkboard'), 'notFound');
    await expectFailure(backend.trash('a.inkboard'), 'notFound');
    expect((await finish(backend.create('a', 'again'))).name).toBe('a.inkboard');
  });
});

describe('the page tree', () => {
  const TREE = '{"version":1,"parents":{"b.inkboard":"a.inkboard"},"collapsed":[]}';

  test('nothing is stored at first; what is written is read back as it was written', async () => {
    const { backend } = setup();
    expect(await finish(backend.readPages())).toBeNull();
    await finish(backend.writePages(TREE));
    expect(await finish(backend.readPages())).toBe(TREE);
    // The backend stores text and has no opinion on it.
    await finish(backend.writePages('anything at all'));
    expect(await finish(backend.readPages())).toBe('anything at all');
  });

  test('written over what is expected there, or over nothing, and refused over anything else', async () => {
    const { backend } = setup();
    // Nothing stored: only a write that expects nothing goes through.
    await expect(finish(backend.writePages(TREE, 'something'))).rejects.toMatchObject({ kind: 'conflict' });
    expect(await finish(backend.readPages())).toBeNull();
    await finish(backend.writePages(TREE, null));
    expect(await finish(backend.readPages())).toBe(TREE);
    // Something stored: over exactly that, and over nothing else.
    await expect(finish(backend.writePages('other', null))).rejects.toMatchObject({ kind: 'conflict' });
    await expect(finish(backend.writePages('other', `${TREE} `))).rejects.toMatchObject({ kind: 'conflict' });
    expect(await finish(backend.readPages())).toBe(TREE);
    await finish(backend.writePages('other', TREE));
    expect(await finish(backend.readPages())).toBe('other');
    // Two that expect the same tree, handed over together: one of them finds it gone.
    backend.delayMs = 5;
    const both = Promise.allSettled([backend.writePages('first', 'other'), backend.writePages('second', 'other')]);
    const results = await finish(both);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    backend.delayMs = 0;
    expect(['first', 'second']).toContain(await finish(backend.readPages()));
  });

  test('the tree is not a drawing: it is not listed, cannot be read as one and takes no name away', async () => {
    const { backend, storage } = setup();
    await finish(backend.writePages(TREE));
    expect(storage.length).toBe(1);
    expect(await finish(backend.list())).toEqual({ root: null, files: [] });
    for (const name of ['pages.inkboard', 'pages:v1', 'inkboard:pages:v1', '.inkboard-pages.json']) await expectFailure(backend.read(name), 'notFound');
    expect((await finish(backend.create('pages', 'x'))).name).toBe('pages.inkboard');
    expect((await finish(backend.create('v1', 'x'))).name).toBe('v1.inkboard');
    expect(await namesIn(backend)).toEqual(['pages.inkboard', 'v1.inkboard']);
    expect(await finish(backend.readPages())).toBe(TREE);
    // Its key is not among those of the drawings, which other tabs watch for changes to the folder.
    expect(storage.getItem('inkboard:pages:v1')).toBe(TREE);
  });

  test('a tree that happens to look like a stored drawing is still not one', async () => {
    const { backend } = setup();
    await finish(backend.writePages('{"version":1,"contents":"x","mtimeMs":5}'));
    expect(await finish(backend.list())).toEqual({ root: null, files: [] });
  });

  test('renaming and deleting drawings leaves the stored tree alone: keeping it right is the workspace’s job', async () => {
    const { backend } = setup();
    await finish(backend.create('a', 'one'));
    await finish(backend.create('b', 'two'));
    await finish(backend.writePages(TREE));
    await finish(backend.rename('b.inkboard', 'c'));
    await finish(backend.trash('a.inkboard'));
    expect(await finish(backend.readPages())).toBe(TREE);
  });

  test('two backends on one storage see each other’s tree, like two tabs', async () => {
    const { backend, storage } = setup();
    const other = new BrowserBackend(storage);
    await finish(other.writePages(TREE));
    expect(await finish(backend.readPages())).toBe(TREE);
  });

  test('a write that fails is an io error and leaves the tree that was stored', async () => {
    const storage = new LimitedStorage();
    const { backend } = setup(storage);
    await finish(backend.writePages(TREE));
    storage.full = true;
    await expectFailure(backend.writePages('{"version":1}'), 'io');
    storage.full = false;
    backend.failWrites = true;
    await expectFailure(backend.writePages('{"version":1}'), 'io');
    // Reading is not writing.
    expect(await finish(backend.readPages())).toBe(TREE);
  });

  test('delayMs makes these answers wait too', async () => {
    const { backend } = setup();
    backend.delayMs = 50;
    let answered = 0;
    const writing = backend.writePages(TREE).then(() => answered++);
    const reading = backend.readPages().then(() => answered++);
    await advance(49);
    expect(answered).toBe(0);
    await advance(1);
    expect(answered).toBe(2);
    await Promise.all([writing, reading]);
  });
});

describe('failures and the development knobs', () => {
  test('failWrites: saving and creating fail with io and change nothing; the rest still works', async () => {
    const { backend } = setup();
    const created = await finish(backend.create('a', 'old'));
    backend.failWrites = true;
    await expectFailure(backend.write('a.inkboard', 'new', created.rev), 'io');
    await expectFailure(backend.create('b', 'x'), 'io');
    expect(await finish(backend.read('a.inkboard'))).toEqual({ entry: created, contents: 'old' });
    expect(await namesIn(backend)).toEqual(['a.inkboard']);
    // A stale revision is still a conflict, not a disk error: nothing would have been written anyway.
    await expectFailure(backend.write('a.inkboard', 'new', 'stale'), 'conflict');
    backend.failWrites = false;
    await finish(backend.write('a.inkboard', 'new', created.rev));
    expect(await contentsOf(backend, 'a.inkboard')).toBe('new');
  });

  test('a full storage is reported as an io error and what was stored stays', async () => {
    const storage = new LimitedStorage();
    const { backend } = setup(storage);
    const created = await finish(backend.create('a', 'old'));
    storage.full = true;
    await expectFailure(backend.write('a.inkboard', 'new', created.rev), 'io');
    await expectFailure(backend.create('b', 'x'), 'io');
    await expectFailure(backend.rename('a.inkboard', 'c'), 'io');
    expect(await namesIn(backend)).toEqual(['a.inkboard']);
    expect(await finish(backend.read('a.inkboard'))).toEqual({ entry: created, contents: 'old' });
  });

  test('delayMs makes every answer wait that long', async () => {
    const { backend } = setup();
    backend.delayMs = 50;
    let answered = false;
    const creating = backend.create('a', 'x').then(() => {
      answered = true;
    });
    await advance(49);
    expect(answered).toBe(false);
    await advance(1);
    expect(answered).toBe(true);
    await creating;
  });

  test('it is not a native folder: no root to pick, nothing to reveal', async () => {
    const { backend } = setup();
    expect(backend.native).toBe(false);
    expect(await backend.pickRoot()).toBeNull();
    await expect(backend.reveal()).resolves.toBeUndefined();
  });
});
