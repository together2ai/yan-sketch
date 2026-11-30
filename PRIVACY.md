# 隐私说明 / Privacy

砚图可以直接在本机创建与编辑画板。项目没有账号服务或画板上传接口。

- **桌面版**将画板保存为用户选定文件夹中的 `.inkboard` 文件。应用使用本地存储记录偏好和恢复草稿，并可在 WebView 的 IndexedDB 中暂存图片。
- **浏览器版**在当前站点的 `localStorage` 中保存画板和草稿。清除站点数据前，可以导出需要保留的画板。
- **分享前核对内容**。图片可以内嵌在画板或导出的 SVG 中。以原始文件保存的照片可能保留 EXIF 信息，例如拍摄时间和位置。分享问题复现文件时，可以用一张只含必要内容的示例画板。

YanSketch creates and edits boards on your device. The project has no account service or board-upload endpoint.

- The **desktop app** stores `.inkboard` files in a folder you choose. Preferences and recovery drafts use local storage. The WebView can also hold temporary image copies in IndexedDB.
- The **browser app** stores boards and drafts in the current site's `localStorage`. Export boards you want to keep before clearing site data.
- **Review files before sharing.** Boards and exported SVGs can contain embedded images. Photos stored in their original format may retain EXIF metadata, such as capture time and location. Use a minimal sample board when reporting issues.
