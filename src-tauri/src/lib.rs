//! Native side of YanSketch.
//!
//! The webview owns the canvas and all drawing logic. This crate owns
//! everything that touches the machine: native file dialogs, reading and
//! writing drawings, the application menu and the window title.
//!
//! File paths never come from the webview. Drawings live in the workspace
//! folder and the webview only names a file inside it (see `workspace.rs`);
//! the folder itself, and any path outside it, is chosen in a native dialog.
//! So page code cannot ask for an arbitrary path to be read or overwritten.

mod workspace;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use workspace::{validate_scene, FileEntry, WsError, SCENE_EXTENSION};

/// Formats the export dialog may write.
const EXPORT_EXTENSIONS: [&str; 2] = ["png", "svg"];

/// The workspace folder, once known. The one lock is held for the whole of
/// every workspace command, so two operations can never interleave.
#[derive(Default)]
struct Workspace(Mutex<Option<PathBuf>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceInfo {
    /// Shown in the sidebar; the webview cannot use it to address files.
    root: String,
    files: Vec<FileEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenedFile {
    entry: FileEntry,
    contents: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenedScene {
    name: String,
    contents: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedFile {
    name: String,
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Appends `extension` unless the path already ends with it. Appending (not
/// replacing) keeps names like `v1.2` intact: `v1.2` → `v1.2.inkboard`.
fn ensure_extension(path: PathBuf, extension: &str) -> PathBuf {
    let already = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension));
    if already {
        return path;
    }
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".");
    name.push(extension);
    path.with_file_name(name)
}

/// Writes a file chosen in a save dialog; see `workspace::write_atomic`.
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    workspace::write_atomic(path, bytes)
        .map_err(|err| format!("写入 {} 失败：{err}", path.display()))
}

// --------------------------------------------------------------- workspace

fn config_path(app: &AppHandle) -> Result<PathBuf, WsError> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join("workspace.json"))
        .map_err(|err| WsError::Unavailable(err.to_string()))
}

/// The folder the user chose, else `Documents/Inkboard`, created on first use.
/// A chosen folder that has gone missing is not recreated: it may live on a
/// disk that is not plugged in right now.
fn resolve_root(app: &AppHandle) -> Result<PathBuf, WsError> {
    if let Some(root) = workspace::load_config(&config_path(app)?).root {
        return Ok(root);
    }
    // Linux has no documents folder unless xdg-user-dirs is set up.
    let root = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir())
        .map_err(|err| WsError::Unavailable(err.to_string()))?
        .join("Inkboard");
    fs::create_dir_all(&root)
        .map_err(|err| WsError::Unavailable(format!("无法创建工作区 {}：{err}", root.display())))?;
    Ok(root)
}

impl Workspace {
    /// Runs `op` on the workspace folder while holding the lock.
    fn with<T>(
        &self,
        app: &AppHandle,
        op: impl FnOnce(&Path) -> Result<T, WsError>,
    ) -> Result<T, WsError> {
        let mut root = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if root.is_none() {
            *root = Some(resolve_root(app)?);
        }
        op(root.as_deref().expect("set above"))
    }
}

fn workspace_info(root: &Path) -> Result<WorkspaceInfo, WsError> {
    Ok(WorkspaceInfo {
        root: root.display().to_string(),
        files: workspace::list(root)?,
    })
}

#[tauri::command]
async fn ws_list(app: AppHandle, ws: State<'_, Workspace>) -> Result<WorkspaceInfo, WsError> {
    ws.with(&app, workspace_info)
}

#[tauri::command]
async fn ws_read(
    app: AppHandle,
    ws: State<'_, Workspace>,
    name: String,
) -> Result<OpenedFile, WsError> {
    ws.with(&app, |root| {
        let (entry, contents) = workspace::read(root, &name)?;
        Ok(OpenedFile { entry, contents })
    })
}

#[tauri::command]
async fn ws_write(
    app: AppHandle,
    ws: State<'_, Workspace>,
    name: String,
    contents: String,
    expected_rev: String,
) -> Result<FileEntry, WsError> {
    ws.with(&app, |root| {
        workspace::write(root, &name, &contents, &expected_rev)
    })
}

