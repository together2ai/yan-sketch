/**
 * The page tree: which board is a sub-page of which. A pure model, so the
 * boards here are bare names; the tree neither knows nor cares that the real
 * ones end in `.inkboard`.
 */

import { describe, expect, test } from 'vitest';
import {
  MAX_PAGE_LEVEL,
  NO_PAGES,
  ancestorsOf,
  canMovePage,
  childrenOf,
  depthBelow,
  hasChildren,
  levelOf,
  mergePages,
  movePage,
  outlinePages,
  parentOf,
  parsePages,
  removePage,
  renamePage,
  samePages,
  serializePages,
  setPageCollapsed,
  settlePages,
  type PageTree,
} from '../src/pages';

const tree = (parents: Record<string, string>, collapsed: readonly string[] = []): PageTree => ({ parents, collapsed });

/** a > b > c > d: one board at every level, plus the top-level board `x`. */
const CHAIN = tree({ b: 'a', c: 'b', d: 'c' });
const CHAIN_NAMES = ['a', 'b', 'c', 'd', 'x'];

/** Text of a stored tree, as another program or an older session might have left it. */
const stored = (parents: unknown, collapsed: unknown = [], version: unknown = 1) => JSON.stringify({ version, parents, collapsed });

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const files = (names: readonly string[]) => names.map((name) => ({ name }));
/** The outline as text, one row per board: `level name`, with `+` for a folded board. */
const outline = (pages: PageTree, names: readonly string[], options?: { expandAll?: boolean }) =>
  outlinePages(pages, files(names), byName, options).map((row) => `${row.level} ${row.file.name}${row.collapsed ? ' +' : ''}`);

/** Throws unless `pages` is a tree the sidebar can show for exactly these files. */
function expectValid(pages: PageTree, names: readonly string[]): void {
  const present = new Set(names);
  for (const [child, parent] of Object.entries(pages.parents)) {
    expect(present.has(child), `${child} has a file`).toBe(true);
    expect(present.has(parent), `${parent} has a file`).toBe(true);
    const above = ancestorsOf(pages, child);
    // The walk ended at a top-level board, not because it came round to where it started.
    expect(parentOf(pages, above.at(-1) ?? child), `${child} is not in a circle`).toBeNull();
    expect(above.length + 1, `${child} is not too deep`).toBeLessThanOrEqual(MAX_PAGE_LEVEL);
  }
  expect(new Set(pages.collapsed).size).toBe(pages.collapsed.length);
  for (const name of pages.collapsed) expect(hasChildren(pages, name), `${name} has sub-pages`).toBe(true);
}

