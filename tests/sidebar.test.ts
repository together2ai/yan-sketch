// @vitest-environment happy-dom
/**
 * The workspace sidebar, driven the way a user drives it: clicks, drags, keys
 * and typing against the real `Workspace` over a folder in memory. What is
 * checked is what the page shows and where the keyboard focus and the keys
 * end up.
 */

import { describe, expect, onTestFinished, test } from 'vitest';
import {
  MOD,
  OTHER_MOD,
  advance,
  breakStorage,
  carryOver,
  click,
  clipboard,
  compose,
  doubleClick,
  drag,
  dragRow,
  endComposition,
  keysReachingWindow,
  mount,
  mouseDown,
  mouseMove,
  mouseUp,
  pickUp,
  pointerOver,
  pressFocused,
  putDown,
  resizeWindow,
  scrolls,
  settle,
  sidebarOn,
  type,
  useFakeClock,
  watch,
  windowBlur,
  type Stage,
} from './sidebar.helpers';

useFakeClock();

/** Eight drawings, enough for the search box to show by itself. Newest first. */
const MANY: [string, number][] = [
  ['草图', 0],
  ['流程图', 10],
  ['草稿 2', 20],
  ['Notes', 30],
  ['草稿 10', 40],
  ['架构', 50],
  ['notes 旧', 60],
  ['计划', 70],
];

/**
 * A notebook: 甲 has the sub-pages 乙 and 丁, 乙 has 丙, and 戊 stands alone.
 * At every level the newest comes first, and 甲 is the one that opens.
 */
const BOOK: [string, number][] = [
  ['甲', 0],
  ['乙', 10],
  ['丙', 20],
  ['丁', 30],
  ['戊', 40],
];
const NESTED = { 乙: '甲', 丙: '乙', 丁: '甲' };
/** How the list shows it. */
const BOOK_OUTLINE = ['▾ 甲', '  ▾ 乙', '    丙', '  丁', '戊'];

/** Four boards one inside the other, which is as deep as the outline goes, and a fifth beside them. */
const DEEP: [string, number][] = [
  ['a', 0],
  ['b', 1],
  ['c', 2],
  ['d', 3],
  ['e', 4],
];
const CHAIN = { b: 'a', c: 'b', d: 'c' };
const DEEP_OUTLINE = ['▾ a', '  ▾ b', '    ▾ c', '      d', 'e'];

const box = (left: number, bottom: number) => ({ left, bottom }) as DOMRect;
/** Asks for a row's menu, as a right click on it does. */
const rightClick = (row: Element) => void row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
/** Where the list scrolls, and what is under the pointer below its last row. */
const bodyOf = (stage: Stage) => stage.el.querySelector<HTMLElement>('.sidebar-body')!;
/**
 * Makes the list a long one, and returns where it scrolls. happy-dom lays
 * nothing out: that is 400 pixels high, as wide as the sidebar, and shows a
 * quarter of the rows.
 */
const scrolling = (stage: Stage) => {
  const body = bodyOf(stage);
  body.getBoundingClientRect = () => ({ left: 0, right: 248, top: 100, bottom: 500 }) as DOMRect;
  Object.defineProperty(body, 'scrollHeight', { value: 1600 });
  Object.defineProperty(body, 'clientHeight', { value: 400 });
  return body;
};

/** Where the sidebar keeps its width between launches. */
const WIDTH_KEY = 'inkboard:sidebar:v1';
/** What is kept there, or `null` for nothing. */
const remembered = (): unknown => JSON.parse(localStorage.getItem(WIDTH_KEY) ?? 'null');
/** What the sidebar's edge says of itself: the narrowest it can be, how wide it is, the widest. */
const says = (edge: Element) => ['aria-valuemin', 'aria-valuenow', 'aria-valuemax'].map((name) => edge.getAttribute(name));

describe('the list', () => {
  test('most recently modified first by default, names breaking ties', async () => {
    const stage = await mount({ files: [['乙', 5], ['丙', 0], ['甲', 5], ['丁', 90]] });
    expect(stage.sidebar.sort).toBe('recent');
    expect(stage.names()).toEqual(['丙', '甲', '乙', '丁']);
  });

  test('by name in natural order when asked', async () => {
    const stage = await mount({ sort: 'name', files: [['Board 10', 0], ['board 2', 1], ['cat', 2], ['Alpha', 3], ['board 1', 4]] });
    expect(stage.sidebar.sort).toBe('name');
    // Numbers by value, case ignored.
    expect(stage.names()).toEqual(['Alpha', 'board 1', 'board 2', 'Board 10', 'cat']);

    const chinese = await mount({ sort: 'name', files: [['图 10', 0], ['图 2', 1], ['图 1', 2]] });
    expect(chinese.names()).toEqual(['图 1', '图 2', '图 10']);
  });

  test('marks the open drawing, and the keyboard cursor apart from it', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9]] });
    expect(stage.current).toBe('甲');
    expect(stage.cursor).toBe('甲');

    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('ArrowDown');
    pressFocused('ArrowDown');
    expect(stage.cursor).toBe('丙');
    expect(stage.current).toBe('甲');
    expect(stage.list.getAttribute('aria-activedescendant')).toBe(stage.row('丙').id);

    pressFocused('Home');
    expect(stage.cursor).toBe('甲');
    pressFocused('End');
    expect(stage.cursor).toBe('丙');
    pressFocused('ArrowUp');
    expect(stage.cursor).toBe('乙');
  });

  test('the cursor follows the drawing that gets opened', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    click(stage.el.querySelector('[aria-label="新建画板"]')!);
    await settle();
    expect(stage.current).toBe('未命名画板');
    expect(stage.cursor).toBe('未命名画板');
  });

  test('says how long ago each drawing changed, and keeps that up to date', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 59], ['丙', 60 * 5], ['丁', 60 * 24 * 3], ['戊', 60 * 24 * 30]] });
    const times = () => stage.rows().map((row) => row.querySelector('.file-time')!.textContent);
    // From a week on, the date (which day it is depends on the time zone).
    const date = expect.stringMatching(/^2026\/1\/(30|31)$/);
    expect(times()).toEqual(['刚刚', '59 分钟前', '5 小时前', '3 天前', date]);
    // The exact time is in the tooltip, under the full name.
    expect(stage.row('戊').title).toMatch(/^戊\n修改于 2026年1月(30|31)日 \d\d:\d\d$/);

    const rows = stage.rows();
    await advance(60_000);
    expect(times()).toEqual(['1 分钟前', '1 小时前', '5 小时前', '3 天前', date]);
    expect(stage.rows().every((row, index) => row === rows[index])).toBe(true);
  });

  test('a file whose time is not a date is listed all the same', async () => {
    const stage = await mount({ files: [['甲', 0], ['坏', Number.NaN], ['乙', 5]] });
    expect(stage.names().sort()).toEqual(['乙', '坏', '甲']);
    expect(stage.row('坏').querySelector('.file-time')!.textContent).toBe('');
  });

  test('a hidden sidebar lets the time pass, and catches up when it is shown again', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    stage.sidebar.toggle();
    const changes = watch(stage.el);
    await advance(5 * 60_000);
    expect(changes.count()).toBe(0);
    stage.sidebar.toggle();
    expect(stage.row('甲').querySelector('.file-time')!.textContent).toBe('5 分钟前');
  });

  test('comes before the floating controls in tab order', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    expect([...stage.root.children]).toEqual([stage.el, stage.ui]);
  });

  test('is a listbox of options that the search box controls', async () => {
    const stage = await mount({ files: MANY });
    expect(stage.el.getAttribute('aria-label')).toBe('工作区');
    expect(stage.list.getAttribute('aria-label')).toBe('画板');
    expect(stage.rows()).toHaveLength(8);
    expect(stage.search.getAttribute('role')).toBe('combobox');
    expect(stage.search.getAttribute('aria-label')).toBe('搜索画板');
    expect(stage.search.placeholder).toBe('搜索画板');
    expect(stage.search.getAttribute('aria-controls')).toBe(stage.list.id);
    expect(stage.search.getAttribute('aria-expanded')).toBe('true');
    // Options hold nothing a screen reader or the Tab key would stop at.
    for (const row of stage.rows()) {
      const more = row.querySelector('button')!;
      expect(more.getAttribute('aria-hidden')).toBe('true');
      expect(more.tabIndex).toBe(-1);
    }
    for (const button of stage.list.querySelectorAll('button')) {
      expect(button.getAttribute('aria-hidden')).toBe('true');
      expect(button.tabIndex).toBe(-1);
    }
  });
});

describe('picking a drawing', () => {
  test('a click opens it and leaves the keyboard with the canvas', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.list.focus();
    click(stage.row('乙'));
    await settle();
    expect(stage.current).toBe('乙');
    expect(stage.cursor).toBe('乙');
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('Enter in the list opens the cursor row and leaves the keyboard with the canvas', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('Enter');
    await settle();
    expect(stage.current).toBe('乙');
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('Space does not open: it is the canvas pan key, pressed by habit', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const keys = keysReachingWindow();
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused(' ');
    await settle();
    expect(stage.current).toBe('甲');
    expect(keys).toEqual([]);
  });

  test('no click in the sidebar takes the keyboard, except into a text field', async () => {
    const stage = await mount({ files: MANY });
    const targets = [
      stage.row('流程图'),
      stage.list,
      stage.el.querySelector('.sidebar-body')!,
      stage.el,
      stage.folderButton,
      stage.el.querySelector('[aria-label="新建画板"]')!,
      stage.row('流程图').querySelector('.file-more')!,
      stage.footer,
    ];
    for (const target of targets) {
      expect(mouseDown(target).defaultPrevented).toBe(true);
      expect(stage.focusOnCanvas).toBe(true);
    }
    expect(mouseDown(stage.search).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(stage.search);
  });
});

describe('search and quick open', () => {
  test('the search box shows by itself from eight drawings on', async () => {
    expect((await mount({ files: MANY })).search.hidden).toBe(false);
    expect((await mount({ files: MANY.slice(0, 7) })).search.hidden).toBe(true);
  });

  test('filters by name, ignoring case, with the cursor on the best match', async () => {
    const stage = await mount({ files: MANY });
    click(stage.row('notes 旧'));
    await settle();

    type(stage.search, ' NOTES ');
    expect(stage.names()).toEqual(['Notes', 'notes 旧']);
    // The top match, even though the open drawing matches too.
    expect(stage.cursor).toBe('Notes');
    expect(stage.search.getAttribute('aria-activedescendant')).toBe(stage.row('Notes').id);

    type(stage.search, '草');
    expect(stage.names()).toEqual(['草图', '草稿 2', '草稿 10']);
    expect(stage.cursor).toBe('草图');

    // Without a query the cursor is back on the open drawing, wherever that is.
    type(stage.search, '');
    expect(stage.rows()).toHaveLength(8);
    expect(stage.cursor).toBe('notes 旧');
  });

  test('says which text matched nothing', async () => {
    const stage = await mount({ files: MANY });
    type(stage.search, '不存在');
    expect(stage.rows()).toEqual([]);
    expect(stage.list.hidden).toBe(true);
    expect(stage.search.getAttribute('aria-expanded')).toBe('false');
    expect(stage.note).toBe('没有名称包含“不存在”的画板');
    type(stage.search, '');
    expect(stage.note).toBe('');
    expect(stage.rows()).toHaveLength(8);
  });

  test('arrows move the cursor from the search box, Enter opens, and the query is gone', async () => {
    const stage = await mount({ files: MANY });
    const keys = keysReachingWindow();
    stage.search.focus();
    type(stage.search, '草');
    expect(pressFocused('ArrowDown').defaultPrevented).toBe(true);
    pressFocused('ArrowDown');
    pressFocused('ArrowDown');
    expect(stage.cursor).toBe('草稿 10');
    pressFocused('ArrowUp');
    expect(stage.cursor).toBe('草稿 2');
    expect(document.activeElement).toBe(stage.search);
    expect(stage.search.getAttribute('aria-activedescendant')).toBe(stage.row('草稿 2').id);

    pressFocused('Enter');
    await settle();
    expect(stage.current).toBe('草稿 2');
    expect(stage.search.value).toBe('');
    expect(stage.rows()).toHaveLength(8);
    expect(stage.focusOnCanvas).toBe(true);
    expect(keys).toEqual([]);
  });

  test('a click on a result clears the query and takes the keyboard out of the search box', async () => {
    const stage = await mount({ files: MANY });
    stage.search.focus();
    type(stage.search, '流程');
    click(stage.row('流程图'));
    await settle();
    expect(stage.current).toBe('流程图');
    expect(stage.search.value).toBe('');
    expect(stage.rows()).toHaveLength(8);
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('Escape clears the query first, then returns to the canvas', async () => {
    const stage = await mount({ files: MANY });
    const keys = keysReachingWindow();
    stage.search.focus();
    type(stage.search, '草');

    expect(pressFocused('Escape').defaultPrevented).toBe(true);
    expect(stage.search.value).toBe('');
    expect(stage.rows()).toHaveLength(8);
    expect(document.activeElement).toBe(stage.search);

    pressFocused('Escape');
    expect(stage.focusOnCanvas).toBe(true);
    // Neither reached the canvas, where Escape drops the selection.
    expect(keys).toEqual([]);
  });

  test('quick open works with few drawings: the box appears, takes the keyboard, and goes away again', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9]] });
    expect(stage.search.hidden).toBe(true);

    stage.sidebar.focusSearch();
    expect(stage.search.hidden).toBe(false);
    expect(document.activeElement).toBe(stage.search);
    expect(stage.cursor).toBe('甲');

    type(stage.search, '乙');
    pressFocused('Enter');
    await settle();
    expect(stage.current).toBe('乙');
    expect(stage.focusOnCanvas).toBe(true);
    expect(stage.search.hidden).toBe(true);
  });

  test('quick open selects what is already in the box', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.focusSearch();
    type(stage.search, '乙');
    stage.search.blur();
    // A box with a query in it stays, focused or not.
    expect(stage.search.hidden).toBe(false);

    stage.sidebar.focusSearch();
    expect(document.activeElement).toBe(stage.search);
    expect([stage.search.selectionStart, stage.search.selectionEnd]).toEqual([0, 1]);

    pressFocused('Escape');
    pressFocused('Escape');
    expect(stage.search.hidden).toBe(true);
    expect(stage.names()).toEqual(['甲', '乙']);
  });

  test('text still being composed by an input method neither filters nor moves the cursor', async () => {
    const stage = await mount({ files: MANY });
    const keys = keysReachingWindow();
    stage.search.focus();
    compose(stage.search, 'cao');
    expect(stage.rows()).toHaveLength(8);
    // Arrows, Enter and Escape choose among the input method's candidates.
    pressFocused('ArrowDown', { isComposing: true });
    pressFocused('Enter', { isComposing: true });
    pressFocused('Escape', { isComposing: true });
    pressFocused('Enter', { keyCode: 229 });
    await settle();
    expect(stage.cursor).toBe('草图');
    expect(stage.current).toBe('草图');
    expect(stage.search.value).toBe('cao');
    expect(document.activeElement).toBe(stage.search);
    expect(keys).toEqual([]);

    endComposition(stage.search, '草');
    expect(stage.names()).toEqual(['草图', '草稿 2', '草稿 10']);
  });

  test('making a new drawing ends the search: it is listed, and the keyboard is back with the canvas', async () => {
    const stage = await mount({ files: MANY });
    stage.sidebar.focusSearch();
    type(stage.search, '草');
    click(stage.el.querySelector('[aria-label="新建画板"]')!);
    await settle();
    // Not left typing into the search box, with the new drawing filtered out of the list.
    expect(stage.focusOnCanvas).toBe(true);
    expect(stage.search.value).toBe('');
    expect(stage.rows()).toHaveLength(9);
    expect(stage.current).toBe('未命名画板');

    // With few drawings the box goes away again as well.
    const few = await mount({ files: [['甲', 0], ['乙', 5]] });
    few.sidebar.focusSearch();
    click(few.el.querySelector('[aria-label="新建画板"]')!);
    await settle();
    expect(few.focusOnCanvas).toBe(true);
    expect(few.search.hidden).toBe(true);

    // And with none, where the new drawing is the first to be open.
    const none = await mount();
    none.sidebar.focusSearch();
    click(none.el.querySelector('[aria-label="新建画板"]')!);
    await settle();
    expect(none.current).toBe('未命名画板');
    expect(none.focusOnCanvas).toBe(true);
  });

  test('a drawing opened by the app ends a search left in the box', async () => {
    const stage = await mount({ files: MANY });
    type(stage.search, '草');
    // ⌘N from the native menu, an import: the sidebar only sees the workspace change.
    void stage.ws.add('导入的', '[]');
    await settle();
    expect(stage.search.value).toBe('');
    expect(stage.rows()).toHaveLength(9);
    expect(stage.current).toBe('导入的');
    expect(stage.cursor).toBe('导入的');
  });

  test('a search goes on while the open drawing only gets a name', async () => {
    // Nothing is open yet. The first stroke makes a file, a moment later.
    const unnamed = await mount();
    unnamed.editor.draw();
    unnamed.sidebar.focusSearch();
    type(unnamed.search, '未');
    await advance(600);
    expect(unnamed.current).toBe('未命名画板');
    expect(document.activeElement).toBe(unnamed.search);
    expect(unnamed.search.value).toBe('未');

    // Renamed by a click from its name field into the search box.
    const stage = await mount({ files: MANY });
    stage.sidebar.renameCurrent();
    type(stage.nameField!, '封面');
    mouseDown(stage.search);
    type(stage.search, '流');
    await settle();
    expect(stage.ws.state.current).toBe('封面.inkboard');
    expect(document.activeElement).toBe(stage.search);
    expect(stage.names()).toEqual(['流程图']);
  });

  test('deleting drawings leaves the search to go on, also when the open one is among them', async () => {
    const stage = await mount({ files: MANY });
    stage.sidebar.focusSearch();
    type(stage.search, '草');
    for (const stem of ['草稿 10', '草图']) {
      stage.row(stem).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      stage.pick('删除');
      await settle();
    }
    // Another drawing is open in place of 草图; the matches are still being worked through.
    expect(stage.ws.state.current).toBe('流程图.inkboard');
    expect(stage.names()).toEqual(['草稿 2']);
    expect(stage.search.value).toBe('草');
  });

  test('the search box stays while its window is in the background', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.focusSearch();
    windowBlur(stage.search);
    expect(stage.search.hidden).toBe(false);
    // The focus really going elsewhere is another matter.
    stage.search.blur();
    expect(stage.search.hidden).toBe(true);
  });
});

