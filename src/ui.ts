import type { BoardStyle } from './boardStyle';
import type { CommandId, RunCommand } from './commands';
import {
  BACKGROUND_COLORS,
  CANVAS_COLORS,
  FONT_SIZES,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  STROKE_COLORS,
  nextFontSize,
} from './constants';
import { h, openModal, setDialogHost, toast } from './dom';
import { applicableStyles, type Editor } from './editor';
import { isShape } from './elements';
import { renderToCanvas, type ExportOptions } from './export';
import { fontFamilyCss } from './fonts';
import { ICONS } from './icons';
import { copyImage, exportImage, exportTargets } from './io';
import { pasteClipboard, type TextForms } from './pictureIntake';
import { pictureIds } from './pictures';
import type { PointerHooks } from './pointer';
import type { CurrentStyle, FontFamily, ToolType } from './types';
import { clamp } from './math';
import { IS_MAC } from './util';

export interface UI extends PointerHooks {
  /** Opens a popup menu at a window position, kept inside the window. */
  openMenuAt(clientX: number, clientY: number, items: (MenuItem | null)[]): void;
  openExportDialog(): void;
  openHelp(): void;
}

const MOD = IS_MAC ? '⌘' : 'Ctrl+';
const SHIFT = IS_MAC ? '⇧' : 'Shift+';

const TOOLS: { tool: ToolType; icon: string; label: string; key: string }[] = [
  { tool: 'hand', icon: ICONS.hand, label: '抓手', key: 'H' },
  { tool: 'selection', icon: ICONS.selection, label: '选择', key: '1' },
  { tool: 'rectangle', icon: ICONS.rectangle, label: '矩形', key: '2' },
  { tool: 'diamond', icon: ICONS.diamond, label: '菱形', key: '3' },
  { tool: 'ellipse', icon: ICONS.ellipse, label: '椭圆', key: '4' },
  { tool: 'arrow', icon: ICONS.arrow, label: '箭头', key: '5' },
  { tool: 'line', icon: ICONS.line, label: '线条', key: '6' },
  { tool: 'freedraw', icon: ICONS.freedraw, label: '画笔', key: '7' },
  { tool: 'text', icon: ICONS.text, label: '文字', key: '8' },
  { tool: 'formula', icon: ICONS.formula, label: '公式', key: '9' },
  { tool: 'markdown', icon: ICONS.markdown, label: 'Markdown', key: 'M' },
  { tool: 'eraser', icon: ICONS.eraser, label: '橡皮', key: '0' },
];

