/**
 * Sub-pages: which board is filed under which, as in a notebook's page list.
 *
 * The files stay flat in the workspace folder. The hierarchy is kept beside
 * them, in one small file the backend stores (see `readPages` in
 * workspace.ts); this module is that file's model. It knows file names and
 * nothing else: not where the tree is stored, not how it is shown. Siblings
 * have no order of their own, the sidebar sorts them like everything else, so
 * all there is to store is each sub-page's parent.
 *
 * A tree read from disk can say anything: name files that are gone, go round
 * in a circle, nest without end. Every function here returns for any tree,
 * without recursion, and `settlePages` turns any tree into a valid one for the
 * files that exist. Trees are never changed in place: a function that has
 * nothing to change returns the tree it was given, so callers can tell by
 * comparing references.
 */

/** A board without a parent is level 1; this is the deepest a sub-page can be. */
export const MAX_PAGE_LEVEL = 4;

/** Format of the stored file; a file with another version is not read. */
const PAGES_VERSION = 1;

export interface PageTree {
  /** Parent of every sub-page, by file name. A board that is not a key here is at level 1. */
  readonly parents: Readonly<Record<string, string>>;
  /** Parents whose sub-pages are folded away in the sidebar. */
  readonly collapsed: readonly string[];
}

/** A workspace in which no board is a sub-page. */
export const NO_PAGES: PageTree = Object.freeze({ parents: Object.freeze({}), collapsed: Object.freeze([]) });

export type MoveVerdict = 'ok' | 'same' | 'self' | 'cycle' | 'too-deep';

/** One line of the sidebar's outline. */
export interface PageRow<T> {
  file: T;
  /** 1 for a top-level board, up to `MAX_PAGE_LEVEL`. */
  level: number;
  parent: string | null;
  hasChildren: boolean;
  /** Whether its sub-pages are folded away. The stored choice: unchanged by `expandAll`. */
  collapsed: boolean;
}

// ------------------------------------------------------------------ storage

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads the stored tree. Never throws: text that is missing, damaged, of
 * another version or of the wrong shape gives `NO_PAGES`, and entries that are
 * not names are skipped. What the names refer to is not checked here; that is
 * `settlePages`.
 */
export function parsePages(json: string | null): PageTree {
  if (json === null) return NO_PAGES;
  let stored: unknown;
  try {
    stored = JSON.parse(json);
  } catch {
    return NO_PAGES;
  }
  if (!isRecord(stored) || stored.version !== PAGES_VERSION) return NO_PAGES;
  const { parents = {}, collapsed = [] } = stored;
  if (!isRecord(parents) || !Array.isArray(collapsed)) return NO_PAGES;
  const entries = Object.entries(parents).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  const folded = collapsed.filter((name): name is string => typeof name === 'string');
  if (entries.length === 0 && folded.length === 0) return NO_PAGES;
  return { parents: Object.fromEntries(entries), collapsed: folded };
}

/**
 * The tree as the text to store. Names are sorted, so two trees that say the
 * same give the same text, and one entry per line, so the file can be read,
 * compared and merged by hand.
 */
export function serializePages(tree: PageTree): string {
  const parents = Object.fromEntries(
    Object.keys(tree.parents)
      .sort()
      .map((child) => [child, tree.parents[child]]),
  );
  const collapsed = [...new Set(tree.collapsed)].sort();
  return `${JSON.stringify({ version: PAGES_VERSION, parents, collapsed }, null, 2)}\n`;
}

/** Whether two trees say the same, whatever order they say it in. */
export function samePages(a: PageTree, b: PageTree): boolean {
  if (a === b) return true;
  const children = Object.keys(a.parents);
  if (children.length !== Object.keys(b.parents).length) return false;
  if (!children.every((child) => parentOf(b, child) === a.parents[child])) return false;
  const folded = new Set(a.collapsed);
  return folded.size === new Set(b.collapsed).size && b.collapsed.every((name) => folded.has(name));
}

// ------------------------------------------------------------------ reading

/** The board `name` is a sub-page of, or `null` for a top-level board. */
export function parentOf(tree: PageTree, name: string): string | null {
  // Not a plain lookup: `constructor` is not a sub-page of anything.
  return Object.hasOwn(tree.parents, name) ? tree.parents[name] : null;
}

