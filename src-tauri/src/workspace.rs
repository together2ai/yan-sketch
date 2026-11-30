//! The workspace: one flat folder of `.inkboard` files.
//!
//! The folder is the only source of truth: there is no index or database
//! beside it. Everything here is plain `std`, so it is unit-tested without
//! Tauri; the `ws_*` commands in `lib.rs` hold a lock, call one of these
//! functions and return its result.
//!
//! One small hidden file does sit beside the drawings: the page tree
//! (`PAGES_FILE`), which says which board is a sub-page of which. It holds
//! nothing a drawing needs; without it every board is a top-level board.
//!
//! Security boundary: the webview only ever names a file *inside* the
//! workspace folder. A name is accepted only if it is a single path component
//! ending in `.inkboard`, so no name can address anything outside the folder
//! or any other kind of file in it. The page tree is not reached by name at
//! all: its two functions take none.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Extension of drawings saved by this app.
pub const SCENE_EXTENSION: &str = "inkboard";
/// Highest scene format version this build can read.
const SCENE_VERSION: u32 = 4;
/// Longest name (without extension) the app will create, in UTF-8 bytes.
/// 200 + ".inkboard" + the temp-file decoration stays under the 255-byte
/// limit of APFS, ext4 and NTFS.
pub const MAX_STEM_BYTES: usize = 200;
/// Largest drawing the app will read or write.
pub const MAX_SCENE_BYTES: u64 = 64 * 1024 * 1024;
/// The file that records which board is a sub-page of which. A dot file
/// without the scene extension, so it is never listed and no drawing can
/// have, take or lose its name.
pub const PAGES_FILE: &str = ".inkboard-pages.json";
/// Largest page tree the app will read or write.
pub const MAX_PAGES_BYTES: u64 = 1024 * 1024;
/// Characters no new name may contain: path separators plus everything
/// Windows forbids, so a workspace can be synced between machines.
const FORBIDDEN_CHARS: [char; 9] = ['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
/// Device names Windows reserves, with or without an extension.
const RESERVED_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];
/// Leftover temp files older than this are removed when the folder is listed.
const STALE_TEMP_AGE: Duration = Duration::from_secs(600);

/// One drawing in the workspace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    /// File name as it is on disk, including `.inkboard`.
    pub name: String,
    /// Last modification, milliseconds since the Unix epoch (for display).
    pub mtime_ms: u64,
    /// Size in bytes (for display).
    pub size: u64,
    /// Opaque version of the contents. `write` only succeeds when given the
    /// `rev` the caller last saw, so a file changed elsewhere is never
    /// silently overwritten.
    pub rev: String,
}

/// Why a workspace operation failed. Serialised as
/// `{ "kind": "conflict", "message": "…" }` so the webview can branch on `kind`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "message", rename_all = "camelCase")]
pub enum WsError {
    /// The name is not acceptable (empty, a path, reserved, too long…).
    InvalidName(String),
    /// Another file already has the requested name.
    NameTaken(String),
    /// The file does not exist (or is not a regular file).
    NotFound(String),
    /// The file on disk is not the version the caller last saw.
    Conflict(String),
    /// The workspace folder is missing or cannot be read.
    Unavailable(String),
    /// The contents are not a drawing this build can read or write.
    Invalid(String),
    /// Any other I/O failure: disk full, permission denied…
    Io(String),
}

type WsResult<T> = Result<T, WsError>;

// ------------------------------------------------------------------- names

/// Checks a name typed by the user (without extension) for a new or renamed
/// file and returns it trimmed.
pub fn validate_stem(stem: &str) -> WsResult<String> {
    let stem = stem.trim();
    let invalid = |why: &str| Err(WsError::InvalidName(why.to_string()));
    if stem.is_empty() {
        return invalid("名称不能为空");
    }
    if stem.len() > MAX_STEM_BYTES {
        return invalid("名称太长");
    }
    if stem.starts_with('.') {
        return invalid("名称不能以 . 开头");
    }
    if stem.ends_with('.') {
        return invalid("名称不能以 . 结尾");
    }
    if stem
        .chars()
        .any(|c| c.is_control() || FORBIDDEN_CHARS.contains(&c))
    {
        return invalid("名称不能包含 / \\ : * ? \" < > | 或控制字符");
    }
    let device = stem.split('.').next().unwrap_or(stem).trim_end();
    if RESERVED_NAMES
        .iter()
        .any(|reserved| device.eq_ignore_ascii_case(reserved))
    {
        return invalid("这是系统保留的名称");
    }
    Ok(stem.to_string())
}

/// Checks that `name` (as sent by the webview for an *existing* file) is a
/// single path component ending in `.inkboard`. This is the rule the security
/// boundary rests on; it is deliberately looser than `validate_stem` so files
/// created by other tools can still be opened.
pub fn validate_file_name(name: &str) -> WsResult<&str> {
    let invalid = || Err(WsError::InvalidName("无效的文件名".to_string()));
    // No file system stores a longer name: APFS and NTFS count UTF-16 units.
    if name.is_empty() || name.encode_utf16().count() > 255 || name.starts_with('.') {
        return invalid();
    }
    if name.chars().any(|c| c == '/' || c == '\\' || c == '\0') {
        return invalid();
    }
    // `a:b` names an alternate data stream and `C:x` a drive-relative path.
    if cfg!(windows) && name.contains(':') {
        return invalid();
    }
    let mut components = Path::new(name).components();
    let single = matches!(
        (components.next(), components.next()),
        (Some(std::path::Component::Normal(part)), None) if part == std::ffi::OsStr::new(name)
    );
    if !single {
        return invalid();
    }
    let has_extension = Path::new(name)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(SCENE_EXTENSION));
    // ".inkboard" alone has no stem (and was rejected above as a dot file).
    if !has_extension || name.len() <= SCENE_EXTENSION.len() + 1 {
        return invalid();
    }
    Ok(name)
}

/// Path of the workspace file called `name`. Never leaves `root`.
pub fn resolve(root: &Path, name: &str) -> WsResult<PathBuf> {
    let path = root.join(validate_file_name(name)?);
    debug_assert_eq!(path.parent(), Some(root));
    Ok(path)
}

/// Path of an existing drawing (a regular file, never a symlink), for
/// operations that hand the path to the system.
pub fn existing(root: &Path, name: &str) -> WsResult<PathBuf> {
    entry_of(root, name)?;
    resolve(root, name)
}

/// Display name: the file name without its extension.
pub fn stem_of(name: &str) -> &str {
    match name.rfind('.') {
        Some(dot) if name[dot + 1..].eq_ignore_ascii_case(SCENE_EXTENSION) => &name[..dot],
        _ => name,
    }
}

// ------------------------------------------------------------------ scenes

/// The fields of a scene file the backend checks before trusting it.
#[derive(Deserialize)]
struct SceneHeader<'a> {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    version: u32,
    /// Left undecoded: only their shape is checked, and strings the webview
    /// can produce (a lone surrogate escape) must not be refused.
    #[serde(borrow)]
    elements: Vec<&'a serde_json::value::RawValue>,
}