describe('renaming', () => {
  test('F2 in the list edits the name in place; Enter renames and the keyboard stays in the list', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('F2');

    const field = stage.nameField!;
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('乙');
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 1]);
    expect(stage.row('乙').contains(field)).toBe(true);

    type(field, '  新名字 ');
    pressFocused('Enter');
    await settle();
    expect(stage.folder.renames).toEqual(['乙.inkboard -> 新名字']);
    expect(stage.names()).toEqual(['甲', '新名字']);
    expect(stage.nameField).toBeNull();
    expect(document.activeElement).toBe(stage.list);
    expect(stage.cursor).toBe('新名字');
    expect(stage.current).toBe('甲');
  });

  test('a double click renames, and afterwards the keyboard is back with the canvas', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    doubleClick(stage.row('甲'));
    type(stage.nameField!, '首页');
    pressFocused('Enter');
    await settle();
    expect(stage.names()).toEqual(['首页', '乙']);
    expect(stage.current).toBe('首页');
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('a slow double click is still one', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const row = stage.row('乙');
    click(row);
    // A system set for slow double clicks. Both clicks are on the same row,
    // so there is no doubt which one is meant.
    await advance(4000);
    mouseDown(row, { detail: 2 });
    mouseUp(row, { detail: 2 });
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
    expect(stage.nameField?.value).toBe('乙');
  });

  test('a double click on a list that moved may take most of a second', async () => {
    const stage = await mount({ files: MANY });
    stage.search.focus();
    type(stage.search, '计划');
    click(stage.row('计划'));
    await advance(900);
    const second = stage.row('草图');
    mouseDown(second, { detail: 2 });
    mouseUp(second, { detail: 2 });
    second.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
    expect(stage.nameField?.value).toBe('计划');
  });

  test('a double click renames the row it started on, even if the list moved under the pointer', async () => {
    const stage = await mount({ files: MANY });
    stage.search.focus();
    type(stage.search, '计划');
    // The first click opens the drawing and clears the query, so the second
    // lands on whatever row is under the pointer by then.
    doubleClick(stage.row('计划'), () => stage.row('草图'));
    await settle();
    expect(stage.nameField?.value).toBe('计划');
    expect(stage.current).toBe('计划');
  });

  test('renameCurrent edits the open drawing, also when the search hides it', async () => {
    const stage = await mount({ files: MANY });
    type(stage.search, '流程');
    stage.sidebar.renameCurrent();
    expect(stage.nameField?.value).toBe('草图');
    expect(stage.search.value).toBe('');
    type(stage.nameField!, '封面');
    pressFocused('Enter');
    await settle();
    expect(stage.current).toBe('封面');
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('renameCurrent does nothing when no drawing is open', async () => {
    const stage = await mount();
    stage.sidebar.renameCurrent();
    expect(stage.nameField).toBeNull();
  });

  test('says under the row why a name will not do, while it is typed', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    expect(stage.nameError).toBe('');
    expect(field.hasAttribute('aria-invalid')).toBe(false);

    type(field, 'a/b');
    expect(stage.nameError).toContain('名称不能包含');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    // The message is the field's description, and sits right under its row.
    expect(document.getElementById(field.getAttribute('aria-describedby')!)!.textContent).toBe(stage.nameError);
    expect(stage.row('甲').nextElementSibling!.textContent).toBe(stage.nameError);

    type(field, '');
    expect(stage.nameError).toBe('名称不能为空');
    // Enter does not go through with it, and the field stays to be corrected.
    pressFocused('Enter');
    await settle();
    expect(stage.folder.renames).toEqual([]);
    expect(stage.nameError).toBe('名称不能为空');
    expect(document.activeElement).toBe(field);

    type(field, 'ab');
    expect(stage.nameError).toBe('');
    expect(field.hasAttribute('aria-invalid')).toBe(false);
    expect(stage.toasts).toEqual([]);
    expect(document.querySelector('.toast')).toBeNull();
  });

  test('warns that a name is already used, whatever its case', async () => {
    const stage = await mount({ files: [['Plan', 0], ['notes', 5]] });
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('F2');
    const field = stage.nameField!;
    type(field, 'PLAN');
    expect(stage.nameError).toBe('已经有名为“PLAN”的画板');
    expect(field.getAttribute('aria-invalid')).toBe('true');

    // It is only a warning: Enter asks the folder. The folder says no in its
    // own words, and the field stays to be corrected.
    pressFocused('Enter');
    await settle();
    expect(stage.folder.renames).toEqual(['notes.inkboard -> PLAN']);
    expect(stage.names()).toEqual(['Plan', 'notes']);
    expect(stage.nameError).toBe('已经有名为“PLAN”的画板');
    expect(document.activeElement).toBe(field);

    type(field, 'plan b');
    expect(stage.nameError).toBe('');
    pressFocused('Enter');
    await settle();
    expect(stage.names()).toEqual(['Plan', 'plan b']);
  });

  test('a drawing may take its own name in another case', async () => {
    const stage = await mount({ files: [['Plan', 0], ['notes', 5]] });
    stage.sidebar.renameCurrent();
    type(stage.nameField!, 'PLAN');
    expect(stage.nameError).toBe('');
    pressFocused('Enter');
    await settle();
    expect(stage.names()).toEqual(['PLAN', 'notes']);
  });

  test('Enter with the name unchanged just closes the field', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('F2');
    pressFocused('Enter');
    await settle();
    expect(stage.nameField).toBeNull();
    expect(stage.folder.renames).toEqual([]);
    expect(document.activeElement).toBe(stage.list);
    // The Enter was the field's: it did not also open the cursor row.
    expect(stage.current).toBe('甲');
  });

  test('Escape cancels and gives the keyboard back to the list', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const keys = keysReachingWindow();
    stage.list.focus();
    pressFocused('F2');
    type(stage.nameField!, '别的');
    expect(pressFocused('Escape').defaultPrevented).toBe(true);
    await settle();
    expect(stage.nameField).toBeNull();
    expect(stage.folder.renames).toEqual([]);
    expect(stage.names()).toEqual(['甲', '乙']);
    expect(document.activeElement).toBe(stage.list);
    expect(keys).toEqual([]);
  });

  test('focus going elsewhere accepts a good name', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    type(stage.nameField!, '丙');
    stage.nameField!.blur();
    await settle();
    expect(stage.names()).toEqual(['丙', '乙']);
    expect(stage.nameField).toBeNull();
  });

  test('focus going elsewhere drops what cannot be a name', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    type(stage.nameField!, 'a/b');
    stage.nameField!.blur();
    await settle();
    expect(stage.folder.renames).toEqual([]);
    expect(stage.names()).toEqual(['甲', '乙']);
    expect(stage.nameField).toBeNull();
    expect(stage.nameError).toBe('');
    expect(document.querySelector('.toast')).toBeNull();
  });

  test('focus going elsewhere with a name in use: the folder says no, in a toast', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    type(stage.nameField!, '乙');
    stage.nameField!.blur();
    await settle();
    expect(stage.folder.renames).toEqual(['甲.inkboard -> 乙']);
    expect(stage.names()).toEqual(['甲', '乙']);
    expect(stage.nameField).toBeNull();
    expect(document.querySelector('.toast')?.textContent).toBe('已经有名为“乙”的画板');
  });

  test('a name the list wrongly believes to be in use is the folder’s to judge', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9]] });
    // Deleted by another program, and the list has not caught up.
    stage.folder.take('乙');
    stage.list.focus();
    pressFocused('F2');
    type(stage.nameField!, '乙');
    expect(stage.nameError).toBe('已经有名为“乙”的画板');
    pressFocused('Enter');
    await settle();
    expect(stage.folder.renames).toEqual(['甲.inkboard -> 乙']);
    expect(stage.nameField).toBeNull();
    expect(stage.current).toBe('乙');

    // Until the folder is read again the workspace lists the name twice. The
    // list has one row for it, which stays put, and one step of the cursor.
    expect(stage.names()).toEqual(['乙', '丙']);
    const changes = watch(stage.list);
    await advance(60_000);
    expect(changes.removed()).toEqual([]);
    pressFocused('ArrowDown');
    expect(stage.cursor).toBe('丙');
    await stage.ws.refresh();
    expect(stage.names()).toEqual(['乙', '丙']);
  });

  test('what the field says about the name follows the list', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    type(field, '乙');
    expect(stage.nameError).toBe('已经有名为“乙”的画板');

    // Another program frees the name, then takes the next one typed.
    stage.folder.take('乙');
    await stage.ws.refresh();
    expect(stage.nameError).toBe('');
    expect(field.hasAttribute('aria-invalid')).toBe(false);
    type(field, '丙');
    stage.folder.put('丙');
    await stage.ws.refresh();
    expect(stage.nameError).toBe('已经有名为“丙”的画板');
    expect(field.getAttribute('aria-invalid')).toBe('true');

    // Not while an input method is composing: that text is not judged.
    type(field, '新');
    compose(field, '丁');
    stage.folder.put('丁');
    await stage.ws.refresh();
    expect(stage.nameError).toBe('');
    endComposition(field, '丁');
    expect(stage.nameError).toBe('已经有名为“丁”的画板');
    // Committed text is judged again like any other.
    stage.folder.take('丁');
    await stage.ws.refresh();
    expect(stage.nameError).toBe('');
    expect(document.activeElement).toBe(field);
  });

  test('a click elsewhere in the sidebar accepts the name, and still does what it was for', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9]] });
    stage.sidebar.renameCurrent();
    type(stage.nameField!, '首页');
    const other = stage.row('丙');
    expect(mouseDown(other).defaultPrevented).toBe(true);
    await settle();
    expect(stage.names()).toEqual(['首页', '乙', '丙']);
    expect(stage.nameField).toBeNull();

    mouseUp(other);
    await settle();
    expect(stage.current).toBe('丙');
  });

  test('a click inside the name field is editing, not picking', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('F2');
    const field = stage.nameField!;
    doubleClick(field);
    await settle();
    expect(stage.nameField).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(stage.current).toBe('甲');

    // It keeps the system's own menu, for cut, copy and paste.
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(stage.menus).toEqual([]);
  });

  test('a click beside the name field, on its own row, only accepts the name', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('F2');
    type(stage.nameField!, '丙');
    click(stage.row('乙'));
    await settle();
    expect(stage.names()).toEqual(['甲', '丙']);
    // Nothing tried to open the drawing under the name it no longer has.
    expect(stage.toasts).toEqual([]);
    expect(stage.current).toBe('甲');
  });

  test('Enter that belongs to an input method does not rename', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const keys = keysReachingWindow();
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    // Half-typed text is not judged: what it spells so far may be a name in use.
    compose(field, '乙');
    expect(stage.nameError).toBe('');

    // While composing, and the Enter that confirms the candidate.
    pressFocused('Enter', { isComposing: true });
    pressFocused('Enter', { keyCode: 229 });
    pressFocused('Escape', { isComposing: true });
    await settle();
    expect(stage.folder.renames).toEqual([]);
    expect(stage.nameField).toBe(field);
    expect(keys).toEqual([]);

    // What the input method commits is judged at once.
    endComposition(field, '乙');
    expect(stage.nameError).toBe('已经有名为“乙”的画板');
    endComposition(field, '新');
    expect(stage.nameError).toBe('');
    pressFocused('Enter');
    await settle();
    expect(stage.names()).toEqual(['新', '乙']);
  });

  test('keys typed in the name field are nobody else’s', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const keys = keysReachingWindow();
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('F2');
    const field = stage.nameField!;
    for (const key of ['a', '1', ' ', 'Delete', 'Backspace', 'ArrowDown', 'ArrowUp', 'Home', 'F2']) {
      expect(pressFocused(key).defaultPrevented).toBe(false);
    }
    pressFocused('Backspace', MOD);
    pressFocused('a', MOD);
    pressFocused('F10', { shiftKey: true });
    await settle();
    // Not the list's: no row was trashed, no menu opened, the cursor stayed.
    expect(stage.questions).toEqual([]);
    expect(stage.menus).toEqual([]);
    expect(stage.nameField).toBe(field);
    // Not the canvas's either.
    expect(keys).toEqual([]);
  });

  test('a refusal by the folder is shown at the field when Enter was pressed', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.folder.renameFails = '磁盘是只读的';
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    type(field, '丙');
    pressFocused('Enter');
    await settle();
    expect(stage.nameError).toBe('磁盘是只读的');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field);
    expect(document.querySelector('.toast')).toBeNull();

    // It stays while the list changes around it: the name has not.
    stage.folder.put('戊');
    await stage.ws.refresh();
    expect(stage.nameError).toBe('磁盘是只读的');

    // Typing again clears what no longer applies.
    type(field, '丁');
    expect(stage.nameError).toBe('');
    expect(field.hasAttribute('aria-invalid')).toBe(false);
  });

  test('a refusal by the folder after the field closed is said in a toast', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.folder.renameFails = '磁盘是只读的';
    stage.sidebar.renameCurrent();
    type(stage.nameField!, '丙');
    stage.nameField!.blur();
    await settle();
    expect(stage.nameField).toBeNull();
    expect(stage.names()).toEqual(['甲', '乙']);
    expect(document.querySelector('.toast')?.textContent).toBe('磁盘是只读的');
  });

  test('the list keeps following the workspace while a name is being edited', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    type(field, '甲 改');
    stage.folder.put('丙', 0);
    await stage.ws.refresh();
    expect(stage.names()).toContain('丙');
    expect(stage.nameField).toBe(field);
    expect(field.value).toBe('甲 改');
    expect(document.activeElement).toBe(field);
  });

  test('the line that says why a name will not do stays under its row while the list changes', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    type(stage.nameField!, 'a/b');
    const said = stage.nameError;
    expect(said).toContain('名称不能包含');
    stage.folder.put('丙', 0);
    await stage.ws.refresh();
    await advance(60_000);
    expect(stage.nameError).toBe(said);
    expect(stage.row('甲').nextElementSibling!.textContent).toBe(said);
  });

  test('a window that loses the focus does not end the editing', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    // Off to another app for the title, before anything is typed...
    windowBlur(field);
    await settle();
    expect(stage.nameField).toBe(field);
    // ...and again with the name half typed.
    type(field, '甲 - ');
    windowBlur(field);
    await settle();
    expect(stage.folder.renames).toEqual([]);
    expect(stage.nameField).toBe(field);
    expect(document.activeElement).toBe(field);

    // The focus really going elsewhere still accepts the name.
    field.blur();
    await settle();
    expect(stage.folder.renames).toEqual(['甲.inkboard -> 甲 -']);
  });

  test('a double click that did not begin on a row renames nothing', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9]] });
    click(stage.row('丙'));
    await settle();
    // Later, a double click on a popup menu lying over the list. The first
    // click is the menu's, which goes away; the second lands on the row under it.
    stage.row('甲').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    doubleClick(stage.ui.querySelector('[role="menu"]')!, () => {
      stage.closeMenu();
      return stage.row('乙');
    });
    await settle();
    // Neither the row under the pointer nor the one clicked a while ago.
    expect(stage.nameField).toBeNull();
    expect(stage.current).toBe('丙');

    // The first click may also be one the page never saw, on a native menu:
    // then the click on a row that the list remembers is long past.
    const unseenFirstClickThenOn = (second: HTMLElement) => {
      mouseDown(second, { detail: 2 });
      mouseUp(second, { detail: 2 });
      second.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
    };
    click(stage.row('丙'));
    await advance(5 * 60_000);
    unseenFirstClickThenOn(stage.row('乙'));
    await settle();
    expect(stage.nameField).toBeNull();

    // Or it is a recent one that a double click has used already.
    doubleClick(stage.row('丙'));
    expect(stage.nameField?.value).toBe('丙');
    pressFocused('Escape');
    unseenFirstClickThenOn(stage.row('乙'));
    expect(stage.nameField).toBeNull();
  });

  test('while the folder is renaming, the field waits and asks for nothing twice', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const release = stage.folder.hold('rename');
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    type(field, '丙');
    pressFocused('Enter');
    expect(field.readOnly).toBe(true);
    pressFocused('Enter');
    pressFocused('Escape');
    mouseDown(stage.row('乙'));
    await settle();
    expect(stage.nameField).toBe(field);
    expect(stage.names()).toEqual(['甲', '乙']);

    release();
    await settle();
    expect(stage.folder.renames).toEqual(['甲.inkboard -> 丙']);
    expect(stage.names()).toEqual(['丙', '乙']);
    expect(stage.nameField).toBeNull();
    expect(document.querySelector('.toast')).toBeNull();
  });

  test('a refusal that arrives after the keyboard left the field is said in a toast', async () => {
    const stage = await mount({ files: MANY });
    stage.folder.renameFails = '磁盘是只读的';
    const release = stage.folder.hold('rename');
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    type(field, '封面');
    pressFocused('Enter');
    // The folder is slow, and the user goes on to search meanwhile.
    stage.search.focus();
    release();
    await settle();
    expect(stage.nameField).toBeNull();
    expect(field.readOnly).toBe(false);
    expect(stage.names()).toContain('草图');
    expect(document.querySelector('.toast')?.textContent).toBe('磁盘是只读的');
    expect(document.activeElement).toBe(stage.search);
  });

  test('renaming a row the cursor is not on leaves the cursor where it is', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9]] });
    stage.row('丙').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    stage.pick('重命名');
    type(stage.nameField!, '丁');
    pressFocused('Enter');
    await settle();
    expect(stage.names()).toEqual(['甲', '乙', '丁']);
    expect(stage.cursor).toBe('甲');
  });

  test('the row is in view while it is renamed, and followed to where its new name puts it', async () => {
    const files: [string, number][] = [];
    for (let n = 10; n < 40; n++) files.push([`b${n}`, n]);
    const stage = await mount({ sort: 'name', files });
    const scrolled = scrolls();
    stage.list.focus();
    pressFocused('End');
    scrolled.length = 0;
    pressFocused('F2');
    expect(scrolled).toEqual(['b39']);

    // Enter, and the row goes from the bottom of the list to the top.
    scrolled.length = 0;
    type(stage.nameField!, 'a-first');
    pressFocused('Enter');
    await settle();
    expect(stage.names()[0]).toBe('a-first');
    expect(stage.cursor).toBe('a-first');
    expect(scrolled).toEqual(['a-first']);

    // Accepted by a click elsewhere, the list stays put under the pointer.
    scrolled.length = 0;
    pressFocused('End');
    pressFocused('F2');
    scrolled.length = 0;
    type(stage.nameField!, 'a-second');
    mouseDown(stage.row('b20'));
    await settle();
    expect(stage.names()[1]).toBe('a-second');
    expect(scrolled).toEqual([]);

    // The same when the click leaves the name as it was.
    stage.list.focus();
    pressFocused('End');
    pressFocused('F2');
    scrolled.length = 0;
    mouseDown(stage.row('b20'));
    expect(stage.nameField).toBeNull();
    expect(scrolled).toEqual([]);
  });

  test('the reason a name will not do is brought into view when it appears', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    const scrolled = scrolls();
    type(stage.nameField!, 'a/b');
    expect(scrolled).toEqual(['file-rename-error']);
    // Not again for every further letter of the same mistake.
    type(stage.nameField!, 'a/bc');
    expect(scrolled).toEqual(['file-rename-error']);
    type(stage.nameField!, '');
    expect(scrolled).toEqual(['file-rename-error', 'file-rename-error']);
  });
});