#[tauri::command]
async fn ws_create(
    app: AppHandle,
    ws: State<'_, Workspace>,
    stem: String,
    contents: String,
) -> Result<FileEntry, WsError> {
    ws.with(&app, |root| {
        workspace::create_unique(root, &stem, &contents)
    })
}

#[tauri::command]
async fn ws_rename(
    app: AppHandle,
    ws: State<'_, Workspace>,
    name: String,
    new_stem: String,
) -> Result<FileEntry, WsError> {
    ws.with(&app, |root| workspace::rename(root, &name, &new_stem))
}

#[tauri::command]
async fn ws_trash(app: AppHandle, ws: State<'_, Workspace>, name: String) -> Result<(), WsError> {
    ws.with(&app, |root| workspace::move_to_trash(root, &name))
}

/// The page tree stored beside the drawings, or `None` if there is none yet.
#[tauri::command]
async fn ws_read_pages(
    app: AppHandle,
    ws: State<'_, Workspace>,
) -> Result<Option<String>, WsError> {
    ws.with(&app, workspace::read_pages)
}

/// Replaces the stored page tree. The webview names no file: there is one
/// tree per workspace, and where it lives is decided here. With
/// `conditional`, only if the stored tree is `expected` (`None`: no tree is
/// stored), so that a tree another window stored meanwhile is not lost.
#[tauri::command]
async fn ws_write_pages(
    app: AppHandle,
    ws: State<'_, Workspace>,
    text: String,
    conditional: bool,
    expected: Option<String>,
) -> Result<(), WsError> {
    ws.with(&app, |root| {
        workspace::write_pages(root, &text, conditional.then_some(expected.as_deref()))
    })
}

/// Shows a drawing (or, without a name, the workspace folder) in the system
/// file manager.
#[tauri::command]
async fn ws_reveal(
    app: AppHandle,
    ws: State<'_, Workspace>,
    name: Option<String>,
) -> Result<(), WsError> {
    // The lock is released before the file manager is asked: that can take a while.
    let path = ws.with(&app, |root| match &name {
        Some(name) => workspace::existing(root, name),
        None => Ok(root.to_path_buf()),
    })?;
    // The crate's free function: the opener *plugin* is not registered,
    // so none of its commands are exposed to the webview.
    tauri_plugin_opener::reveal_item_in_dir(&path)
        .map_err(|err| WsError::Io(format!("无法在文件管理器中显示：{err}")))
}

/// Lets the user choose another workspace folder. `None` if they cancelled.
#[tauri::command]
async fn ws_pick_root(
    app: AppHandle,
    ws: State<'_, Workspace>,
) -> Result<Option<WorkspaceInfo>, WsError> {
    // Not holding the lock while the dialog is open.
    let current = ws.0.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("选择工作区文件夹")
        .set_can_create_directories(true);
    if let Some(dir) = &current {
        dialog = dialog.set_directory(dir);
    }
    let Some(picked) = dialog.blocking_pick_folder() else {
        return Ok(None);
    };
    let root = picked
        .into_path()
        .map_err(|err| WsError::Unavailable(err.to_string()))?;
    // Listing proves the folder is readable before it is committed to.
    let info = workspace_info(&root)?;
    workspace::save_config(
        &config_path(&app)?,
        &workspace::Config {
            root: Some(root.clone()),
        },
    )
    .map_err(|err| WsError::Io(format!("无法保存工作区设置：{err}")))?;
    *ws.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(root);
    Ok(Some(info))
}

// ------------------------------------------------------- import and export

/// Shows the open dialog and returns the chosen drawing (ours or
/// Excalidraw's) for the webview to import into the workspace, or `None` if
/// the user cancelled.
#[tauri::command]
async fn open_scene(app: AppHandle) -> Result<Option<OpenedScene>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("画板文件", &[SCENE_EXTENSION, "excalidraw", "json"])
        .blocking_pick_file();
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|err| err.to_string())?;
    let contents =
        fs::read_to_string(&path).map_err(|err| format!("读取 {} 失败：{err}", path.display()))?;
    validate_scene(&contents)?;
    Ok(Some(OpenedScene {
        name: file_name(&path),
        contents,
    }))
}

