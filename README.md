# 砚图 · YanSketch

[简体中文](README.md) · [English](README.en.md)

砚图是一款本地手绘白板，用来画流程图、梳理设计和推导公式。桌面版把每张画板保存为独立的 `.inkboard` 文件，可以用普通文件夹管理和备份。

应用界面为简体中文。桌面版的构建和测试已在 Apple Silicon Mac 上验证，浏览器版可以独立运行。

## 能做什么

- **画图**：无限画布，支持矩形、菱形、椭圆、直线、箭头、自由笔迹和文字。可以调整填充、描边、粗糙度、圆角和透明度。
- **排版和编辑**：形状内文字、独立文字、框选、组合、图层顺序、复制、撤销和重做。支持网格吸附与深色模式。
- **连接图形**：箭头可吸附到图形，图形移动、缩放或旋转时连接点随之更新。拖动线段中点可增加折点。
- **写公式**：按 `9` 或 `F` 选中公式工具，输入 LaTeX 即可在画布预览。双击公式可再次编辑，也可粘贴用 `$…$`、`$$…$$` 或 `\[…\]` 包裹的公式。
- **Markdown 卡片**：按 `M` 在画布放置卡片，在右侧面板编辑并实时预览。支持标题、表格、代码块和数学公式。
- **插入图片**：按 `I` 选择图片，也可以粘贴或拖入画布。图片直接保存在 `.inkboard` 文件里。
- **管理画板**：从侧栏新建、搜索、切换、重命名和复制画板，也可整理成多级子页。桌面版支持切换工作区文件夹，在文件管理器中显示文件，以及移到系统废纸篓。
- **导入与导出**：导出 PNG、SVG（可内嵌字体）和画板副本，并可复制为图片。支持导入 `.excalidraw`，并可和 Excalidraw 互粘兼容图形及图片。

右下角的 `?` 打开快捷键列表。更多细节见 [使用手册](docs/USAGE.zh-CN.md)。

## 从源码运行

建议使用 **Node.js 24** 和 npm。也可以使用 Node.js 22.12 及以上的 22.x 版本。桌面版还需要 Rust stable 和系统构建工具。参见 [Tauri 2 环境准备](https://v2.tauri.app/start/prerequisites/)。

克隆仓库后即可安装依赖并启动桌面版。

```bash
git clone https://github.com/together2ai/yan-sketch.git
cd yan-sketch
npm ci
npm run tauri dev
```

只体验画布时，可以省去桌面工具链。安装 npm 依赖后运行下列命令，再打开 [localhost:1420](http://localhost:1420)。

```bash
npm run dev
```

浏览器版把画板保存在当前站点的 `localStorage`。桌面工作区文件夹需要在桌面版使用。

## 工作区和文件兼容

砚图沿用原 Inkboard 的 `.inkboard` 文件格式。桌面版默认读取系统文稿目录里的 `Inkboard` 文件夹，例如 macOS 的 `~/Documents/Inkboard`。可以从侧栏菜单更换目录，选择会记录在应用配置里。

停笔约 0.6 秒后自动保存。桌面版写入临时文件，再原子替换目标文件。检测到其他程序已修改画板时，本次编辑会另存为冲突副本。写入失败时应用会提示，并尽力保留恢复草稿。

## 公式与 Excalidraw 互通

公式通过 MathJax 排版。画板保存 LaTeX 源码，公式引擎在首次使用时加载。常用 AMS 数学环境、矩阵、颜色和部分扩展可用。输入上限为 4,000 个字符，过深或过大的表达式会被拒绝。

复制至 Excalidraw 的公式以图片呈现。保留公式元数据的内容粘回砚图时可以继续编辑。复制到 Excalidraw 的箭头保留外形，但不会带出吸附绑定。不兼容的导入内容会被跳过并提示。

**当前限制**：框架、素材库、多人协作和工作区子文件夹尚未支持。浏览器的恢复草稿由多个标签页共享，同时写入可能覆盖较早的草稿。

## 开发与打包

```bash
npm run build                                           # TypeScript 检查及前端构建
npm test                                                # 前端单测
cargo test --locked --manifest-path src-tauri/Cargo.toml # Rust 单测
npm run tauri build                                     # 生成桌面安装包
```

桌面安装包默认在 `src-tauri/target/release/bundle/`。
在 macOS 上，可以用 `APPLE_SIGNING_IDENTITY=- npm run tauri build -- --bundles app` 构建带临时签名的本地 `.app`。

| 路径 | 用途 |
| --- | --- |
| [src/](src/) | TypeScript 编辑器、Canvas 渲染、绘图交互、导入与导出 |
| [src/formula.ts](src/formula.ts) | 公式布局、渲染和缓存 |
| [src/workspace.ts](src/workspace.ts) | 画板切换、保存、冲突处理和草稿恢复 |
| [src-tauri/](src-tauri/) | Rust 文件操作、原生窗口及菜单 |
| [tests/](tests/) | 前端单元测试 |

手绘线条使用 [rough.js](https://roughjs.com/)，自由笔迹使用 [perfect-freehand](https://github.com/steveruizok/perfect-freehand)。随包分发的字体及其许可见 [字体许可说明](public/licenses/LICENSES.md)。

## 贡献与许可

开发检查和反馈方式见 [贡献指南](CONTRIBUTING.md)，版本记录见 [CHANGELOG](CHANGELOG.md)。画板、图片与恢复草稿的存储方式见 [隐私说明](PRIVACY.md)。

项目源码采用 [MIT 许可证](LICENSE)。随源码分发的第三方组件和字体适用各自的许可，见 [第三方声明](THIRD_PARTY_NOTICES.md)。

砚图的手绘白板交互灵感来自 Excalidraw。
