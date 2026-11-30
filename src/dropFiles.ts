import { MAX_MARKDOWN_LENGTH } from './constants';
import { toast } from './dom';
import type { Editor } from './editor';
import { insertPictureFiles, isPictureFile } from './pictureIntake';
import type { Pt } from './types';

/**
 * Files dropped on the window. A Markdown or text file dropped on the
 * canvas becomes a Markdown note where it was let go, a picture becomes a
 * picture there. Everything else is refused here: left to the browser, a
 * dropped file would be opened in place of the app.
 */

/** Files taken as notes, by name: Markdown under its usual extensions, and plain text. */
const NOTE_FILE = /\.(md|markdown|mdown|mkd|txt)$/i;
/** A file bigger than this holds far more than a note can; it is not read at all. */
const MAX_NOTE_FILE_BYTES = 1024 * 1024;

/** Whether what is being dragged is files, rather than text or something from the page itself. */
function carriesFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function isNoteFile(file: File): boolean {
  return NOTE_FILE.test(file.name) || file.type === 'text/markdown' || file.type === 'text/plain';
}

/**
 * Puts those of `files` that are notes on the drawing, the first centred
 * on `at`, and says what could not be taken. Returns whether anything was said.
 */
async function putNotes(editor: Editor, files: readonly File[], at: Pt): Promise<boolean> {
  const notes = files.filter(isNoteFile);
  if (notes.length === 0) return false;
  const sources: string[] = [];
  const failed: string[] = [];
  for (const file of notes) {
    try {
      if (file.size > MAX_NOTE_FILE_BYTES) throw new Error('too large');
      sources.push(await file.text());
    } catch {
      failed.push(file.name);
    }
  }
  // Together, as one step: what was dropped in one go is undone in one go.
  const { added, cut } = editor.insertMarkdown(sources, at);
  let message: string | null = null;
  if (failed.length) message = `无法读取：${failed.join('、')}`;
  else if (cut) message = `内容太长，只保留了前 ${MAX_MARKDOWN_LENGTH} 个字符`;
  else if (added === 0) message = '文件是空的';
  else if (notes.length < files.length) message = '已放入 Markdown 和文本文件，其余的已忽略';
  if (message) toast(message);
  return message !== null;
}

/** Puts each of `files` on the drawing as a note, the first centred on `at`, and says what could not be taken. */
export async function dropNotes(editor: Editor, files: readonly File[], at: Pt): Promise<void> {
  await putNotes(editor, files, at);
}

/**
 * Puts files dropped on the canvas on the drawing around `at`: text files
 * as notes, then pictures as pictures, each kind as one undo step. Says
 * what could not be taken, and otherwise that some files were neither.
 */
export async function dropOnCanvas(editor: Editor, files: readonly File[], at: Pt): Promise<void> {
  const notes = files.filter(isNoteFile);
  // By its name a text file, whatever else it says it is.
  const pictures = files.filter((file) => !isNoteFile(file) && isPictureFile(file));
  if (notes.length === 0 && pictures.length === 0) {
    toast('只能拖入图片、Markdown 或文本文件（.md、.txt）');
    return;
  }
  const saidOfNotes = await putNotes(editor, notes, at);
  // A drop takes no focus, so a box being typed into is still open. Letting go of the files is the user's own
  // act and ends it, as a paste does: the pictures wait only for what is begun after it.
  if (pictures.length > 0) editor.finishEditing();
  const saidOfPictures = await insertPictureFiles(editor, pictures, at);
  // Only when the drop had nothing else to say, and then as a message in its own right: what is showing by now
  // is at most a remark of this drop (a picture was made smaller) or a message of something before it.
  if (!saidOfNotes && !saidOfPictures && notes.length + pictures.length < files.length) toast('已放入图片和文本文件，其余的已忽略');
}

/**
 * Starts taking files dropped on the window. `stage` is where the canvas
 * is; `blocked` says when the drawing must not change (a dialog is open
 * over it).
 */
export function attachFileDrop(stage: HTMLElement, editor: Editor, blocked: () => boolean): void {
  const onCanvas = (event: DragEvent) => event.target instanceof Node && stage.contains(event.target) && !blocked();
  const over = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    // Accepting the drag is what keeps the browser from opening the file.
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = onCanvas(event) ? 'copy' : 'none';
  };
  window.addEventListener('dragenter', over);
  window.addEventListener('dragover', over);
  window.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (!onCanvas(event)) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    void dropOnCanvas(editor, files, editor.toScene(event.clientX, event.clientY));
  });
}