/// Asks where to save a copy of the drawing and writes it there. Returns
/// `None` if the user cancelled.
#[tauri::command]
async fn save_scene(
    app: AppHandle,
    contents: String,
    suggested_name: String,
) -> Result<Option<SavedFile>, String> {
    if !validate_scene(&contents)? {
        return Err("只能保存砚图画板（.inkboard）".into());
    }
    let picked = app
        .dialog()
        .file()
        .add_filter("砚图画板", &[SCENE_EXTENSION])
        .set_file_name(&suggested_name)
        .blocking_save_file();
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = ensure_extension(
        picked.into_path().map_err(|err| err.to_string())?,
        SCENE_EXTENSION,
    );
    write_atomic(&path, contents.as_bytes())?;
    Ok(Some(SavedFile {
        name: file_name(&path),
    }))
}

/// Asks where to save an exported image and writes it there.
#[tauri::command]
async fn export_file(
    app: AppHandle,
    suggested_name: String,
    extension: String,
    data_base64: String,
) -> Result<Option<SavedFile>, String> {
    let extension = extension.to_ascii_lowercase();
    if !EXPORT_EXTENSIONS.contains(&extension.as_str()) {
        return Err(format!("不支持导出为 .{extension}"));
    }
    let bytes = BASE64
        .decode(data_base64)
        .map_err(|err| format!("导出数据无效：{err}"))?;
    let picked = app
        .dialog()
        .file()
        .add_filter(extension.to_uppercase(), &[extension.as_str()])
        .set_file_name(&suggested_name)
        .blocking_save_file();
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = ensure_extension(
        picked.into_path().map_err(|err| err.to_string())?,
        &extension,
    );
    write_atomic(&path, &bytes)?;
    Ok(Some(SavedFile {
        name: file_name(&path),
    }))
}

#[tauri::command]
fn set_window_title(window: WebviewWindow, title: String) -> Result<(), String> {
    window.set_title(&title).map_err(|err| err.to_string())
}

/// Called by the webview once everything is saved.
#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Asks the webview to save and then call `quit_app`. If it cannot answer
/// (crashed or hung), quits anyway: unsaved edits are still in its journal.
fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit("quit-requested", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        app.exit(0);
    });
}