/// Same rule as the existing `validate_scene` in lib.rs: `Ok(true)` for our
/// own format, `Ok(false)` for an importable Excalidraw file.
pub fn validate_scene(contents: &str) -> Result<bool, String> {
    let header: SceneHeader =
        serde_json::from_str(contents).map_err(|err| format!("不是有效的画板文件：{err}"))?;
    if header
        .elements
        .iter()
        .any(|element| !element.get().starts_with('{'))
    {
        return Err("画板文件已损坏：元素列表格式不正确".into());
    }
    match header.kind.as_str() {
        "inkboard" if header.version <= SCENE_VERSION => Ok(true),
        "inkboard" => Err(format!(
            "该文件由更新版本的砚图创建（格式 v{}），请升级后再打开",
            header.version
        )),
        "excalidraw" => Ok(false),
        other => Err(format!("不支持的文件类型：{other}")),
    }
}

/// Only drawings in our own format are ever written into the workspace.
fn check_native_scene(contents: &str) -> WsResult<()> {
    if contents.len() as u64 > MAX_SCENE_BYTES {
        return Err(WsError::Invalid("画板太大，无法保存".into()));
    }
    match validate_scene(contents) {
        Ok(true) => Ok(()),
        Ok(false) => Err(WsError::Invalid("只能保存砚图画板（.inkboard）".into())),
        Err(message) => Err(WsError::Invalid(message)),
    }
}

// ------------------------------------------------------------- file system

fn io_error(action: &str, path: &Path, err: io::Error) -> WsError {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    WsError::Io(format!("{action} {name} 失败：{err}"))
}

fn ensure_root(root: &Path) -> WsResult<()> {
    if root.is_dir() {
        Ok(())
    } else {
        Err(WsError::Unavailable(format!(
            "找不到工作区文件夹：{}",
            root.display()
        )))
    }
}

fn entry_from(name: &str, meta: &fs::Metadata) -> FileEntry {
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    FileEntry {
        name: name.to_string(),
        mtime_ms: modified.as_millis() as u64,
        size: meta.len(),
        rev: format!("{}-{}", modified.as_nanos(), meta.len()),
    }
}

/// Entry of an existing regular file. Symlinks and folders count as missing,
/// so a link planted in the workspace cannot redirect a read or write.
fn entry_of(root: &Path, name: &str) -> WsResult<FileEntry> {
    let path = resolve(root, name)?;
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_file() => Ok(entry_from(name, &meta)),
        Ok(_) => Err(WsError::NotFound(format!("{name} 不是画板文件"))),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            ensure_root(root)?;
            Err(WsError::NotFound(format!("找不到 {name}")))
        }
        Err(err) => Err(io_error("读取", &path, err)),
    }
}

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn is_temp_name(name: &str) -> bool {
    name.starts_with('.') && name.ends_with(".tmp") && name.contains(".inkboard.")
}

/// Replaces `path` with `bytes` so that a crash, power loss or full disk at
/// any point leaves either the old contents or the new, never a mix:
/// write a uniquely named sibling temp file, flush it to disk, then rename it
/// over the target.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("path has no parent"))?;
    // Not derived from the target's name, which may leave no room for a suffix.
    let tmp = dir.join(format!(
        ".{}-{}.{SCENE_EXTENSION}.tmp",
        std::process::id(),
        TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        // The new file takes the place of the old one: keep its permissions.
        if let Ok(old) = fs::metadata(path) {
            file.set_permissions(old.permissions())?;
        }
        file.write_all(bytes)?;
        // Without this the rename can survive a power cut while the data does not.
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)?;
        // Make the rename itself durable. Best effort: not every platform
        // can open a directory, and the data is already safe.
        #[cfg(unix)]
        if let Ok(dir) = File::open(dir) {
            let _ = dir.sync_all();
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Drawings in the workspace, sorted by name. Only regular `*.inkboard`
/// files directly in the folder count: no subfolders, dot files or symlinks.
pub fn list(root: &Path) -> WsResult<Vec<FileEntry>> {
    let unavailable =
        |err: io::Error| WsError::Unavailable(format!("无法读取工作区 {}：{err}", root.display()));
    let mut files = Vec::new();
    for item in fs::read_dir(root).map_err(unavailable)? {
        let Ok(item) = item else { continue };
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        // `DirEntry::file_type` does not follow symlinks.
        if !item.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let Ok(meta) = item.metadata() else { continue };
        if is_temp_name(&name) {
            // Left behind by a crash in the middle of a save.
            let stale = meta
                .modified()
                .ok()
                .and_then(|time| SystemTime::now().duration_since(time).ok())
                .is_some_and(|age| age > STALE_TEMP_AGE);
            if stale {
                let _ = fs::remove_file(item.path());
            }
            continue;
        }
        if validate_file_name(&name).is_ok() {
            files.push(entry_from(&name, &meta));
        }
    }
    files.sort_by_cached_key(|file| file.name.to_lowercase());
    Ok(files)
}

/// Contents of a drawing. An empty file reads as an empty string, which the
/// webview treats as an empty drawing.
pub fn read(root: &Path, name: &str) -> WsResult<(FileEntry, String)> {
    let entry = entry_of(root, name)?;
    if entry.size > MAX_SCENE_BYTES {
        return Err(WsError::Invalid(format!("{name} 太大，无法打开")));
    }
    let path = resolve(root, name)?;
    let contents = fs::read_to_string(&path).map_err(|err| match err.kind() {
        io::ErrorKind::InvalidData => WsError::Invalid(format!("{name} 不是有效的画板文件")),
        _ => io_error("读取", &path, err),
    })?;
    if contents.trim().is_empty() {
        return Ok((entry, String::new()));
    }
    match validate_scene(&contents) {
        Ok(true) => Ok((entry, contents)),
        Ok(false) => Err(WsError::Invalid(format!(
            "{name} 不是砚图画板（.inkboard），请用“导入”打开"
        ))),
        Err(message) => Err(WsError::Invalid(message)),
    }
}

/// Saves a drawing over the version the caller last saw. Fails with
/// `Conflict` if the file changed since, and `NotFound` if it is gone: the
/// caller then decides where its copy goes, nothing is overwritten.
pub fn write(root: &Path, name: &str, contents: &str, expected_rev: &str) -> WsResult<FileEntry> {
    check_native_scene(contents)?;
    let current = entry_of(root, name)?;
    if current.rev != expected_rev {
        return Err(WsError::Conflict(format!("{name} 已在别处被修改")));
    }
    let path = resolve(root, name)?;
    // Replacing a file needs no permission on the file itself, so ask.
    if fs::metadata(&path).is_ok_and(|meta| meta.permissions().readonly()) {
        return Err(WsError::Io(format!("{name} 是只读文件")));
    }
    write_atomic(&path, contents.as_bytes()).map_err(|err| io_error("写入", &path, err))?;
    entry_of(root, name)
}

/// Cuts `stem` to at most `max` bytes without splitting a character.
fn truncate(stem: &str, max: usize) -> &str {
    let mut end = stem.len().min(max);
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    stem[..end].trim_end()
}

/// Creates a new drawing named after `stem`, never replacing an existing
/// file: if the name is taken it becomes `stem 2`, `stem 3`, …
pub fn create_unique(root: &Path, stem: &str, contents: &str) -> WsResult<FileEntry> {
    let stem = validate_stem(stem)?;
    check_native_scene(contents)?;
    ensure_root(root)?;
    // Leave room for the " 999" suffix.
    let base = truncate(&stem, MAX_STEM_BYTES - 4);
    for n in 1..=999 {
        let name = if n == 1 {
            format!("{base}.{SCENE_EXTENSION}")
        } else {
            format!("{base} {n}.{SCENE_EXTENSION}")
        };
        let path = resolve(root, &name)?;
        // `create_new` claims the name atomically; the file system decides
        // what "taken" means (case, Unicode normalisation).
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(io_error("创建", &path, err)),
        }
        if let Err(err) = write_atomic(&path, contents.as_bytes()) {
            let _ = fs::remove_file(&path);
            return Err(io_error("写入", &path, err));
        }
        return entry_of(root, &name);
    }
    Err(WsError::NameTaken(format!("“{stem}”的同名文件太多")))
}

/// Whether two paths are the same file, e.g. `a` and `A` on a
/// case-insensitive volume. A file with a second hard link never counts:
/// renaming one link onto the other would silently do nothing.
fn same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
            (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino() && a.nlink() == 1,
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        // Ask the file system which spelling is on disk instead of folding case
        // ourselves: a folder can be case-sensitive, and then `a` and `A` are two
        // drawings. Where this cannot be answered the rename is refused as taken.
        matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
    }
}

