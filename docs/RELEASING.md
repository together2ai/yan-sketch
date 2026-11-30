# 首次发布

## 源码

1. 确认源码和应用图标的发布权，以及项目许可证和版权署名。如果选 MIT，填写 [MIT 草案](mit-license-draft.txt) 中的年份和权利人，放到仓库根目录作为 `LICENSE`，同步更新中英文 README。
2. 在干净的检出目录运行 [贡献指南](../CONTRIBUTING.md) 的检查，确认 GitHub Actions 通过。版本号见 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 和 `src-tauri/tauri.conf.json`。
3. 审阅 `git ls-files`，保留源码、锁文件和第三方许可。若发布现有 Git 历史，一并核对提交者邮箱。确认发布提交后打 `v0.1.0` 标签，用该标签生成源码包和校验值。

```sh
git archive --format=zip --prefix=YanSketch/ -o ../YanSketch-0.1.0-source.zip v0.1.0
shasum -a 256 ../YanSketch-0.1.0-source.zip
```

## macOS 安装包

在选定的 Mac 架构上运行 `npm run tauri build -- --ci --bundles dmg -- --locked`。构建完成后，用空工作区试运行 `.app`，验证画板保存后可以重新打开，并试一次 PNG 和 SVG 导出。公开分发前，将 JavaScript、字体、Rust 依赖和安装包中所含组件的许可声明随包提供，并用 Developer ID 签名和公证。参见 [Tauri macOS 签名文档](https://v2.tauri.app/distribute/sign/macos/)。