/** The boards `name` is filed under, nearest first. Stops where a damaged tree goes round in a circle. */
export function ancestorsOf(tree: PageTree, name: string): string[] {
  const ancestors: string[] = [];
  const seen = new Set([name]);
  for (let above = parentOf(tree, name); above !== null && !seen.has(above); above = parentOf(tree, above)) {
    seen.add(above);
    ancestors.push(above);
  }
  return ancestors;
}

/** 1 for a top-level board, 2 for its sub-pages, and so on. */
export function levelOf(tree: PageTree, name: string): number {
  return ancestorsOf(tree, name).length + 1;
}

/**
 * Sub-pages of `parent` among `names`, in the order of `names`; with `null`,
 * the top-level boards. For the whole outline use `outlinePages`, which also
 * copes with a tree that does not fit the files.
 */
export function childrenOf(tree: PageTree, parent: string | null, names: readonly string[]): string[] {
  return names.filter((name) => name !== parent && parentOf(tree, name) === parent);
}

/** What looking down a tree takes, worked out once for the tree rather than once for every question. */
interface PageIndex {
  /** The sub-pages of every board that has some. A board named as its own parent is not one of them. */
  readonly children: ReadonlyMap<string, readonly string[]>;
  /** `depthBelow` of the boards asked about so far. */
  readonly depths: Map<string, number>;
}

/**
 * The index of every tree that has been asked about. A tree is never changed
 * in place, so its index stays right for as long as the tree is around, and
 * is let go with it. This is what makes it cheap to ask about every row of the
 * sidebar in turn: the questions that look down the tree (`hasChildren`,
 * `depthBelow`, `canMovePage`) take one pass over a tree the first time, and
 * after that only as long as the answer is deep.
 */
const indexes = new WeakMap<PageTree, PageIndex>();

function indexOf(tree: PageTree): PageIndex {
  const known = indexes.get(tree);
  if (known) return known;
  const children = new Map<string, string[]>();
  for (const [child, parent] of Object.entries(tree.parents)) {
    if (child === parent) continue;
    const siblings = children.get(parent);
    if (siblings) siblings.push(child);
    else children.set(parent, [child]);
  }
  const index: PageIndex = { children, depths: new Map() };
  indexes.set(tree, index);
  return index;
}

export function hasChildren(tree: PageTree, name: string): boolean {
  return indexOf(tree).children.has(name);
}

/** How many levels of sub-pages `name` has under it: 0 for a board without sub-pages. */
export function depthBelow(tree: PageTree, name: string): number {
  const { children, depths } = indexOf(tree);
  if (!children.has(name)) return 0;
  const known = depths.get(name);
  if (known !== undefined) return known;
  const seen = new Set([name]);
  let depth = 0;
  // One generation at a time. `seen` ends a circle in a damaged tree.
  for (let generation = [name]; ; depth++) {
    const next: string[] = [];
    for (const page of generation) {
      for (const child of children.get(page) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        next.push(child);
      }
    }
    if (next.length === 0) break;
    generation = next;
  }
  depths.set(name, depth);
  return depth;
}

// ----------------------------------------------------------------- changing

/** `collapsed` without duplicates and without names that have no sub-pages; the same array if it was fine. */
function pruneCollapsed(collapsed: readonly string[], parents: Readonly<Record<string, string>>): readonly string[] {
  const withChildren = new Set(Object.values(parents));
  const kept = [...new Set(collapsed)].filter((name) => withChildren.has(name));
  return kept.length === collapsed.length ? collapsed : kept;
}

/**
 * Whether `name` may become a sub-page of `parent` (`null`: a top-level
 * board). `same` means it already is; the other refusals say why not. Its
 * sub-pages move with it, so they count towards the depth.
 */
export function canMovePage(tree: PageTree, name: string, parent: string | null): MoveVerdict {
  if (parent === name) return 'self';
  if (parentOf(tree, name) === parent) return 'same';
  // Up to the top is always possible: nothing gets deeper.
  if (parent === null) return 'ok';
  const above = ancestorsOf(tree, parent);
  if (above.includes(name)) return 'cycle';
  const level = above.length + 2;
  return level + depthBelow(tree, name) > MAX_PAGE_LEVEL ? 'too-deep' : 'ok';
}

