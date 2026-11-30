/**
 * Application-level commands. The same ids are used by the in-app menu,
 * keyboard shortcuts and the native menu (see `build_menu` in the Rust side).
 */
export type CommandId =
  | 'new'
  | 'open'
  | 'import'
  | 'insert_image'
  | 'rename'
  | 'save'
  | 'save_as'
  | 'export'
  | 'undo'
  | 'redo'
  | 'select_all'
  | 'zoom_in'
  | 'zoom_out'
  | 'zoom_reset'
  | 'zoom_fit'
  | 'toggle_grid'
  | 'toggle_theme'
  | 'toggle_sidebar'
  | 'style_sketch'
  | 'style_clean'
  | 'help';

export type Commands = Record<CommandId, () => void>;
export type RunCommand = (id: CommandId) => void;