/// Renames a drawing. Never replaces another file.
pub fn rename(root: &Path, name: &str, new_stem: &str) -> WsResult<FileEntry> {
    let from = resolve(root, name)?;
    entry_of(root, name)?;
    let new_name = format!("{}.{SCENE_EXTENSION}", validate_stem(new_stem)?);
    if new_name == name {
        return entry_of(root, name);
    }
    let to = resolve(root, &new_name)?;
    // Changing only the case of a name finds the file itself on a
    // case-insensitive volume; that is not a collision.
    if fs::symlink_metadata(&to).is_ok() && !same_file(&from, &to) {
        return Err(WsError::NameTaken(format!(
            "已经有名为“{}”的画板",
            stem_of(&new_name)
        )));
    }
    fs::rename(&from, &to).map_err(|err| io_error("重命名", &from, err))?;
    entry_of(root, &new_name)
}

/// Moves a drawing to the system trash, where the user can get it back.
pub fn move_to_trash(root: &Path, name: &str) -> WsResult<()> {
    entry_of(root, name)?;
    let path = resolve(root, name)?;
    #[allow(unused_mut)]
    let mut context = trash::TrashContext::new();
    // The default on macOS scripts Finder, which asks the user for
    // permission to control it; NSFileManager needs no permission.
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        context.set_delete_method(DeleteMethod::NsFileManager);
    }
    context
        .delete(&path)
        .map_err(|err| WsError::Io(format!("无法将 {name} 移到废纸篓：{err}")))
}

// ------------------------------------------------------------------- pages

/// The page tree as stored, or `None` if the workspace has none. The files
/// stay flat; which board is a sub-page of which is kept in this one file
/// beside them, so it travels with the folder. What the text says is the
/// webview's business (see `pages.ts`): here it is only read and written.
pub fn read_pages(root: &Path) -> WsResult<Option<String>> {
    let path = root.join(PAGES_FILE);
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(io_error("读取", &path, err)),
    };
    // As for drawings: a link planted under this name must not get some
    // other file read into the webview.
    if !meta.file_type().is_file() {
        return Err(WsError::Invalid(format!("{PAGES_FILE} 不是普通文件")));
    }
    if meta.len() > MAX_PAGES_BYTES {
        return Err(WsError::Invalid(format!("{PAGES_FILE} 太大，无法读取")));
    }
    fs::read_to_string(&path)
        .map(Some)
        .map_err(|err| match err.kind() {
            io::ErrorKind::InvalidData => WsError::Invalid(format!("{PAGES_FILE} 不是文本文件")),
            _ => io_error("读取", &path, err),
        })
}

/// How long one writer of the page tree waits for another to be done.
const PAGES_LOCK_WAIT: Duration = Duration::from_secs(2);

/// Held while the page tree is compared and replaced, so that no other
/// window or process of the app on this computer replaces it in between.
/// The lock is on the folder itself: nothing is added to it for the purpose.
/// A folder that cannot be locked (some network volumes) is written without
/// one, as it always was.
struct PagesLock(Option<File>);

impl PagesLock {
    fn acquire(root: &Path, wait: Duration) -> WsResult<Self> {
        let Ok(file) = lock_file(root) else {
            return Ok(Self(None));
        };
        let deadline = Instant::now() + wait;
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(Self(Some(file))),
                Err(fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                    thread::sleep(Duration::from_millis(5));
                }
                Err(fs::TryLockError::WouldBlock) => {
                    return Err(WsError::Io(
                        "子页结构正在被另一个窗口写入，请稍后再试".into(),
                    ));
                }
                Err(fs::TryLockError::Error(_)) => return Ok(Self(None)),
            }
        }
    }
}

impl Drop for PagesLock {
    fn drop(&mut self) {
        if let Some(file) = &self.0 {
            let _ = file.unlock();
        }
    }
}

/// What the lock on a folder's page tree is taken on.
#[cfg(unix)]
fn lock_file(root: &Path) -> io::Result<File> {
    File::open(root)
}

/// Where a folder cannot be opened like a file: a file of its own among the
/// system's temporary ones, named after the folder.
#[cfg(not(unix))]
fn lock_file(root: &Path) -> io::Result<File> {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    root.hash(&mut hasher);
    let name = format!("inkboard-pages-{:016x}.lock", hasher.finish());
    OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(std::env::temp_dir().join(name))
}

/// Stores the page tree, replacing the one there, as safely as a drawing is
/// saved. Only a JSON object of modest size is accepted, so this cannot be
/// used to put anything else into the folder.
///
/// With `expected`, the tree is stored only if the folder holds exactly that
/// one now (`Some(None)`: none at all); otherwise nothing is written and the
/// answer is `Conflict`. The tree has no revision to go by: two windows that
/// each read it, change it and write it back would lose the change of the
/// first. The second is told so instead, and makes its change again on top of
/// what it finds. Comparing and replacing happen under one lock.
pub fn write_pages(root: &Path, text: &str, expected: Option<Option<&str>>) -> WsResult<()> {
    if text.len() as u64 > MAX_PAGES_BYTES {
        return Err(WsError::Invalid("子页结构太大，无法保存".into()));
    }
    let parsed = serde_json::from_str::<serde_json::Value>(text);
    if !matches!(parsed, Ok(serde_json::Value::Object(_))) {
        return Err(WsError::Invalid("子页结构的格式不正确".into()));
    }
    ensure_root(root)?;
    let path = root.join(PAGES_FILE);
    let _lock = PagesLock::acquire(root, PAGES_LOCK_WAIT)?;
    if let Some(expected) = expected {
        if read_pages(root)?.as_deref() != expected {
            return Err(WsError::Conflict("子页结构已在别处被修改".into()));
        }
    }
    // Replacing a file needs no permission on the file itself, so ask.
    if fs::metadata(&path).is_ok_and(|meta| meta.permissions().readonly()) {
        return Err(WsError::Io(format!("{PAGES_FILE} 是只读文件")));
    }
    write_atomic(&path, text.as_bytes()).map_err(|err| io_error("写入", &path, err))
}