describe('keeping the list still', () => {
  test('saving does not touch the rows', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5], ['丙', 9]] });
    const rows = stage.rows();
    const changes = watch(stage.el.querySelector('.sidebar-body')!);
    const release = stage.folder.hold('write');

    stage.editor.draw();
    expect(stage.footer.textContent).toBe('待保存');
    await advance(600);
    expect(stage.footer.textContent).toBe('正在保存…');
    // Status only: nothing at all happened to the list.
    expect(changes.count()).toBe(0);

    release();
    await settle();
    expect(stage.footer.textContent).toBe('已保存');
    // The saved file has a new time, shown by the same rows.
    expect(stage.row('甲').querySelector('.file-time')!.textContent).toBe('刚刚');
    expect(stage.rows().every((row, index) => row === rows[index])).toBe(true);
    expect(changes.removed()).toEqual([]);
  });

  test('re-reading an unchanged folder does not touch the rows', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5], ['丙', 9]] });
    const changes = watch(stage.el);
    await stage.ws.refresh();
    await stage.ws.refresh();
    expect(changes.count()).toBe(0);
  });

  test('a click survives the status changing between press and release', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5]] });
    const row = stage.row('乙');
    mouseDown(row);
    const release = stage.folder.hold('write');
    stage.editor.draw();
    await advance(600);
    expect(stage.footer.textContent).toBe('正在保存…');
    release();
    await settle();
    expect(stage.footer.textContent).toBe('已保存');

    // The row pressed is still the row on show, so the release makes a click.
    expect(stage.row('乙')).toBe(row);
    mouseUp(row);
    await settle();
    expect(stage.current).toBe('乙');
  });

  test('a save that changes the order moves the saved row only', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5], ['丙', 9]] });
    click(stage.row('丙'));
    await settle();
    // Opening writes nothing, so nothing moved yet.
    expect(stage.names()).toEqual(['甲', '乙', '丙']);

    const [first, second, third] = stage.rows();
    const changes = watch(stage.list);
    stage.editor.draw();
    await advance(600);
    expect(stage.names()).toEqual(['丙', '甲', '乙']);
    expect(stage.rows()).toEqual([third, first, second]);
    expect(changes.removed()).toEqual([third]);
  });

  test('a row that falls behind is the one moved, not the rows that pass it', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5], ['丙', 9]] });
    const [first, second, third] = stage.rows();
    const changes = watch(stage.list);
    // Another program saves the other two.
    await advance(1000);
    stage.folder.put('丙', 0);
    await advance(1000);
    stage.folder.put('乙', 0);
    await stage.ws.refresh();
    expect(stage.names()).toEqual(['乙', '丙', '甲']);
    expect(stage.rows()).toEqual([second, third, first]);
    expect(changes.removed()).toEqual([first]);
  });

  test('a row that changes place is the only one taken out, wherever the others are', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5], ['丙', 9]] });
    click(stage.row('乙'));
    await settle();
    // The open drawing is second of three. A press is on the third when the
    // save comes that swaps the first two.
    const third = stage.row('丙');
    const changes = watch(stage.list);
    mouseDown(third);
    stage.editor.draw();
    await advance(600);
    expect(stage.names()).toEqual(['乙', '甲', '丙']);
    expect(changes.removed()).toHaveLength(1);
    expect(changes.removed()).not.toContain(third);
    mouseUp(third);
    await settle();
    expect(stage.current).toBe('丙');
  });

  test('any reordering takes out as few rows as it can', async () => {
    const stems = ['a', 'b', 'c', 'd', 'e', 'f'];
    const orders = (items: string[]): string[][] =>
      items.length < 2 ? [items] : items.flatMap((item) => orders(items.filter((other) => other !== item)).map((rest) => [item, ...rest]));
    /** How many of `after` can stay where they are: the longest run of it that `before` has in the same order. */
    const canStay = (before: string[], after: string[]): number => {
      const best = after.map(() => 1);
      after.forEach((stem, index) => {
        for (let earlier = 0; earlier < index; earlier++) {
          if (before.indexOf(after[earlier]) < before.indexOf(stem)) best[index] = Math.max(best[index], best[earlier] + 1);
        }
      });
      return Math.max(...best);
    };

    const stage = await mount({ files: stems.map((stem, index) => [stem, index + 1]) });
    const rowOf = new Map(stage.rows().map((row) => [row.dataset.name, row]));
    const changes = watch(stage.list);
    // Another program saves them, to put them in every order in turn.
    for (const order of orders(stems)) {
      const before = stage.names();
      changes.reset();
      order.forEach((stem, index) => stage.folder.put(stem, index + 1));
      await stage.ws.refresh();
      expect(stage.names()).toEqual(order);
      expect(changes.removed()).toHaveLength(stems.length - canStay(before, order));
    }
    expect(stage.rows().every((row) => rowOf.get(row.dataset.name) === row)).toBe(true);
    expect(stage.list.children).toHaveLength(stems.length);
  });

  test('a save that makes it the most recent leaves alone the row whose name is being edited', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5], ['丙', 9]] });
    click(stage.row('丙'));
    await settle();
    // A stroke, and F2 before the save that follows it.
    stage.editor.draw();
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    type(field, '丙 的');
    const changes = watch(stage.list);
    await advance(600);
    expect(stage.footer.textContent).toBe('已保存');
    // The row stays where the user is typing, and the keyboard in its field.
    expect(stage.names()).toEqual(['甲', '乙', '丙']);
    expect(changes.removed()).toEqual([]);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('丙 的');
    expect(stage.folder.renames).toEqual([]);

    // It takes its place once the field is closed, here by Escape, and is
    // followed there.
    const scrolled = scrolls();
    pressFocused('Escape');
    expect(stage.folder.renames).toEqual([]);
    expect(stage.names()).toEqual(['丙', '甲', '乙']);
    expect(scrolled).toEqual(['丙']);

    // The same when Enter leaves the name as it was.
    stage.sidebar.renameCurrent();
    scrolled.length = 0;
    pressFocused('Enter');
    expect(stage.nameField).toBeNull();
    expect(scrolled).toEqual(['丙']);
  });

  test('whatever the other rows do, the one whose name is being edited is not taken out', async () => {
    const others = ['a', 'b', 'c', 'd'];
    const orders = (items: string[]): string[][] =>
      items.length < 2 ? [items] : items.flatMap((item) => orders(items.filter((other) => other !== item)).map((rest) => [item, ...rest]));
    const stage = await mount({ files: [['甲', 10], ...others.map((stem, index): [string, number] => [stem, 20 + index])] });
    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    type(field, 'a/b');
    const row = stage.row('甲');
    const changes = watch(stage.list);
    // Another program saves the others, to put them in every order, with
    // every number of them ahead of the row.
    for (const order of orders(others)) {
      for (let ahead = 0; ahead <= others.length; ahead++) {
        order.forEach((stem, index) => stage.folder.put(stem, index < ahead ? 1 + index : 11 + index));
        await stage.ws.refresh();
        expect(stage.names()).toEqual([...order.slice(0, ahead), '甲', ...order.slice(ahead)]);
        expect(row.nextElementSibling!.textContent).toBe(stage.nameError);
      }
    }
    expect(changes.removed()).not.toContain(row);
    expect(document.activeElement).toBe(field);
    expect(stage.nameError).toContain('名称不能包含');
  });

  test('changing the order keeps every row and puts each in its place', async () => {
    const files: [string, number][] = [['d', 0], ['b', 1], ['f', 2], ['a', 3], ['e', 4], ['c', 5]];
    const stage = await mount({ files });
    const rowOf = new Map(stage.rows().map((row) => [row.dataset.name, row]));
    for (const [order, names] of [
      ['name', ['a', 'b', 'c', 'd', 'e', 'f']],
      ['recent', ['d', 'b', 'f', 'a', 'e', 'c']],
    ] as const) {
      click(stage.folderButton);
      stage.pick(order === 'name' ? '名称' : '最近修改');
      expect(stage.names()).toEqual(names);
      expect(stage.rows().every((row) => rowOf.get(row.dataset.name) === row)).toBe(true);
      expect(stage.list.children).toHaveLength(6);
    }
  });

  test('brings the open drawing into view when it changes', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9]] });
    const scrolled: string[] = [];
    for (const row of stage.rows()) row.scrollIntoView = () => void scrolled.push(row.dataset.name!);

    click(stage.row('丙'));
    await settle();
    expect(scrolled).toEqual(['丙.inkboard']);

    // Not again for a change that is not about which drawing is open.
    stage.editor.draw();
    await advance(600);
    expect(scrolled).toEqual(['丙.inkboard']);

    // The cursor row is brought into view as it moves.
    stage.list.focus();
    pressFocused('ArrowDown');
    expect(scrolled).toEqual(['丙.inkboard', '甲.inkboard']);
  });

  test('a change of order keeps in view where the user is: the open drawing, or the cursor row from the keyboard', async () => {
    const stage = await mount({ files: MANY });
    click(stage.row('计划'));
    await settle();
    // The cursor was left elsewhere, and the keyboard is back on the canvas.
    stage.list.focus();
    pressFocused('Home');
    stage.list.blur();
    expect(stage.cursor).toBe('草图');
    const scrolled = scrolls();
    click(stage.folderButton);
    stage.pick('名称');
    expect(scrolled).toEqual(['计划']);

    stage.list.focus();
    pressFocused('Home');
    const cursor = stage.cursor!;
    expect(cursor).not.toBe('计划');
    scrolled.length = 0;
    click(stage.folderButton);
    stage.pick('最近修改');
    expect(stage.cursor).toBe(cursor);
    expect(scrolled).toEqual([cursor]);
  });
});

describe('keys', () => {
  test('only the app’s own shortcuts leave the sidebar', async () => {
    const stage = await mount({ files: MANY });
    // ⌘⌫ over the list asks whether to trash the cursor row.
    stage.answer = false;
    const keys = keysReachingWindow();
    const shift = { ...MOD, shiftKey: true };
    const mod = MOD.metaKey ? 'Meta' : 'Ctrl';

    const pressAll = async () => {
      // New, quick open, save, export copy, export image, import. They go on
      // as they came, for the app to act on: it ignores a key already used.
      const forApp = [
        pressFocused('n', MOD),
        pressFocused('o', MOD),
        pressFocused('s', MOD),
        pressFocused('S', shift),
        pressFocused('E', shift),
        pressFocused('O', shift),
      ];
      expect(forApp.map((event) => event.defaultPrevented)).toEqual([false, false, false, false, false, false]);
      // Everything else, including what would act on the canvas selection.
      for (const key of ['a', 'd', 'g', 'z', 'c', 'x', 'v', 'e', 'Delete', '0', "'", ']']) pressFocused(key, MOD);
      // Over the list this one asks; the answer is no, and the keyboard is back in the list.
      pressFocused('Backspace', MOD);
      await settle();
      for (const key of ['N', 'Z', 'G']) pressFocused(key, shift);
      pressFocused('\\', { ...shift, code: 'Backslash' });
      for (const key of ['n', 'o', 's']) pressFocused(key, OTHER_MOD);
      pressFocused('n', { ...MOD, altKey: true });
      for (const key of ['a', 'v', '1', '?', ' ', 'Tab', 'ArrowLeft', 'Backspace', 'q', 'PageDown']) pressFocused(key);
    };
    const passed = [`${mod}+n`, `${mod}+o`, `${mod}+s`, `${mod}+Shift+S`, `${mod}+Shift+E`, `${mod}+Shift+O`];

    stage.list.focus();
    await pressAll();
    // From the list ⌘\ goes on to the app as well, which toggles the sidebar itself.
    pressFocused('\\', { ...MOD, code: 'Backslash' });
    await settle();
    expect(document.activeElement).toBe(stage.list);
    expect(keys).toEqual([...passed, `${mod}+\\`]);
    expect(stage.calls.toggleSidebar).toBe(0);
    expect(stage.questions).toHaveLength(1);
    expect(stage.folder.trashed).toEqual([]);

    keys.length = 0;
    stage.search.focus();
    await pressAll();
    expect(document.activeElement).toBe(stage.search);
    expect(keys).toEqual(passed);

    keys.length = 0;
    stage.sidebar.renameCurrent();
    await pressAll();
    expect(document.activeElement).toBe(stage.nameField);
    expect(keys).toEqual(passed);
    expect(stage.questions).toHaveLength(1);
  });

  test('⌘\\ pressed in a text field toggles the sidebar there and then', async () => {
    const stage = await mount({ files: MANY });
    const keys = keysReachingWindow();
    stage.search.focus();
    const event = pressFocused('\\', { ...MOD, code: 'Backslash' });
    expect(event.defaultPrevented).toBe(true);
    expect(stage.calls.toggleSidebar).toBe(1);
    expect(stage.sidebar.open).toBe(false);
    // Not on to the app as well, which would toggle it back.
    expect(keys).toEqual([]);

    stage.sidebar.toggle();
    stage.sidebar.renameCurrent();
    pressFocused('\\', { ...MOD, code: 'Backslash' });
    expect(stage.calls.toggleSidebar).toBe(2);
    expect(stage.sidebar.open).toBe(false);
    expect(keys).toEqual([]);
  });

  test('Delete trashes the cursor row, after asking, and the cursor takes the row that comes in its place', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9], ['丁', 12], ['戊', 15]] });
    const keys = keysReachingWindow();
    stage.list.focus();
    pressFocused('End');
    pressFocused('ArrowUp');
    expect(stage.cursor).toBe('丁');

    stage.answer = false;
    expect(pressFocused('Delete').defaultPrevented).toBe(true);
    await settle();
    expect(stage.questions).toHaveLength(1);
    expect(stage.questions[0]).toContain('丁');
    expect(stage.folder.trashed).toEqual([]);
    // The dialog had the keyboard; it is back in the list, on the same row.
    expect(document.activeElement).toBe(stage.list);
    expect(stage.cursor).toBe('丁');

    stage.answer = true;
    pressFocused('Delete');
    await settle();
    expect(stage.folder.trashed).toEqual(['丁.inkboard']);
    expect(stage.names()).toEqual(['甲', '乙', '丙', '戊']);
    // Not on the open drawing, far away, where the next Delete would be aimed at it.
    expect(stage.cursor).toBe('戊');
    expect(stage.current).toBe('甲');
    expect(document.activeElement).toBe(stage.list);

    // With no row left below, the one above.
    pressFocused('Delete');
    await settle();
    expect(stage.questions[2]).toContain('戊');
    expect(stage.names()).toEqual(['甲', '乙', '丙']);
    expect(stage.cursor).toBe('丙');
    expect(document.activeElement).toBe(stage.list);
    expect(keys).toEqual([]);
  });

  test('deleting the open drawing from the list leaves the cursor where it was, whatever opens instead', async () => {
    // The folder lists them in another order than the sidebar, and the
    // workspace opens the neighbour by the folder's order.
    const stage = await mount({ files: [['丙', 9], ['丁', 12], ['甲', 0], ['乙', 5]] });
    click(stage.row('乙'));
    await settle();
    stage.list.focus();
    expect(stage.cursor).toBe('乙');
    const scrolled = scrolls();
    pressFocused('Delete');
    await settle();
    expect(stage.names()).toEqual(['甲', '丙', '丁']);
    expect(stage.current).toBe('甲');
    expect(stage.cursor).toBe('丙');
    expect(document.activeElement).toBe(stage.list);
    // The list went to the drawing that opened, and came back to the cursor.
    expect(scrolled).toEqual(['甲', '丙']);
  });

  test('the cursor stays where it was also when another deletion comes in while the folder is at it', async () => {
    const stage = await mount({ files: [['丙', 9], ['丁', 12], ['甲', 0], ['乙', 5]] });
    click(stage.row('乙'));
    await settle();
    const release = stage.folder.hold('trash');
    stage.list.focus();
    pressFocused('Delete');
    await settle();
    // The folder is slow with the open drawing, and the mouse deletes another meanwhile.
    stage.row('丁').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    stage.pick('删除');
    await settle();
    release();
    await settle();
    expect(stage.names()).toEqual(['甲', '丙']);
    expect(stage.current).toBe('甲');
    expect(stage.cursor).toBe('丙');
    expect(document.activeElement).toBe(stage.list);

    // Two from the keyboard, the open drawing second: the first to finish
    // does not end the second's hold on the cursor.
    const again = await mount({ files: [['丙', 9], ['甲', 0], ['丁', 12], ['乙', 5]] });
    click(again.row('丙'));
    await settle();
    const releaseBoth = again.folder.hold('trash');
    again.list.focus();
    pressFocused('ArrowUp');
    pressFocused('Delete');
    await settle();
    again.list.focus();
    pressFocused('ArrowDown');
    pressFocused('Delete');
    await settle();
    expect(again.folder.trashed).toEqual(['乙.inkboard']);
    releaseBoth();
    await settle();
    expect(again.folder.trashed).toEqual(['乙.inkboard', '丙.inkboard']);
    expect(again.names()).toEqual(['甲', '丁']);
    expect(again.current).toBe('甲');
    expect(again.cursor).toBe('丁');
  });

  test('deleted with the mouse, the open drawing passes the cursor on to the one that opens', async () => {
    const stage = await mount({ files: [['丙', 9], ['丁', 12], ['甲', 0], ['乙', 5]] });
    click(stage.row('乙'));
    await settle();
    stage.row('乙').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    stage.pick('删除');
    await settle();
    expect(stage.current).toBe('甲');
    expect(stage.cursor).toBe('甲');
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('a cursor row deleted by another program gives way to the row in its place', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9], ['丁', 12]] });
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('ArrowDown');
    stage.folder.take('丙');
    await stage.ws.refresh();
    expect(stage.cursor).toBe('丁');
    expect(stage.list.getAttribute('aria-activedescendant')).toBe(stage.row('丁').id);
  });

  test('after the dialog the keyboard returns to the list only if it is still nowhere and the list is there', async () => {
    const stage = await mount({ files: MANY });
    const release = stage.folder.hold('trash');
    stage.list.focus();
    pressFocused('Delete');
    await settle();
    // Confirmed, and while the folder is at it the user goes on to search.
    stage.search.focus();
    release();
    await settle();
    expect(stage.rows()).toHaveLength(7);
    expect(document.activeElement).toBe(stage.search);

    // Or hides the sidebar.
    const again = stage.folder.hold('trash');
    stage.list.focus();
    pressFocused('Delete');
    await settle();
    stage.sidebar.toggle();
    again();
    await settle();
    expect(stage.rows()).toHaveLength(6);
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('deleting the last drawing from the list leaves the keyboard with the canvas', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    stage.list.focus();
    pressFocused('Delete');
    await settle();
    expect(stage.rows()).toEqual([]);
    expect(stage.list.hidden).toBe(true);
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('⌘⌫ trashes the cursor row; Backspace alone does nothing at all', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9]] });
    const keys = keysReachingWindow();
    stage.list.focus();
    pressFocused('End');

    pressFocused('Backspace');
    pressFocused('Backspace', OTHER_MOD);
    pressFocused('Backspace', { ...MOD, shiftKey: true });
    await settle();
    expect(stage.questions).toEqual([]);

    expect(pressFocused('Backspace', MOD).defaultPrevented).toBe(true);
    await settle();
    expect(stage.folder.trashed).toEqual(['丙.inkboard']);
    // None of them reached the canvas, where they delete the selected shapes.
    expect(keys).toEqual([]);
  });

  test('Shift+F10 and the menu key open the cursor row’s menu at the row', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const keys = keysReachingWindow();
    stage.row('乙').querySelector('button')!.getBoundingClientRect = () => box(204, 96);
    stage.list.focus();
    pressFocused('ArrowDown');

    expect(pressFocused('F10', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(stage.menus).toHaveLength(1);
    expect(stage.menu).toMatchObject({ x: 204, y: 98 });
    stage.pick('创建副本');
    await settle();
    expect(stage.names()).toContain('乙 副本');

    expect(pressFocused('ContextMenu').defaultPrevented).toBe(true);
    expect(stage.menus).toHaveLength(2);
    expect(stage.menu).toMatchObject({ x: 204, y: 98 });
    // F10 by itself is not a sidebar key.
    pressFocused('F10');
    expect(stage.menus).toHaveLength(2);
    expect(keys).toEqual([]);
  });

  test('a menu opened from the list hands the keyboard back to the list with what is picked', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5], ['丙', 9], ['丁', 12]] });
    stage.list.focus();
    pressFocused('End');
    pressFocused('F10', { shiftKey: true });
    // Stepping through the items takes the keyboard out of the list.
    stage.stepIntoMenu();
    expect(document.activeElement).not.toBe(stage.list);
    stage.pick('重命名');
    type(stage.nameField!, '戊');
    pressFocused('Enter');
    await settle();
    // As after F2: the keyboard is in the list again, on the renamed row.
    expect(document.activeElement).toBe(stage.list);
    expect(stage.cursor).toBe('戊');

    pressFocused('ArrowUp');
    pressFocused('ContextMenu');
    stage.stepIntoMenu();
    stage.pick('删除');
    await settle();
    // As after Delete: the cursor is on the row that came in its place.
    expect(stage.names()).toEqual(['甲', '乙', '戊']);
    expect(stage.cursor).toBe('戊');
    expect(document.activeElement).toBe(stage.list);

    pressFocused('ContextMenu');
    stage.stepIntoMenu();
    stage.pick('打开');
    await settle();
    expect(stage.current).toBe('戊');
    expect(stage.focusOnCanvas).toBe(true);

    // A menu opened with the mouse, the keyboard being on the canvas, leaves it there.
    stage.row('乙').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    stage.stepIntoMenu();
    stage.pick('创建副本');
    await settle();
    expect(stage.names()).toContain('乙 副本');
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('Escape in the list returns to the canvas, without the canvas hearing of it', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const keys = keysReachingWindow();
    stage.list.focus();
    expect(pressFocused('Escape').defaultPrevented).toBe(true);
    expect(stage.focusOnCanvas).toBe(true);
    expect(keys).toEqual([]);
  });

  test('Escape is left to an open popup menu, which closes on it', async () => {
    const stage = await mount({ files: MANY });
    const keys = keysReachingWindow();

    stage.list.focus();
    pressFocused('F10', { shiftKey: true });
    expect(stage.menuShowing).toBe(true);
    expect(pressFocused('Escape').defaultPrevented).toBe(false);
    expect(keys).toEqual(['Escape']);
    expect(stage.menuShowing).toBe(false);
    // The sidebar did nothing with it: the keyboard is still in the list.
    expect(document.activeElement).toBe(stage.list);

    stage.search.focus();
    type(stage.search, '草');
    stage.row('草图').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(pressFocused('Escape').defaultPrevented).toBe(false);
    expect(keys).toEqual(['Escape', 'Escape']);
    expect(stage.menuShowing).toBe(false);
    expect(stage.search.value).toBe('草');

    // The folder button keeps the keyboard while its menu closes.
    stage.folderButton.focus();
    stage.folderButton.click();
    expect(pressFocused('Escape').defaultPrevented).toBe(false);
    expect(stage.menuShowing).toBe(false);
    expect(document.activeElement).toBe(stage.folderButton);
    expect(keys).toEqual(['Escape', 'Escape', 'Escape']);

    // With the menu gone, Escape is the sidebar's again.
    stage.search.focus();
    pressFocused('Escape');
    expect(stage.search.value).toBe('');
    expect(keys).toEqual(['Escape', 'Escape', 'Escape']);
  });

  test('Escape on a sidebar button returns to the canvas, without the canvas hearing of it', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const keys = keysReachingWindow();
    const buttons = [stage.folderButton, ...stage.el.querySelectorAll<HTMLElement>('.sidebar-header .icon-btn')];
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      button.focus();
      expect(pressFocused('Escape').defaultPrevented).toBe(true);
      expect(stage.focusOnCanvas).toBe(true);
    }
    // The keys that press a button are left to the browser, which presses it.
    stage.folderButton.focus();
    expect(pressFocused('Enter').defaultPrevented).toBe(false);
    expect(pressFocused(' ').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(stage.folderButton);
    // None of them reached the canvas, where Escape drops the selection and the tool.
    expect(keys).toEqual([]);
  });

  test('copy, cut and paste with the keyboard in the sidebar are not the canvas’s', async () => {
    const stage = await mount({ files: MANY });
    // The canvas listens for these on the document.
    const seen: string[] = [];
    const listener = (event: Event) => void seen.push(event.type);
    for (const kind of ['copy', 'cut', 'paste']) document.addEventListener(kind, listener);
    onTestFinished(() => {
      for (const kind of ['copy', 'cut', 'paste']) document.removeEventListener(kind, listener);
    });

    // With the keyboard on the canvas they are the canvas's.
    clipboard(document.body);
    expect(seen).toEqual(['copy', 'cut', 'paste']);

    // A browser aims them at the page, not at a focused list or button.
    seen.length = 0;
    stage.list.focus();
    clipboard(document.body);
    stage.folderButton.focus();
    clipboard(document.body);
    expect(seen).toEqual([]);

    // In a text field they are the field's own, and are left to it.
    stage.search.focus();
    expect(clipboard(stage.search).map((event) => event.defaultPrevented)).toEqual([false, false, false]);
    expect(seen).toEqual([]);

    // Back on the canvas, they are the canvas's again.
    stage.search.blur();
    clipboard(document.body);
    expect(seen).toEqual(['copy', 'cut', 'paste']);
  });

  test('on macOS the shortcut modifier is ⌘, not Ctrl', async () => {
    const stage = await mount({ module: await sidebarOn('MacIntel'), files: MANY });
    const keys = keysReachingWindow();
    stage.list.focus();
    pressFocused('n', { metaKey: true });
    pressFocused('n', { ctrlKey: true });
    pressFocused('a', { metaKey: true });
    expect(keys).toEqual(['Meta+n']);

    pressFocused('Backspace', { ctrlKey: true });
    await settle();
    expect(stage.questions).toEqual([]);
    pressFocused('Backspace', { metaKey: true });
    await settle();
    expect(stage.folder.trashed).toEqual(['草图.inkboard']);

    stage.search.focus();
    pressFocused('\\', { ctrlKey: true, code: 'Backslash' });
    expect(stage.calls.toggleSidebar).toBe(0);
    pressFocused('\\', { metaKey: true, code: 'Backslash' });
    expect(stage.calls.toggleSidebar).toBe(1);
    expect(keys).toEqual(['Meta+n']);
  });
});

