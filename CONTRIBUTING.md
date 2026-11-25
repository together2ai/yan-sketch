# 贡献指南 / Contributing

欢迎用中文或英文反馈问题。报告问题时，请提供系统版本、桌面版或浏览器版、复现步骤、预期结果与实际结果。涉及导入或保存时，用一张只包含复现所需内容的示例画板。

Reports in Chinese or English are welcome. Include your OS, whether you used the desktop or browser app, steps to reproduce, and the expected and actual results. For import or save issues, attach a minimal example board with sample content.

## 开发检查 / Development checks

按 [中文 README](README.md) 或 [English README](README.en.md) 安装环境。在项目根目录执行对应检查。

```sh
npm ci
npm run build
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

涉及桌面文件操作时，可以从侧栏选一个测试目录，再验证 `.inkboard` 文件的打开、保存和重新打开。改动数据格式时，请覆盖用旧版本生成的文件。

For desktop file changes, select a test workspace from the sidebar and verify that a `.inkboard` file opens, saves, and reopens. When changing the file format, include coverage for boards created by earlier versions.