/** Files `name` under `parent`, with its sub-pages. Only for a move `canMovePage` calls `ok`. */
export function movePage(tree: PageTree, name: string, parent: string | null): PageTree {
  if (parentOf(tree, name) === parent) return tree;
  const entries = Object.entries(tree.parents).filter(([child]) => child !== name);
  if (parent !== null) entries.push([name, parent]);
  const parents = Object.fromEntries(entries);
  return { parents, collapsed: pruneCollapsed(tree.collapsed, parents) };
}

/** Takes `name` out of the tree, as when its file is deleted: its sub-pages move up to its parent. */
export function removePage(tree: PageTree, name: string): PageTree {
  const recorded = parentOf(tree, name);
  const above = recorded === name ? null : recorded;
  let changed = recorded !== null;
  const entries: [string, string][] = [];
  for (const [child, parent] of Object.entries(tree.parents)) {
    if (child === name) continue;
    if (parent !== name) {
      entries.push([child, parent]);
      continue;
    }
    changed = true;
    // In a circle the parent to move up to can be the sub-page itself.
    if (above !== null && above !== child) entries.push([child, above]);
  }
  if (!changed && !tree.collapsed.includes(name)) return tree;
  const parents = changed ? Object.fromEntries(entries) : tree.parents;
  return { parents, collapsed: pruneCollapsed(tree.collapsed, parents) };
}

/** Follows a file that was renamed: it keeps its parent, its sub-pages and whether it is folded. */
export function renamePage(tree: PageTree, from: string, to: string): PageTree {
  if (from === to) return tree;
  // Whatever was recorded under the new name belonged to a file that no longer exists.
  const cleared = removePage(tree, to);
  const mentioned = Object.entries(cleared.parents).some(([child, parent]) => child === from || parent === from);
  if (!mentioned && !cleared.collapsed.includes(from)) return cleared;
  const renamed = (name: string) => (name === from ? to : name);
  return {
    parents: Object.fromEntries(Object.entries(cleared.parents).map(([child, parent]) => [renamed(child), renamed(parent)])),
    collapsed: cleared.collapsed.map(renamed),
  };
}

/** Folds or unfolds the sub-pages of `name`. A board without sub-pages has nothing to fold. */
export function setPageCollapsed(tree: PageTree, name: string, collapsed: boolean): PageTree {
  if (collapsed === tree.collapsed.includes(name)) return tree;
  if (collapsed && !hasChildren(tree, name)) return tree;
  return { parents: tree.parents, collapsed: collapsed ? [...tree.collapsed, name] : tree.collapsed.filter((other) => other !== name) };
}

// ------------------------------------------------------------------ merging

/**
 * Brings together two trees that were both made from `base`, by two windows
 * on one folder: what `mine` changed about a board (which board it is a
 * sub-page of, whether it is folded) stays as `mine` has it, and everything
 * else is as `theirs` has it. Returns `theirs` itself when `mine` adds
 * nothing to it. What comes out need not be valid, since two changes can
 * make a circle between them: it is settled like any tree that is read.
 */
export function mergePages(base: PageTree, theirs: PageTree, mine: PageTree): PageTree {
  const parents: Record<string, string> = { ...theirs.parents };
  for (const child of new Set([...Object.keys(base.parents), ...Object.keys(mine.parents)])) {
    const parent = parentOf(mine, child);
    if (parent === parentOf(base, child)) continue;
    if (parent === null) delete parents[child];
    else parents[child] = parent;
  }
  const folded = new Set(theirs.collapsed);
  const before = new Set(base.collapsed);
  const after = new Set(mine.collapsed);
  for (const name of after) if (!before.has(name)) folded.add(name);
  for (const name of before) if (!after.has(name)) folded.delete(name);
  const merged: PageTree = { parents, collapsed: [...folded] };
  return samePages(merged, theirs) ? theirs : merged;
}

// ----------------------------------------------------------------- settling

/**
 * Makes a tree valid for exactly the files called `names`:
 *
 * - an entry whose file is gone is dropped, and its sub-pages move up to the
 *   nearest ancestor that still has a file;
 * - where following the parents comes back to a board already passed, the
 *   board that closes the circle loses its parent;
 * - a board deeper than `MAX_PAGE_LEVEL` moves up until it fits;
 * - `collapsed` keeps only boards that have sub-pages.
 *
 * Returns the tree it was given when that was valid already. Names are
 * compared exactly: the workspace never lists two that differ only in case.
 */