describe('menus', () => {
  test('the folder menu offers the sort order, import and refresh', async () => {
    const stage = await mount({ files: [['b', 0], ['a', 5]] });
    stage.folderButton.getBoundingClientRect = () => box(10, 44);
    click(stage.folderButton);
    expect(stage.menu).toMatchObject({ x: 10, y: 48 });
    expect(stage.menuLabels).toEqual(['最近修改', '名称', '---', '导入文件…', '刷新列表']);
    expect(stage.item('最近修改').checked).toBe(true);
    expect(stage.item('名称').checked).toBe(false);

    stage.pick('导入文件…');
    expect(stage.calls.importFile).toBe(1);

    stage.folder.put('c', 0);
    click(stage.folderButton);
    stage.pick('刷新列表');
    await settle();
    expect(stage.names()).toContain('c');
  });

  test('choosing a sort order re-sorts the list and reports the changed preference', async () => {
    const stage = await mount({ files: [['b', 0], ['a', 5]] });
    click(stage.folderButton);
    stage.pick('名称');
    expect(stage.sidebar.sort).toBe('name');
    expect(stage.names()).toEqual(['a', 'b']);
    expect(stage.calls.preferencesChanged).toBe(1);

    click(stage.folderButton);
    expect(stage.item('名称').checked).toBe(true);
    expect(stage.item('最近修改').checked).toBe(false);
    // Choosing what is already chosen is not a change.
    stage.pick('名称');
    expect(stage.calls.preferencesChanged).toBe(1);

    click(stage.folderButton);
    stage.pick('最近修改');
    expect(stage.sidebar.sort).toBe('recent');
    expect(stage.names()).toEqual(['b', 'a']);
    expect(stage.calls.preferencesChanged).toBe(2);
  });

  test('with a real folder the folder menu also reveals it and changes it', async () => {
    const stage = await mount({ module: await sidebarOn('Win32'), root: 'C:\\Users\\me\\Documents\\Inkboard', files: [['a', 0]] });
    expect(stage.folderButton.textContent).toBe('Inkboard');
    expect(stage.folderButton.title).toBe('C:\\Users\\me\\Documents\\Inkboard');
    click(stage.folderButton);
    expect(stage.menuLabels).toEqual([
      '在文件管理器中显示工作区',
      '更换文件夹…',
      '---',
      '最近修改',
      '名称',
      '---',
      '导入文件…',
      '刷新列表',
    ]);
    expect(stage.item('导入文件…').shortcut).toBe('Shift+Ctrl+O');
  });

  test('without a real folder the header says where the drawings are', async () => {
    const stage = await mount({ files: [['a', 0]] });
    expect(stage.folderButton.textContent).toBe('工作区');
    expect(stage.folderButton.title).toBe('画板保存在此浏览器中');
  });

  test('the folder button says whether its menu is showing', async () => {
    const stage = await mount({ files: [['a', 0]] });
    const button = stage.folderButton;
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');

    click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    stage.closeMenu();
    await settle();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // With its menu gone, what happens elsewhere in the app is no longer the sidebar's business.
    const changes = watch(stage.el);
    stage.ui.append(document.createElement('div'));
    await settle();
    expect(changes.count()).toBe(0);

    // Another menu taking its place closes it too.
    click(button);
    stage.row('a').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await settle();
    expect(stage.menuShowing).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  test('pressing the folder button while its menu is showing closes the menu', async () => {
    const stage = await mount({ files: [['a', 0]] });
    click(stage.folderButton);
    expect(stage.menus).toHaveLength(1);

    mouseDown(stage.folderButton);
    await settle();
    mouseUp(stage.folderButton);
    expect(stage.menus).toHaveLength(1);
    expect(stage.menuShowing).toBe(false);
    expect(stage.folderButton.getAttribute('aria-expanded')).toBe('false');

    click(stage.folderButton);
    expect(stage.menus).toHaveLength(2);
    expect(stage.menuShowing).toBe(true);

    // A press that closes the menu and is let go elsewhere is no click. It
    // must not cost the keyboard its next one, which has no press before it.
    mouseDown(stage.folderButton);
    await settle();
    expect(stage.menuShowing).toBe(false);
    stage.folderButton.focus();
    stage.folderButton.click();
    expect(stage.menus).toHaveLength(3);
    expect(stage.menuShowing).toBe(true);
  });

  test('a right click opens the row’s menu where the pointer is', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 80 });
    stage.row('乙').dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(stage.menu).toMatchObject({ x: 40, y: 80 });
    expect(stage.menuLabels).toEqual(['打开', '重命名', '创建副本', '---', '新建子页', '降为子页', '升一级', '---', '删除']);
    expect(stage.item('重命名').shortcut).toBe('F2');
    expect(stage.item('删除').danger).toBe(true);
    expect(stage.item('打开').disabled).toBe(false);

    // Opening from the menu is picking the drawing, like a click on it.
    stage.sidebar.focusSearch();
    type(stage.search, '乙');
    stage.pick('打开');
    await settle();
    expect(stage.current).toBe('乙');
    expect(stage.search.value).toBe('');
    expect(stage.focusOnCanvas).toBe(true);

    stage.row('乙').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(stage.item('打开').disabled).toBe(true);
    stage.pick('重命名');
    expect(stage.nameField?.value).toBe('乙');
  });

  test('a menu asked for on the list itself is the cursor row’s', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.row('乙').querySelector('button')!.getBoundingClientRect = () => box(204, 96);
    stage.list.focus();
    pressFocused('ArrowDown');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    stage.list.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(stage.menu).toMatchObject({ x: 204, y: 98 });
    stage.pick('重命名');
    expect(stage.nameField?.value).toBe('乙');

    // Elsewhere in the sidebar a right click has no menu.
    const elsewhere = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    stage.footer.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(false);
    expect(stage.menus).toHaveLength(1);
  });

  test('the “more” button opens the same menu under itself, without opening the drawing', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    const more = stage.row('乙').querySelector('button')!;
    more.getBoundingClientRect = () => box(204, 96);
    click(more);
    await settle();
    expect(stage.menu).toMatchObject({ x: 204, y: 98 });
    expect(stage.current).toBe('甲');

    stage.pick('删除');
    await settle();
    expect(stage.questions).toHaveLength(1);
    expect(stage.names()).toEqual(['甲']);
  });

  test('a double click on the “more” button is not a double click on a name', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    click(stage.row('乙'));
    await settle();
    doubleClick(stage.row('甲').querySelector('button')!);
    expect(stage.nameField).toBeNull();
    expect(stage.menuShowing).toBe(true);
    expect(stage.current).toBe('乙');

    // Nor is one that began on a name and ends on a button.
    stage.closeMenu();
    doubleClick(stage.row('乙'), () => stage.row('甲').querySelector('button')!);
    expect(stage.nameField).toBeNull();
    expect(stage.menuShowing).toBe(true);
  });

  test('a real folder has a trash, named as the platform names it', async () => {
    const files: [string, number][] = [['甲', 0]];
    const windows = await mount({ module: await sidebarOn('Win32'), root: 'C:\\画板', files });
    windows.row('甲').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(windows.menuLabels).toEqual(['打开', '重命名', '创建副本', '在文件管理器中显示', '---', '新建子页', '降为子页', '升一级', '---', '移到回收站']);
    expect(windows.item('移到回收站').shortcut).toBe('Delete');

    const mac = await mount({ module: await sidebarOn('MacIntel'), root: '/Users/me/画板', files });
    mac.row('甲').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(mac.menuLabels).toEqual(['打开', '重命名', '创建副本', '在访达中显示', '---', '新建子页', '降为子页', '升一级', '---', '移到废纸篓']);
    expect(mac.item('移到废纸篓').shortcut).toBe('⌘⌫');
    click(mac.folderButton);
    expect(mac.menuLabels[0]).toBe('在访达中显示工作区');
    expect(mac.item('导入文件…').shortcut).toBe('⇧⌘O');
  });
});

describe('states', () => {
  test('says that it is opening until the folder has been listed', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]], start: false });
    expect(stage.note).toBe('正在打开…');
    expect(stage.rows()).toEqual([]);
    expect(stage.list.hidden).toBe(true);
    expect(stage.footer.hidden).toBe(true);

    void stage.ws.start();
    await settle();
    expect(stage.note).toBe('');
    expect(stage.names()).toEqual(['甲', '乙']);
    expect(stage.list.hidden).toBe(false);
  });

  test('with one drawing, hints at autosave and renaming', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    expect(stage.note).toBe('画板会自动保存。双击名称可重命名。');
    stage.folder.put('乙', 0);
    await stage.ws.refresh();
    expect(stage.note).toBe('');
  });

  test('with no drawing yet, says how one comes to be and offers to import', async () => {
    const stage = await mount();
    expect(stage.note).toBe('还没有画板 / 直接在画布上画，会自动保存为新画板。');
    expect(stage.list.hidden).toBe(true);
    // Nothing to report about a drawing that has no file.
    expect(stage.footer.hidden).toBe(true);
    click([...stage.el.querySelectorAll('button')].find((button) => button.textContent === '导入文件…')!);
    expect(stage.calls.importFile).toBe(1);

    // The first stroke makes the first file.
    stage.editor.draw();
    await advance(600);
    expect(stage.names()).toEqual(['未命名画板']);
    expect(stage.note).toBe('画板会自动保存。双击名称可重命名。');
    expect(stage.footer.textContent).toBe('已保存');
  });

  test('a folder that cannot be read is explained, with ways out', async () => {
    const stage = await mount({ root: '/Volumes/外置/画板', files: [['甲', 0], ['乙', 5]] });
    stage.folder.listFails = '无法读取工作区 /Volumes/外置/画板：No such file or directory (os error 2)';
    await stage.ws.refresh();
    expect(stage.rows()).toEqual([]);
    expect(stage.note).toBe('无法打开工作区 / /Volumes/外置/画板 / 文件夹可能已被移动或删除、所在磁盘未连接，或没有访问权限。');
    // The backend's own words are there for whoever looks.
    expect(stage.el.querySelector('.sidebar-note [title]')!.getAttribute('title')).toBe(stage.folder.listFails);
    const buttons = [...stage.el.querySelectorAll('.sidebar-note button')];
    expect(buttons.map((button) => button.textContent)).toEqual(['重试', '更换文件夹…']);

    stage.folder.listFails = null;
    click(buttons[0]);
    await settle();
    expect(stage.names()).toEqual(['甲', '乙']);
    expect(stage.note).toBe('');
  });

  test('the footer says where the open drawing stands', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5]] });
    expect(stage.footer.textContent).toBe('已保存');
    expect(stage.footer.hidden).toBe(false);

    const release = stage.folder.hold('write');
    stage.editor.draw();
    expect(stage.footer.textContent).toBe('待保存');
    await advance(600);
    expect(stage.footer.textContent).toBe('正在保存…');
    release();
    await settle();
    expect(stage.footer.textContent).toBe('已保存');
    // Routine: shown, never announced.
    expect(stage.el.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull();
  });

  test('a failed save is announced once, and can be retried', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5]] });
    stage.folder.writeFails = '磁盘已满';
    stage.editor.draw();
    await advance(600);
    const alert = stage.footer.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe('保存失败：磁盘已满');
    expect(stage.footer.dataset.status).toBe('error');
    const retry = stage.footer.querySelector('button')!;
    expect(retry.textContent).toBe('重试');

    // The automatic retry fails the same way: still shown, not announced again.
    await advance(2000);
    expect(stage.folder.writeFails).toBe('磁盘已满');
    expect(stage.footer.textContent).toBe('保存失败：磁盘已满重试');
    expect(stage.footer.querySelector('[role="alert"]')).toBeNull();

    stage.folder.writeFails = null;
    click(stage.footer.querySelector('button')!);
    await settle();
    expect(stage.footer.textContent).toBe('已保存');
    expect(stage.footer.dataset.status).toBe('saved');
    expect(stage.footer.querySelector('button')).toBeNull();

    // A new failure is news again, even for the same reason.
    stage.folder.writeFails = '磁盘已满';
    stage.editor.draw();
    await advance(600);
    expect(stage.footer.querySelector('[role="alert"]')!.textContent).toBe('保存失败：磁盘已满');
  });

  test('the retry button stays as it is through the attempts that follow a failure', async () => {
    const stage = await mount({ files: [['甲', 3], ['乙', 5]] });
    stage.folder.writeFails = '磁盘已满';
    stage.editor.draw();
    await advance(600);
    const retry = stage.footer.querySelector('button')!;
    const changes = watch(stage.footer);
    // Tabbed to and pressed, with the folder slow enough for the attempt to show.
    retry.focus();
    const release = stage.folder.hold('write');
    retry.click();
    await settle();
    expect(stage.footer.textContent).toBe('正在保存…重试');
    expect(stage.footer.dataset.status).toBe('saving');
    release();
    await settle();
    expect(stage.footer.textContent).toBe('保存失败：磁盘已满重试');
    expect(document.activeElement).toBe(retry);

    // A press that an automatic attempt falls into is still a click when released.
    mouseDown(retry);
    await advance(10_000);
    expect(stage.footer.textContent).toBe('保存失败：磁盘已满重试');
    expect(changes.removed()).not.toContain(retry);
    stage.folder.writeFails = null;
    mouseUp(retry);
    await settle();
    expect(stage.footer.textContent).toBe('已保存');
    expect(stage.footer.querySelector('button')).toBeNull();
  });
});

