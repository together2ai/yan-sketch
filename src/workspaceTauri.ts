/**
 * The workspace as a real folder, reached through the `ws_*` commands in
 * `src-tauri/src/lib.rs`.
 *
 * Only file *names* cross this boundary. The folder is chosen in a native
 * dialog and remembered on the Rust side.
 */

import { invoke } from '@tauri-apps/api/core';
import { WsError, type WorkspaceBackend, type WsErrorKind } from './workspace';

/** Rust rejects with `{ kind, message }` (see `WsError` in workspace.rs). */
function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(command, args).catch((error: unknown) => {
    if (typeof error === 'object' && error !== null && 'kind' in error) {
      const { kind, message } = error as { kind: WsErrorKind; message?: unknown };
      throw new WsError(kind, typeof message === 'string' ? message : '操作失败');
    }
    throw new WsError('io', typeof error === 'string' ? error : '操作失败');
  });
}

export const tauriBackend: WorkspaceBackend = {
  native: true,
  list: () => call('ws_list'),
  read: (name) => call('ws_read', { name }),
  write: (name, contents, expectedRev) => call('ws_write', { name, contents, expectedRev }),
  create: (stem, contents) => call('ws_create', { stem, contents }),
  rename: (name, newStem) => call('ws_rename', { name, newStem }),
  trash: (name) => call('ws_trash', { name }),
  readPages: () => call('ws_read_pages'),
  writePages: (text, expected) => call('ws_write_pages', { text, conditional: expected !== undefined, expected: expected ?? null }),
  reveal: (name) => call('ws_reveal', { name }),
  pickRoot: () => call('ws_pick_root'),
};
