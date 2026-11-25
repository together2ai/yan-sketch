//! The workspace: one flat folder of `.inkboard` files.
//!
//! The folder is the only source of truth: there is no index or database
//! beside it. Everything here is plain `std`, so it is unit-tested without
//! Tauri; the `ws_*` commands in `lib.rs` hold a lock, call one of these
//! functions and return its result.
//!
//! Security boundary: the webview only ever names a file *inside* the
//! workspace folder. A name is accepted only if it is a single path component
//! ending in `.inkboard`, so no name can address anything outside the folder
//! or any other kind of file in it.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Extension of drawings saved by this app.
pub const SCENE_EXTENSION: &str = "inkboard";
/// Highest scene format version this build can read.
const SCENE_VERSION: u32 = 2;
/// Longest name (without extension) the app will create, in UTF-8 bytes.
/// 200 + ".inkboard" + the temp-file decoration stays under the 255-byte
/// limit of APFS, ext4 and NTFS.
pub const MAX_STEM_BYTES: usize = 200;
/// Largest drawing the app will read or write.
pub const MAX_SCENE_BYTES: u64 = 64 * 1024 * 1024;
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
            "该文件由更新版本的墨序创建（格式 v{}），请升级后再打开",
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
        Ok(false) => Err(WsError::Invalid("只能保存墨序画板（.inkboard）".into())),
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
            "{name} 不是墨序画板（.inkboard），请用“导入”打开"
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
}