describe('toggling', () => {
  test('hides the sidebar and takes the keyboard out of it', async () => {
    const stage = await mount({ files: MANY });
    expect(stage.sidebar.open).toBe(true);
    expect(stage.root.classList.contains('sidebar-open')).toBe(true);
    expect(stage.el.hidden).toBe(false);

    stage.search.focus();
    stage.sidebar.toggle();
    expect(stage.sidebar.open).toBe(false);
    expect(stage.root.classList.contains('sidebar-open')).toBe(false);
    expect(stage.el.hidden).toBe(true);
    expect(stage.focusOnCanvas).toBe(true);

    stage.sidebar.toggle();
    expect(stage.sidebar.open).toBe(true);
    expect(stage.root.classList.contains('sidebar-open')).toBe(true);
    expect(stage.el.hidden).toBe(false);
  });

  test('starts hidden when asked to, and its button hides it', async () => {
    const stage = await mount({ open: false, files: [['甲', 0]] });
    expect(stage.sidebar.open).toBe(false);
    expect(stage.el.hidden).toBe(true);
    expect(stage.root.classList.contains('sidebar-open')).toBe(false);

    stage.sidebar.toggle();
    click(stage.el.querySelector('[aria-label="隐藏侧边栏"]')!);
    expect(stage.calls.toggleSidebar).toBe(1);
    expect(stage.sidebar.open).toBe(false);
  });

  test('showing the sidebar brings the open drawing into view', async () => {
    const stage = await mount({ open: false, files: MANY });
    const scrolled = scrolls();
    stage.sidebar.toggle();
    expect(scrolled).toEqual(['草图']);
  });

  test('hiding while a name is being edited accepts the name', async () => {
    const stage = await mount({ files: [['甲', 0], ['乙', 5]] });
    stage.sidebar.renameCurrent();
    type(stage.nameField!, '丙');
    stage.sidebar.toggle();
    await settle();
    expect(stage.folder.renames).toEqual(['甲.inkboard -> 丙']);
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('quick open and rename wait for the sidebar to be shown', async () => {
    const stage = await mount({ open: false, files: [['甲', 0]] });
    stage.sidebar.focusSearch();
    stage.sidebar.renameCurrent();
    expect(stage.focusOnCanvas).toBe(true);
    expect(stage.nameField).toBeNull();
  });
});

describe('resizing', () => {
  test('the right edge is a separator that says how wide the sidebar is and can be', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    expect(edge.getAttribute('aria-orientation')).toBe('vertical');
    expect(edge.getAttribute('aria-label')).toBe('调整侧边栏宽度');
    expect(edge.tabIndex).toBe(0);
    // Reached with Tab after everything else in the sidebar.
    expect(stage.el.lastElementChild).toBe(edge);
    // 248 pixels until the user says otherwise.
    expect(stage.width).toBe('248px');
    expect(says(edge)).toEqual(['200', '248', '480']);
  });

  test('dragging the edge changes the width as the pointer moves', async () => {
    const stage = await mount({ files: MANY });
    const edge = stage.resizer!;
    const rows = watch(stage.list);

    mouseDown(edge, { clientX: 250 });
    expect(stage.width).toBe('248px');
    mouseMove(edge, { clientX: 302 });
    expect(stage.width).toBe('300px');
    expect(says(edge)).toEqual(['200', '300', '480']);
    mouseMove(edge, { clientX: 291.6 });
    expect(stage.width).toBe('290px');
    mouseUp(edge, { clientX: 291.6 });
    expect(stage.width).toBe('290px');

    // Released, the pointer moves nothing.
    mouseMove(edge, { clientX: 400 });
    expect(stage.width).toBe('290px');
    // The next drag starts from where the edge is now.
    drag(edge, 290, 270);
    expect(stage.width).toBe('270px');
    // None of it is the list's business.
    expect(rows.count()).toBe(0);
  });

  test('a drag stops at the narrowest and at the widest, and comes back with the pointer', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    mouseDown(edge, { clientX: 248 });
    mouseMove(edge, { clientX: 40 });
    expect(stage.width).toBe('200px');
    mouseMove(edge, { clientX: 1000 });
    expect(stage.width).toBe('480px');
    // The edge is under the pointer again as soon as the pointer is back within the limits.
    mouseMove(edge, { clientX: 400 });
    expect(stage.width).toBe('400px');
    mouseUp(edge, { clientX: 400 });
  });

  test('in a narrow window the sidebar takes at most 60% of it', async () => {
    resizeWindow(500);
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    expect(stage.width).toBe('248px');
    expect(says(edge)).toEqual(['200', '248', '300']);

    drag(edge, 248, 450);
    expect(stage.width).toBe('300px');
    edge.focus();
    pressFocused('End');
    expect(stage.width).toBe('300px');

    // The canvas keeps its share even where that leaves the sidebar less than its minimum.
    resizeWindow(300);
    expect(stage.width).toBe('180px');
    expect(says(edge)).toEqual(['180', '180', '180']);
  });

  test('the pointer is the edge’s for the length of the drag, and the keyboard stays where it was', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    // Nothing gets selected, and the canvas keeps the keyboard.
    expect(mouseDown(edge, { pointerId: 7, clientX: 248 }).defaultPrevented).toBe(true);
    expect(stage.focusOnCanvas).toBe(true);
    // Captured: neither the canvas nor the rows hear of the pointer passing over them.
    expect(edge.hasPointerCapture(7)).toBe(true);
    expect(stage.root.classList.contains('sidebar-resizing')).toBe(true);

    mouseMove(edge, { pointerId: 7, clientX: 300 });
    mouseUp(edge, { pointerId: 7, clientX: 300 });
    expect(edge.hasPointerCapture(7)).toBe(false);
    expect(stage.root.classList.contains('sidebar-resizing')).toBe(false);
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('only the primary button drags', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    for (const button of [1, 2]) {
      mouseDown(edge, { button, clientX: 248 });
      expect(edge.hasPointerCapture(0)).toBe(false);
      mouseMove(edge, { clientX: 300 });
      mouseUp(edge, { button, clientX: 300 });
    }
    expect(stage.width).toBe('248px');
    expect(remembered()).toBeNull();
  });

  test('on macOS a press with Ctrl held is the secondary click, and drags nothing', async () => {
    const stage = await mount({ module: await sidebarOn('MacIntel'), files: [['甲', 0]] });
    const edge = stage.resizer!;
    const keys = keysReachingWindow();
    // Like any press on the edge, it selects nothing and leaves the keyboard with the canvas.
    expect(mouseDown(edge, { ctrlKey: true, pointerId: 1, clientX: 248 }).defaultPrevented).toBe(true);
    expect(stage.focusOnCanvas).toBe(true);
    expect(edge.hasPointerCapture(1)).toBe(false);
    expect(stage.root.classList.contains('sidebar-resizing')).toBe(false);
    mouseMove(edge, { ctrlKey: true, pointerId: 1, clientX: 330 });
    expect(stage.width).toBe('248px');

    // The press is for the context menu, which the edge leaves to whoever has one to show.
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ctrlKey: true, clientX: 330 });
    edge.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(false);
    // A menu of the system's swallows the release: the pointer comes back with no button down.
    mouseMove(edge, { pointerId: 1, clientX: 420 });
    expect(stage.width).toBe('248px');
    expect(says(edge)).toEqual(['200', '248', '480']);
    expect(remembered()).toBeNull();
    // No drag was on, so Escape is the canvas's.
    pressFocused('Escape');
    expect(keys).toEqual(['Escape']);

    // ⌘ changes nothing about a press: with it held the primary button drags as ever.
    mouseDown(edge, { metaKey: true, pointerId: 1, clientX: 248 });
    expect(edge.hasPointerCapture(1)).toBe(true);
    mouseMove(edge, { metaKey: true, pointerId: 1, clientX: 300 });
    mouseUp(edge, { metaKey: true, pointerId: 1, clientX: 300 });
    expect(stage.width).toBe('300px');
    expect(remembered()).toEqual({ width: 300 });
  });

  test('elsewhere a press with Ctrl held is a press like any other', async () => {
    const stage = await mount({ module: await sidebarOn('Win32'), files: [['甲', 0]] });
    const edge = stage.resizer!;
    mouseDown(edge, { ctrlKey: true, pointerId: 1, clientX: 248 });
    expect(edge.hasPointerCapture(1)).toBe(true);
    expect(stage.root.classList.contains('sidebar-resizing')).toBe(true);
    mouseMove(edge, { ctrlKey: true, pointerId: 1, clientX: 330 });
    mouseUp(edge, { ctrlKey: true, pointerId: 1, clientX: 330 });
    expect(stage.width).toBe('330px');
    expect(remembered()).toEqual({ width: 330 });
  });

  test('a pointer that did not start the drag has no part in it', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    mouseDown(edge, { pointerId: 1, clientX: 248 });
    mouseMove(edge, { pointerId: 2, clientX: 400 });
    expect(stage.width).toBe('248px');
    mouseUp(edge, { pointerId: 2, clientX: 400 });
    // Still on: the first pointer goes on dragging.
    mouseMove(edge, { pointerId: 1, clientX: 300 });
    expect(stage.width).toBe('300px');
    mouseUp(edge, { pointerId: 1, clientX: 300 });
  });

  test('a new press takes over from a drag whose release never came', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    mouseDown(edge, { pointerId: 1, clientX: 248 });
    mouseMove(edge, { pointerId: 1, clientX: 300 });

    mouseDown(edge, { pointerId: 2, clientX: 300 });
    // The old drag ended where it was, like any other.
    expect(edge.hasPointerCapture(1)).toBe(false);
    expect(remembered()).toEqual({ width: 300 });
    mouseMove(edge, { pointerId: 2, clientX: 320 });
    expect(stage.width).toBe('320px');
    mouseMove(edge, { pointerId: 1, clientX: 400 });
    expect(stage.width).toBe('320px');
    mouseUp(edge, { pointerId: 2, clientX: 320 });
    expect(remembered()).toEqual({ width: 320 });
  });

  test('a cancelled pointer or a lost capture ends the drag where it is', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    let at = 248;
    for (const ending of ['pointercancel', 'lostpointercapture']) {
      mouseDown(edge, { clientX: at });
      mouseMove(edge, { clientX: (at += 30) });
      edge.dispatchEvent(new PointerEvent(ending, { bubbles: true }));
      expect(stage.root.classList.contains('sidebar-resizing')).toBe(false);
      mouseMove(edge, { clientX: 460 });
      expect(stage.width).toBe(`${at}px`);
      expect(remembered()).toEqual({ width: at });
    }
  });

  test('Escape during a drag puts the width back, and is nobody else’s', async () => {
    const stage = await mount({ files: MANY });
    const edge = stage.resizer!;
    const keys = keysReachingWindow();
    drag(edge, 248, 280);

    mouseDown(edge, { clientX: 280 });
    mouseMove(edge, { clientX: 400 });
    expect(stage.width).toBe('400px');
    // The keyboard is on the canvas, where Escape would drop the selection and the tool.
    expect(pressFocused('Escape').defaultPrevented).toBe(true);
    expect(stage.width).toBe('280px');
    expect(says(edge)).toEqual(['200', '280', '480']);
    expect(keys).toEqual([]);
    // The drag is over, though the button is still down.
    expect(edge.hasPointerCapture(0)).toBe(false);
    expect(stage.root.classList.contains('sidebar-resizing')).toBe(false);
    mouseMove(edge, { clientX: 460 });
    mouseUp(edge, { clientX: 460 });
    expect(stage.width).toBe('280px');
    expect(remembered()).toEqual({ width: 280 });

    // With the keyboard in the search box, the Escape is not the query's either.
    stage.search.focus();
    type(stage.search, '草');
    mouseDown(edge, { clientX: 280 });
    mouseMove(edge, { clientX: 220 });
    pressFocused('Escape');
    mouseUp(edge, { clientX: 220 });
    expect(stage.width).toBe('280px');
    expect(stage.search.value).toBe('草');
    expect(document.activeElement).toBe(stage.search);
    expect(keys).toEqual([]);

    // Without a drag, Escape is what it was.
    pressFocused('Escape');
    expect(stage.search.value).toBe('');
    stage.search.blur();
    pressFocused('Escape');
    expect(keys).toEqual(['Escape']);
  });

  test('the arrow keys move the focused edge by 16 pixels, by 64 with Shift', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    const keys = keysReachingWindow();
    edge.focus();

    expect(pressFocused('ArrowRight').defaultPrevented).toBe(true);
    expect(stage.width).toBe('264px');
    expect(says(edge)).toEqual(['200', '264', '480']);
    pressFocused('ArrowRight', { shiftKey: true });
    expect(stage.width).toBe('328px');
    pressFocused('ArrowLeft');
    expect(stage.width).toBe('312px');
    pressFocused('ArrowLeft', { shiftKey: true });
    expect(stage.width).toBe('248px');

    // A step that would pass a limit ends on it.
    pressFocused('ArrowLeft', { shiftKey: true });
    expect(stage.width).toBe('200px');
    pressFocused('ArrowLeft');
    expect(stage.width).toBe('200px');
    for (let presses = 0; presses < 5; presses++) pressFocused('ArrowRight', { shiftKey: true });
    expect(stage.width).toBe('480px');

    // With another modifier, or up and down, the keys are not the edge's.
    for (const init of [MOD, OTHER_MOD, { altKey: true }]) {
      expect(pressFocused('ArrowLeft', init).defaultPrevented).toBe(false);
    }
    expect(pressFocused('ArrowUp').defaultPrevented).toBe(false);
    expect(pressFocused('ArrowDown').defaultPrevented).toBe(false);
    expect(stage.width).toBe('480px');

    // The keyboard stays on the edge, and the canvas, where arrows nudge the selection, hears nothing.
    expect(document.activeElement).toBe(edge);
    expect(keys).toEqual([]);
  });

  test('Home and End go to the narrowest and the widest, Enter back to the usual width', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    const keys = keysReachingWindow();
    edge.focus();

    expect(pressFocused('End').defaultPrevented).toBe(true);
    expect(stage.width).toBe('480px');
    expect(pressFocused('Home').defaultPrevented).toBe(true);
    expect(stage.width).toBe('200px');
    expect(pressFocused('Enter').defaultPrevented).toBe(true);
    expect(stage.width).toBe('248px');
    expect(says(edge)).toEqual(['200', '248', '480']);
    expect(remembered()).toEqual({ width: 248 });
    expect(keys).toEqual([]);

    // Escape gives the keyboard back to the canvas, as anywhere in the sidebar.
    expect(pressFocused('Escape').defaultPrevented).toBe(true);
    expect(stage.focusOnCanvas).toBe(true);
    expect(stage.width).toBe('248px');
    expect(keys).toEqual([]);
  });

  test('a double click on the edge goes back to the usual width', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    drag(edge, 248, 400);
    expect(stage.width).toBe('400px');

    doubleClick(edge);
    expect(stage.width).toBe('248px');
    expect(says(edge)).toEqual(['200', '248', '480']);
    expect(remembered()).toEqual({ width: 248 });
    expect(stage.root.classList.contains('sidebar-resizing')).toBe(false);
    expect(stage.focusOnCanvas).toBe(true);
  });

  test('the width is kept for the next launch once it is chosen', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    // Nothing is kept of a width nobody chose.
    expect(remembered()).toBeNull();

    edge.focus();
    pressFocused('ArrowRight');
    expect(remembered()).toEqual({ width: 264 });

    // A drag is kept when it is over, not at every step of the way.
    mouseDown(edge, { clientX: 264 });
    mouseMove(edge, { clientX: 300 });
    mouseMove(edge, { clientX: 340 });
    expect(remembered()).toEqual({ width: 264 });
    mouseUp(edge, { clientX: 340 });
    expect(remembered()).toEqual({ width: 340 });

    // A press without a move chose nothing new.
    localStorage.removeItem(WIDTH_KEY);
    click(edge);
    expect(remembered()).toBeNull();
  });

  test('a width kept from an earlier launch is the width at this one', async () => {
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: 320 }));
    const stage = await mount({ files: [['甲', 0]] });
    expect(stage.width).toBe('320px');
    expect(says(stage.resizer!)).toEqual(['200', '320', '480']);

    // Also when the sidebar starts hidden: it is that wide once it shows.
    const hidden = await mount({ open: false, files: [['甲', 0]] });
    hidden.sidebar.toggle();
    expect(hidden.width).toBe('320px');
    expect(says(hidden.resizer!)).toEqual(['200', '320', '480']);
    // Reading it is not choosing it: what is kept is left as it was found.
    expect(localStorage.getItem(WIDTH_KEY)).toBe('{"width":320}');
  });

  test('what is kept but is not a width is ignored', async () => {
    const garbage = ['not json', '', 'null', '300', '"300"', '[300]', '{}', '{"width":"300"}', '{"width":null}', '{"width":[300]}'];
    // A number, but none that a width can be: it is read as infinity.
    for (const kept of [...garbage, '{"width":1e999}']) {
      localStorage.setItem(WIDTH_KEY, kept);
      const stage = await mount({ files: [['甲', 0]] });
      expect(stage.width, kept).toBe('248px');
      expect(says(stage.resizer!), kept).toEqual(['200', '248', '480']);
    }
  });

  test('a kept width beyond the limits is taken as the nearest one within them', async () => {
    const kept: [number, string][] = [
      [120, '200px'],
      [0, '200px'],
      [-300, '200px'],
      [199.4, '200px'],
      [4000, '480px'],
      [300.6, '301px'],
    ];
    for (const [width, shown] of kept) {
      localStorage.setItem(WIDTH_KEY, JSON.stringify({ width }));
      expect((await mount({ files: [['甲', 0]] })).width, String(width)).toBe(shown);
    }
  });

  test('storage that cannot be read or written costs nothing but the memory', async () => {
    breakStorage();
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    expect(stage.width).toBe('248px');

    edge.focus();
    pressFocused('ArrowRight');
    expect(stage.width).toBe('264px');
    drag(edge, 264, 300);
    expect(stage.width).toBe('300px');
    doubleClick(edge);
    expect(stage.width).toBe('248px');
  });

  test('a window made narrower takes from the sidebar, and gives it back on growing', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    drag(edge, 248, 460);
    expect(stage.width).toBe('460px');

    resizeWindow(700);
    expect(stage.width).toBe('420px');
    expect(says(edge)).toEqual(['200', '420', '420']);
    resizeWindow(500);
    expect(stage.width).toBe('300px');
    expect(says(edge)).toEqual(['200', '300', '300']);
    // The window chose nothing: what the user chose is still what is kept.
    expect(remembered()).toEqual({ width: 460 });

    resizeWindow(1280);
    expect(stage.width).toBe('460px');
    expect(says(edge)).toEqual(['200', '460', '480']);
  });

  test('pushing against the limit of a narrow window does not give up the chosen width', async () => {
    localStorage.setItem(WIDTH_KEY, JSON.stringify({ width: 400 }));
    resizeWindow(500);
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    expect(stage.width).toBe('300px');

    edge.focus();
    pressFocused('ArrowRight');
    pressFocused('ArrowRight', { shiftKey: true });
    drag(edge, 300, 380);
    expect(stage.width).toBe('300px');
    resizeWindow(1280);
    expect(stage.width).toBe('400px');
    expect(remembered()).toEqual({ width: 400 });

    // A change that shows is a choice like any other, and starts from what is on show.
    resizeWindow(500);
    pressFocused('ArrowLeft');
    expect(stage.width).toBe('284px');
    expect(remembered()).toEqual({ width: 284 });
    resizeWindow(1280);
    expect(stage.width).toBe('284px');

    pressFocused('End');
    resizeWindow(500);
    drag(edge, 300, 290);
    expect(stage.width).toBe('290px');
    resizeWindow(1280);
    expect(stage.width).toBe('290px');
  });

  test('the widest, the narrowest and the usual width asked for in a narrow window are had when it grows', async () => {
    resizeWindow(400);
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    expect(stage.width).toBe('240px');
    edge.focus();

    pressFocused('End');
    expect(stage.width).toBe('240px');
    expect(remembered()).toEqual({ width: 480 });
    resizeWindow(1280);
    expect(stage.width).toBe('480px');

    resizeWindow(400);
    pressFocused('Enter');
    expect(stage.width).toBe('240px');
    resizeWindow(1280);
    expect(stage.width).toBe('248px');

    pressFocused('End');
    resizeWindow(400);
    doubleClick(edge);
    expect(stage.width).toBe('240px');
    resizeWindow(1280);
    expect(stage.width).toBe('248px');

    resizeWindow(300);
    pressFocused('Home');
    expect(stage.width).toBe('180px');
    resizeWindow(1280);
    expect(stage.width).toBe('200px');
  });

  test('the edge is gone while the sidebar is hidden', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    edge.focus();
    pressFocused('ArrowRight');

    stage.sidebar.toggle();
    expect(stage.resizer).toBeNull();
    expect(edge.isConnected).toBe(false);
    expect(stage.focusOnCanvas).toBe(true);

    // Back with the sidebar, the same edge at the same width.
    stage.sidebar.toggle();
    expect(stage.resizer).toBe(edge);
    expect(stage.el.lastElementChild).toBe(edge);
    expect(stage.width).toBe('264px');

    expect((await mount({ open: false, files: [['甲', 0]] })).resizer).toBeNull();
  });

  test('hiding the sidebar ends a drag where it is', async () => {
    const stage = await mount({ files: [['甲', 0]] });
    const edge = stage.resizer!;
    const keys = keysReachingWindow();
    mouseDown(edge, { clientX: 248 });
    mouseMove(edge, { clientX: 300 });

    stage.sidebar.toggle();
    expect(stage.root.classList.contains('sidebar-resizing')).toBe(false);
    expect(edge.hasPointerCapture(0)).toBe(false);
    expect(remembered()).toEqual({ width: 300 });
    // Escape is the canvas's again.
    pressFocused('Escape');
    expect(keys).toEqual(['Escape']);

    stage.sidebar.toggle();
    expect(stage.width).toBe('300px');
    // The button that was down when the sidebar went is not dragging the edge that came back.
    mouseMove(edge, { clientX: 400 });
    mouseUp(edge, { clientX: 400 });
    expect(stage.width).toBe('300px');
  });
});