/** Random numbers that are the same on every run. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    // In whole 32-bit numbers, and from the high bits: a product too large for a double loses the low ones, and with them the remainder.
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % sides;
  };
}

describe('the stored text', () => {
  test('parsePages reads the parents and the folded boards', () => {
    expect(parsePages(stored({ 'b.inkboard': 'a.inkboard', 'c.inkboard': 'b.inkboard' }, ['a.inkboard']))).toEqual({
      parents: { 'b.inkboard': 'a.inkboard', 'c.inkboard': 'b.inkboard' },
      collapsed: ['a.inkboard'],
    });
  });

  test('nothing stored, damaged text, another version or the wrong shape all read as no sub-pages', () => {
    const unreadable = [
      null,
      '',
      '{broken',
      'null',
      '42',
      '"text"',
      '[]',
      '{}',
      stored({ b: 'a' }, [], 2),
      stored({ b: 'a' }, [], '1'),
      stored(['b', 'a']),
      stored('b'),
      stored(null),
      stored({ b: 'a' }, { a: true }),
      stored({ b: 'a' }, 'a'),
      '['.repeat(100_000),
    ];
    for (const text of unreadable) expect(parsePages(text), String(text).slice(0, 40)).toBe(NO_PAGES);
    // A tree that says nothing is the same thing.
    expect(parsePages(stored({}, []))).toBe(NO_PAGES);
  });

  test('a part that is left out is empty; entries that are not names are skipped', () => {
    expect(parsePages(JSON.stringify({ version: 1, parents: { b: 'a' } }))).toEqual(tree({ b: 'a' }));
    expect(parsePages(JSON.stringify({ version: 1, collapsed: ['a'] }))).toEqual(tree({}, ['a']));
    expect(parsePages(stored({ b: 'a', c: 5, d: null, e: ['a'], f: { name: 'a' }, g: true }, ['a', 7, null, ['b'], {}]))).toEqual(tree({ b: 'a' }, ['a']));
  });

  test('serializePages gives the same text for trees that say the same, and parsePages reads it back', () => {
    const one = tree({ c: 'b', b: 'a', 图: 'a' }, ['b', 'a']);
    const other = tree({ 图: 'a', b: 'a', c: 'b' }, ['a', 'b', 'a']);
    expect(serializePages(one)).toBe(serializePages(other));
    expect(serializePages(one)).not.toBe(serializePages(tree({ c: 'b', b: 'a' }, ['b', 'a'])));
    expect(JSON.parse(serializePages(one))).toEqual({ version: 1, parents: { b: 'a', c: 'b', 图: 'a' }, collapsed: ['a', 'b'] });
    expect(Object.keys(JSON.parse(serializePages(one)).parents)).toEqual(['b', 'c', '图']);
    expect(parsePages(serializePages(one))).toEqual(tree({ b: 'a', c: 'b', 图: 'a' }, ['a', 'b']));
    expect(parsePages(serializePages(NO_PAGES))).toBe(NO_PAGES);
    // One entry per line, for whoever reads or merges the file by hand.
    expect(serializePages(tree({ b: 'a' }))).toBe('{\n  "version": 1,\n  "parents": {\n    "b": "a"\n  },\n  "collapsed": []\n}\n');
  });

  test('samePages compares what two trees say, not how they are stored', () => {
    expect(samePages(tree({ c: 'b', b: 'a' }, ['a', 'b']), tree({ b: 'a', c: 'b' }, ['b', 'a']))).toBe(true);
    expect(samePages(NO_PAGES, tree({}))).toBe(true);
    expect(samePages(tree({ b: 'a' }), tree({ b: 'c' }))).toBe(false);
    expect(samePages(tree({ b: 'a' }), tree({ b: 'a', c: 'a' }))).toBe(false);
    expect(samePages(tree({ b: 'a', c: 'a' }), tree({ b: 'a' }))).toBe(false);
    expect(samePages(tree({ b: 'a' }, ['a']), tree({ b: 'a' }))).toBe(false);
    expect(samePages(tree({ b: 'a', d: 'c' }, ['a']), tree({ b: 'a', d: 'c' }, ['c']))).toBe(false);
  });

  test('boards named like the properties every object has are boards like any other', () => {
    const odd = parsePages('{"version":1,"parents":{"__proto__":"constructor","toString":"__proto__"},"collapsed":["constructor"]}');
    expect(parentOf(odd, '__proto__')).toBe('constructor');
    expect(parentOf(odd, 'constructor')).toBeNull();
    expect(parentOf(odd, 'hasOwnProperty')).toBeNull();
    expect(levelOf(odd, 'toString')).toBe(3);
    expect(parsePages(serializePages(odd))).toEqual(odd);
    expect(settlePages(odd, ['__proto__', 'constructor', 'toString'])).toBe(odd);

    const moved = movePage(NO_PAGES, '__proto__', 'valueOf');
    expect(parentOf(moved, '__proto__')).toBe('valueOf');
    expect(parentOf(renamePage(moved, 'valueOf', 'constructor'), '__proto__')).toBe('constructor');
    expect(outline(odd, ['toString', 'constructor', '__proto__'])).toEqual(['1 constructor +']);
  });
});

describe('reading the tree', () => {
  test('a board without a parent is at level 1, its sub-pages one level further down each', () => {
    expect(CHAIN_NAMES.map((name) => levelOf(CHAIN, name))).toEqual([1, 2, 3, 4, 1]);
    expect(CHAIN_NAMES.map((name) => parentOf(CHAIN, name))).toEqual([null, 'a', 'b', 'c', null]);
    expect(levelOf(CHAIN, 'never heard of')).toBe(1);
    expect(MAX_PAGE_LEVEL).toBe(4);
  });

  test('ancestorsOf lists the boards above, nearest first', () => {
    expect(ancestorsOf(CHAIN, 'd')).toEqual(['c', 'b', 'a']);
    expect(ancestorsOf(CHAIN, 'b')).toEqual(['a']);
    expect(ancestorsOf(CHAIN, 'a')).toEqual([]);
  });

  test('childrenOf picks the sub-pages of one board, or the top-level boards, in the order given', () => {
    const family = tree({ b: 'a', c: 'a', d: 'b' });
    expect(childrenOf(family, 'a', ['d', 'c', 'b', 'a', 'x'])).toEqual(['c', 'b']);
    expect(childrenOf(family, 'a', ['b', 'c'])).toEqual(['b', 'c']);
    expect(childrenOf(family, 'b', ['a', 'b', 'c', 'd'])).toEqual(['d']);
    expect(childrenOf(family, 'c', ['a', 'b', 'c', 'd'])).toEqual([]);
    expect(childrenOf(family, null, ['x', 'd', 'a'])).toEqual(['x', 'a']);
  });

  test('hasChildren and depthBelow look down the tree', () => {
    const family = tree({ b: 'a', c: 'a', d: 'b' });
    expect(['a', 'b', 'c', 'd', 'x'].map((name) => hasChildren(family, name))).toEqual([true, true, false, false, false]);
    expect(['a', 'b', 'c', 'd', 'x'].map((name) => depthBelow(family, name))).toEqual([2, 1, 0, 0, 0]);
    expect(depthBelow(CHAIN, 'a')).toBe(3);
  });

  test('a tree that goes round in a circle still gets an answer', () => {
    const circle = tree({ a: 'c', b: 'a', c: 'b', self: 'self' });
    expect(ancestorsOf(circle, 'a')).toEqual(['c', 'b']);
    expect(levelOf(circle, 'a')).toBe(3);
    expect(depthBelow(circle, 'a')).toBe(2);
    expect(ancestorsOf(circle, 'self')).toEqual([]);
    expect(depthBelow(circle, 'self')).toBe(0);
    expect(hasChildren(circle, 'self')).toBe(false);
    expect(childrenOf(circle, 'self', ['self'])).toEqual([]);
    expect(canMovePage(circle, 'a', 'x')).toBe('ok');
  });

  test('asking about every one of ten thousand boards in turn costs one pass over the tree, not one for each', () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `n${i}`);
    // Notebooks of four: every board whose number is not a multiple of 4 is a sub-page of the one before it.
    const parents: Record<string, string> = {};
    for (let i = 0; i < names.length; i++) if (i % 4 !== 0) parents[names[i]] = names[i - 1];
    const pages = tree(parents);

    // What a sidebar asks while it draws its rows…
    expect(names.filter((name) => hasChildren(pages, name))).toHaveLength(7_500);
    const depths = names.map((name) => depthBelow(pages, name));
    expect(depths.slice(0, 8)).toEqual([3, 2, 1, 0, 3, 2, 1, 0]);
    // …and while a board is dragged over them: n1 brings two levels of sub-pages along.
    const verdicts = new Map<string, number>();
    for (const target of names) {
      const verdict = canMovePage(pages, names[1], target);
      verdicts.set(verdict, (verdicts.get(verdict) ?? 0) + 1);
    }
    expect(Object.fromEntries(verdicts)).toEqual({ same: 1, self: 1, cycle: 2, ok: 2_499, 'too-deep': 7_497 });
    // And the other way round: every board dragged over one target. All but its own sub-page n5 fit, unless they bring three levels along.
    expect(names.filter((name) => canMovePage(pages, name, names[4]) === 'ok')).toHaveLength(7_499);
    for (const name of names) setPageCollapsed(pages, name, true);
  });

  test('what was worked out for one tree is not taken to be true of the tree a change gives', () => {
    const before = tree({ b: 'a', c: 'b' });
    expect([hasChildren(before, 'b'), depthBelow(before, 'a'), canMovePage(before, 'x', 'c')]).toEqual([true, 2, 'ok']);
    const after = movePage(before, 'c', 'a');
    expect([hasChildren(after, 'b'), depthBelow(after, 'a'), canMovePage(after, 'x', 'c')]).toEqual([false, 1, 'ok']);
    const deeper = movePage(movePage(after, 'x', 'c'), 'y', 'x');
    expect([depthBelow(deeper, 'a'), depthBelow(deeper, 'c'), canMovePage(deeper, 'z', 'y')]).toEqual([3, 2, 'too-deep']);
    // The first tree still answers for itself.
    expect([hasChildren(before, 'b'), depthBelow(before, 'a'), depthBelow(before, 'b')]).toEqual([true, 2, 1]);
  });

  test('asked twice, a tree gives the same answers, also where it goes round in a circle', () => {
    const roll = dice(7);
    for (let round = 0; round < 200; round++) {
      const pool = Array.from({ length: 2 + roll(10) }, (_, i) => `n${i}`);
      const parents: Record<string, string> = {};
      for (const name of pool) if (roll(4) > 0) parents[name] = pool[roll(pool.length)];
      const pages = tree(parents);
      // The levels below a board, counted the long way: one generation of sub-pages at a time.
      const longWay = (name: string) => {
        const seen = new Set([name]);
        let depth = 0;
        for (let generation = [name]; ; depth++) {
          const next = pool.filter((child) => !seen.has(child) && generation.includes(parents[child] ?? ''));
          if (next.length === 0) return depth;
          for (const child of next) seen.add(child);
          generation = next;
        }
      };
      for (const pass of [1, 2]) {
        for (const name of pool) {
          expect(depthBelow(pages, name), `${JSON.stringify(parents)} ${name} #${pass}`).toBe(longWay(name));
          expect(hasChildren(pages, name), `${JSON.stringify(parents)} ${name} #${pass}`).toBe(pool.some((child) => child !== name && parents[child] === name));
        }
      }
    }
  });
});

describe('moving a page', () => {
  test('canMovePage allows a move that keeps the tree a tree of at most four levels', () => {
    expect(canMovePage(CHAIN, 'x', 'a')).toBe('ok');
    expect(canMovePage(CHAIN, 'x', 'c')).toBe('ok'); // becomes level 4
    expect(canMovePage(CHAIN, 'd', 'a')).toBe('ok');
    expect(canMovePage(CHAIN, 'd', null)).toBe('ok');
    expect(canMovePage(CHAIN, 'b', null)).toBe('ok');
    expect(canMovePage(NO_PAGES, 'a', 'b')).toBe('ok');
    // Up to the top is always possible, even out of a tree that is deeper than it may be.
    expect(canMovePage(tree({ b: 'a', c: 'b', d: 'c', e: 'd', f: 'e' }), 'b', null)).toBe('ok');
  });

  test('where it already is counts as `same`; onto itself as `self`', () => {
    expect(canMovePage(CHAIN, 'b', 'a')).toBe('same');
    expect(canMovePage(CHAIN, 'a', null)).toBe('same');
    expect(canMovePage(CHAIN, 'x', null)).toBe('same');
    expect(canMovePage(CHAIN, 'a', 'a')).toBe('self');
    expect(canMovePage(CHAIN, 'x', 'x')).toBe('self');
  });

  test('a board cannot go under one of its own sub-pages, however far down', () => {
    expect(canMovePage(CHAIN, 'a', 'b')).toBe('cycle');
    expect(canMovePage(CHAIN, 'a', 'd')).toBe('cycle');
    expect(canMovePage(CHAIN, 'b', 'd')).toBe('cycle');
  });

  test('nothing can go under a board at level 4', () => {
    expect(canMovePage(CHAIN, 'x', 'd')).toBe('too-deep');
  });

  test('the sub-pages that come along count towards the depth', () => {
    // x has one level below it: it fits at level 3, not at level 4.
    const pages = tree({ b: 'a', c: 'b', d: 'c', y: 'x' });
    expect(canMovePage(pages, 'x', 'a')).toBe('ok');
    expect(canMovePage(pages, 'x', 'b')).toBe('ok');
    expect(canMovePage(pages, 'x', 'c')).toBe('too-deep');
    // Three levels below: it can only stay at the top.
    const deep = tree({ b: 'a', c: 'b', d: 'c' });
    expect(canMovePage(deep, 'a', 'x')).toBe('too-deep');
    expect(canMovePage(deep, 'b', 'x')).toBe('ok');
    // What counts is the longest branch.
    const wide = tree({ y: 'x', z: 'x', w: 'z', b: 'a' });
    expect(canMovePage(wide, 'x', 'b')).toBe('too-deep');
    expect(canMovePage(wide, 'x', 'a')).toBe('ok');
  });

  test('movePage files the board under its new parent and takes its sub-pages along', () => {
    const before = tree({ y: 'x', z: 'y', b: 'a' });
    const after = movePage(before, 'x', 'a');
    expect(after.parents).toEqual({ x: 'a', y: 'x', z: 'y', b: 'a' });
    expect(['x', 'y', 'z'].map((name) => levelOf(after, name))).toEqual([2, 3, 4]);
    // The tree it was given is left as it was.
    expect(before).toEqual(tree({ y: 'x', z: 'y', b: 'a' }));
  });

  test('moving to the top level takes the board out of its parent', () => {
    const after = movePage(CHAIN, 'c', null);
    expect(after.parents).toEqual({ b: 'a', d: 'c' });
    expect([levelOf(after, 'c'), levelOf(after, 'd')]).toEqual([1, 2]);
  });

  test('a move to where the board already is returns the tree itself', () => {
    expect(movePage(CHAIN, 'b', 'a')).toBe(CHAIN);
    expect(movePage(CHAIN, 'x', null)).toBe(CHAIN);
  });

  test('a parent left without sub-pages is no longer folded; one that keeps some stays folded', () => {
    const pages = tree({ b: 'a', c: 'a', y: 'x' }, ['a', 'x']);
    const one = movePage(pages, 'y', null);
    expect(one.collapsed).toEqual(['a']);
    const two = movePage(one, 'b', null);
    expect(two.collapsed).toEqual(['a']);
    expect(movePage(two, 'c', 'b').collapsed).toEqual([]);
  });

  test('moving under a folded board leaves it folded', () => {
    expect(movePage(tree({ b: 'a' }, ['a']), 'x', 'a')).toEqual(tree({ b: 'a', x: 'a' }, ['a']));
  });
});

describe('renaming and removing', () => {
  test('renamePage follows the file as a sub-page, as a parent and as a folded board', () => {
    const pages = tree({ b: 'a', c: 'b', d: 'b' }, ['a', 'b']);
    const renamed = renamePage(pages, 'b', 'B2');
    expect(renamed).toEqual(tree({ B2: 'a', c: 'B2', d: 'B2' }, ['a', 'B2']));
    expect(pages).toEqual(tree({ b: 'a', c: 'b', d: 'b' }, ['a', 'b']));
    expect(renamePage(pages, 'a', 'z').parents).toEqual({ b: 'z', c: 'b', d: 'b' });
    expect(renamePage(pages, 'd', 'z').parents).toEqual({ b: 'a', c: 'b', z: 'b' });
  });

  test('renaming a board the tree does not mention, or to its own name, returns the tree itself', () => {
    expect(renamePage(CHAIN, 'x', 'y')).toBe(CHAIN);
    expect(renamePage(CHAIN, 'b', 'b')).toBe(CHAIN);
    expect(renamePage(NO_PAGES, 'a', 'b')).toBe(NO_PAGES);
  });

  test('what the tree said about an earlier file of the new name does not stick to the renamed board', () => {
    // `old` was deleted elsewhere and the tree has not caught up; now x is renamed to `old`.
    const pages = tree({ old: 'a', kid: 'old', y: 'x' }, ['old', 'x']);
    expect(renamePage(pages, 'x', 'old')).toEqual(tree({ kid: 'a', y: 'old' }, ['old']));
  });

  test('removePage moves the sub-pages up to the removed board’s parent', () => {
    const pages = tree({ b: 'a', c: 'b', d: 'b', e: 'c' });
    const removed = removePage(pages, 'b');
    expect(removed.parents).toEqual({ c: 'a', d: 'a', e: 'c' });
    expect(['c', 'd', 'e'].map((name) => levelOf(removed, name))).toEqual([2, 2, 3]);
    expect(pages.parents).toEqual({ b: 'a', c: 'b', d: 'b', e: 'c' });
  });

  test('the sub-pages of a removed top-level board become top-level boards', () => {
    expect(removePage(tree({ b: 'a', c: 'a', d: 'b' }), 'a').parents).toEqual({ d: 'b' });
  });

  test('removing a board without sub-pages only takes it out', () => {
    expect(removePage(CHAIN, 'd').parents).toEqual({ b: 'a', c: 'b' });
  });

  test('removing a board the tree does not mention returns the tree itself', () => {
    expect(removePage(CHAIN, 'x')).toBe(CHAIN);
    expect(removePage(NO_PAGES, 'a')).toBe(NO_PAGES);
  });

  test('removing a board from a tree that goes round in a circle makes no board its own parent', () => {
    expect(removePage(tree({ a: 'b', b: 'a', c: 'a' }), 'a').parents).toEqual({ c: 'b' });
    expect(removePage(tree({ a: 'a', b: 'a' }), 'a').parents).toEqual({});
  });

  test('a removed board is no longer folded, nor is a parent it leaves without sub-pages', () => {
    expect(removePage(tree({ b: 'a', c: 'b' }, ['a', 'b']), 'b')).toEqual(tree({ c: 'a' }, ['a']));
    expect(removePage(tree({ b: 'a' }, ['a']), 'b')).toEqual(tree({}, []));
    expect(removePage(tree({ b: 'a' }, ['a']), 'a')).toEqual(tree({}, []));
  });
});

describe('folding', () => {
  test('setPageCollapsed folds and unfolds a board that has sub-pages', () => {
    const pages = tree({ b: 'a', c: 'b' });
    const folded = setPageCollapsed(pages, 'a', true);
    expect(folded).toEqual(tree({ b: 'a', c: 'b' }, ['a']));
    expect(setPageCollapsed(folded, 'b', true).collapsed).toEqual(['a', 'b']);
    expect(setPageCollapsed(folded, 'a', false)).toEqual(pages);
    expect(pages.collapsed).toEqual([]);
  });

  test('a board without sub-pages has nothing to fold', () => {
    expect(setPageCollapsed(CHAIN, 'd', true)).toBe(CHAIN);
    expect(setPageCollapsed(CHAIN, 'x', true)).toBe(CHAIN);
  });

  test('asking for the state it is already in returns the tree itself', () => {
    const folded = tree({ b: 'a' }, ['a']);
    expect(setPageCollapsed(folded, 'a', true)).toBe(folded);
    expect(setPageCollapsed(folded, 'b', false)).toBe(folded);
    expect(setPageCollapsed(CHAIN, 'a', false)).toBe(CHAIN);
  });
});

describe('bringing together the trees of two windows', () => {
  const BASE = tree({ b: 'a', c: 'a' }, ['a']);

  test('what one window changed about a board stays, and the rest is as the other left it', () => {
    const theirs = tree({ b: 'a', c: 'a', d: 'c' }, ['a', 'c']);
    const mine = tree({ b: 'a', c: 'b' }, ['a']);
    const merged = mergePages(BASE, theirs, mine);
    expect(merged.parents).toEqual({ b: 'a', c: 'b', d: 'c' });
    expect([...merged.collapsed].sort()).toEqual(['a', 'c']);
  });

  test('a board that was left alone here is where the other window put it, or took it from', () => {
    // The other window moved b and made c a board of its own; this one only added d.
    const mine = tree({ b: 'a', c: 'a', d: 'a' }, ['a']);
    expect(mergePages(BASE, tree({ b: 'x' }, ['a']), mine).parents).toEqual({ b: 'x', d: 'a' });
  });

  test('a board made a top-level board here is one, whatever the other window still says of it', () => {
    const merged = mergePages(BASE, tree({ b: 'a', c: 'a', d: 'b' }, ['a']), tree({ c: 'a' }, ['a']));
    expect(merged.parents).toEqual({ c: 'a', d: 'b' });
  });

  test('where both changed the same board, it is as the tree that is merged in has it', () => {
    const merged = mergePages(BASE, tree({ b: 'c', c: 'a' }, ['a']), tree({ b: 'x', c: 'a' }, ['a']));
    expect(merged.parents).toEqual({ b: 'x', c: 'a' });
  });

  test('folding goes the same way: what was folded or unfolded here stays so', () => {
    const merged = mergePages(BASE, tree({ b: 'a', c: 'a' }, ['a', 'b']), tree({ b: 'a', c: 'a' }, ['c']));
    expect([...merged.collapsed].sort()).toEqual(['b', 'c']);
    // Left folded here and unfolded there: unfolded.
    expect(mergePages(BASE, tree({ b: 'a', c: 'a' }), BASE).collapsed).toEqual([]);
  });

  test('a tree that adds nothing gives the other tree back, itself', () => {
    const theirs = tree({ b: 'a', c: 'a', d: 'c' }, ['a']);
    expect(mergePages(BASE, theirs, BASE)).toBe(theirs);
    expect(mergePages(BASE, theirs, tree({ c: 'a', b: 'a' }, ['a']))).toBe(theirs);
    // The same change made in both.
    expect(mergePages(BASE, theirs, theirs)).toBe(theirs);
    expect(mergePages(NO_PAGES, NO_PAGES, NO_PAGES)).toBe(NO_PAGES);
  });

  test('two changes can make a circle between them, which settling takes apart', () => {
    const merged = mergePages(NO_PAGES, tree({ a: 'b' }), tree({ b: 'a' }));
    expect(merged.parents).toEqual({ a: 'b', b: 'a' });
    const settled = settlePages(merged, ['a', 'b']);
    expectValid(settled, ['a', 'b']);
    expect(Object.keys(settled.parents)).toHaveLength(1);
  });

  test('the trees it is given are left as they are', () => {
    const theirs = tree({ b: 'a', c: 'a', d: 'c' }, ['a']);
    const mine = tree({ b: 'a' }, ['b']);
    const copies = [BASE, theirs, mine].map((each) => JSON.stringify(each));
    mergePages(BASE, theirs, mine);
    expect([BASE, theirs, mine].map((each) => JSON.stringify(each))).toEqual(copies);
  });
});

describe('settling against the files', () => {
  test('a tree that fits the files comes back as the same object', () => {
    const pages = tree({ b: 'a', c: 'b', d: 'c' }, ['a', 'c']);
    expect(settlePages(pages, CHAIN_NAMES)).toBe(pages);
    expect(settlePages(pages, ['x', 'd', 'c', 'b', 'a'])).toBe(pages);
    expect(settlePages(NO_PAGES, [])).toBe(NO_PAGES);
    expect(settlePages(NO_PAGES, ['a', 'b'])).toBe(NO_PAGES);
  });

  test('files the tree does not mention are top-level boards', () => {
    const settled = settlePages(tree({ b: 'a' }), ['a', 'b', 'new']);
    expect(levelOf(settled, 'new')).toBe(1);
    expect(settled.parents).toEqual({ b: 'a' });
  });

  test('an entry whose file is gone is dropped', () => {
    expect(settlePages(tree({ b: 'a', gone: 'a' }), ['a', 'b'])).toEqual(tree({ b: 'a' }));
    expect(settlePages(tree({ b: 'a' }), ['a'])).toEqual(tree({}));
  });

  test('the sub-pages of a board that is gone move up to its parent', () => {
    expect(settlePages(tree({ b: 'a', c: 'b', d: 'b', e: 'c' }), ['a', 'c', 'd', 'e']).parents).toEqual({ c: 'a', d: 'a', e: 'c' });
  });

  test('…past every board that is gone, to the top level if none is left', () => {
    expect(settlePages(CHAIN, ['a', 'd']).parents).toEqual({ d: 'a' });
    expect(settlePages(CHAIN, ['c', 'd']).parents).toEqual({ d: 'c' });
    expect(settlePages(CHAIN, ['d'])).toEqual(tree({}));
    expect(settlePages(tree({ b: 'ghost', c: 'b' }), ['b', 'c']).parents).toEqual({ c: 'b' });
  });

  test('a board that is its own parent, directly or through boards that are gone, becomes a top-level board', () => {
    expect(settlePages(tree({ a: 'a', b: 'a' }), ['a', 'b']).parents).toEqual({ b: 'a' });
    expect(settlePages(tree({ a: 'gone', gone: 'a', b: 'a' }), ['a', 'b']).parents).toEqual({ b: 'a' });
    // Names without files that only lead to each other lead nowhere.
    expect(settlePages(tree({ a: 'g1', g1: 'g2', g2: 'g3', g3: 'g1', b: 'g2' }), ['a', 'b'])).toEqual(tree({}));
  });

  test('a circle is cut where it closes: that board loses its parent, the others keep theirs', () => {
    // Followed from a: a is under c, c under b, b under a again. b is where it closes.
    const circle = tree({ a: 'c', b: 'a', c: 'b', d: 'c' });
    const settled = settlePages(circle, ['a', 'b', 'c', 'd']);
    expect(settled.parents).toEqual({ a: 'c', c: 'b', d: 'c' });
    expectValid(settled, ['a', 'b', 'c', 'd']);
    // Which board that is depends on where the walk starts, that is, on the order of the files.
    expect(settlePages(circle, ['c', 'd', 'a', 'b']).parents).toEqual({ c: 'b', b: 'a', d: 'c' });
    expect(settlePages(tree({ a: 'b', b: 'a' }), ['a', 'b']).parents).toEqual({ a: 'b' });
  });

  test('a board deeper than level 4 moves up until it fits, and its own sub-pages with it', () => {
    const deep = tree({ p2: 'p1', p3: 'p2', p4: 'p3', p5: 'p4', p6: 'p5', p7: 'p6', q: 'p5' });
    const names = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'q'];
    const settled = settlePages(deep, names);
    expect(names.map((name) => levelOf(settled, name))).toEqual([1, 2, 3, 4, 4, 4, 4, 4]);
    expect(settled.parents).toEqual({ p2: 'p1', p3: 'p2', p4: 'p3', p5: 'p3', p6: 'p3', p7: 'p3', q: 'p3' });
    // The same whichever file is looked at first.
    expect(settlePages(deep, [...names].reverse()).parents).toEqual(settled.parents);
  });

  test('a board made too deep by boards that are gone is not: the levels are those of the files that exist', () => {
    const settled = settlePages(tree({ b: 'a', c: 'b', d: 'c', e: 'd', f: 'e' }), ['a', 'c', 'e', 'f']);
    expect(settled.parents).toEqual({ c: 'a', e: 'c', f: 'e' });
  });

  test('only boards that exist and have sub-pages stay folded, each once', () => {
    const pages = tree({ b: 'a', d: 'c' }, ['a', 'b', 'gone', 'a', 'c', 'x']);
    expect(settlePages(pages, ['a', 'b', 'c', 'x'])).toEqual(tree({ b: 'a' }, ['a']));
    // The entries were fine; only the folding changed.
    const fine = tree({ b: 'a' }, ['a', 'b']);
    const settled = settlePages(fine, ['a', 'b']);
    expect(settled).toEqual(tree({ b: 'a' }, ['a']));
    expect(settled.parents).toBe(fine.parents);
  });

  test('what comes out is valid and stays as it is when settled again, for any tree', () => {
    const roll = dice(20_261_126);
    for (let round = 0; round < 300; round++) {
      const pool = Array.from({ length: 2 + roll(12) }, (_, i) => `n${i}`);
      const parents: Record<string, string> = {};
      for (const name of pool) if (roll(4) > 0) parents[name] = pool[roll(pool.length)];
      const pages = tree(
        parents,
        pool.filter(() => roll(3) === 0),
      );
      const names = pool.filter(() => roll(5) > 0);
      const settled = settlePages(pages, names);
      expectValid(settled, names);
      expect(settlePages(settled, names), JSON.stringify(pages)).toBe(settled);
      // Nothing is invented: every entry that survives had its parent among its ancestors.
      for (const [child, parent] of Object.entries(settled.parents)) expect(ancestorsOf(pages, child), JSON.stringify(pages)).toContain(parent);
      // And a tree whose entries were all fine keeps them all.
      const children = Object.keys(pages.parents);
      const allThere = children.every((child) => names.includes(child) && names.includes(pages.parents[child]));
      const sound = children.every((child) => {
        const above = ancestorsOf(pages, child);
        return above.length < MAX_PAGE_LEVEL && parentOf(pages, above.at(-1) ?? child) === null;
      });
      if (allThere && sound) expect(settled.parents, JSON.stringify(pages)).toBe(pages.parents);
    }
  });

  test('a hundred thousand boards in one chain, or in one circle, are settled at once', () => {
    const names = Array.from({ length: 100_000 }, (_, i) => `n${i}`);
    const chain: Record<string, string> = {};
    for (let i = 1; i < names.length; i++) chain[names[i]] = names[i - 1];
    const settled = settlePages(tree(chain, names), names);
    expect(levelOf(settled, names[99_999])).toBe(MAX_PAGE_LEVEL);
    expect(Object.keys(settled.parents)).toHaveLength(99_999);
    expect(settled.collapsed).toEqual(['n0', 'n1', 'n2']);
    expect(settlePages(settled, names)).toBe(settled);

    const circle = { ...chain, n0: 'n99999' };
    const cut = settlePages(tree(circle), names);
    expect(Object.keys(cut.parents)).toHaveLength(99_999);
    expect(Math.max(...names.slice(0, 50).map((name) => levelOf(cut, name)))).toBeLessThanOrEqual(MAX_PAGE_LEVEL);

    // Every other file gone: each walk up passes names without files.
    const half = names.filter((_, i) => i % 2 === 0);
    expect(Object.keys(settlePages(tree(chain), half).parents)).toHaveLength(49_999);
    // All of them gone but the last.
    expect(settlePages(tree(chain), ['n99999'])).toEqual(tree({}));

    // The questions asked about one board at a time.
    expect(ancestorsOf(tree(circle), 'n5')).toHaveLength(99_999);
    expect(depthBelow(tree(chain), 'n0')).toBe(99_999);
    expect(canMovePage(tree(chain), 'n0', 'n99999')).toBe('cycle');
    expect(removePage(renamePage(tree(chain), 'n500', 'x'), 'x').parents.n501).toBe('n499');
  });
});

describe('the outline', () => {
  test('every board is followed by its sub-pages, depth first', () => {
    const pages = tree({ b: 'a', c: 'b', d: 'a', y: 'x' });
    expect(outline(pages, ['a', 'b', 'c', 'd', 'x', 'y', 'z'])).toEqual(['1 a', '2 b', '3 c', '2 d', '1 x', '2 y', '1 z']);
  });

  test('each row says where the board is and whether it has sub-pages', () => {
    const pages = tree({ b: 'a', c: 'b' }, ['b']);
    const rows = outlinePages(pages, files(['c', 'b', 'a']), byName);
    expect(rows).toEqual([
      { file: { name: 'a' }, level: 1, parent: null, hasChildren: true, collapsed: false },
      { file: { name: 'b' }, level: 2, parent: 'a', hasChildren: true, collapsed: true },
    ]);
    expect(outlinePages(NO_PAGES, [], byName)).toEqual([]);
  });

  test('siblings are in the order of the comparison at every level, whatever order the files come in', () => {
    const pages = tree({ b: 'a', c: 'a', d: 'c', e: 'c' });
    const names = ['e', 'x', 'c', 'a', 'd', 'b'];
    expect(outline(pages, names)).toEqual(['1 a', '2 b', '2 c', '3 d', '3 e', '1 x']);
    const reversed = outlinePages(pages, files(names), (a, b) => byName(b, a)).map((row) => `${row.level} ${row.file.name}`);
    expect(reversed).toEqual(['1 x', '1 a', '2 c', '3 e', '3 d', '2 b']);
  });

  test('the rows carry the files they were given, so any order the sidebar has works', () => {
    const entries = [
      { name: 'old parent', mtimeMs: 1 },
      { name: 'new child', mtimeMs: 9 },
      { name: 'older child', mtimeMs: 5 },
      { name: 'newest', mtimeMs: 7 },
    ];
    const pages = tree({ 'new child': 'old parent', 'older child': 'old parent' });
    const rows = outlinePages(pages, entries, (a, b) => b.mtimeMs - a.mtimeMs);
    expect(rows.map((row) => row.file)).toEqual([entries[3], entries[0], entries[1], entries[2]]);
    expect(rows[1].file).toBe(entries[0]);
  });

  test('boards the comparison calls equal stay in the order of the files', () => {
    const rows = outlinePages(tree({ b: 'a', c: 'a' }), files(['c', 'b', 'a', 'z']), () => 0);
    expect(rows.map((row) => row.file.name)).toEqual(['a', 'c', 'b', 'z']);
  });

  test('the sub-pages of a folded board are left out, all the way down', () => {
    const pages = tree({ b: 'a', c: 'b', d: 'a', y: 'x' }, ['a']);
    expect(outline(pages, ['a', 'b', 'c', 'd', 'x', 'y'])).toEqual(['1 a +', '1 x', '2 y']);
    expect(outline(tree({ b: 'a', c: 'b', d: 'a' }, ['b']), ['a', 'b', 'c', 'd'])).toEqual(['1 a', '2 b +', '2 d']);
  });

  test('expandAll shows them anyway and still says which boards are folded', () => {
    const pages = tree({ b: 'a', c: 'b', d: 'a' }, ['a', 'b']);
    expect(outline(pages, ['a', 'b', 'c', 'd'], { expandAll: true })).toEqual(['1 a +', '2 b +', '3 c', '2 d']);
    expect(outline(pages, ['a', 'b', 'c', 'd'], { expandAll: false })).toEqual(['1 a +']);
  });

  test('a tree that does not fit the files loses no file: each is one row', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const broken = [
      tree({ a: 'gone', b: 'a', c: 'missing' }),
      tree({ a: 'b', b: 'c', c: 'a', d: 'c' }),
      tree({ a: 'a', b: 'a' }),
      tree({ b: 'a', c: 'b', d: 'c', e: 'd', f: 'e', g: 'f' }),
      tree({ a: 'g', b: 'a', c: 'b', d: 'c', e: 'd', f: 'e', g: 'f' }, ['a', 'q', 'g', 'g']),
    ];
    for (const pages of broken) {
      const rows = outlinePages(pages, files(names), byName, { expandAll: true });
      expect(rows.map((row) => row.file.name).sort(), JSON.stringify(pages)).toEqual(names);
      for (const row of rows) expect(row.level, JSON.stringify(pages)).toBeLessThanOrEqual(MAX_PAGE_LEVEL);
    }
    // A sub-page whose parent is gone is shown where settling would put it.
    expect(outline(tree({ b: 'gone', gone: 'a', c: 'nowhere' }), ['a', 'b', 'c'])).toEqual(['1 a', '2 b', '1 c']);
    expect(outline(tree({ b: 'a', c: 'b', d: 'c', e: 'd', f: 'e' }), ['a', 'b', 'c', 'd', 'e', 'f'])).toEqual(['1 a', '2 b', '3 c', '4 d', '4 e', '4 f']);
  });

  test('two files of one name are two rows, and the sub-pages are shown once: under the first of them', () => {
    // The workspace never lists a name twice; a caller that does still gets every file exactly once.
    const twins = [
      { name: 'p', id: 1 },
      { name: 'p', id: 2 },
      { name: 'c', id: 3 },
      { name: 'd', id: 4 },
    ];
    const label = (row: { level: number; file: { name: string; id: number }; hasChildren: boolean; collapsed: boolean }) =>
      `${row.level} ${row.file.name}#${row.file.id}${row.hasChildren ? ' >' : ''}${row.collapsed ? ' +' : ''}`;
    expect(outlinePages(tree({ c: 'p', d: 'c' }), twins, byName).map(label)).toEqual(['1 p#1 >', '2 c#3 >', '3 d#4', '1 p#2']);
    expect(outlinePages(tree({ c: 'p', d: 'c' }), [twins[1], twins[3], twins[2], twins[0]], byName).map(label)).toEqual(['1 p#2 >', '2 c#3 >', '3 d#4', '1 p#1']);
    // Folded, they are hidden once too; the other file of that name has nothing to fold.
    expect(outlinePages(tree({ c: 'p', d: 'c' }, ['p']), twins, byName).map(label)).toEqual(['1 p#1 > +', '1 p#2']);
    expect(outlinePages(tree({ c: 'p', d: 'c' }, ['p']), twins, byName, { expandAll: true }).map(label)).toEqual(['1 p#1 > +', '2 c#3 >', '3 d#4', '1 p#2']);
    // Two sub-pages of one name are two rows under their parent.
    const kids = [
      { name: 'p', id: 1 },
      { name: 'c', id: 2 },
      { name: 'c', id: 3 },
    ];
    expect(outlinePages(tree({ c: 'p' }), kids, byName).map(label)).toEqual(['1 p#1 >', '2 c#2', '2 c#3']);
    // And twins further down share out their sub-pages in the same way.
    const nested = [
      { name: 'a', id: 1 },
      { name: 'b', id: 2 },
      { name: 'b', id: 3 },
      { name: 'c', id: 4 },
    ];
    expect(outlinePages(tree({ b: 'a', c: 'b' }), nested, byName).map(label)).toEqual(['1 a#1 >', '2 b#2 >', '3 c#4', '2 b#3']);
  });

  test('ten thousand boards, nested as deep as a file can claim, are outlined at once', () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `n${String(i).padStart(5, '0')}`);
    const chain: Record<string, string> = {};
    for (let i = 1; i < names.length; i++) chain[names[i]] = names[i - 1];
    const rows = outlinePages(tree(chain), files([...names].reverse()), byName);
    expect(rows).toHaveLength(10_000);
    expect(rows.slice(0, 5).map((row) => `${row.level} ${row.file.name}`)).toEqual(['1 n00000', '2 n00001', '3 n00002', '4 n00003', '4 n00004']);

    // A real workspace of that size: a hundred boards, each with sub-pages of sub-pages.
    const family: Record<string, string> = {};
    for (let i = 100; i < names.length; i++) family[names[i]] = names[Math.floor(i / 10)];
    const settled = settlePages(tree(family), names);
    const outlined = outlinePages(settled, files(names), byName);
    expect(outlined).toHaveLength(10_000);
    expect(new Set(outlined.map((row) => row.file.name)).size).toBe(10_000);
    expect(Math.max(...outlined.map((row) => row.level))).toBe(3);
    expect(outlinePages(tree(family, names.slice(0, 100)), files(names), byName)).toHaveLength(100);
  });
});