export function settlePages(tree: PageTree, names: readonly string[]): PageTree {
  const present = new Set(names);

  // For a name without a file: the nearest name above it that has one.
  const nearest = new Map<string, string | null>();
  const presentFrom = (start: string): string | null => {
    const passed: string[] = [];
    let found: string | null = null;
    for (let at: string | null = start; at !== null; at = parentOf(tree, at)) {
      if (present.has(at)) {
        found = at;
        break;
      }
      // Worked out before, or passed on this very walk: a circle of names without files leads nowhere.
      if (nearest.has(at)) {
        found = nearest.get(at) ?? null;
        break;
      }
      nearest.set(at, null);
      passed.push(at);
    }
    for (const name of passed) nearest.set(name, found);
    return found;
  };

  /** Parent of every sub-page, among the files that exist. */
  const up = new Map<string, string>();
  for (const name of present) {
    const recorded = parentOf(tree, name);
    const parent = recorded === null ? null : presentFrom(recorded);
    if (parent !== null) up.set(name, parent);
  }

  const level = new Map<string, number>();
  for (const start of [...up.keys()]) {
    // Climb to a board whose level is known, then come back down handing out levels.
    const path: string[] = [];
    const onPath = new Set<string>();
    for (let at = start; !level.has(at); ) {
      path.push(at);
      onPath.add(at);
      const parent = up.get(at);
      if (parent === undefined) break;
      if (onPath.has(parent)) {
        up.delete(at);
        break;
      }
      at = parent;
    }
    for (const page of path.reverse()) {
      const parent = up.get(page);
      const above = parent === undefined ? 0 : (level.get(parent) ?? 0);
      if (parent === undefined || above < MAX_PAGE_LEVEL) {
        level.set(page, above + 1);
        continue;
      }
      // No room under its parent: it becomes that board's sibling.
      const grandparent = up.get(parent);
      if (grandparent === undefined) up.delete(page);
      else up.set(page, grandparent);
      level.set(page, above);
    }
  }

  const before = Object.keys(tree.parents);
  const unchanged = before.length === up.size && before.every((child) => up.get(child) === tree.parents[child]);
  const parents = unchanged ? tree.parents : Object.fromEntries(up);
  const collapsed = pruneCollapsed(tree.collapsed, parents);
  return parents === tree.parents && collapsed === tree.collapsed ? tree : { parents, collapsed };
}

// ------------------------------------------------------------------ outline

/**
 * The rows the sidebar shows: every board followed by its sub-pages, siblings
 * in the order of `compare`. The sub-pages of a collapsed board are left out
 * unless `expandAll` is set (a search, say, looks inside folded boards too).
 *
 * The tree need not fit the files: it is settled against them first, so with
 * nothing collapsed every file is exactly one row, whatever the tree says,
 * and even if two of the files should have the same name.
 */
export function outlinePages<T extends { readonly name: string }>(
  tree: PageTree,
  files: readonly T[],
  compare: (a: T, b: T) => number,
  options: { expandAll?: boolean } = {},
): PageRow<T>[] {
  const valid = settlePages(
    tree,
    files.map((file) => file.name),
  );
  const folded = new Set(valid.collapsed);
  const top: T[] = [];
  const below = new Map<string, T[]>();
  for (const file of files) {
    const parent = parentOf(valid, file.name);
    const siblings = parent === null ? top : below.get(parent);
    if (siblings) siblings.push(file);
    else if (parent !== null) below.set(parent, [file]);
  }

  const rows: PageRow<T>[] = [];
  // Depth first without recursion: the rows still to come, the next one last.
  const pending: { file: T; level: number; parent: string | null }[] = [];
  const queue = (siblings: readonly T[], level: number, parent: string | null) => {
    const sorted = [...siblings].sort(compare);
    for (let i = sorted.length - 1; i >= 0; i--) pending.push({ file: sorted[i], level, parent });
  };
  queue(top, 1, null);
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { name } = next.file;
    const children = below.get(name);
    // Handed out once: were two files to share a name, the sub-pages go under the first and are not shown again under the second.
    below.delete(name);
    const collapsed = children !== undefined && folded.has(name);
    rows.push({ ...next, hasChildren: children !== undefined, collapsed });
    if (children && (options.expandAll || !collapsed)) queue(children, next.level + 1, name);
  }
  return rows;
}