describe('the outline', () => {
  test('lists every board once, sub-pages under their parent, the newest first at every level', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(stage.names().map((stem) => stage.level(stem))).toEqual([1, 2, 3, 2, 1]);
    expect(stage.current).toBe('甲');
    // Reading the tree changed nothing about it.
    expect(stage.stored).toEqual({ parents: NESTED, folded: [] });
  });

  test('siblings are in name order when that is the order chosen, and changing the order keeps every row', async () => {
    const files: [string, number][] = [['b', 5], ['a', 3], ['d', 0], ['c', 1], ['f', 2], ['e', 4]];
    const stage = await mount({ sort: 'name', files, pages: { a: 'b', c: 'b', e: 'd' } });
    expect(stage.outline()).toEqual(['▾ b', '  a', '  c', '▾ d', '  e', 'f']);

    const rowOf = new Map(stage.rows().map((row) => [row.dataset.name, row]));
    click(stage.folderButton);
    stage.pick('最近修改');
    expect(stage.outline()).toEqual(['▾ d', '  e', 'f', '▾ b', '  c', '  a']);
    expect(stage.rows().every((row) => rowOf.get(row.dataset.name) === row)).toBe(true);
    expect(stage.list.children).toHaveLength(6);
  });

  test('a row says how deep it is and, with sub-pages, whether they are on show', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED, folded: ['乙'] });
    expect(stage.outline()).toEqual(['▾ 甲', '  ▸ 乙', '  丁', '戊']);

    // To scripts, to assistive technology, and to the stylesheet, which indents it.
    const row = stage.row('乙');
    expect(row.dataset.level).toBe('2');
    expect(row.getAttribute('aria-level')).toBe('2');
    expect(row.style.getPropertyValue('--level')).toBe('2');
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(stage.row('甲').getAttribute('aria-expanded')).toBe('true');

    // The button before the name says what a press on it does.
    const fold = stage.foldButton('乙')!;
    expect(fold.className).toBe('file-fold');
    expect(fold.getAttribute('aria-label')).toBe('展开子页');
    expect(fold.title).toBe('展开子页');
    expect(stage.foldButton('甲')!.getAttribute('aria-label')).toBe('折叠子页');

    // A board without sub-pages says nothing of folding, and has no button to press.
    expect(stage.row('丁').hasAttribute('aria-expanded')).toBe(false);
    expect(stage.foldButton('丁')).toBeNull();

    // The list is the listbox it was, its rows options with nothing in them to stop at.
    expect(stage.list.getAttribute('role')).toBe('listbox');
    expect(stage.rows().map((option) => option.dataset.name)).toEqual(['甲.inkboard', '乙.inkboard', '丁.inkboard', '戊.inkboard']);
    for (const button of stage.list.querySelectorAll('button')) {
      expect(button.getAttribute('aria-hidden')).toBe('true');
      expect(button.tabIndex).toBe(-1);
    }
  });

  test('the arrow keys, Home and End go over the rows on show', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED, folded: ['乙'] });
    stage.list.focus();
    const visited: (string | null)[] = [];
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Home', 'End', 'ArrowUp']) {
      pressFocused(key);
      visited.push(stage.cursor);
    }
    // 丙 is folded away under 乙: the cursor does not stop at it.
    expect(visited).toEqual(['乙', '丁', '戊', '戊', '甲', '戊', '丁']);
    expect(stage.list.getAttribute('aria-activedescendant')).toBe(stage.row('丁').id);
  });

  test('a search lists what it finds without the outline, inside folded boards too', async () => {
    const files: [string, number][] = [['笔记', 0], ['笔记 一', 10], ['笔记 二', 20], ['其他', 30]];
    const stage = await mount({ files, pages: { '笔记 一': '笔记', '笔记 二': '笔记 一' }, folded: ['笔记'] });
    expect(stage.outline()).toEqual(['▸ 笔记', '其他']);

    stage.sidebar.focusSearch();
    type(stage.search, '笔记');
    // Every match, as it comes: no indentation, nothing to fold.
    expect(stage.outline()).toEqual(['笔记', '笔记 一', '笔记 二']);
    for (const stem of stage.names()) {
      expect(stage.level(stem)).toBeNull();
      expect(stage.folded(stem)).toBeNull();
      expect(stage.foldButton(stem)).toBeNull();
    }
    expect(stage.cursor).toBe('笔记');
    // The arrows of an outline have nothing to do here.
    stage.list.focus();
    pressFocused('ArrowRight');
    pressFocused('ArrowLeft');
    expect(stage.cursor).toBe('笔记');

    // The outline is back with the query gone, folded as it was.
    type(stage.search, '');
    expect(stage.outline()).toEqual(['▸ 笔记', '其他']);
    expect(stage.stored.folded).toEqual(['笔记']);
  });

  test('a new board from the header is a top-level one, wherever the open one is', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    click(stage.row('丙'));
    await advance(1000);
    click(stage.el.querySelector('[aria-label="新建画板"]')!);
    await settle();
    expect(stage.outline()).toEqual(['未命名画板', ...BOOK_OUTLINE]);
    expect(stage.current).toBe('未命名画板');
    expect(stage.stored.parents).toEqual(NESTED);
  });

  test('a renamed parent keeps its sub-pages, and takes its place among its siblings with them', async () => {
    const files: [string, number][] = [['a', 3], ['m', 0], ['m1', 5], ['m2', 6], ['z', 9]];
    const stage = await mount({ sort: 'name', files, pages: { m1: 'm', m2: 'm' } });
    expect(stage.outline()).toEqual(['a', '▾ m', '  m1', '  m2', 'z']);

    stage.sidebar.renameCurrent();
    const field = stage.nameField!;
    expect(stage.row('m').contains(field)).toBe(true);
    type(field, 'zz');
    pressFocused('Enter');
    await settle();
    expect(stage.outline()).toEqual(['a', 'z', '▾ zz', '  m1', '  m2']);
    expect(stage.current).toBe('zz');
    expect(stage.stored.parents).toEqual({ m1: 'zz', m2: 'zz' });

    // A sub-page stays the sub-page it was under its new name.
    rightClick(stage.row('m1'));
    stage.pick('重命名');
    type(stage.nameField!, 'm9');
    pressFocused('Enter');
    await settle();
    expect(stage.outline()).toEqual(['a', 'z', '▾ zz', '  m2', '  m9']);
    expect(stage.stored.parents).toEqual({ m2: 'zz', m9: 'zz' });
  });

  test('a sub-page whose name is being edited stays where it is among its siblings', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    rightClick(stage.row('丁'));
    stage.pick('重命名');
    const field = stage.nameField!;
    const row = stage.row('丁');
    type(field, 'a/b');
    // Why the name will not do is said under the row, indented like it.
    const line = row.nextElementSibling as HTMLElement;
    expect(line.textContent).toBe(stage.nameError);
    expect(line.style.getPropertyValue('--level')).toBe('2');

    // Another program saves it: it is now the newest of 甲's sub-pages.
    const changes = watch(stage.list);
    await advance(1000);
    stage.folder.put('丁', 0);
    await stage.ws.refresh();
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(changes.removed()).toEqual([]);
    expect(document.activeElement).toBe(field);

    // It takes its place once the field is closed.
    pressFocused('Escape');
    expect(stage.outline()).toEqual(['▾ 甲', '  丁', '  ▾ 乙', '    丙', '戊']);
  });

  test('renaming the open drawing brings it out of the boards it is folded away in', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    click(stage.row('丙'));
    await settle();
    stage.pressFold('甲');
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);

    stage.sidebar.renameCurrent();
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(stage.nameField?.value).toBe('丙');
    expect(stage.row('丙').contains(stage.nameField)).toBe(true);
  });

  test('a trashed parent leaves its sub-pages where it was', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    stage.list.focus();
    pressFocused('ArrowDown');
    expect(stage.cursor).toBe('乙');
    pressFocused('Delete');
    await settle();
    // The question says what becomes of them.
    expect(stage.questions).toHaveLength(1);
    expect(stage.questions[0]).toContain('它的子页会保留');
    expect(stage.outline()).toEqual(['▾ 甲', '  丙', '  丁', '戊']);
    expect(stage.stored.parents).toEqual({ 丙: '甲', 丁: '甲' });
    // As ever, the cursor is on the row that came in its place.
    expect(stage.cursor).toBe('丙');
    expect(document.activeElement).toBe(stage.list);
  });

  test('a copy is listed beside the board it was made of', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    rightClick(stage.row('丙'));
    stage.pick('创建副本');
    await settle();
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙 副本', '    丙', '  丁', '戊']);
    expect(stage.current).toBe('甲');
  });
});

describe('folding', () => {
  test('a click on the fold button folds the sub-pages away, another shows them again, and the folder is told', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    stage.pressFold('乙');
    expect(stage.outline()).toEqual(['▾ 甲', '  ▸ 乙', '  丁', '戊']);
    await settle();
    expect(stage.stored).toEqual({ parents: NESTED, folded: ['乙'] });

    stage.pressFold('甲');
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);
    await settle();
    expect(stage.stored.folded).toEqual(['乙', '甲']);

    // Shown again, the sub-pages are as they were left: 乙 still folded.
    stage.pressFold('甲');
    expect(stage.outline()).toEqual(['▾ 甲', '  ▸ 乙', '  丁', '戊']);
    stage.pressFold('乙');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    await settle();
    expect(stage.stored).toEqual({ parents: NESTED, folded: [] });
    expect(stage.toasts).toEqual([]);
  });

  test('the fold button opens nothing, renames nothing, and leaves the keyboard with the canvas', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const fold = stage.foldButton('乙')!;
    expect(mouseDown(fold).defaultPrevented).toBe(true);
    mouseUp(fold);
    await settle();
    expect(stage.folded('乙')).toBe(true);
    expect(stage.current).toBe('甲');
    expect(stage.focusOnCanvas).toBe(true);

    // A double click is two clicks on the button: unfolded, and folded again.
    doubleClick(fold);
    await settle();
    expect(stage.folded('乙')).toBe(true);
    expect(stage.nameField).toBeNull();
    expect(stage.current).toBe('甲');

    // Nor is a double click that began on a name and ends on the button one on a name.
    doubleClick(stage.row('戊'), () => stage.foldButton('乙')!);
    await settle();
    expect(stage.current).toBe('戊');
    expect(stage.folded('乙')).toBe(false);
    expect(stage.nameField).toBeNull();
    expect(stage.menus).toEqual([]);
  });

  test('folding takes out the rows of the sub-pages and leaves the others as they are', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const kept = [stage.row('甲'), stage.row('戊')];
    const gone = [stage.row('乙'), stage.row('丙'), stage.row('丁')];
    const changes = watch(stage.list);

    stage.pressFold('甲');
    expect(changes.removed()).toEqual(gone);
    expect(stage.rows()).toHaveLength(2);
    expect(stage.rows().every((row, index) => row === kept[index])).toBe(true);

    // Unfolding puts rows in, and takes none out.
    changes.reset();
    stage.pressFold('甲');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(changes.removed()).toEqual([]);
    expect([stage.row('甲'), stage.row('戊')].every((row, index) => row === kept[index])).toBe(true);
  });

  test('ArrowRight unfolds and then goes in to the first sub-page, ArrowLeft folds or else goes out to the parent', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED, folded: ['甲'] });
    const keys = keysReachingWindow();
    stage.list.focus();
    /** Presses a key, which the list takes, and says where that leaves the cursor and the outline. */
    const after = (key: string) => {
      expect(pressFocused(key).defaultPrevented).toBe(true);
      return [stage.cursor, ...stage.outline()];
    };
    expect(after('ArrowRight')).toEqual(['甲', ...BOOK_OUTLINE]);
    expect(after('ArrowRight')).toEqual(['乙', ...BOOK_OUTLINE]);
    expect(after('ArrowRight')).toEqual(['丙', ...BOOK_OUTLINE]);
    // No sub-pages to go in to.
    expect(after('ArrowRight')).toEqual(['丙', ...BOOK_OUTLINE]);

    expect(after('ArrowLeft')).toEqual(['乙', ...BOOK_OUTLINE]);
    expect(after('ArrowLeft')).toEqual(['乙', '▾ 甲', '  ▸ 乙', '  丁', '戊']);
    expect(after('ArrowLeft')).toEqual(['甲', '▾ 甲', '  ▸ 乙', '  丁', '戊']);
    expect(after('ArrowLeft')).toEqual(['甲', '▸ 甲', '戊']);
    // Folded already, and under no board to go out to.
    expect(after('ArrowLeft')).toEqual(['甲', '▸ 甲', '戊']);
    pressFocused('ArrowDown');
    expect(after('ArrowRight')).toEqual(['戊', '▸ 甲', '戊']);
    expect(after('ArrowLeft')).toEqual(['戊', '▸ 甲', '戊']);

    // The keyboard stayed in the list, the canvas heard none of it, and the folder knows.
    expect(document.activeElement).toBe(stage.list);
    expect(keys).toEqual([]);
    await settle();
    expect(stage.stored.folded).toEqual(['乙', '甲']);
  });

  test('a cursor whose row is folded away goes to the board it was folded into', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    stage.list.focus();
    pressFocused('ArrowDown');
    pressFocused('ArrowDown');
    expect(stage.cursor).toBe('丙');

    stage.pressFold('乙');
    expect(stage.cursor).toBe('乙');
    expect(stage.list.getAttribute('aria-activedescendant')).toBe(stage.row('乙').id);
    // A press on the button does not take the keyboard from the list either.
    expect(document.activeElement).toBe(stage.list);

    // From deeper down, to the nearest board that is still on show.
    stage.pressFold('乙');
    pressFocused('ArrowDown');
    expect(stage.cursor).toBe('丙');
    stage.pressFold('甲');
    expect(stage.cursor).toBe('甲');

    // A cursor that is not inside stays where it is.
    stage.pressFold('甲');
    pressFocused('End');
    stage.pressFold('甲');
    expect(stage.cursor).toBe('戊');
  });

  test('the drawing that opens is not left folded away', async () => {
    // At launch: the drawing last worked on is two folded boards down.
    const files: [string, number][] = [['甲', 10], ['乙', 20], ['丙', 0], ['丁', 30], ['戊', 40]];
    const launched = await mount({ files, pages: NESTED, folded: ['甲', '乙'] });
    expect(launched.outline()).toEqual(BOOK_OUTLINE);
    expect(launched.current).toBe('丙');
    expect(launched.stored.folded).toEqual([]);

    // Found by a search.
    const stage = await mount({ files: BOOK, pages: NESTED, folded: ['甲'] });
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);
    stage.sidebar.focusSearch();
    type(stage.search, '丙');
    pressFocused('Enter');
    await settle();
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(stage.current).toBe('丙');
    expect(stage.cursor).toBe('丙');
    expect(stage.stored.folded).toEqual([]);
  });

  test('a board folded over the open drawing stays folded until another drawing opens', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    click(stage.row('丙'));
    await settle();
    stage.pressFold('甲');
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);
    // No row is the open drawing's now. The cursor starts from the board it is in.
    expect(stage.current).toBeNull();
    stage.list.focus();
    expect(stage.cursor).toBe('甲');
    stage.list.blur();

    // Whatever else happens to the open drawing and to the list: a save, the folder read again, time passing.
    stage.editor.draw();
    await advance(600);
    expect(stage.footer.textContent).toBe('已保存');
    await stage.ws.refresh();
    await advance(60_000);
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);
    expect(stage.stored.folded).toEqual(['甲']);

    // A drawing that is on show opens without unfolding anything.
    click(stage.row('戊'));
    await settle();
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);

    // One that is not unfolds what it is in.
    stage.sidebar.focusSearch();
    type(stage.search, '丁');
    pressFocused('Enter');
    await settle();
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(stage.current).toBe('丁');
  });

  test('the cursor is on the drawing that opened, however many boards unfolded for it', async () => {
    const book = { files: BOOK, pages: NESTED, folded: ['甲', '乙'] };
    /** The row the list and the search box point at as the cursor's. */
    const pointedAt = (stage: Stage) => [stage.list, stage.search].map((el) => el.getAttribute('aria-activedescendant'));

    // Found by a search, and opened with Enter.
    const searched = await mount(book);
    expect(searched.outline()).toEqual(['▸ 甲', '戊']);
    searched.sidebar.focusSearch();
    type(searched.search, '丙');
    pressFocused('Enter');
    await settle();
    expect(searched.outline()).toEqual(BOOK_OUTLINE);
    expect(searched.current).toBe('丙');
    expect(searched.cursor).toBe('丙');
    expect(pointedAt(searched)).toEqual([searched.row('丙').id, searched.row('丙').id]);
    // It is the row that the keys of the list act on.
    searched.list.focus();
    pressFocused('F2');
    expect(searched.nameField?.value).toBe('丙');
    pressFocused('Escape');

    // Or with a click.
    const clicked = await mount(book);
    clicked.sidebar.focusSearch();
    type(clicked.search, '丙');
    click(clicked.row('丙'));
    await settle();
    expect(clicked.outline()).toEqual(BOOK_OUTLINE);
    expect(clicked.cursor).toBe('丙');

    // Opened by the app, with nothing picked in the list.
    const opened = await mount(book);
    await opened.ws.open('丙.inkboard');
    expect(opened.outline()).toEqual(BOOK_OUTLINE);
    expect(opened.cursor).toBe('丙');
    expect(pointedAt(opened)).toEqual([opened.row('丙').id, opened.row('丙').id]);
    opened.list.focus();
    pressFocused('ArrowDown');
    expect(opened.cursor).toBe('丁');

    // At launch: the drawing last worked on.
    const files: [string, number][] = [['甲', 10], ['乙', 20], ['丙', 0], ['丁', 30], ['戊', 40]];
    const launched = await mount({ ...book, files });
    expect(launched.outline()).toEqual(BOOK_OUTLINE);
    expect(launched.current).toBe('丙');
    expect(launched.cursor).toBe('丙');

    // A new sub-page, three boards down.
    const made = await mount(book);
    made.sidebar.focusSearch();
    type(made.search, '丙');
    rightClick(made.row('丙'));
    made.pick('新建子页');
    await settle();
    expect(made.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    ▾ 丙', '      未命名画板', '  丁', '戊']);
    expect(made.cursor).toBe('未命名画板');
    // Delete in the list is about the new board, not about a board it is in.
    made.answer = false;
    made.list.focus();
    pressFocused('Delete');
    await settle();
    expect(made.questions).toEqual([expect.stringContaining('“未命名画板”')]);
    expect(made.rows()).toHaveLength(6);
  });

  test('a new name is not another drawing: a board folded over the open drawing stays folded when that is renamed', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    click(stage.row('丙'));
    await settle();
    stage.pressFold('甲');
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);

    // Renamed where a search shows it.
    stage.sidebar.focusSearch();
    type(stage.search, '丙');
    rightClick(stage.row('丙'));
    stage.pick('重命名');
    type(stage.nameField!, '丙丙');
    pressFocused('Enter');
    await settle();
    expect(stage.names()).toEqual(['丙丙']);
    expect(stage.current).toBe('丙丙');
    type(stage.search, '');
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);
    expect(stage.stored).toEqual({ parents: { 乙: '甲', 丙丙: '乙', 丁: '甲' }, folded: ['甲'] });

    // Folded while the folder is still at the renaming: the press on the button accepts the name, its click folds.
    const again = await mount({ files: BOOK, pages: NESTED });
    doubleClick(again.row('乙'));
    await settle();
    expect(again.current).toBe('乙');
    type(again.nameField!, '乙乙');
    again.pressFold('甲');
    expect(again.outline()).toEqual(['▸ 甲', '戊']);
    await settle();
    expect(again.folder.renames).toEqual(['乙.inkboard -> 乙乙']);
    expect(again.outline()).toEqual(['▸ 甲', '戊']);
    expect(again.stored).toEqual({ parents: { 乙乙: '甲', 丙: '乙乙', 丁: '甲' }, folded: ['甲'] });

    // Another drawing that opens is brought out as ever.
    await again.ws.open('丙.inkboard');
    expect(again.outline()).toEqual(['▾ 甲', '  ▾ 乙乙', '    丙', '  丁', '戊']);
  });

  test('a drawing picked among search results is brought out, the open one too, and is there to be renamed', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    click(stage.row('丙'));
    await settle();
    stage.pressFold('甲');
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);

    // The open drawing, folded away by the user: picking it opens nothing, and it is asked for all the same.
    stage.sidebar.focusSearch();
    type(stage.search, '丙');
    pressFocused('Enter');
    await settle();
    expect(stage.search.value).toBe('');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(stage.current).toBe('丙');
    expect(stage.cursor).toBe('丙');
    expect(stage.stored.folded).toEqual([]);

    // A double click on it there renames it, as on any search result: its row is the one that was clicked.
    stage.pressFold('甲');
    stage.sidebar.focusSearch();
    type(stage.search, '丙');
    const result = stage.row('丙');
    const changes = watch(stage.list);
    doubleClick(result);
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(stage.nameField?.value).toBe('丙');
    expect(result.contains(stage.nameField)).toBe(true);
    expect(changes.removed()).not.toContain(result);
    pressFocused('Escape');

    // So it is with a result that is not open yet.
    const other = await mount({ files: BOOK, pages: NESTED, folded: ['甲', '乙'] });
    other.sidebar.focusSearch();
    type(other.search, '丙');
    const found = other.row('丙');
    doubleClick(found);
    expect(other.nameField?.value).toBe('丙');
    expect(found.contains(other.nameField)).toBe(true);
    await settle();
    expect(other.outline()).toEqual(BOOK_OUTLINE);
    expect(other.current).toBe('丙');
    expect(document.activeElement).toBe(other.nameField);
  });

  test('the drawing that opens from another folder is brought out, also under the name of the one that was open', async () => {
    const stage = await mount({ root: '/旧', files: [['未命名画板', 0], ['别的', 10]] });
    expect(stage.current).toBe('未命名画板');
    stage.folder.picked = {
      root: '/新',
      files: [['未命名画板', 0], ['项目', 10], ['资料', 20]],
      pages: { 未命名画板: '资料', 资料: '项目' },
      folded: ['项目', '资料'],
    };
    const scrolled = scrolls();
    click(stage.folderButton);
    stage.pick('更换文件夹…');
    await settle();
    expect(stage.folderButton.textContent).toBe('新');
    expect(stage.outline()).toEqual(['▾ 项目', '  ▾ 资料', '    未命名画板']);
    expect(stage.current).toBe('未命名画板');
    expect(stage.cursor).toBe('未命名画板');
    expect(stage.stored.folded).toEqual([]);
    // It is another board, as far as the list is concerned: scrolled to like any that opens.
    expect(scrolled).toEqual(['未命名画板']);

    // A board that only has the name of the one that was open, and is not the one that opens, stays folded away.
    stage.folder.picked = { root: '/又一个', files: [['未命名画板', 5], ['项目', 0], ['资料', 20]], pages: { 未命名画板: '资料' }, folded: ['资料'] };
    click(stage.folderButton);
    stage.pick('更换文件夹…');
    await settle();
    expect(stage.outline()).toEqual(['项目', '▸ 资料']);
    expect(stage.current).toBe('项目');
    expect(stage.cursor).toBe('项目');
    expect(stage.stored.folded).toEqual(['资料']);

    // The cursor starts from the board that opens there, also when nothing but the folder tells it from the one that was open.
    stage.list.focus();
    pressFocused('ArrowDown');
    expect(stage.cursor).toBe('资料');
    stage.folder.picked = { root: '/第三个', files: [['项目', 0], ['丙', 5], ['乙', 10]] };
    await stage.ws.changeFolder();
    expect(stage.names()).toEqual(['项目', '丙', '乙']);
    expect(stage.current).toBe('项目');
    expect(stage.cursor).toBe('项目');
    expect(stage.toasts).toEqual([]);
  });

  test('the list folds at once even when the folder cannot be told', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    stage.folder.writePagesFails = '磁盘已满';
    stage.pressFold('甲');
    await settle();
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);
    expect(stage.stored.folded).toEqual([]);
    expect(stage.toasts).toEqual(['子页结构没有保存：磁盘已满']);

    // The folder hears of it with the next thing it is asked to do.
    stage.folder.writePagesFails = null;
    await stage.ws.refresh();
    expect(stage.outline()).toEqual(['▸ 甲', '戊']);
    expect(stage.stored.folded).toEqual(['甲']);
  });
});