// ------------------------------------------------------------------ config

/// What the app remembers about the workspace between launches. Kept on the
/// Rust side (not in the webview's localStorage) so page code can never point
/// the workspace at an arbitrary folder.
#[derive(Default, Serialize, Deserialize)]
pub struct Config {
    /// Folder chosen by the user in the native folder dialog, if any.
    pub root: Option<PathBuf>,
}

/// Reads the config; a missing or damaged file means "use the default".
pub fn load_config(path: &Path) -> Config {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn save_config(path: &Path, config: &Config) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    write_atomic(path, &serde_json::to_vec_pretty(config)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCENE: &str = r#"{"type":"inkboard","version":1,"elements":[{"id":"a"}]}"#;
    const EMPTY: &str = r#"{"type":"inkboard","version":1,"elements":[]}"#;

    /// A fresh folder under the system temp dir, removed when dropped.
    struct TempRoot(PathBuf);

    impl TempRoot {
        fn new(tag: &str) -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let dir = std::env::temp_dir().join(format!(
                "inkboard-ws-{tag}-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&dir).unwrap();
            // The system temp dir is a symlink on macOS.
            Self(dir.canonicalize().unwrap())
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn names(root: &Path) -> Vec<String> {
        list(root).unwrap().into_iter().map(|f| f.name).collect()
    }

    fn kind(err: WsError) -> &'static str {
        match err {
            WsError::InvalidName(_) => "invalidName",
            WsError::NameTaken(_) => "nameTaken",
            WsError::NotFound(_) => "notFound",
            WsError::Conflict(_) => "conflict",
            WsError::Unavailable(_) => "unavailable",
            WsError::Invalid(_) => "invalid",
            WsError::Io(_) => "io",
        }
    }

    #[test]
    fn stem_accepts_ordinary_names() {
        for stem in [
            "流程图",
            "a",
            "v1.2",
            "My Board (final)",
            "架构 🎨",
            "con1",
            "a.b.c",
        ] {
            assert_eq!(validate_stem(stem).as_deref(), Ok(stem), "{stem}");
        }
        assert_eq!(validate_stem("  padded  ").as_deref(), Ok("padded"));
        assert!(validate_stem(&"图".repeat(66)).is_ok()); // 198 bytes
    }

    #[test]
    fn stem_rejects_paths_reserved_and_odd_names() {
        let bad = [
            "",
            "   ",
            ".",
            "..",
            ".hidden",
            "a.",
            "a/b",
            "a\\b",
            "../a",
            "/etc/passwd",
            "C:\\a",
            "a:b",
            "a*b",
            "a?b",
            "a\"b",
            "a<b",
            "a>b",
            "a|b",
            "a\0b",
            "a\nb",
            "a\tb",
            "a\u{7f}b",
            "CON",
            "con",
            "Nul",
            "LPT1",
            "com9",
            "aux.backup",
            "nul .x",
        ];
        for stem in bad {
            assert!(
                matches!(validate_stem(stem), Err(WsError::InvalidName(_))),
                "{stem:?} should be rejected"
            );
        }
        assert!(validate_stem(&"图".repeat(67)).is_err()); // 201 bytes
    }

    #[test]
    fn file_name_must_be_one_component_with_our_extension() {
        for name in [
            "a.inkboard",
            "A.INKBOARD",
            "流程图.inkboard",
            "v1.2.inkboard",
            "a b.inkboard",
        ] {
            assert_eq!(validate_file_name(name), Ok(name), "{name}");
        }
        let bad = [
            "",
            ".inkboard",
            ".hidden.inkboard",
            "a",
            "a.txt",
            "a.inkboard.tmp",
            "a.inkboard/",
            "../a.inkboard",
            "sub/a.inkboard",
            "/tmp/a.inkboard",
            "a\\b.inkboard",
            "..",
            "a.inkboard/..",
            "a\0.inkboard",
            "./a.inkboard",
        ];
        for name in bad {
            assert!(
                validate_file_name(name).is_err(),
                "{name:?} should be rejected"
            );
        }
        assert!(validate_file_name(&format!("{}.inkboard", "a".repeat(250))).is_err());
    }

    #[test]
    fn resolve_never_leaves_the_root() {
        let root = Path::new("/ws");
        assert_eq!(
            resolve(root, "a.inkboard"),
            Ok(PathBuf::from("/ws/a.inkboard"))
        );
        for name in ["../a.inkboard", "/a.inkboard", "b/../../a.inkboard", ".."] {
            assert!(resolve(root, name).is_err(), "{name}");
        }
    }

    #[test]
    fn error_is_serialised_with_a_kind_tag() {
        let json = serde_json::to_string(&WsError::Conflict("x".into())).unwrap();
        assert_eq!(json, r#"{"kind":"conflict","message":"x"}"#);
        let json = serde_json::to_string(&WsError::NameTaken("x".into())).unwrap();
        assert_eq!(json, r#"{"kind":"nameTaken","message":"x"}"#);
        let entry = FileEntry {
            name: "a.inkboard".into(),
            mtime_ms: 1,
            size: 2,
            rev: "r".into(),
        };
        assert_eq!(
            serde_json::to_string(&entry).unwrap(),
            r#"{"name":"a.inkboard","mtimeMs":1,"size":2,"rev":"r"}"#
        );
    }

    #[test]
    fn list_shows_only_regular_scene_files() {
        let root = TempRoot::new("list");
        let dir = &root.0;
        fs::write(dir.join("b.inkboard"), SCENE).unwrap();
        fs::write(dir.join("A.inkboard"), SCENE).unwrap();
        fs::write(dir.join("notes.txt"), "x").unwrap();
        fs::write(dir.join(".hidden.inkboard"), SCENE).unwrap();
        fs::write(dir.join(".a.inkboard.123-0.tmp"), "partial").unwrap();
        fs::create_dir(dir.join("folder.inkboard")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/hosts", dir.join("link.inkboard")).unwrap();

        let files = list(dir).unwrap();
        let listed: Vec<_> = files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(listed, ["A.inkboard", "b.inkboard"]);
        assert_eq!(files[0].size, SCENE.len() as u64);
        assert!(files[0].mtime_ms > 1_600_000_000_000);
        // A recent temp file may belong to a save in progress: left alone.
        assert!(dir.join(".a.inkboard.123-0.tmp").exists());
    }

    #[test]
    fn missing_root_is_unavailable() {
        let root = TempRoot::new("gone");
        let gone = root.0.join("nope");
        assert_eq!(list(&gone).map_err(kind), Err("unavailable"));
        assert_eq!(read(&gone, "a.inkboard").map_err(kind), Err("unavailable"));
        assert_eq!(
            write(&gone, "a.inkboard", SCENE, "x").map_err(kind),
            Err("unavailable")
        );
        assert_eq!(
            create_unique(&gone, "a", SCENE).map_err(kind),
            Err("unavailable")
        );
    }

    #[test]
    fn create_never_overwrites_and_numbers_duplicates() {
        let root = TempRoot::new("create");
        let dir = &root.0;
        assert_eq!(
            create_unique(dir, "画板", SCENE).unwrap().name,
            "画板.inkboard"
        );
        assert_eq!(
            create_unique(dir, "画板", EMPTY).unwrap().name,
            "画板 2.inkboard"
        );
        assert_eq!(
            create_unique(dir, " 画板 ", EMPTY).unwrap().name,
            "画板 3.inkboard"
        );
        assert_eq!(
            fs::read_to_string(dir.join("画板.inkboard")).unwrap(),
            SCENE
        );
        assert_eq!(
            names(dir),
            ["画板 2.inkboard", "画板 3.inkboard", "画板.inkboard"]
        );
        // Rejected before anything is written.
        assert_eq!(
            create_unique(dir, "../x", SCENE).map_err(kind),
            Err("invalidName")
        );
        assert_eq!(
            create_unique(dir, "x", "not json").map_err(kind),
            Err("invalid")
        );
        assert_eq!(
            create_unique(dir, "x", r#"{"type":"excalidraw","elements":[]}"#).map_err(kind),
            Err("invalid")
        );
        assert_eq!(names(dir).len(), 3);
        // No temp files or placeholders left behind.
        assert_eq!(fs::read_dir(dir).unwrap().count(), 3);
    }

    #[test]
    fn create_treats_case_variants_as_the_file_system_does() {
        let root = TempRoot::new("case");
        let dir = &root.0;
        create_unique(dir, "Board", SCENE).unwrap();
        let second = create_unique(dir, "board", EMPTY).unwrap();
        let insensitive = dir.join("BOARD.inkboard").exists();
        assert_eq!(
            second.name,
            if insensitive {
                "board 2.inkboard"
            } else {
                "board.inkboard"
            }
        );
        assert_eq!(
            fs::read_to_string(dir.join("Board.inkboard")).unwrap(),
            SCENE
        );
    }

    #[test]
    fn concurrent_creates_get_distinct_names() {
        let root = TempRoot::new("race");
        let dir = root.0.clone();
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let dir = dir.clone();
                std::thread::spawn(move || create_unique(&dir, "同名", SCENE).unwrap().name)
            })
            .collect();
        let mut created: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        created.sort();
        created.dedup();
        assert_eq!(created.len(), 8);
        assert_eq!(names(&dir).len(), 8);
    }

    #[test]
    fn write_requires_the_revision_last_seen() {
        let root = TempRoot::new("write");
        let dir = &root.0;
        let created = create_unique(dir, "a", EMPTY).unwrap();

        let saved = write(dir, "a.inkboard", SCENE, &created.rev).unwrap();
        assert_ne!(saved.rev, created.rev);
        assert_eq!(
            read(dir, "a.inkboard").unwrap(),
            (saved.clone(), SCENE.to_string())
        );

        // A stale revision (the file "changed elsewhere") is refused and
        // the file is left as it was.
        assert_eq!(
            write(dir, "a.inkboard", EMPTY, &created.rev).map_err(kind),
            Err("conflict")
        );
        assert_eq!(fs::read_to_string(dir.join("a.inkboard")).unwrap(), SCENE);

        // An edit by another program is noticed even when the size is unchanged.
        std::thread::sleep(Duration::from_millis(20));
        fs::write(dir.join("a.inkboard"), SCENE.replace("\"a\"", "\"b\"")).unwrap();
        assert_eq!(
            write(dir, "a.inkboard", EMPTY, &saved.rev).map_err(kind),
            Err("conflict")
        );

        // Garbage and foreign formats never reach the disk.
        let now = read(dir, "a.inkboard").unwrap().0;
        assert_eq!(
            write(dir, "a.inkboard", "{}", &now.rev).map_err(kind),
            Err("invalid")
        );
        // A missing file is not silently recreated.
        assert_eq!(
            write(dir, "b.inkboard", SCENE, "x").map_err(kind),
            Err("notFound")
        );
        assert!(!dir.join("b.inkboard").exists());
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn failed_write_leaves_the_old_contents() {
        use std::os::unix::fs::PermissionsExt;
        let root = TempRoot::new("fail");
        let dir = &root.0;
        let created = create_unique(dir, "a", SCENE).unwrap();
        // A read-only folder stands in for a full disk: the temp file cannot be created.
        fs::set_permissions(dir, fs::Permissions::from_mode(0o555)).unwrap();
        let result = write(dir, "a.inkboard", EMPTY, &created.rev);
        fs::set_permissions(dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(result.map_err(kind), Err("io"));
        assert_eq!(fs::read_to_string(dir.join("a.inkboard")).unwrap(), SCENE);
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
        // The revision is unchanged, so the retry succeeds.
        assert!(write(dir, "a.inkboard", EMPTY, &created.rev).is_ok());
    }

    #[test]
    fn read_checks_the_file() {
        let root = TempRoot::new("read");
        let dir = &root.0;
        fs::write(dir.join("empty.inkboard"), "").unwrap();
        fs::write(dir.join("bad.inkboard"), "{oops").unwrap();
        fs::write(
            dir.join("new.inkboard"),
            r#"{"type":"inkboard","version":9,"elements":[]}"#,
        )
        .unwrap();
        fs::write(
            dir.join("foreign.inkboard"),
            r#"{"type":"excalidraw","elements":[]}"#,
        )
        .unwrap();
        fs::write(dir.join("binary.inkboard"), [0xff, 0xfe, 0x00]).unwrap();
        fs::create_dir(dir.join("dir.inkboard")).unwrap();

        assert_eq!(read(dir, "empty.inkboard").unwrap().1, "");
        for name in [
            "bad.inkboard",
            "new.inkboard",
            "foreign.inkboard",
            "binary.inkboard",
        ] {
            assert_eq!(read(dir, name).map_err(kind), Err("invalid"), "{name}");
        }
        assert_eq!(read(dir, "dir.inkboard").map_err(kind), Err("notFound"));
        assert_eq!(read(dir, "missing.inkboard").map_err(kind), Err("notFound"));
        assert_eq!(read(dir, "../etc/passwd").map_err(kind), Err("invalidName"));
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_never_followed() {
        let root = TempRoot::new("symlink");
        let dir = &root.0;
        let outside = TempRoot::new("outside");
        let target = outside.0.join("secret.inkboard");
        fs::write(&target, SCENE).unwrap();
        std::os::unix::fs::symlink(&target, dir.join("link.inkboard")).unwrap();

        assert_eq!(read(dir, "link.inkboard").map_err(kind), Err("notFound"));
        assert_eq!(
            write(dir, "link.inkboard", EMPTY, "x").map_err(kind),
            Err("notFound")
        );
        assert_eq!(
            rename(dir, "link.inkboard", "x").map_err(kind),
            Err("notFound")
        );
        assert_eq!(
            move_to_trash(dir, "link.inkboard").map_err(kind),
            Err("notFound")
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), SCENE);
    }

    #[test]
    fn rename_never_replaces_another_file() {
        let root = TempRoot::new("rename");
        let dir = &root.0;
        let a = create_unique(dir, "a", SCENE).unwrap();
        create_unique(dir, "b", EMPTY).unwrap();

        assert_eq!(
            rename(dir, "a.inkboard", "b").map_err(kind),
            Err("nameTaken")
        );
        assert_eq!(
            rename(dir, "a.inkboard", "x/y").map_err(kind),
            Err("invalidName")
        );
        assert_eq!(
            rename(dir, "zzz.inkboard", "c").map_err(kind),
            Err("notFound")
        );
        assert_eq!(fs::read_to_string(dir.join("b.inkboard")).unwrap(), EMPTY);

        // Same name: nothing to do. Renaming keeps the contents and revision.
        assert_eq!(rename(dir, "a.inkboard", "a").unwrap(), a);
        let renamed = rename(dir, "a.inkboard", " 新名字 ").unwrap();
        assert_eq!(renamed.name, "新名字.inkboard");
        assert_eq!(renamed.rev, a.rev);
        // Changing only the case works on case-insensitive volumes too.
        assert_eq!(rename(dir, "b.inkboard", "B").unwrap().name, "B.inkboard");
        assert_eq!(names(dir), ["B.inkboard", "新名字.inkboard"]);
    }

    #[test]
    fn stale_temp_files_are_cleaned_up() {
        let root = TempRoot::new("stale");
        let dir = &root.0;
        let tmp = dir.join(".a.inkboard.1-1.tmp");
        fs::write(&tmp, "partial").unwrap();
        let old = SystemTime::now() - Duration::from_secs(3600);
        File::options()
            .write(true)
            .open(&tmp)
            .unwrap()
            .set_modified(old)
            .unwrap();
        // Not ours: never touched.
        fs::write(dir.join(".other.tmp"), "x").unwrap();
        assert!(list(dir).unwrap().is_empty());
        assert!(!tmp.exists());
        assert!(dir.join(".other.tmp").exists());
    }

    #[test]
    fn config_round_trips_and_survives_damage() {
        let root = TempRoot::new("config");
        let path = root.0.join("nested").join("workspace.json");
        assert!(load_config(&path).root.is_none());
        save_config(
            &path,
            &Config {
                root: Some(PathBuf::from("/Users/me/画板")),
            },
        )
        .unwrap();
        assert_eq!(
            load_config(&path).root,
            Some(PathBuf::from("/Users/me/画板"))
        );
        fs::write(&path, "{broken").unwrap();
        assert!(load_config(&path).root.is_none());
    }

    #[test]
    fn stem_of_strips_only_our_extension() {
        assert_eq!(stem_of("a.inkboard"), "a");
        assert_eq!(stem_of("v1.2.INKBOARD"), "v1.2");
        assert_eq!(stem_of("a.txt"), "a.txt");
    }

    /// Puts a real file in the user's trash, so it only runs on request:
    /// `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn trash_removes_the_file_from_the_workspace() {
        let root = TempRoot::new("trash");
        let dir = &root.0;
        create_unique(dir, "inkboard-trash-test", SCENE).unwrap();
        move_to_trash(dir, "inkboard-trash-test.inkboard").unwrap();
        assert!(names(dir).is_empty());
    }

    // ------------------------------------------------ found by the review

    /// Every entry of the folder, hidden and temporary ones included.
    fn all_entries(root: &Path) -> Vec<String> {
        let mut found: Vec<String> = fs::read_dir(root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        found.sort();
        found
    }

    #[cfg(unix)]
    #[test]
    fn existing_accepts_only_regular_files() {
        let root = TempRoot::new("existing");
        let dir = &root.0;
        std::os::unix::fs::symlink("/etc/hosts", dir.join("link.inkboard")).unwrap();
        fs::create_dir(dir.join("dir.inkboard")).unwrap();
        create_unique(dir, "a", SCENE).unwrap();
        assert!(matches!(
            existing(dir, "link.inkboard"),
            Err(WsError::NotFound(_))
        ));
        assert!(matches!(
            existing(dir, "dir.inkboard"),
            Err(WsError::NotFound(_))
        ));
        assert!(matches!(
            existing(dir, "gone.inkboard"),
            Err(WsError::NotFound(_))
        ));
        assert!(matches!(
            existing(dir, "../a.inkboard"),
            Err(WsError::InvalidName(_))
        ));
        assert_eq!(existing(dir, "a.inkboard"), Ok(dir.join("a.inkboard")));
    }

    #[cfg(unix)]
    #[test]
    fn saving_keeps_permissions_and_refuses_a_read_only_file() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o7777;
        let root = TempRoot::new("perm");
        let dir = &root.0;
        create_unique(dir, "p", EMPTY).unwrap();
        let path = dir.join("p.inkboard");

        // Private stays private, group-writable stays group-writable.
        for wanted in [0o600, 0o664, 0o640] {
            fs::set_permissions(&path, fs::Permissions::from_mode(wanted)).unwrap();
            let rev = read(dir, "p.inkboard").unwrap().0.rev;
            write(dir, "p.inkboard", SCENE, &rev).unwrap();
            assert_eq!(mode(&path), wanted, "after saving a {wanted:o} file");
        }

        // Read-only: refused, untouched, nothing left behind, still read-only.
        fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
        let rev = read(dir, "p.inkboard").unwrap().0.rev;
        assert!(matches!(
            write(dir, "p.inkboard", EMPTY, &rev),
            Err(WsError::Io(_))
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), SCENE);
        assert_eq!(mode(&path), 0o444);
        assert_eq!(all_entries(dir), ["p.inkboard"]);
        // The refusal changed nothing, so the same save goes through once it is writable.
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        write(dir, "p.inkboard", EMPTY, &rev).unwrap();
    }

    #[test]
    fn long_names_can_be_listed_and_saved() {
        let root = TempRoot::new("long");
        let dir = &root.0;
        // 255 UTF-16 units is the most a file system stores; one more is refused.
        assert!(validate_file_name(&format!("{}.inkboard", "图".repeat(246))).is_ok());
        assert!(validate_file_name(&format!("{}.inkboard", "图".repeat(247))).is_err());

        // The longest ASCII name leaves no room for a suffix: the temp file must not need one.
        let name = format!("{}.inkboard", "a".repeat(246));
        fs::write(dir.join(&name), EMPTY).unwrap();
        let (entry, _) = read(dir, &name).unwrap();
        write(dir, &name, SCENE, &entry.rev).unwrap();
        assert_eq!(all_entries(dir), [name]);

        // A long CJK name is over 255 bytes but within what the volume takes.
        let cjk = format!("{}.inkboard", "图".repeat(90));
        if fs::write(dir.join(&cjk), EMPTY).is_ok() {
            assert!(list(dir).unwrap().iter().any(|file| file.name == cjk));
            let (entry, _) = read(dir, &cjk).unwrap();
            write(dir, &cjk, SCENE, &entry.rev).unwrap();
        }
    }

    #[test]
    fn a_scene_with_a_lone_surrogate_is_accepted() {
        // What the webview writes when text was cut in the middle of an emoji.
        let pretty = "{\n  \"type\": \"inkboard\",\n  \"version\": 2,\n  \"elements\": [\n    {\n      \"id\": \"t\",\n      \"text\": \"abc\\ud83d\"\n    }\n  ]\n}";
        assert_eq!(validate_scene(pretty), Ok(true));
        let root = TempRoot::new("surrogate");
        let created = create_unique(&root.0, "s", pretty).unwrap();
        assert_eq!(read(&root.0, "s.inkboard").unwrap().1, pretty);
        write(&root.0, "s.inkboard", pretty, &created.rev).unwrap();

        // What was refused before still is.
        for bad in [
            r#"{"type":"inkboard","version":1,"elements":[1]}"#,
            r#"{"type":"inkboard","version":1,"elements":["{"]}"#,
            r#"{"type":"inkboard","version":1,"elements":[null]}"#,
            r#"{"type":"inkboard","version":1,"elements":[[{}]]}"#,
            r#"{"type":"inkboard","version":1,"elements":{}}"#,
            r#"{"type":"inkboard","version":1}"#,
            r#"{"type":"inkboard","version":1,"elements":[{"id":"a"}]} trailing"#,
            r#"{"type":"inkboard","version":1,"elements":[{"id":"a\q"}]}"#,
            r#"{"type":"inkboard","version":9,"elements":[]}"#,
            r#"{"type":"other","elements":[]}"#,
        ] {
            assert!(validate_scene(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn a_scene_with_pictures_is_accepted_and_a_newer_format_refused() {
        // Format 4: an image element, and the bytes it names in a `files` table after the elements.
        let pictures = r##"{"type":"inkboard","version":4,"elements":[{"id":"p","type":"image","fileId":"3f2a"}],"appState":{"viewBackgroundColor":"#ffffff","gridEnabled":false},"files":{"3f2a":{"mimeType":"image/png","dataURL":"data:image/png;base64,iVBORw0KGgo="}}}"##;
        assert_eq!(validate_scene(pictures), Ok(true));
        let newer = pictures.replace(r#""version":4"#, r#""version":5"#);
        assert!(validate_scene(&newer).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn renaming_onto_a_hard_link_of_the_same_file_is_refused() {
        let root = TempRoot::new("nlink");
        let dir = &root.0;
        create_unique(dir, "a", SCENE).unwrap();
        fs::hard_link(dir.join("a.inkboard"), dir.join("b.inkboard")).unwrap();
        assert!(matches!(
            rename(dir, "a.inkboard", "b"),
            Err(WsError::NameTaken(_))
        ));
        assert_eq!(all_entries(dir), ["a.inkboard", "b.inkboard"]);
        // A free name still works for a hard-linked file.
        assert_eq!(rename(dir, "a.inkboard", "c").unwrap().name, "c.inkboard");
    }

    // ------------------------------------------------------------- pages

    const TREE: &str = r#"{"version":1,"parents":{"b.inkboard":"a.inkboard"},"collapsed":[]}"#;

    #[test]
    fn pages_round_trip_and_replace_the_stored_tree() {
        let root = TempRoot::new("pages");
        let dir = &root.0;
        write_pages(dir, TREE, None).unwrap();
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));
        assert_eq!(fs::read_to_string(dir.join(PAGES_FILE)).unwrap(), TREE);

        // Any JSON object will do: what it means is for the webview to say.
        let other =
            "{\n  \"version\": 1,\n  \"parents\": {\"子页.inkboard\": \"父页.inkboard\"}\n}\n";
        write_pages(dir, other, None).unwrap();
        assert_eq!(read_pages(dir), Ok(Some(other.to_string())));
        write_pages(dir, "{}", None).unwrap();
        assert_eq!(read_pages(dir), Ok(Some("{}".to_string())));
        // One file, and no temp file left behind.
        assert_eq!(all_entries(dir), [PAGES_FILE]);
    }

    #[test]
    fn pages_are_stored_only_over_the_tree_expected() {
        let root = TempRoot::new("pages-expected");
        let dir = &root.0;
        // None stored yet: expecting none is right, expecting one is not.
        assert_eq!(
            write_pages(dir, TREE, Some(Some("{}"))).map_err(kind),
            Err("conflict")
        );
        assert_eq!(read_pages(dir), Ok(None));
        write_pages(dir, TREE, Some(None)).unwrap();
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));

        // Over the tree that is there, and over no other.
        assert_eq!(
            write_pages(dir, "{}", Some(None)).map_err(kind),
            Err("conflict")
        );
        assert_eq!(
            write_pages(dir, "{}", Some(Some("{\"version\":1}"))).map_err(kind),
            Err("conflict")
        );
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));
        write_pages(dir, "{}", Some(Some(TREE))).unwrap();
        assert_eq!(read_pages(dir), Ok(Some("{}".to_string())));

        // Expecting nothing in particular, whatever is there is replaced.
        write_pages(dir, TREE, None).unwrap();
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));
        assert_eq!(all_entries(dir), [PAGES_FILE]);
    }

    #[cfg(unix)]
    #[test]
    fn one_writer_of_the_pages_waits_for_another() {
        let root = TempRoot::new("pages-lock");
        let dir = root.0.clone();
        let held = PagesLock::acquire(&dir, Duration::ZERO).unwrap();
        assert!(held.0.is_some());
        // A second one does not get it while it is held, and says so once it has waited.
        let second = PagesLock::acquire(&dir, Duration::from_millis(30)).map(|_| ());
        assert_eq!(second.map_err(kind), Err("io"));

        // A write waits for it, and goes through once it is given up.
        let (done, wait) = std::sync::mpsc::channel();
        let writer = {
            let dir = dir.clone();
            thread::spawn(move || done.send(write_pages(&dir, TREE, Some(None))).unwrap())
        };
        assert!(wait.recv_timeout(Duration::from_millis(100)).is_err());
        assert_eq!(read_pages(&dir), Ok(None));
        drop(held);
        assert_eq!(wait.recv_timeout(Duration::from_secs(2)).unwrap(), Ok(()));
        writer.join().unwrap();
        assert_eq!(read_pages(&dir), Ok(Some(TREE.to_string())));
        // Nothing was added to the folder for it.
        assert_eq!(all_entries(&dir), [PAGES_FILE]);
    }

    #[test]
    fn of_writers_that_expect_the_same_tree_one_wins() {
        let root = TempRoot::new("pages-race");
        let dir = root.0.clone();
        write_pages(&dir, "{}", None).unwrap();
        let writers: Vec<_> = (0..8)
            .map(|i| {
                let dir = dir.clone();
                thread::spawn(move || {
                    let tree = format!("{{\"version\":{i}}}");
                    write_pages(&dir, &tree, Some(Some("{}"))).map(|()| tree)
                })
            })
            .collect();
        let results: Vec<_> = writers
            .into_iter()
            .map(|writer| writer.join().unwrap())
            .collect();
        let won: Vec<_> = results.iter().filter_map(|result| result.as_ref().ok()).collect();
        // The others were told that the tree they expected is no longer there.
        assert_eq!(won.len(), 1);
        assert!(results
            .iter()
            .filter_map(|result| result.as_ref().err())
            .all(|err| matches!(err, WsError::Conflict(_))));
        assert_eq!(read_pages(&dir), Ok(Some(won[0].clone())));
    }

    #[test]
    fn pages_missing_file_reads_as_none() {
        let root = TempRoot::new("pages-none");
        let dir = &root.0;
        assert_eq!(read_pages(dir), Ok(None));
        create_unique(dir, "a", SCENE).unwrap();
        assert_eq!(read_pages(dir), Ok(None));
        // Reading creates nothing.
        assert_eq!(all_entries(dir), ["a.inkboard"]);

        // A folder that is gone has no tree to read and no place to write one.
        let gone = dir.join("nope");
        assert_eq!(read_pages(&gone), Ok(None));
        assert_eq!(write_pages(&gone, TREE, None).map_err(kind), Err("unavailable"));
        assert!(!gone.exists());
    }

    #[test]
    fn pages_too_large_are_refused() {
        let root = TempRoot::new("pages-large");
        let dir = &root.0;
        write_pages(dir, TREE, None).unwrap();
        // A JSON object of exactly `len` bytes.
        let object = |len: usize| format!(r#"{{"pad":"{}"}}"#, "x".repeat(len - 10));
        let limit = MAX_PAGES_BYTES as usize;
        assert_eq!(object(limit).len(), limit);

        assert_eq!(
            write_pages(dir, &object(limit + 1), None).map_err(kind),
            Err("invalid")
        );
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));
        assert_eq!(all_entries(dir), [PAGES_FILE]);
        // Up to the limit it goes through.
        write_pages(dir, &object(limit), None).unwrap();
        assert_eq!(read_pages(dir).unwrap().unwrap().len(), limit);

        // A file grown past the limit by other means is not read into memory.
        fs::write(dir.join(PAGES_FILE), object(limit + 1)).unwrap();
        assert_eq!(read_pages(dir).map_err(kind), Err("invalid"));
    }

    #[test]
    fn pages_must_be_a_json_object() {
        let root = TempRoot::new("pages-shape");
        let dir = &root.0;
        write_pages(dir, TREE, None).unwrap();
        for text in [
            "",
            "   ",
            "not json",
            "null",
            "42",
            "true",
            r#""text""#,
            "[]",
            r#"[{"version":1}]"#,
            r#"{"version":1"#,
            r#"{"version":1} trailing"#,
            r#"{"version":1}{"version":1}"#,
        ] {
            assert_eq!(
                write_pages(dir, text, None).map_err(kind),
                Err("invalid"),
                "{text:?} should be refused"
            );
        }
        // Refused before anything was touched.
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));
        assert_eq!(all_entries(dir), [PAGES_FILE]);
    }

    #[test]
    fn pages_file_is_not_a_drawing() {
        let root = TempRoot::new("pages-hidden");
        let dir = &root.0;
        create_unique(dir, "a", SCENE).unwrap();
        create_unique(dir, "b", EMPTY).unwrap();
        write_pages(dir, TREE, None).unwrap();

        // Never listed.
        assert_eq!(names(dir), ["a.inkboard", "b.inkboard"]);
        // Never in the way of a drawing's name, whatever the drawing is called.
        for stem in ["inkboard-pages", "inkboard-pages.json", "pages"] {
            assert_eq!(
                create_unique(dir, stem, EMPTY).unwrap().name,
                format!("{stem}.inkboard")
            );
        }
        assert_eq!(
            create_unique(dir, ".inkboard-pages", EMPTY).map_err(kind),
            Err("invalidName")
        );
        assert_eq!(
            rename(dir, "b.inkboard", ".inkboard-pages.json").map_err(kind),
            Err("invalidName")
        );
        // Never reachable as a drawing: the name is refused before the disk is asked.
        assert_eq!(read(dir, PAGES_FILE).map_err(kind), Err("invalidName"));
        assert_eq!(
            write(dir, PAGES_FILE, SCENE, "x").map_err(kind),
            Err("invalidName")
        );
        assert_eq!(
            rename(dir, PAGES_FILE, "x").map_err(kind),
            Err("invalidName")
        );
        assert_eq!(
            move_to_trash(dir, PAGES_FILE).map_err(kind),
            Err("invalidName")
        );
        assert!(existing(dir, PAGES_FILE).is_err());

        // Renaming a drawing leaves the tree as it is: following the new
        // name is the webview's job.
        rename(dir, "b.inkboard", "c").unwrap();
        let a = read(dir, "a.inkboard").unwrap().0;
        write(dir, "a.inkboard", EMPTY, &a.rev).unwrap();
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));
    }

    #[test]
    fn pages_that_cannot_be_read_as_text_are_an_error() {
        let root = TempRoot::new("pages-bad");
        let dir = &root.0;
        fs::write(dir.join(PAGES_FILE), [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(read_pages(dir).map_err(kind), Err("invalid"));
        // The next tree the webview stores takes its place.
        write_pages(dir, TREE, None).unwrap();
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));

        // A folder of that name is not a tree, and is not removed to make room for one.
        fs::remove_file(dir.join(PAGES_FILE)).unwrap();
        fs::create_dir(dir.join(PAGES_FILE)).unwrap();
        assert_eq!(read_pages(dir).map_err(kind), Err("invalid"));
        assert_eq!(write_pages(dir, TREE, None).map_err(kind), Err("io"));
        assert!(dir.join(PAGES_FILE).is_dir());
        assert_eq!(all_entries(dir), [PAGES_FILE]);
    }

    #[cfg(unix)]
    #[test]
    fn pages_never_follow_a_symlink() {
        let root = TempRoot::new("pages-link");
        let dir = &root.0;
        let outside = TempRoot::new("pages-outside");
        let target = outside.0.join("secret.json");
        fs::write(&target, r#"{"secret":true}"#).unwrap();
        std::os::unix::fs::symlink(&target, dir.join(PAGES_FILE)).unwrap();

        // Not read through the link…
        assert_eq!(read_pages(dir).map_err(kind), Err("invalid"));
        // …and a write replaces the link itself, not what it points to.
        write_pages(dir, TREE, None).unwrap();
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));
        assert!(fs::symlink_metadata(dir.join(PAGES_FILE))
            .unwrap()
            .file_type()
            .is_file());
        assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"secret":true}"#);
    }

    #[cfg(unix)]
    #[test]
    fn pages_failed_write_leaves_the_old_tree() {
        use std::os::unix::fs::PermissionsExt;
        let root = TempRoot::new("pages-fail");
        let dir = &root.0;
        write_pages(dir, TREE, None).unwrap();
        let path = dir.join(PAGES_FILE);

        // A read-only folder stands in for a full disk: the temp file cannot be created.
        fs::set_permissions(dir, fs::Permissions::from_mode(0o555)).unwrap();
        let result = write_pages(dir, "{}", None);
        fs::set_permissions(dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(result.map_err(kind), Err("io"));
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));
        assert_eq!(all_entries(dir), [PAGES_FILE]);

        // A tree the user made read-only is left alone, and stays read-only.
        fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
        assert_eq!(write_pages(dir, "{}", None).map_err(kind), Err("io"));
        assert_eq!(read_pages(dir), Ok(Some(TREE.to_string())));
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o7777,
            0o444
        );
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        write_pages(dir, "{}", None).unwrap();
        assert_eq!(read_pages(dir), Ok(Some("{}".to_string())));
    }
}
