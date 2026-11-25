// @vitest-environment happy-dom
/**
 * The workspace sidebar, driven the way a user drives it: clicks, keys and
 * typing against the real `Workspace` over a folder in memory. What is
 * checked is what the page shows and where the keyboard focus and the keys
 * end up.
 */

import { describe, expect, onTestFinished, test } from 'vitest';
import {
  MOD,
  OTHER_MOD,
  advance,
  click,
  clipboard,
  compose,
  doubleClick,
  endComposition,
  keysReachingWindow,
  mount,
  mouseDown,
  mouseUp,
  pressFocused,
  scrolls,
  settle,
  sidebarOn,
  type,
  useFakeClock,
  watch,
  windowBlur,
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

const box = (left: number, bottom: number) => ({ left, bottom }) as DOMRect;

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
    expect(stage.menuLabels).toEqual(['打开', '重命名', '创建副本', '---', '删除']);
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
    expect(windows.menuLabels).toEqual(['打开', '重命名', '创建副本', '在文件管理器中显示', '---', '移到回收站']);
    expect(windows.item('移到回收站').shortcut).toBe('Delete');

    const mac = await mount({ module: await sidebarOn('MacIntel'), root: '/Users/me/画板', files });
    mac.row('甲').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(mac.menuLabels).toEqual(['打开', '重命名', '创建副本', '在访达中显示', '---', '移到废纸篓']);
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