describe('sub-pages from the row menu', () => {
  test('the menu of a row has what can be done to it in the outline, in a group of its own', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    rightClick(stage.row('乙'));
    expect(stage.menuLabels).toEqual(['打开', '重命名', '创建副本', '---', '新建子页', '降为子页', '升一级', '折叠子页', '---', '删除']);
    // A board without sub-pages has nothing to fold.
    rightClick(stage.row('丁'));
    expect(stage.menuLabels).toEqual(['打开', '重命名', '创建副本', '---', '新建子页', '降为子页', '升一级', '---', '删除']);
    // The "more" button opens the same menu.
    click(stage.row('乙').querySelector('.file-more')!);
    expect(stage.menuLabels).toContain('折叠子页');
  });

  test('the keys that do the same are named beside them, as the platform names them', async () => {
    const mac = await mount({ module: await sidebarOn('MacIntel'), files: BOOK, pages: NESTED });
    rightClick(mac.row('丁'));
    expect([mac.item('降为子页').shortcut, mac.item('升一级').shortcut]).toEqual(['⌘]', '⌘[']);

    const windows = await mount({ module: await sidebarOn('Win32'), files: BOOK, pages: NESTED });
    rightClick(windows.row('丁'));
    expect([windows.item('降为子页').shortcut, windows.item('升一级').shortcut]).toEqual(['Ctrl+]', 'Ctrl+[']);
  });

  test('新建子页 makes a board under the row, which unfolds to show it, and opens it', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED, folded: ['乙'] });
    stage.list.focus();
    rightClick(stage.row('乙'));
    expect(stage.item('新建子页').disabled).toBe(false);
    stage.pick('新建子页');
    await settle();
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    未命名画板', '    丙', '  丁', '戊']);
    expect(stage.current).toBe('未命名画板');
    expect(stage.cursor).toBe('未命名画板');
    // It opened: the keyboard is the canvas's, as after picking a drawing.
    expect(stage.focusOnCanvas).toBe(true);
    expect(stage.stored).toEqual({ parents: { ...NESTED, 未命名画板: '乙' }, folded: [] });
  });

  test('新建子页 is not to be had below the fourth level', async () => {
    const stage = await mount({ files: DEEP, pages: CHAIN });
    expect(stage.outline()).toEqual(DEEP_OUTLINE);
    rightClick(stage.row('c'));
    expect(stage.item('新建子页').disabled).toBe(false);
    expect(stage.level('d')).toBe(4);
    rightClick(stage.row('d'));
    expect(stage.item('新建子页').disabled).toBe(true);
  });

  test('a search result can be given a sub-page, and nothing else that takes the outline', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED, folded: ['甲'] });
    stage.sidebar.focusSearch();
    type(stage.search, '丙');
    rightClick(stage.row('丙'));
    expect(stage.menuLabels).toEqual(['打开', '重命名', '创建副本', '---', '新建子页', '---', '删除']);
    expect(stage.item('新建子页').disabled).toBe(false);
    stage.pick('新建子页');
    await settle();
    // The search is over, and the new board is on show under 丙, inside what was folded.
    expect(stage.search.value).toBe('');
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    ▾ 丙', '      未命名画板', '  丁', '戊']);
    expect(stage.current).toBe('未命名画板');
    expect(stage.focusOnCanvas).toBe(true);

    // As deep as the outline goes, whether or not the list shows how deep that is.
    stage.sidebar.focusSearch();
    type(stage.search, '未命名');
    rightClick(stage.row('未命名画板'));
    expect(stage.item('新建子页').disabled).toBe(true);
  });

  test('降为子页 files a row under the sibling above it', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    // The first of the top-level boards, a first sub-page and an only one have no sibling above.
    for (const stem of ['甲', '乙', '丙']) {
      rightClick(stage.row(stem));
      expect(stage.item('降为子页').disabled, stem).toBe(true);
    }
    rightClick(stage.row('丁'));
    expect(stage.item('降为子页').disabled).toBe(false);
    stage.pick('降为子页');
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '    丁', '戊']);

    rightClick(stage.row('戊'));
    stage.pick('降为子页');
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '    丁', '  戊']);
    await settle();
    expect(stage.stored.parents).toEqual({ 乙: '甲', 丙: '乙', 丁: '乙', 戊: '甲' });
    // The open drawing is the one it was, and nothing was said.
    expect(stage.current).toBe('甲');
    expect(stage.toasts).toEqual([]);
  });

  test('the sibling above is the one that the chosen order puts there, and a folded one unfolds', async () => {
    const files: [string, number][] = [['a', 3], ['b', 1], ['c', 2], ['d', 4]];
    const recent = await mount({ files, pages: { d: 'c' }, folded: ['c'] });
    expect(recent.outline()).toEqual(['b', '▸ c', 'a']);
    rightClick(recent.row('a'));
    recent.pick('降为子页');
    expect(recent.outline()).toEqual(['b', '▾ c', '  a', '  d']);

    const byName = await mount({ sort: 'name', files, pages: { d: 'c' }, folded: ['c'] });
    expect(byName.outline()).toEqual(['a', 'b', '▸ c']);
    rightClick(byName.row('a'));
    expect(byName.item('降为子页').disabled).toBe(true);
    rightClick(byName.row('b'));
    byName.pick('降为子页');
    expect(byName.outline()).toEqual(['▾ a', '  b', '▸ c']);
  });

  test('降为子页 is not to be had where the row’s own sub-pages would end up below the fourth level', async () => {
    const files: [string, number][] = [['s', 0], ['t', 1], ['u', 2], ['v', 3], ['w', 4]];
    const stage = await mount({ files, pages: { u: 't', v: 'u', w: 'v' } });
    expect(stage.outline()).toEqual(['s', '▾ t', '  ▾ u', '    ▾ v', '      w']);
    rightClick(stage.row('t'));
    expect(stage.item('降为子页').disabled).toBe(true);

    // With one level less under it, it fits.
    rightClick(stage.row('w'));
    stage.pick('升一级');
    expect(stage.outline()).toEqual(['s', '▾ t', '  ▾ u', '    v', '    w']);
    rightClick(stage.row('t'));
    expect(stage.item('降为子页').disabled).toBe(false);
    stage.pick('降为子页');
    expect(stage.outline()).toEqual(['▾ s', '  ▾ t', '    ▾ u', '      v', '      w']);
    expect(stage.toasts).toEqual([]);
  });

  test('升一级 moves a row out to the level of the board it is under, with its sub-pages', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    rightClick(stage.row('甲'));
    expect(stage.item('升一级').disabled).toBe(true);

    rightClick(stage.row('丙'));
    expect(stage.item('升一级').disabled).toBe(false);
    stage.pick('升一级');
    expect(stage.outline()).toEqual(['▾ 甲', '  乙', '  丙', '  丁', '戊']);
    rightClick(stage.row('丙'));
    stage.pick('升一级');
    expect(stage.outline()).toEqual(['▾ 甲', '  乙', '  丁', '丙', '戊']);
    rightClick(stage.row('丙'));
    expect(stage.item('升一级').disabled).toBe(true);
    await settle();
    expect(stage.stored.parents).toEqual({ 乙: '甲', 丁: '甲' });

    const again = await mount({ files: BOOK, pages: NESTED });
    rightClick(again.row('乙'));
    again.pick('升一级');
    expect(again.outline()).toEqual(['▾ 甲', '  丁', '▾ 乙', '  丙', '戊']);
  });

  test('the menu folds and unfolds as the button does', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    rightClick(stage.row('乙'));
    stage.pick('折叠子页');
    expect(stage.outline()).toEqual(['▾ 甲', '  ▸ 乙', '  丁', '戊']);

    rightClick(stage.row('乙'));
    expect(stage.menuLabels).toContain('展开子页');
    expect(stage.menuLabels).not.toContain('折叠子页');
    stage.pick('展开子页');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    await settle();
    expect(stage.stored.folded).toEqual([]);
  });

  test('picked from a menu opened in the list, they leave the keyboard there, on the row, and the row in view', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    stage.list.focus();
    pressFocused('End');
    const scrolled = scrolls();
    pressFocused('F10', { shiftKey: true });
    stage.stepIntoMenu();
    stage.pick('降为子页');
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '  丁', '  戊']);
    expect(document.activeElement).toBe(stage.list);
    expect(stage.cursor).toBe('戊');
    expect(scrolled).toEqual(['戊']);

    pressFocused('ContextMenu');
    stage.stepIntoMenu();
    stage.pick('升一级');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(document.activeElement).toBe(stage.list);
    expect(stage.cursor).toBe('戊');
  });
});

describe('sub-pages from the keyboard', () => {
  test('⌘] and ⌘[ move the cursor row a level down and a level up', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const keys = keysReachingWindow();
    stage.list.focus();
    pressFocused('End');
    const scrolled = scrolls();

    expect(pressFocused(']', MOD).defaultPrevented).toBe(true);
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '  丁', '  戊']);
    // The cursor goes with the row, which is kept in view.
    expect(stage.cursor).toBe('戊');
    expect(scrolled).toEqual(['戊']);
    pressFocused(']', MOD);
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '  ▾ 丁', '    戊']);

    expect(pressFocused('[', MOD).defaultPrevented).toBe(true);
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '  丁', '  戊']);
    pressFocused('[', MOD);
    expect(stage.outline()).toEqual(BOOK_OUTLINE);

    // By the key's place on the keyboard as well, whatever a layout prints on it.
    pressFocused('+', { ...MOD, code: 'BracketRight' });
    expect(stage.level('戊')).toBe(2);
    pressFocused('ü', { ...MOD, code: 'BracketLeft' });
    expect(stage.level('戊')).toBe(1);

    expect(document.activeElement).toBe(stage.list);
    // On the canvas these keys change the order of the shapes.
    expect(keys).toEqual([]);
    await settle();
    expect(stage.stored.parents).toEqual(NESTED);
  });

  test('where the row cannot go they do nothing and say nothing, and are still not the canvas’s', async () => {
    const files: [string, number][] = [['s', 0], ['t', 1], ['u', 2], ['v', 3], ['w', 4]];
    const stage = await mount({ files, pages: { u: 't', v: 'u', w: 'v' } });
    const outline = stage.outline();
    const keys = keysReachingWindow();
    stage.list.focus();
    // The first row has no board above it to go under, and no level above its own.
    expect(pressFocused(']', MOD).defaultPrevented).toBe(true);
    expect(pressFocused('[', MOD).defaultPrevented).toBe(true);
    // Under `s`, the sub-pages of `t` would end up five levels down.
    pressFocused('ArrowDown');
    expect(stage.cursor).toBe('t');
    expect(pressFocused(']', MOD).defaultPrevented).toBe(true);
    // An only sub-page has no sibling to go under.
    pressFocused('End');
    expect(stage.cursor).toBe('w');
    expect(pressFocused(']', MOD).defaultPrevented).toBe(true);

    expect(stage.outline()).toEqual(outline);
    expect(stage.toasts).toEqual([]);
    expect(document.querySelector('.toast')).toBeNull();
    expect(keys).toEqual([]);
  });

  test('they are the list’s keys only, and only with the shortcut modifier alone', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const keys = keysReachingWindow();
    stage.list.focus();
    pressFocused('End');

    // With Shift they are other shortcuts, of the canvas and of a browser: not acted on, and not passed on.
    expect(pressFocused('}', { ...MOD, shiftKey: true, code: 'BracketRight' }).defaultPrevented).toBe(false);
    expect(pressFocused(']', OTHER_MOD).defaultPrevented).toBe(false);
    expect(pressFocused(']', { ...MOD, altKey: true }).defaultPrevented).toBe(false);
    expect(pressFocused(']').defaultPrevented).toBe(false);

    // In the search box and in a name field they are not the list's.
    stage.sidebar.focusSearch();
    expect(pressFocused(']', MOD).defaultPrevented).toBe(false);
    stage.list.focus();
    pressFocused('F2');
    expect(document.activeElement).toBe(stage.nameField);
    expect(pressFocused(']', MOD).defaultPrevented).toBe(false);
    pressFocused('Escape');

    // Among search results there is no outline to move a row in: the key is taken, and that is all.
    stage.sidebar.focusSearch();
    type(stage.search, '戊');
    stage.list.focus();
    expect(pressFocused(']', MOD).defaultPrevented).toBe(true);
    type(stage.search, '');

    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(keys).toEqual([]);
  });
});