/** Tools that create elements, and so show the style panel before anything is selected. */
const CREATION_TOOLS: ReadonlySet<string> = new Set(['rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'formula', 'markdown']);

export interface MenuItem {
  icon?: string;
  label: string;
  shortcut?: string;
  run(): void;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
}

function menuList(items: (MenuItem | null)[], onPick: () => void): HTMLElement {
  const list = h('div', { class: 'menu-list', role: 'menu' });
  // Callers leave out items that do not apply; drop separators that end up leading, trailing or doubled.
  const shown = items.filter((item, index) => item || (items[index - 1] && items.slice(index + 1).some(Boolean)));
  for (const item of shown) {
    if (!item) {
      list.append(h('div', { class: 'menu-sep' }));
      continue;
    }
    list.append(
      h(
        'button',
        {
          class: `menu-item${item.danger ? ' danger' : ''}`,
          role: 'menuitem',
          disabled: item.disabled,
          onclick: () => {
            onPick();
            item.run();
          },
        },
        h('span', { class: 'menu-icon', html: item.checked ? ICONS.check : (item.icon ?? '') }),
        h('span', { class: 'menu-label' }, item.label),
        item.shortcut ? h('kbd', {}, item.shortcut) : null,
      ),
    );
  }
  return list;
}

export function mountUI(root: HTMLElement, editor: Editor, run: RunCommand): UI {
  const { store } = editor;
  const ui = h('div', { class: 'ui' });
  root.append(ui);
  setDialogHost(root);
  editor.notify = toast;

  // Clicking a button must not take keyboard focus from the canvas (or from
  // text being edited), or the next shortcut would re-trigger the button.
  ui.addEventListener('mousedown', (event) => {
    if ((event.target as Element).closest('button')) event.preventDefault();
  });

  const syncs: (() => void)[] = [];

  // ---------------------------------------------------------------- toolbar

  const lockButton = h('button', {
    class: 'tool-btn',
    title: '保持所选工具（画完不切回选择）— Q',
    'aria-label': '保持所选工具',
    onclick: () => store.setApp({ toolLocked: !store.app.toolLocked }),
  });
  const toolButtons = TOOLS.map(({ tool, icon, label, key }) =>
    h(
      'button',
      {
        class: 'tool-btn',
        title: `${label} — ${key}`,
        'aria-label': label,
        onclick: () => editor.setTool(tool),
      },
      h('span', { html: icon }),
      h('span', { class: 'tool-key' }, key),
    ),
  );
  // Not a tool: it puts pictures on the drawing at once, and what is selected or being drawn with stays as it is.
  const pictureButton = h(
    'button',
    { class: 'tool-btn', title: '插入图片 — I', 'aria-label': '插入图片', onclick: () => run('insert_image') },
    h('span', { html: ICONS.picture }),
    h('span', { class: 'tool-key' }, 'I'),
  );
  ui.append(
    h(
      'div',
      { class: 'toolbar island', role: 'toolbar' },
      lockButton,
      h('div', { class: 'divider' }),
      // With what else puts something on the drawing, before the eraser.
      ...toolButtons.slice(0, 11),
      pictureButton,
      toolButtons[11],
    ),
  );
  syncs.push(() => {
    const { tool, toolLocked } = store.app;
    lockButton.innerHTML = toolLocked ? ICONS.lock : ICONS.unlock;
    lockButton.setAttribute('aria-pressed', String(toolLocked));
    toolButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(TOOLS[i].tool === tool)));
  });

  // ------------------------------------------------------------- main menu

  let popup: HTMLElement | null = null;
  /** What had the keyboard focus when the popup opened; Escape gives it back. */
  let focusBeforePopup: Element | null = null;
  const closePopups = () => {
    popup?.remove();
    popup = null;
    focusBeforePopup = null;
    menuButton.setAttribute('aria-expanded', 'false');
  };
  /** Shows `el` as the one open popup. */
  const showPopup = (el: HTMLElement) => {
    closePopups();
    focusBeforePopup = document.activeElement;
    popup = el;
    ui.append(el);
  };

  // A popup is operated with the arrow keys and closed with Escape wherever
  // the focus is: it opens without taking the focus, so that a menu opened
  // with the mouse shows no focus ring.
  window.addEventListener(
    'keydown',
    (event) => {
      if (!popup || event.isComposing) return;
      const items = Array.from(popup.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)'));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const { key } = event;
      if (key === 'Escape' || key === 'Tab') {
        const back = focusBeforePopup;
        const focusInside = popup.contains(document.activeElement);
        closePopups();
        if (focusInside && back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
      } else if (items.length && (key === 'ArrowDown' || key === 'ArrowUp')) {
        const step = key === 'ArrowDown' ? 1 : -1;
        items[index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length].focus();
      } else if (items.length && (key === 'Home' || key === 'End')) {
        items[key === 'Home' ? 0 : items.length - 1].focus();
      } else if (items.length && (key === 'Enter' || key === ' ')) {
        // A focused item's own click handles it. Either way the key belongs to
        // the menu, not to the canvas or the list underneath.
        event.stopPropagation();
        if (index < 0) event.preventDefault();
        return;
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );

  const canvasSwatches = () =>
    h(
      'div',
      { class: 'menu-row' },
      h('span', { class: 'menu-row-label' }, '画布背景'),
      h(
        'div',
        { class: 'swatches' },
        ...CANVAS_COLORS.map((color) =>
          h('button', {
            class: `swatch${store.app.viewBackgroundColor === color ? ' active' : ''}`,
            style: `--swatch:${color}`,
            title: color,
            onclick: () => {
              store.setApp({ viewBackgroundColor: color });
              closePopups();
            },
          }),
        ),
      ),
    );

  const command = (id: CommandId, label: string, icon: string, shortcut?: string, extra: Partial<MenuItem> = {}): MenuItem => ({
    label,
    icon,
    shortcut,
    run: () => run(id),
    ...extra,
  });

  const openMainMenu = () => {
    if (popup?.classList.contains('main-menu')) {
      closePopups();
      return;
    }
    const { gridEnabled, theme } = store.app;
    const boardStyle = editor.boardStyle();
    const list = menuList(
      [
        command('new', '新建画板', ICONS.fileNew, `${MOD}N`),
        command('open', '打开画板…', ICONS.open, `${MOD}O`),
        command('import', '导入文件…', ICONS.fileNew, `${SHIFT}${MOD}O`),
        command('insert_image', '插入图片…', ICONS.picture, 'I'),
        command('save', '立即保存', ICONS.save, `${MOD}S`),
        command('save_as', '导出画板文件…', ICONS.save, `${SHIFT}${MOD}S`),
        command('export', '导出图片…', ICONS.image, `${SHIFT}${MOD}E`),
        null,
        command('toggle_sidebar', '显示侧边栏', ICONS.sidebar, `${MOD}\\`, { checked: root.classList.contains('sidebar-open') }),
        command('toggle_grid', '显示网格', ICONS.grid, `${MOD}'`, { checked: gridEnabled }),
        command('toggle_theme', theme === 'dark' ? '浅色模式' : '深色模式', theme === 'dark' ? ICONS.sun : ICONS.moon),
        command('zoom_fit', '缩放以适应内容', ICONS.fit, `${SHIFT}1`),
        null,
        command('style_sketch', '手绘风格', ICONS.roughSome, undefined, { checked: boardStyle === 'sketch' }),
        command('style_clean', '工整风格', ICONS.roughNone, undefined, { checked: boardStyle === 'clean' }),
        null,
        command('help', '快捷键', ICONS.help, '?'),
      ],
      closePopups,
    );
    showPopup(h('div', { class: 'popup main-menu island' }, list, h('div', { class: 'menu-sep' }), canvasSwatches()));
    menuButton.setAttribute('aria-expanded', 'true');
  };

  const menuButton = h('button', {
    class: 'island icon-btn menu-btn',
    title: '菜单',
    'aria-label': '菜单',
    'aria-haspopup': 'menu',
    html: ICONS.menu,
    onclick: openMainMenu,
  });
  ui.append(
    // Shown while the sidebar is hidden; the sidebar has its own button to hide it.
    h('button', {
      class: 'island icon-btn sidebar-btn',
      title: `显示侧边栏 — ${MOD}\\`,
      'aria-label': '显示侧边栏',
      html: ICONS.sidebar,
      onclick: () => run('toggle_sidebar'),
    }),
    menuButton,
    h(
      'button',
      { class: 'island text-btn export-btn', title: `导出图片 — ${SHIFT}${MOD}E`, onclick: () => run('export') },
      h('span', { html: ICONS.image }),
      '导出',
    ),
  );

  document.addEventListener('pointerdown', (event) => {
    const target = event.target as Element;
    if (popup && !popup.contains(target) && !menuButton.contains(target)) closePopups();
  });

  // ----------------------------------------------------------- context menu

  const copyToSystem = (text: string | null) => {
    if (text) void navigator.clipboard?.writeText(text).catch(() => {});
  };

  /**
   * What of the system clipboard, read whole, ⌘V would paste: its text and, if it has a picture, that; and,
   * where it has both, in which other forms the text is there, which tells which of the two was copied.
   */
  const pastable = async (items: ClipboardItems): Promise<{ text: string; pictures: Blob[]; forms: TextForms }> => {
    let text: string | null = null;
    let picture: Blob | null = null;
    for (const item of items) {
      if (text === null && item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
      // What was copied as a picture is often there in several kinds, the same picture each time: the first will do.
      const kind = picture ? undefined : item.types.find((type) => type.startsWith('image/'));
      if (kind) picture = await item.getType(kind);
    }
    const forms: TextForms = {};
    if (text?.trim() && picture) {
      // That there is rich text says enough: it is not read.
      forms.rtf = items.some((item) => item.types.includes('text/rtf'));
      const formatted = items.find((item) => item.types.includes('text/html'));
      if (formatted) forms.html = await (await formatted.getType('text/html')).text();
    }
    return { text: text ?? '', pictures: picture ? [picture] : [], forms };
  };

  const openContextMenu = (clientX: number, clientY: number) => {
    closePopups();
    const hasSelection = store.app.selectedIds.size > 0;
    const paste: MenuItem = {
      label: '粘贴',
      shortcut: `${MOD}V`,
      run: () => {
        // The system clipboard is the truth: something newer may have been
        // copied elsewhere. What was last copied here covers the case where
        // reading it is not allowed.
        const fallback = () => (editor.hasClipboard ? editor.paste() : toast(`请使用 ${MOD}V 粘贴`));
        const pasteText = () => {
          if (navigator.clipboard?.readText) {
            void navigator.clipboard.readText().then((text) => (text ? editor.paste(text) : fallback()), fallback);
          } else {
            fallback();
          }
        };
        // Read whole first: a screenshot or a copied picture is no text. Where that is not to be had, its text alone.
        if (navigator.clipboard?.read) {
          void navigator.clipboard
            .read()
            .then(pastable)
            .then(({ text, pictures, forms }) => {
              if (!pasteClipboard(editor, text, pictures, forms)) pasteText();
            }, pasteText);
        } else {
          pasteText();
        }
      },
    };
    const selected = store.selected();
    const formula = selected.length === 1 && selected[0].type === 'formula' ? selected[0] : null;
    const note = selected.length === 1 && selected[0].type === 'markdown' ? selected[0] : null;
    const items: (MenuItem | null)[] = hasSelection
      ? [
          formula ? { label: '编辑公式', shortcut: 'Enter', run: () => editor.editText(formula.id) } : null,
          formula ? { label: '复制 LaTeX 源码', run: () => copyToSystem(formula.latex) } : null,
          note ? { label: '编辑 Markdown', shortcut: 'Enter', run: () => editor.editText(note.id) } : null,
          note ? { label: '复制 Markdown 源码', run: () => copyToSystem(note.source) } : null,
          null,
          { label: '剪切', shortcut: `${MOD}X`, run: () => copyToSystem(editor.cutSelection()) },
          { label: '复制', shortcut: `${MOD}C`, run: () => copyToSystem(editor.copySelection()) },
          paste,
          { label: '创建副本', shortcut: `${MOD}D`, run: () => editor.duplicateSelected() },
          null,
          { label: '置于顶层', shortcut: `${SHIFT}${MOD}]`, run: () => editor.reorder('front') },
          { label: '上移一层', shortcut: `${MOD}]`, run: () => editor.reorder('forward') },
          { label: '下移一层', shortcut: `${MOD}[`, run: () => editor.reorder('backward') },
          { label: '置于底层', shortcut: `${SHIFT}${MOD}[`, run: () => editor.reorder('back') },
          null,
          { label: '组合', shortcut: `${MOD}G`, run: () => editor.group(), disabled: !editor.canGroup },
          { label: '取消组合', shortcut: `${SHIFT}${MOD}G`, run: () => editor.ungroup(), disabled: !editor.canUngroup },
          null,
          { label: '删除', shortcut: 'Delete', run: () => editor.deleteSelected(), danger: true },
        ]
      : [
          paste,
          { label: '插入图片…', shortcut: 'I', run: () => run('insert_image') },
          { label: '全选', shortcut: `${MOD}A`, run: () => editor.selectAll() },
          null,
          { label: '显示网格', shortcut: `${MOD}'`, run: () => run('toggle_grid'), checked: store.app.gridEnabled },
          { label: '缩放以适应内容', shortcut: `${SHIFT}1`, run: () => run('zoom_fit') },
          { label: '导出图片…', shortcut: `${SHIFT}${MOD}E`, run: () => run('export') },
        ];
    openMenuAt(clientX, clientY, items);
  };

  const openMenuAt = (clientX: number, clientY: number, items: (MenuItem | null)[]) => {
    const menu = h('div', { class: 'popup context-menu island' }, menuList(items, closePopups));
    showPopup(menu);
    // Open at the given point, kept inside the window. The popup is placed
    // relative to the floating UI, which starts to the right of the sidebar,
    // while the point may be over the sidebar: hence the offset by `bounds`.
    const bounds = ui.getBoundingClientRect();
    const margin = 8;
    const x = Math.max(margin, Math.min(clientX, window.innerWidth - menu.offsetWidth - margin));
    const y = Math.max(margin, Math.min(clientY, window.innerHeight - menu.offsetHeight - margin));
    menu.style.left = `${x - bounds.left}px`;
    menu.style.top = `${y - bounds.top}px`;
  };

  // ------------------------------------------------------------ style panel

  type Value<K extends keyof CurrentStyle> = CurrentStyle[K];
  const panelSyncs: ((values: CurrentStyle) => void)[] = [];

  const section = (title: string, ...content: HTMLElement[]) =>
    h('section', { class: 'panel-section' }, h('h3', {}, title), ...content);

  function optionGroup<K extends keyof CurrentStyle>(
    key: K,
    options: { value: Value<K>; title: string; html: string; style?: string }[],
    className = '',
  ): HTMLElement {
    const buttons = options.map((option) =>
      h('button', {
        class: 'option-btn',
        title: option.title,
        'aria-label': option.title,
        html: option.html,
        style: option.style,
        onclick: () => editor.applyStyle({ [key]: option.value } as Partial<CurrentStyle>),
      }),
    );
    panelSyncs.push((values) =>
      buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(options[i].value === values[key]))),
    );
    return h('div', { class: `option-group ${className}` }, ...buttons);
  }

  function colorRow(key: 'strokeColor' | 'backgroundColor', colors: readonly string[]): HTMLElement {
    const buttons = colors.map((color) =>
      h('button', {
        class: `swatch${color === 'transparent' ? ' swatch-none' : ''}`,
        style: `--swatch:${color}`,
        title: color === 'transparent' ? '透明' : color,
        'aria-label': color === 'transparent' ? '透明' : color,
        onclick: () => editor.applyStyle({ [key]: color }),
      }),
    );
    const custom = h('input', { type: 'color', class: 'swatch swatch-custom', title: '自定义颜色', 'aria-label': '自定义颜色' });
    // The picker reports every colour it passes over; only the final one is an undo step.
    custom.addEventListener('input', () => editor.applyStyle({ [key]: custom.value }, false));
    custom.addEventListener('change', () => editor.commitStyle());
    panelSyncs.push((values) => {
      const value = values[key];
      buttons.forEach((button, i) => button.classList.toggle('active', colors[i] === value));
      const isCustom = !colors.includes(value);
      custom.classList.toggle('active', isCustom);
      if (isCustom && /^#[0-9a-f]{6}$/i.test(value) && document.activeElement !== custom) custom.value = value;
    });
    return h('div', { class: 'swatches' }, ...buttons, h('div', { class: 'divider' }), custom);
  }

  const opacity = h('input', { type: 'range', min: 0, max: 100, step: 10, class: 'slider', 'aria-label': '透明度' });
  let sliding = false;
  opacity.addEventListener('pointerdown', () => (sliding = true));
  // A press that changes nothing fires no `change`; without these the slider would stop following the selection.
  for (const type of ['pointerup', 'pointercancel', 'blur']) opacity.addEventListener(type, () => (sliding = false));
  opacity.addEventListener('input', () => editor.applyStyle({ opacity: Number(opacity.value) }, false));
  opacity.addEventListener('change', () => {
    sliding = false;
    editor.commitStyle();
    opacity.blur();
  });
  panelSyncs.push((values) => {
    if (!sliding) opacity.value = String(values.opacity);
  });

  // Any font size, not only the four presets: stepped through the usual sizes or typed in.
  const formatSize = (size: number) => String(Math.round(size * 10) / 10);
  /** Size the panel shows: that of the selection, or the one new elements get. */
  let shownSize = store.app.current.fontSize;
  /** What that size belongs to: the elements it is set on, or the tool whose new elements get it. */
  let sizeSubject = '';
  /** The field holds something typed that has not been applied yet. */
  let typing = false;
  const sizeInput = h('input', {
    class: 'size-input',
    type: 'text',
    inputmode: 'decimal',
    autocomplete: 'off',
    spellcheck: 'false',
    title: '字号（像素），可直接输入',
    'aria-label': '字号（像素）',
    // Text being edited stays open while its size is typed here.
    'data-keeps-editing': '',
  });
  const sizeDown = h('button', { class: 'option-btn', title: '减小字号', 'aria-label': '减小字号', html: ICONS.minus, onclick: () => stepSize(-1) });
  const sizeUp = h('button', { class: 'option-btn', title: '增大字号', 'aria-label': '增大字号', html: ICONS.plus, onclick: () => stepSize(1) });
  /** What is typed in the field as a size, or null if it is not one. Full-width digits count. */
  const typedSize = (): number | null => {
    const size = Number(sizeInput.value.normalize('NFKC').trim().replace(/px$/i, ''));
    return Number.isFinite(size) && size > 0 ? size : null;
  };
  /** The size a step starts from: one just typed, if there is one. */
  const stepBase = () => (typing ? typedSize() : null) ?? shownSize;
  /** A step is offered as long as there is a size further that way. */
  const syncSteps = () => {
    const base = stepBase();
    sizeDown.disabled = base <= MIN_FONT_SIZE;
    sizeUp.disabled = base >= MAX_FONT_SIZE;
  };
  /** Puts the size in force back into the field, in place of whatever was typed. */
  const showSize = () => {
    const text = formatSize(shownSize);
    if (sizeInput.value !== text) sizeInput.value = text;
    typing = false;
    syncSteps();
  };
  const setFontSize = (size: number) => {
    shownSize = clamp(Math.round(size * 10) / 10, MIN_FONT_SIZE, MAX_FONT_SIZE);
    editor.applyStyle({ fontSize: shownSize });
    showSize();
  };
  const stepSize = (direction: 1 | -1) => setFontSize(nextFontSize(stepBase(), direction));
  /** Applies what was typed; anything that is not a size is dropped. Without typing there is nothing to apply. */
  const applyTypedSize = () => {
    if (!typing) return;
    const size = typedSize();
    if (size === null) showSize();
    else setFontSize(size);
  };
  /** Leaves the field: to the text being edited, if any. */
  const leaveSizeInput = () => {
    if (!editor.resumeEditing()) sizeInput.blur();
  };
  /** Drops what was typed and leaves the field: there is nothing left for it to size. */
  const abandonSizeInput = () => {
    typing = false;
    if (document.activeElement === sizeInput) sizeInput.blur();
  };
  sizeInput.addEventListener('input', () => {
    typing = true;
    syncSteps();
  });
  // The typed size takes effect with Enter or when the field is left.
  sizeInput.addEventListener('change', applyTypedSize);
  sizeInput.addEventListener('blur', (event) => {
    applyTypedSize();
    // The keyboard goes back to the text being edited, unless it is on its way to another control:
    // that ends the edit, as it does when the text box itself loses the keyboard to that control.
    if (event.relatedTarget === null) editor.resumeEditing();
    else if (!editor.isEditingBox(event.relatedTarget)) editor.finishEditing();
  });
  sizeInput.addEventListener('focus', () => sizeInput.select());
  sizeInput.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      applyTypedSize();
      leaveSizeInput();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      showSize();
      leaveSizeInput();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      stepSize(event.key === 'ArrowUp' ? 1 : -1);
    }
  });
  panelSyncs.push((values) => {
    const targets = editor.styleTargets();
    // Sorted: the same elements in another stacking order are still the same subject.
    const subject = targets.length
      ? targets
          .map((el) => el.id)
          .sort()
          .join(' ')
      : `tool ${store.app.tool}`;
    // What was being typed is for the elements it was typed for, at the size they had: a size set
    // by other means (a preset, undo) replaces it, and so does a change of what is being sized.
    if (values.fontSize !== shownSize || subject !== sizeSubject) typing = false;
    shownSize = values.fontSize;
    sizeSubject = subject;
    if (typing) syncSteps();
    else showSize();
  });
  const sizeStepper = h('div', { class: 'size-stepper' }, sizeDown, sizeInput, sizeUp);
  const sizePresets = optionGroup(
    'fontSize',
    FONT_SIZES.map(({ label, value }) => ({ value, title: `${value}px`, html: `<span class="size-sample">${label}</span>` })),
  );
  // A preset replaces what was being typed, also when it is the size already in force.
  sizePresets.addEventListener('click', (event) => {
    if (!(event.target as Element).closest('button')) return;
    shownSize = store.app.current.fontSize;
    showSize();
  });

  const fontSample = (family: FontFamily) => `font-family:${fontFamilyCss(family)}`;
  const flipped = 'transform:scaleX(-1)';
  const arrowheadOptions = (style?: string) => [
    { value: 'none' as const, title: '无', html: ICONS.headNone, style },
    { value: 'arrow' as const, title: '箭头', html: ICONS.headArrow, style },
    { value: 'triangle' as const, title: '三角', html: ICONS.headTriangle, style },
    { value: 'dot' as const, title: '圆点', html: ICONS.headDot, style },
    { value: 'bar' as const, title: '短线', html: ICONS.headBar, style },
  ];

  const sections = {
    stroke: section('描边', colorRow('strokeColor', STROKE_COLORS)),
    background: section('背景', colorRow('backgroundColor', BACKGROUND_COLORS)),
    fill: section(
      '填充',
      optionGroup('fillStyle', [
        { value: 'hachure', title: '斜线', html: ICONS.fillHachure },
        { value: 'cross-hatch', title: '交叉线', html: ICONS.fillCross },
        { value: 'solid', title: '实心', html: ICONS.fillSolid },
      ]),
    ),
    strokeWidth: section(
      '线宽',
      optionGroup('strokeWidth', [
        { value: 1, title: '细', html: ICONS.widthThin },
        { value: 2, title: '中', html: ICONS.widthBold },
        { value: 4, title: '粗', html: ICONS.widthExtra },
      ]),
    ),
    strokeStyle: section(
      '线型',
      optionGroup('strokeStyle', [
        { value: 'solid', title: '实线', html: ICONS.strokeSolid },
        { value: 'dashed', title: '虚线', html: ICONS.strokeDashed },
        { value: 'dotted', title: '点线', html: ICONS.strokeDotted },
      ]),
    ),
    roughness: section(
      '手绘感',
      optionGroup('roughness', [
        { value: 0, title: '工整', html: ICONS.roughNone },
        { value: 1, title: '手绘', html: ICONS.roughSome },
        { value: 2, title: '潦草', html: ICONS.roughMore },
      ]),
    ),
    roundness: section(
      '边角',
      optionGroup('roundness', [
        { value: 'sharp', title: '直角 / 折线', html: ICONS.edgeSharp },
        { value: 'round', title: '圆角 / 曲线', html: ICONS.edgeRound },
      ]),
    ),
    arrowheads: section(
      '箭头',
      h(
        'div',
        { class: 'arrowheads' },
        h('span', {}, '起点'),
        optionGroup('startArrowhead', arrowheadOptions(flipped), 'compact'),
        h('span', {}, '终点'),
        optionGroup('endArrowhead', arrowheadOptions(), 'compact'),
      ),
    ),
    fontFamily: section(
      '字体',
      optionGroup('fontFamily', [
        { value: 'hand', title: '手写', html: '<span class="font-sample">Aa</span>', style: fontSample('hand') },
        { value: 'normal', title: '常规', html: '<span class="font-sample">Aa</span>', style: fontSample('normal') },
        { value: 'code', title: '等宽', html: '<span class="font-sample">Aa</span>', style: fontSample('code') },
      ]),
    ),
    fontSize: section('字号', sizePresets, sizeStepper),
    textAlign: section(
      '对齐',
      optionGroup('textAlign', [
        { value: 'left', title: '左对齐', html: ICONS.alignLeft },
        { value: 'center', title: '居中', html: ICONS.alignCenter },
        { value: 'right', title: '右对齐', html: ICONS.alignRight },
      ]),
    ),
    opacity: section('透明度', opacity),
    layers: section(
      '图层',
      h(
        'div',
        { class: 'option-group' },
        h('button', { class: 'option-btn', title: `置于底层 — ${SHIFT}${MOD}[`, html: ICONS.toBack, onclick: () => editor.reorder('back') }),
        h('button', { class: 'option-btn', title: `下移一层 — ${MOD}[`, html: ICONS.backward, onclick: () => editor.reorder('backward') }),
        h('button', { class: 'option-btn', title: `上移一层 — ${MOD}]`, html: ICONS.forward, onclick: () => editor.reorder('forward') }),
        h('button', { class: 'option-btn', title: `置于顶层 — ${SHIFT}${MOD}]`, html: ICONS.toFront, onclick: () => editor.reorder('front') }),
      ),
    ),
  };

  const groupButton = h('button', { class: 'option-btn', title: `组合 — ${MOD}G`, html: ICONS.group, onclick: () => editor.group() });
  const ungroupButton = h('button', {
    class: 'option-btn',
    title: `取消组合 — ${SHIFT}${MOD}G`,
    html: ICONS.ungroup,
    onclick: () => editor.ungroup(),
  });
  const actions = section(
    '操作',
    h(
      'div',
      { class: 'option-group' },
      h('button', { class: 'option-btn', title: `创建副本 — ${MOD}D`, html: ICONS.duplicate, onclick: () => editor.duplicateSelected() }),
      h('button', { class: 'option-btn', title: '删除 — Delete', html: ICONS.trash, onclick: () => editor.deleteSelected() }),
      groupButton,
      ungroupButton,
    ),
  );

  const panel = h('aside', { class: 'panel island', 'aria-label': '样式' }, ...Object.values(sections), actions);
  ui.append(panel);

  syncs.push(() => {
    const { app } = store;
    const targets = editor.styleTargets();
    const creating = targets.length === 0 && CREATION_TOOLS.has(app.tool);
    panel.hidden = targets.length === 0 && !creating;
    if (panel.hidden) {
      abandonSizeInput();
      return;
    }

    // Show each property's value from the first element it applies to.
    const values = { ...app.current };
    const assign = <K extends keyof CurrentStyle>(key: K, source: Partial<CurrentStyle>) => {
      const value = source[key];
      if (value !== undefined) values[key] = value;
    };
    // The font of a shape without a label shows nowhere: an element that shows its text comes first.
    const showsText = (el: (typeof targets)[number]) => !isShape(el) || el.text !== '' || el.id === app.editingId;
    for (const key of Object.keys(values) as (keyof CurrentStyle)[]) {
      const applicable = targets.filter((el) => applicableStyles(el)[key]);
      const source = (key === 'fontSize' || key === 'fontFamily' ? applicable.find(showsText) : undefined) ?? applicable[0];
      if (source) assign(key, source as Partial<CurrentStyle>);
    }
    // Text being typed is in the font of its box: for the first label of a shape that is the font of new text.
    const typing = editor.textEditor.font;
    if (typing) values.fontFamily = typing;
    for (const sync of panelSyncs) sync(values);

    const types = new Set<string>(targets.length ? targets.map((el) => el.type) : [app.tool]);
    const has = (...names: string[]) => names.some((name) => types.has(name));
    const shape = has('rectangle', 'diamond', 'ellipse');
    const linear = has('line', 'arrow');
    const labelled = targets.some((el) => isShape(el) && (el.text !== '' || el.id === app.editingId));
    const selecting = targets.length > 0 && !app.editingId;

    // A Markdown note has its own colours and lines: of all this only the size of its text is its to set.
    // A picture has its own too, and nothing of this but how see-through it is.
    sections.stroke.hidden = [...types].every((type) => type === 'markdown' || type === 'image');
    sections.background.hidden = !shape;
    sections.fill.hidden = !shape || values.backgroundColor === 'transparent';
    sections.strokeWidth.hidden = !(shape || linear || has('freedraw'));
    sections.strokeStyle.hidden = !(shape || linear);
    sections.roughness.hidden = !(shape || linear);
    sections.roundness.hidden = !has('rectangle', 'diamond', 'line', 'arrow');
    sections.arrowheads.hidden = !has('arrow');
    sections.fontFamily.hidden = !(has('text') || labelled);
    sections.fontSize.hidden = !(has('text', 'formula', 'markdown') || labelled);
    if (sections.fontSize.hidden) abandonSizeInput();
    sections.textAlign.hidden = !has('text');
    sections.layers.hidden = actions.hidden = !selecting;
    groupButton.hidden = !editor.canGroup;
    ungroupButton.hidden = !editor.canUngroup;
  });

  // ----------------------------------------------------------------- footer

  const zoomLabel = h('button', { class: 'zoom-label', title: `重置缩放 — ${MOD}0`, onclick: () => run('zoom_reset') });
  const undoButton = h('button', { class: 'icon-btn', title: `撤销 — ${MOD}Z`, 'aria-label': '撤销', html: ICONS.undo, onclick: () => editor.undo() });
  const redoButton = h('button', {
    class: 'icon-btn',
    title: `重做 — ${SHIFT}${MOD}Z`,
    'aria-label': '重做',
    html: ICONS.redo,
    onclick: () => editor.redo(),
  });
  // The look of the whole drawing. Unlike the style panel, which styles what is
  // selected, either button restyles everything and what is drawn afterwards.
  const styleButton = (style: BoardStyle, label: string, title: string) =>
    [style, h('button', { class: 'style-btn', title, 'aria-pressed': 'false', onclick: () => run(`style_${style}`) }, label)] as const;
  const styleButtons = [
    styleButton('sketch', '手绘', '手绘风格：整个画板用手绘线条和手写字体（等宽字体的文字不变）'),
    styleButton('clean', '工整', '工整风格：整个画板用平直线条和常规字体（等宽字体的文字不变）'),
  ];
  ui.append(
    h(
      'div',
      { class: 'footer' },
      h(
        'div',
        { class: 'island footer-group' },
        h('button', { class: 'icon-btn', title: `缩小 — ${MOD}-`, 'aria-label': '缩小', html: ICONS.minus, onclick: () => run('zoom_out') }),
        zoomLabel,
        h('button', { class: 'icon-btn', title: `放大 — ${MOD}+`, 'aria-label': '放大', html: ICONS.plus, onclick: () => run('zoom_in') }),
      ),
      h('div', { class: 'island footer-group' }, undoButton, redoButton),
      h('div', { class: 'island footer-group style-switch', role: 'group', 'aria-label': '画板风格' }, ...styleButtons.map(([, button]) => button)),
    ),
    h('button', {
      class: 'island icon-btn help-btn',
      title: '快捷键 — ?',
      'aria-label': '快捷键',
      html: ICONS.help,
      onclick: () => run('help'),
    }),
  );
  syncs.push(() => {
    zoomLabel.textContent = `${Math.round(store.app.zoom * 100)}%`;
    undoButton.disabled = !editor.history.canUndo;
    redoButton.disabled = !editor.history.canRedo;
    const boardStyle = editor.boardStyle();
    for (const [style, button] of styleButtons) button.setAttribute('aria-pressed', String(style === boardStyle));
  });

  // ---------------------------------------------------------------- welcome

  const welcome = h(
    'div',
    { class: 'welcome' },
    h('p', { class: 'welcome-title' }, '选一个工具，开始画吧'),
    h('p', {}, '双击空白处输入文字 · 双击形状添加标签'),
    h('p', {}, '按 9 插入公式 · 按 M 写 Markdown · 按 I 插入图片'),
    h('p', {}, `滚轮平移，${IS_MAC ? '⌘' : 'Ctrl'} + 滚轮或双指捏合缩放`),
    h('p', {}, `在 Excalidraw 里复制的图形，可以直接 ${MOD}V 粘贴进来`),
  );
  ui.append(welcome);
  syncs.push(() => {
    welcome.hidden = store.elements.length > 0 || store.app.editingId !== null;
    root.classList.toggle('dark', store.app.theme === 'dark');
  });

  // ---------------------------------------------------------------- dialogs

  const openHelp = () => {
    const rows: [string, string][] = [
      ['选择 / 抓手', '1 或 V / H'],
      ['矩形 / 菱形 / 椭圆', '2 · 3 · 4（R · D · O）'],
      ['箭头 / 线条 / 画笔', '5 · 6 · 7（A · L · P）'],
      ['文字 / 公式 / 橡皮', '8 · 9 · 0（T · F · E）'],
      ['Markdown 块', 'M'],
      ['插入图片', 'I'],
      ['保持所选工具', 'Q'],
      ['平移画布', '滚轮 · 空格 + 拖动 · 鼠标中键'],
      ['缩放', `${MOD}滚轮 · 捏合 · ${MOD}+ / ${MOD}-`],
      ['重置缩放 / 适应内容', `${MOD}0 / ${SHIFT}1`],
      ['撤销 / 重做', `${MOD}Z / ${SHIFT}${MOD}Z`],
      ['复制 / 剪切 / 粘贴', `${MOD}C / ${MOD}X / ${MOD}V`],
      ['创建副本', `${MOD}D · ${IS_MAC ? '⌥' : 'Alt+'}拖动`],
      ['全选 / 删除', `${MOD}A / Delete`],
      ['组合 / 取消组合', `${MOD}G / ${SHIFT}${MOD}G`],
      ['上移 / 下移一层', `${MOD}] / ${MOD}[`],
      ['微调位置', '方向键（Shift 加大步长）'],
      ['编辑文字 / 公式 / Markdown', '双击 · Enter'],
      ['完成文字或 Markdown 编辑', `Esc · ${MOD}Enter`],
      ['完成公式编辑', 'Enter · Esc（Shift+Enter 换行）'],
      ['等比 / 正方形 / 15° 吸附', '按住 Shift 拖动'],
      ['连同框内文字一起缩放', '按住 Shift 拖动框的控制点'],
      ['图片缩放', '默认等比，按住 Shift 自由拉伸'],
      ['从中心缩放', `按住 ${IS_MAC ? '⌥' : 'Alt'} 拖动`],
      ['显示网格', `${MOD}'`],
      ['新建画板 / 打开画板', `${MOD}N / ${MOD}O`],
      ['重命名当前画板', 'F2'],
      ['导入文件 / 立即保存', `${SHIFT}${MOD}O / ${MOD}S`],
      ['导出画板文件 / 导出图片', `${SHIFT}${MOD}S / ${SHIFT}${MOD}E`],
      ['显示 / 隐藏侧边栏', `${MOD}\\`],
    ];
    const list = h('dl', { class: 'shortcuts' });
    for (const [name, keys] of rows) list.append(h('dt', {}, name), h('dd', {}, keys));
    openModal('快捷键', h('div', { class: 'modal-body' }, list));
  };

  const openExportDialog = () => {
    closePopups();
    editor.finishEditing();
    const elements = exportTargets(editor);
    if (elements.length === 0) {
      toast('画板是空的，先画点什么吧');
      return;
    }
    let withBackground = true;
    let scale = 2;
    const options = (): ExportOptions => ({
      background: withBackground ? store.app.viewBackgroundColor : null,
      padding: 24,
      scale,
      pictures: editor.pictureView,
    });

    const preview = h('div', { class: 'export-preview' });
    const renderPreview = () => {
      const canvas = renderToCanvas(elements, { ...options(), scale: 1 });
      preview.replaceChildren(canvas);
    };
    const background = h('input', { type: 'checkbox', checked: true });
    background.addEventListener('change', () => {
      withBackground = background.checked;
      renderPreview();
    });
    const scaleButtons = [1, 2, 3].map((value) =>
      h('button', { class: 'option-btn', onclick: () => setScale(value) }, `${value}×`),
    );
    const setScale = (value: number) => {
      scale = value;
      scaleButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i + 1 === value)));
    };
    setScale(scale);

    const embedFonts = h('input', { type: 'checkbox', checked: true });

    const selectedOnly = store.app.selectedIds.size > 0;
    const body = h(
      'div',
      { class: 'modal-body export-dialog' },
      preview,
      h('p', { class: 'export-note' }, selectedOnly ? `仅导出选中的 ${elements.length} 个元素` : `导出整个画板（${elements.length} 个元素）`),
      h(
        'div',
        { class: 'export-options' },
        h(
          'div',
          { class: 'export-checks' },
          h('label', { class: 'check' }, background, '包含背景'),
          h('label', { class: 'check', title: '把用到的字体放进 SVG 文件，在没有这些字体的设备上也能正常显示（文件会变大）' }, embedFonts, 'SVG 内嵌字体'),
        ),
        h('div', { class: 'export-scale' }, h('span', {}, 'PNG 清晰度'), h('div', { class: 'option-group' }, ...scaleButtons)),
      ),
      h(
        'div',
        { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => void copyImage(editor, options()) }, '复制 PNG'),
        h('button', { class: 'btn', onclick: () => void exportImage(editor, 'svg', options(), embedFonts.checked) }, '保存 SVG'),
        h('button', { class: 'btn btn-primary', onclick: () => void exportImage(editor, 'png', options()) }, '保存 PNG'),
      ),
    );
    renderPreview();
    openModal('导出图片', body);
    // A picture that was never in view is decoded only now, and is a grey box in the preview until it is.
    const pictures = pictureIds(elements);
    if (pictures.length > 0) {
      void editor.pictureView.whenReady(pictures).then(() => {
        if (preview.isConnected) renderPreview();
      });
    }
  };

  const sync = () => {
    for (const fn of syncs) fn();
  };
  editor.onFrame(sync);
  sync();

  return { openContextMenu, openMenuAt, closePopups, openExportDialog, openHelp };
}