/// Builds the application menu. Custom items carry an id that is forwarded to
/// the webview as a `menu` event, where it names the command to run.
fn build_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let item = |id: &str, text: &str, accelerator: Option<&str>| {
        let mut builder = MenuItemBuilder::with_id(id, text);
        if let Some(accelerator) = accelerator {
            builder = builder.accelerator(accelerator);
        }
        builder.build(app)
    };

    let file = SubmenuBuilder::new(app, "文件")
        .item(&item("new", "新建画板", Some("CmdOrCtrl+N"))?)
        .item(&item("open", "打开画板…", Some("CmdOrCtrl+O"))?)
        .item(&item("import", "导入文件…", Some("CmdOrCtrl+Shift+O"))?)
        .separator()
        .item(&item("save", "立即保存", Some("CmdOrCtrl+S"))?)
        .item(&item(
            "save_as",
            "导出画板文件…",
            Some("CmdOrCtrl+Shift+S"),
        )?)
        .separator()
        .item(&item("export", "导出图片…", Some("CmdOrCtrl+Shift+E"))?)
        .build()?;

    // Undo, redo and select-all act on the drawing, which only the webview
    // knows about, so they are custom items rather than the predefined ones
    // (those would only ever reach a focused text field). Cut, copy and
    // paste stay predefined: they raise clipboard events in the webview.
    let edit = SubmenuBuilder::new(app, "编辑")
        .item(&item("undo", "撤销", Some("CmdOrCtrl+Z"))?)
        .item(&item("redo", "重做", Some("CmdOrCtrl+Shift+Z"))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some("剪切"))?)
        .item(&PredefinedMenuItem::copy(app, Some("复制"))?)
        .item(&PredefinedMenuItem::paste(app, Some("粘贴"))?)
        .item(&item("select_all", "全选", Some("CmdOrCtrl+A"))?)
        .build()?;

    let view = SubmenuBuilder::new(app, "视图")
        .item(&item("toggle_sidebar", "显示 / 隐藏侧边栏", None)?)
        .separator()
        .item(&item("zoom_in", "放大", None)?)
        .item(&item("zoom_out", "缩小", None)?)
        .item(&item("zoom_reset", "重置缩放", None)?)
        .item(&item("zoom_fit", "缩放以适应内容", None)?)
        .separator()
        .item(&item("toggle_grid", "显示 / 隐藏网格", None)?)
        .item(&item("toggle_theme", "切换深色模式", None)?)
        .separator()
        .item(&item("style_sketch", "手绘风格", None)?)
        .item(&item("style_clean", "工整风格", None)?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, Some("进入全屏"))?)
        .build()?;

    let window = SubmenuBuilder::new(app, "窗口")
        .item(&PredefinedMenuItem::minimize(app, Some("最小化"))?)
        .item(&PredefinedMenuItem::maximize(app, Some("缩放"))?)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, Some("关闭窗口"))?)
        .build()?;

    let mut menu = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    {
        let app_menu = SubmenuBuilder::new(app, "砚图")
            .item(&PredefinedMenuItem::about(
                app,
                Some("关于砚图"),
                None,
            )?)
            .separator()
            .item(&PredefinedMenuItem::services(app, Some("服务"))?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, Some("隐藏砚图"))?)
            .item(&PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?)
            .item(&PredefinedMenuItem::show_all(app, Some("全部显示"))?)
            .separator()
            // Not the predefined Quit item: that one terminates the process
            // at once, before the webview can save.
            .item(&item("quit", "退出砚图", Some("CmdOrCtrl+Q"))?)
            .build()?;
        menu = menu.item(&app_menu);
    }
    menu.items(&[&file, &edit, &view, &window]).build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Workspace::default())
        .menu(build_menu)
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "quit" {
                request_quit(app);
                return;
            }
            // The webview decides what each menu item does; a failed emit
            // only means there is no window left to act on it.
            let _ = app.emit("menu", event.id().as_ref());
        })
        .on_window_event(|window, event| {
            // Closing the window quits the app; let the webview save first.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                request_quit(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            ws_list,
            ws_read,
            ws_write,
            ws_create,
            ws_rename,
            ws_trash,
            ws_read_pages,
            ws_write_pages,
            ws_reveal,
            ws_pick_root,
            open_scene,
            save_scene,
            export_file,
            set_window_title,
            quit_app
        ])
        .run(tauri::generate_context!())
        .expect("failed to start YanSketch");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_native_scene() {
        let scene = r#"{"type":"inkboard","version":1,"elements":[{"id":"a"}]}"#;
        assert_eq!(validate_scene(scene), Ok(true));
    }

    #[test]
    fn accepts_excalidraw_file_as_foreign() {
        let scene = r#"{"type":"excalidraw","version":2,"elements":[]}"#;
        assert_eq!(validate_scene(scene), Ok(false));
    }

    #[test]
    fn rejects_newer_format_version() {
        let scene = r#"{"type":"inkboard","version":99,"elements":[]}"#;
        assert!(validate_scene(scene).is_err());
    }

    #[test]
    fn rejects_other_json_and_garbage() {
        assert!(validate_scene(r#"{"type":"other","elements":[]}"#).is_err());
        assert!(validate_scene(r#"{"type":"inkboard","version":1}"#).is_err());
        assert!(validate_scene(r#"{"type":"inkboard","version":1,"elements":[1]}"#).is_err());
        assert!(validate_scene("not json").is_err());
    }

    #[test]
    fn appends_missing_extension_only() {
        assert_eq!(
            ensure_extension(PathBuf::from("/tmp/a"), "inkboard"),
            PathBuf::from("/tmp/a.inkboard")
        );
        assert_eq!(
            ensure_extension(PathBuf::from("/tmp/v1.2"), "inkboard"),
            PathBuf::from("/tmp/v1.2.inkboard")
        );
        assert_eq!(
            ensure_extension(PathBuf::from("/tmp/a.INKBOARD"), "inkboard"),
            PathBuf::from("/tmp/a.INKBOARD")
        );
    }

    #[test]
    fn atomic_write_replaces_contents_and_leaves_no_temp_file() {
        let dir = std::env::temp_dir().join(format!("inkboard-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("scene.inkboard");
        write_atomic(&path, b"one").unwrap();
        write_atomic(&path, b"two").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"two");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }
}