describe('dragging a row', () => {
  test('onto another board makes it a sub-page of that board', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    dragRow(stage, stage.row('戊'), stage.row('乙'));
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '    戊', '  丁']);
    await settle();
    expect(stage.stored.parents).toEqual({ ...NESTED, 戊: '乙' });
    // A drag: neither row was clicked, and the keyboard never left the canvas.
    expect(stage.current).toBe('甲');
    expect(stage.nameField).toBeNull();
    expect(stage.focusOnCanvas).toBe(true);
    expect(stage.toasts).toEqual([]);
  });

  test('a board takes its sub-pages along, and a folded board unfolds for what is let go on it', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED, folded: ['乙'] });
    dragRow(stage, stage.row('戊'), stage.row('乙'));
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '    戊', '  丁']);

    dragRow(stage, stage.row('乙'), stage.row('丁'));
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 丁', '    ▾ 乙', '      丙', '      戊']);
    await settle();
    expect(stage.stored).toEqual({ parents: { 丁: '甲', 乙: '丁', 丙: '乙', 戊: '乙' }, folded: [] });
  });

  test('while it lasts the sidebar says so, the name floats by the pointer, and the row under it is marked', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const row = stage.row('戊');
    expect(mouseDown(row, { pointerId: 3, clientX: 60, clientY: 100 }).defaultPrevented).toBe(true);
    // Only a press, so far.
    expect(stage.dragging).toBe(false);
    expect(stage.list.hasPointerCapture(3)).toBe(false);

    pointerOver(row);
    mouseMove(row, { pointerId: 3, buttons: 1, clientX: 60, clientY: 108 });
    expect(stage.dragging).toBe(true);
    // The pointer is the list's from here on.
    expect(stage.list.hasPointerCapture(3)).toBe(true);
    expect(stage.dragLabel!.textContent).toBe('戊');
    expect(stage.dragLabel!.style.transform).toBe('translate(74px, 122px)');
    // Over the row itself there is nothing to say.
    expect(stage.marks()).toEqual(['source 戊']);

    carryOver(stage.list, stage.row('丁'), { pointerId: 3 });
    expect(stage.marks()).toEqual(['source 戊', 'target 丁']);
    expect(stage.dragLabel!.style.transform).toBe('translate(74px, 174px)');
    carryOver(stage.list, stage.row('乙'), { pointerId: 3 });
    expect(stage.marks()).toEqual(['source 戊', 'target 乙']);
    expect(stage.focusOnCanvas).toBe(true);

    putDown(stage.list, { pointerId: 3 });
    expect(stage.dragging).toBe(false);
    expect(stage.list.hasPointerCapture(3)).toBe(false);
    expect(stage.dragLabel).toBeNull();
    expect(stage.marks()).toEqual([]);
    expect(stage.level('戊')).toBe(3);
  });

  test('a board that would end up too deep is refused: let go there, nothing moves and nothing is said', async () => {
    const stage = await mount({ files: DEEP, pages: CHAIN });
    pickUp(stage.row('e'));
    carryOver(stage.list, stage.row('d'));
    expect(stage.marks()).toEqual(['source e', 'refused d']);
    expect(stage.el.classList.contains('refusing')).toBe(true);
    // One level up there is room.
    carryOver(stage.list, stage.row('c'));
    expect(stage.marks()).toEqual(['source e', 'target c']);
    expect(stage.el.classList.contains('refusing')).toBe(false);
    carryOver(stage.list, stage.row('d'));
    putDown(stage.list);
    expect(stage.outline()).toEqual(DEEP_OUTLINE);
    expect(stage.el.classList.contains('refusing')).toBe(false);

    // The sub-pages count: `a` has three levels of them.
    pickUp(stage.row('a'));
    carryOver(stage.list, stage.row('e'));
    expect(stage.marks()).toEqual(['source a', 'refused e']);
    putDown(stage.list);
    expect(stage.outline()).toEqual(DEEP_OUTLINE);

    await settle();
    expect(stage.toasts).toEqual([]);
    expect(document.querySelector('.toast')).toBeNull();
    expect(stage.stored.parents).toEqual(CHAIN);
  });

  test('onto itself, the board it is under already, or one of its own sub-pages, nothing moves', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    pickUp(stage.row('乙'));
    // Itself and the board it is under: nothing would come of it, and nothing is marked.
    carryOver(stage.list, stage.row('乙'));
    expect(stage.marks()).toEqual(['source 乙']);
    carryOver(stage.list, stage.row('甲'));
    expect(stage.marks()).toEqual(['source 乙']);
    // Its own sub-page will not have it.
    carryOver(stage.list, stage.row('丙'));
    expect(stage.marks()).toEqual(['source 乙', 'refused 丙']);
    putDown(stage.list);

    for (const onto of ['乙', '甲', '丙']) dragRow(stage, stage.row('乙'), stage.row(onto));
    await settle();
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(stage.toasts).toEqual([]);
    expect(stage.current).toBe('甲');
  });

  test('onto the empty part of the list makes it a top-level board', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const body = bodyOf(stage);
    pickUp(stage.row('丙'));
    // Below the last row, and in the room beside the rows.
    carryOver(stage.list, body);
    expect(stage.marks()).toEqual(['source 丙', 'top']);
    carryOver(stage.list, stage.list);
    expect(stage.marks()).toEqual(['source 丙', 'top']);
    carryOver(stage.list, stage.row('戊'));
    expect(stage.marks()).toEqual(['source 丙', 'target 戊']);
    carryOver(stage.list, body);
    putDown(stage.list);
    expect(stage.outline()).toEqual(['▾ 甲', '  乙', '  丁', '丙', '戊']);
    expect(stage.marks()).toEqual([]);
    await settle();
    expect(stage.stored.parents).toEqual({ 乙: '甲', 丁: '甲' });

    // A board that is one already has nowhere to go there.
    pickUp(stage.row('戊'));
    carryOver(stage.list, body);
    expect(stage.marks()).toEqual(['source 戊']);
    putDown(stage.list);
    expect(stage.outline()).toEqual(['▾ 甲', '  乙', '  丁', '丙', '戊']);
  });

  test('let go anywhere else, nothing moves', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    // The rest of the sidebar, the canvas and its controls, out of the window.
    for (const elsewhere of [stage.footer, stage.folderButton, stage.resizer, stage.ui, document.body, null]) {
      pickUp(stage.row('丙'));
      carryOver(stage.list, elsewhere);
      expect(stage.marks()).toEqual(['source 丙']);
      putDown(stage.list);
      expect(stage.dragging).toBe(false);
    }
    await settle();
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(stage.current).toBe('甲');
    expect(stage.menus).toEqual([]);
    expect(stage.toasts).toEqual([]);
  });

  test('Escape calls the drag off, and is nobody else’s', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const keys = keysReachingWindow();
    pickUp(stage.row('戊'));
    carryOver(stage.list, stage.row('丁'));
    // The keyboard is on the canvas, where Escape would drop the selection and the tool.
    expect(pressFocused('Escape').defaultPrevented).toBe(true);
    expect(keys).toEqual([]);
    expect(stage.dragging).toBe(false);
    expect(stage.list.hasPointerCapture(0)).toBe(false);
    expect(stage.dragLabel).toBeNull();
    expect(stage.marks()).toEqual([]);
    // The button is still down. Let go over the board it was aimed at, nothing is filed.
    carryOver(stage.list, stage.row('丁'));
    expect(stage.marks()).toEqual([]);
    putDown(stage.list);
    expect(stage.outline()).toEqual(BOOK_OUTLINE);

    // With the keyboard in the search box, the Escape does not leave the box either.
    stage.sidebar.focusSearch();
    pickUp(stage.row('戊'));
    expect(stage.dragging).toBe(true);
    pressFocused('Escape');
    expect(stage.dragging).toBe(false);
    expect(document.activeElement).toBe(stage.search);
    expect(keys).toEqual([]);

    // Without a drag, Escape is what it was.
    pressFocused('Escape');
    expect(stage.focusOnCanvas).toBe(true);
    pressFocused('Escape');
    expect(keys).toEqual(['Escape']);
  });

  test('a cancelled pointer, a lost capture and a window that loses the focus call it off as well', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const ways = [
      () => stage.list.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })),
      () => stage.list.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true })),
      () => window.dispatchEvent(new Event('blur')),
    ];
    for (const callOff of ways) {
      pickUp(stage.row('戊'));
      carryOver(stage.list, stage.row('丁'));
      expect(stage.marks()).toEqual(['source 戊', 'target 丁']);
      callOff();
      expect(stage.dragging).toBe(false);
      expect(stage.list.hasPointerCapture(0)).toBe(false);
      expect(stage.dragLabel).toBeNull();
      expect(stage.marks()).toEqual([]);
      putDown(stage.list);
      expect(stage.outline()).toEqual(BOOK_OUTLINE);
    }
  });

  test('a board that is deleted meanwhile is no longer dragged', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    pickUp(stage.row('戊'));
    carryOver(stage.list, stage.row('丁'));
    // By another program, and the list hears of it.
    stage.folder.take('戊');
    await stage.ws.refresh();
    expect(stage.dragging).toBe(false);
    expect(stage.list.hasPointerCapture(0)).toBe(false);
    expect(stage.dragLabel).toBeNull();
    expect(stage.marks()).toEqual([]);
    putDown(stage.list);
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '  丁']);
    expect(stage.toasts).toEqual([]);
  });

  test('a search or a name field that opens meanwhile ends the drag', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    pickUp(stage.row('戊'));
    carryOver(stage.list, stage.row('丁'));
    // F2 on the canvas.
    stage.sidebar.renameCurrent();
    expect(stage.dragging).toBe(false);
    expect(stage.marks()).toEqual([]);
    expect(stage.nameField?.value).toBe('甲');
    pressFocused('Escape');

    pickUp(stage.row('戊'));
    carryOver(stage.list, stage.row('丁'));
    stage.sidebar.focusSearch();
    type(stage.search, '戊');
    expect(stage.dragging).toBe(false);
    expect(stage.dragLabel).toBeNull();
    putDown(stage.list);
    type(stage.search, '');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
  });

  test('a press that does not pull away is the click, or the double click, that it always was', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const row = stage.row('戊');
    mouseDown(row, { clientX: 60, clientY: 100 });
    // Five pixels are a hand that is not quite still.
    mouseMove(row, { buttons: 1, clientX: 63, clientY: 104 });
    expect(stage.dragging).toBe(false);
    mouseUp(row, { clientX: 63, clientY: 104 });
    await settle();
    expect(stage.current).toBe('戊');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);

    // A little further and it is a drag.
    mouseDown(row, { clientX: 60, clientY: 100 });
    mouseMove(row, { buttons: 1, clientX: 63, clientY: 105 });
    expect(stage.dragging).toBe(true);
    pressFocused('Escape');

    // A press that was let go where the list did not hear of it drags nothing when the pointer is back.
    mouseDown(row, { clientX: 60, clientY: 100 });
    mouseMove(row, { clientX: 60, clientY: 140 });
    mouseMove(row, { buttons: 1, clientX: 60, clientY: 180 });
    expect(stage.dragging).toBe(false);

    doubleClick(stage.row('丁'));
    expect(stage.nameField?.value).toBe('丁');
    expect(stage.dragging).toBe(false);
  });

  test('a row is dragged from wherever the pointer has got to, off the list too', async () => {
    const stage = await mount({ files: [['甲', 0], ['丁', 30]], pages: { 丁: '甲' } });
    const body = bodyOf(stage);
    const row = stage.row('丁');
    // Pressed near its bottom edge, the last row is left before the press is a drag. Nothing
    // has the pointer until then: its moves arrive at what it is over, below the rows.
    mouseDown(row, { clientX: 60, clientY: 130 });
    mouseMove(row, { buttons: 1, clientX: 60, clientY: 132 });
    expect(stage.dragging).toBe(false);
    pointerOver(body);
    mouseMove(body, { buttons: 1, clientX: 60, clientY: 136 });
    expect(stage.dragging).toBe(true);
    expect(stage.list.hasPointerCapture(0)).toBe(true);
    expect(stage.dragLabel!.textContent).toBe('丁');
    expect(stage.dragLabel!.style.transform).toBe('translate(74px, 150px)');
    expect(stage.marks()).toEqual(['source 丁', 'top']);
    mouseMove(body, { buttons: 1, clientX: 60, clientY: 200 });
    expect(stage.marks()).toEqual(['source 丁', 'top']);
    // Let go there, it is a top-level board.
    mouseUp(body, { clientX: 60, clientY: 260 });
    expect(stage.dragging).toBe(false);
    expect(stage.outline()).toEqual(['甲', '丁']);
    await settle();
    expect(stage.stored.parents).toEqual({});
    expect(stage.current).toBe('甲');

    // The first the page hears of the pointer after the press may be far from the row.
    dragRow(stage, stage.row('丁'), stage.row('甲'));
    expect(stage.outline()).toEqual(['▾ 甲', '  丁']);
    mouseDown(stage.row('丁'), { clientX: 60, clientY: 115 });
    pointerOver(body);
    mouseMove(body, { buttons: 1, clientX: 60, clientY: 155 });
    expect(stage.marks()).toEqual(['source 丁', 'top']);
    mouseUp(body, { clientX: 60, clientY: 155 });
    expect(stage.outline()).toEqual(['甲', '丁']);
  });

  test('pulled off the bottom of a long list, onto the footer, a row is dragged and the list scrolls', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const body = scrolling(stage);
    mouseDown(stage.row('丁'), { clientX: 60, clientY: 497 });
    pointerOver(stage.footer);
    mouseMove(stage.footer, { buttons: 1, clientX: 60, clientY: 510 });
    expect(stage.dragging).toBe(true);
    // Beyond the edge: six pixels a step.
    await advance(160);
    expect(body.scrollTop).toBe(60);
    mouseUp(stage.footer, { clientX: 60, clientY: 510 });
    await advance(160);
    expect(body.scrollTop).toBe(60);
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
  });

  test('a press that was let go off the list is over, and drags nothing afterwards', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const body = bodyOf(stage);
    /** Another press, not on a row, that wanders over the rows with the button down and is let go there. */
    const wander = (from: Element) => {
      mouseDown(from);
      pointerOver(stage.row('戊'));
      mouseMove(stage.row('戊'), { buttons: 1, clientX: 60, clientY: 160 });
      expect(stage.dragging).toBe(false);
      expect(stage.dragLabel).toBeNull();
      expect(stage.marks()).toEqual([]);
      expect(stage.list.hasPointerCapture(0)).toBe(false);
      stage.list.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 60, clientY: 160 }));
    };

    // The pointer slips off the row before the button comes up: the list is not where the release arrives.
    mouseDown(stage.row('丙'), { clientX: 60, clientY: 100 });
    mouseUp(body, { clientX: 60, clientY: 104 });
    await advance(10 * 60_000);
    wander(stage.folderButton);
    wander(body);

    // A release the page never hears of, out of the window: the next press, wherever, is another.
    mouseDown(stage.row('丙'), { clientX: 60, clientY: 100 });
    wander(stage.folderButton);
    mouseDown(stage.row('丙'), { clientX: 60, clientY: 100 });
    wander(stage.ui);

    await settle();
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
    expect(stage.stored.parents).toEqual(NESTED);
    expect(stage.current).toBe('甲');
    expect(stage.toasts).toEqual([]);
  });

  test('the click that the release makes is not a click on the row, nor the second of a double click', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const row = stage.row('戊');
    pickUp(row);
    carryOver(stage.list, stage.row('丁'));
    // Back over the row it began on, and let go there: a browser makes a click on that row of it.
    carryOver(stage.list, row);
    putDown(stage.list);
    await settle();
    expect(stage.current).toBe('甲');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);

    // The next press is a press like any other.
    click(row);
    await settle();
    expect(stage.current).toBe('戊');

    // A drag that begins as the second press of a double click: the system may still count it as one.
    pickUp(row, { detail: 2 });
    expect(stage.dragging).toBe(true);
    putDown(stage.list, { detail: 2 });
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
    expect(stage.nameField).toBeNull();

    // And one that was called off is still not a click when the button comes up.
    pickUp(stage.row('丁'));
    pressFocused('Escape');
    putDown(stage.list);
    await settle();
    expect(stage.current).toBe('戊');
  });

  test('the other button pressed in the middle of a drag is not a press of its own', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const row = stage.row('戊');
    pickUp(row);
    // With the first still down, the list has the pointer: that is where the press and its menu request arrive.
    stage.list.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, buttons: 3, detail: 1 }));
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    stage.list.dispatchEvent(menu);
    // No menu, a row's or the system's, and the drag goes on.
    expect(menu.defaultPrevented).toBe(true);
    expect(stage.menus).toEqual([]);
    expect(stage.dragging).toBe(true);
    carryOver(stage.list, row);
    putDown(stage.list);
    await settle();
    // Its release is still the end of a drag, not a click on the row.
    expect(stage.current).toBe('甲');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);

    // Without a drag the menu is the row's, as ever.
    rightClick(row);
    expect(stage.menus).toHaveLength(1);
  });

  test('nor is it one after the drag was called off: the release of the first button is still no click', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const row = stage.row('戊');
    const ways = [() => void pressFocused('Escape'), () => void window.dispatchEvent(new Event('blur'))];
    // The secondary button after the one, the middle button after the other.
    for (const [index, callOff] of ways.entries()) {
      pickUp(row);
      carryOver(stage.list, stage.row('丁'));
      callOff();
      expect(stage.dragging).toBe(false);
      // The first button is still down, so the pointer has no press to tell of: only the mouse has.
      row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 - index, buttons: 3 + 2 * index, detail: 1 }));
      carryOver(stage.list, row);
      putDown(stage.list);
      await settle();
      expect(stage.current).toBe('甲');
      expect(stage.outline()).toEqual(BOOK_OUTLINE);
    }

    // The next press of the first button is a press like any other.
    click(row);
    await settle();
    expect(stage.current).toBe('戊');
  });

  test('a press that asks for a menu does not go on to drag the row', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const row = stage.row('戊');
    /** The other button goes down with the first still held, and asks for the menu of what it is over. */
    const askMenu = (over: Element) => {
      over.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, buttons: 3, detail: 1 }));
      rightClick(over);
    };
    /** The first button, still down, pulls away, over another row, and is let go there. */
    const pullAway = () => {
      pointerOver(stage.row('乙'));
      mouseMove(row, { buttons: 1, clientX: 60, clientY: 108 });
      expect(stage.dragging).toBe(false);
      expect(stage.dragLabel).toBeNull();
      expect(stage.marks()).toEqual([]);
      stage.list.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 60, clientY: 108 }));
      expect(stage.outline()).toEqual(BOOK_OUTLINE);
    };

    mouseDown(row, { clientX: 60, clientY: 100 });
    askMenu(row);
    expect(stage.menus).toHaveLength(1);
    pullAway();
    // The menu is the one that was asked for, and what it says of the row is still so.
    expect(stage.menuShowing).toBe(true);
    expect(stage.item('升一级').disabled).toBe(true);
    stage.closeMenu();

    // Asked for where the pointer had got to, a step off the list, the menu is not the sidebar's. The press is over all the same.
    mouseDown(row, { clientX: 60, clientY: 100 });
    askMenu(bodyOf(stage));
    expect(stage.menus).toHaveLength(1);
    pullAway();

    // A menu asked for with a key, the button still down, is the end of the press as well.
    stage.list.focus();
    mouseDown(row, { clientX: 60, clientY: 100 });
    pressFocused('F10', { shiftKey: true });
    expect(stage.menus).toHaveLength(2);
    pullAway();
    expect(stage.menuShowing).toBe(true);
    stage.closeMenu();
    // And once the row is being dragged, the key gets no menu either.
    pickUp(row);
    expect(pressFocused('ContextMenu').defaultPrevented).toBe(true);
    expect(stage.menus).toHaveLength(2);
    expect(stage.dragging).toBe(true);
    pressFocused('Escape');

    await settle();
    expect(stage.stored.parents).toEqual(NESTED);
    expect(stage.current).toBe('甲');
  });

  test('nothing is dragged out of search results, nor while a name is being edited', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    stage.sidebar.focusSearch();
    type(stage.search, '丁');
    pickUp(stage.row('丁'));
    expect(stage.dragging).toBe(false);
    carryOver(stage.list, bodyOf(stage));
    expect(stage.marks()).toEqual([]);
    // Let go on the row again, the press is the click on a result that it always was.
    carryOver(stage.list, stage.row('丁'));
    putDown(stage.list);
    await settle();
    expect(stage.current).toBe('丁');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);

    // A press while a name is being edited is what accepts the name.
    stage.sidebar.renameCurrent();
    type(stage.nameField!, '新');
    pickUp(stage.row('戊'));
    expect(stage.dragging).toBe(false);
    carryOver(stage.list, stage.row('乙'));
    putDown(stage.list);
    await settle();
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    丙', '  新', '戊']);
  });

  test('only the primary button drags', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const row = stage.row('戊');
    for (const button of [1, 2]) {
      mouseDown(row, { button, clientX: 60, clientY: 100 });
      // Whatever buttons are down by the time the pointer moves.
      mouseMove(row, { buttons: 7, clientX: 60, clientY: 140 });
      expect(stage.dragging).toBe(false);
      expect(stage.list.hasPointerCapture(0)).toBe(false);
    }
    // Nor does a finger, which scrolls the list.
    pickUp(row, { pointerType: 'touch' });
    expect(stage.dragging).toBe(false);
    // The buttons of a row are pressed, not dragged by.
    for (const button of [stage.foldButton('甲')!, row.querySelector('.file-more')!]) {
      mouseDown(button, { clientX: 60, clientY: 100 });
      mouseMove(button, { buttons: 1, clientX: 60, clientY: 140 });
      expect(stage.dragging).toBe(false);
    }
  });

  test('on macOS a press with Ctrl held is the secondary click, and drags no row', async () => {
    const mac = await mount({ module: await sidebarOn('MacIntel'), files: BOOK, pages: NESTED });
    pickUp(mac.row('戊'), { ctrlKey: true });
    expect(mac.dragging).toBe(false);
    // ⌘ changes nothing about a press.
    pickUp(mac.row('戊'), { metaKey: true });
    expect(mac.dragging).toBe(true);
    pressFocused('Escape');
    expect(mac.dragging).toBe(false);

    // Elsewhere a press with Ctrl held is a press like any other.
    const windows = await mount({ module: await sidebarOn('Win32'), files: BOOK, pages: NESTED });
    pickUp(windows.row('戊'), { ctrlKey: true });
    expect(windows.dragging).toBe(true);
    pressFocused('Escape');
  });

  test('one pointer drags at a time', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    pickUp(stage.row('戊'), { pointerId: 1 });
    // A pointer that did not start the drag has no part in it.
    carryOver(stage.list, stage.row('丁'), { pointerId: 2 });
    expect(stage.marks()).toEqual(['source 戊']);
    putDown(stage.list, { pointerId: 2 });
    expect(stage.dragging).toBe(true);

    // A new press takes over from a drag whose release never came.
    mouseDown(stage.row('丁'), { pointerId: 2 });
    expect(stage.dragging).toBe(false);
    expect(stage.list.hasPointerCapture(1)).toBe(false);
    expect(stage.marks()).toEqual([]);
    mouseUp(stage.row('丁'), { pointerId: 2 });
    await settle();
    expect(stage.current).toBe('丁');
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
  });

  test('only the row that moves is taken out of the list, whatever moved it', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const rowOf = new Map(stage.rows().map((row) => [row.dataset.name, row]));
    const changes = watch(stage.list);
    dragRow(stage, stage.row('戊'), stage.row('乙'));
    expect(stage.names()).toEqual(['甲', '乙', '丙', '戊', '丁']);
    expect(changes.removed()).toEqual([rowOf.get('戊.inkboard')]);

    changes.reset();
    rightClick(stage.row('丙'));
    stage.pick('升一级');
    expect(stage.names()).toEqual(['甲', '乙', '戊', '丙', '丁']);
    expect(changes.removed()).toHaveLength(1);

    changes.reset();
    stage.list.focus();
    pressFocused('End');
    pressFocused('[', MOD);
    expect(stage.names()).toEqual(['甲', '乙', '戊', '丙', '丁']);
    pressFocused('[', MOD);
    expect(stage.names()).toEqual(['甲', '乙', '戊', '丙', '丁']);
    expect(changes.removed()).toEqual([]);

    expect(stage.rows().every((row) => rowOf.get(row.dataset.name) === row)).toBe(true);
    expect(stage.list.children).toHaveLength(5);
  });

  test('held near the top or the bottom of the list, a drag scrolls it slowly', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const body = scrolling(stage);
    const over = stage.row('丁');

    pickUp(stage.row('戊'));
    carryOver(stage.list, over, { clientY: 300 });
    await advance(200);
    expect(body.scrollTop).toBe(0);

    // Within 28 pixels of the bottom it creeps: half way in, 3 pixels a step.
    carryOver(stage.list, over, { clientY: 486 });
    await advance(160);
    expect(body.scrollTop).toBe(30);
    // At the edge and beyond, twice that.
    carryOver(stage.list, over, { clientY: 520 });
    await advance(160);
    expect(body.scrollTop).toBe(90);
    // Away from the edge it stops.
    carryOver(stage.list, over, { clientY: 300 });
    await advance(160);
    expect(body.scrollTop).toBe(90);

    // Back up at the top, and not past the first row.
    carryOver(stage.list, over, { clientY: 100 });
    await advance(160);
    expect(body.scrollTop).toBe(30);
    await advance(1000);
    expect(body.scrollTop).toBe(0);
    // Nor past the last.
    carryOver(stage.list, over, { clientY: 500 });
    await advance(16 * 300);
    expect(body.scrollTop).toBe(1200);

    // It ends with the drag.
    carryOver(stage.list, over, { clientY: 100 });
    putDown(stage.list);
    await advance(160);
    expect(body.scrollTop).toBe(1200);
    expect(stage.level('戊')).toBe(3);
  });

  test('a drag held beside the list, out over the canvas, does not scroll it', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const body = scrolling(stage);
    pickUp(stage.row('戊'));
    // Level with the last rows on show, and far to the right of them.
    carryOver(stage.list, document.body, { clientX: 950, clientY: 495 });
    expect(stage.marks()).toEqual(['source 戊']);
    await advance(1000);
    expect(body.scrollTop).toBe(0);
    // Level with the first, and to the left of the window.
    carryOver(stage.list, null, { clientX: -20, clientY: 105 });
    body.scrollTop = 90;
    await advance(1000);
    expect(body.scrollTop).toBe(90);

    // Back over the list at that height it creeps, up to its very edge.
    carryOver(stage.list, stage.row('丁'), { clientX: 248, clientY: 105 });
    await advance(160);
    expect(body.scrollTop).toBe(40);
    // Let go beside the list, it is left where the user saw it last.
    carryOver(stage.list, document.body, { clientX: 950, clientY: 105 });
    putDown(stage.list);
    await advance(1000);
    expect(body.scrollTop).toBe(40);
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
  });

  test('the mark follows the rows as they move under a pointer that holds still', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    pickUp(stage.row('戊'));
    carryOver(stage.list, stage.row('丁'));
    expect(stage.marks()).toEqual(['source 戊', 'target 丁']);

    // The wheel scrolls the list.
    pointerOver(stage.row('乙'));
    bodyOf(stage).dispatchEvent(new Event('scroll'));
    expect(stage.marks()).toEqual(['source 戊', 'target 乙']);

    // The list is drawn again, with other rows where these were.
    pointerOver(stage.row('丙'));
    await advance(60_000);
    expect(stage.marks()).toEqual(['source 戊', 'target 丙']);

    putDown(stage.list);
    expect(stage.outline()).toEqual(['▾ 甲', '  ▾ 乙', '    ▾ 丙', '      戊', '  丁']);
  });

  test('hiding the sidebar ends a drag', async () => {
    const stage = await mount({ files: BOOK, pages: NESTED });
    const keys = keysReachingWindow();
    pickUp(stage.row('戊'));
    carryOver(stage.list, stage.row('丁'));

    stage.sidebar.toggle();
    expect(stage.dragging).toBe(false);
    expect(stage.list.hasPointerCapture(0)).toBe(false);
    expect(stage.dragLabel).toBeNull();
    expect(stage.marks()).toEqual([]);
    // Escape is the canvas's again.
    pressFocused('Escape');
    expect(keys).toEqual(['Escape']);

    // The button that was down when the sidebar went is not dragging the row that came back.
    stage.sidebar.toggle();
    carryOver(stage.list, stage.row('丁'));
    putDown(stage.list);
    expect(stage.outline()).toEqual(BOOK_OUTLINE);
  });
});
