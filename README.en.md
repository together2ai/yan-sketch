# YanSketch · 砚图

[简体中文](README.md) · [English](README.en.md)

YanSketch is a local whiteboard for sketching diagrams, planning designs, and working through equations. The desktop app saves each board as a separate `.inkboard` file, so you can organize and back up your work in a regular folder.

The interface is in Simplified Chinese. Desktop builds and tests have been verified on Apple Silicon macOS. The browser version runs independently.

## Features

- **Draw** on an infinite canvas with rectangles, diamonds, ellipses, lines, arrows, freehand strokes, and text. Adjust fill, stroke, roughness, corner style, and opacity.
- **Edit** shape labels and standalone text. Select, group, reorder, duplicate, undo, and redo. Grid snapping and dark mode are available.
- **Connect shapes** with arrows that follow them as they move, resize, or rotate. Drag a line segment’s midpoint to add a bend.
- **Write equations** by pressing `9` or `F` to choose the formula tool. Enter LaTeX for a live preview, double click to edit an existing formula, or paste math delimited by `$…$`, `$$…$$`, or `\[…\]`.
- **Write Markdown cards** with `M` and edit them in a side panel with a live canvas preview. Cards support headings, tables, code blocks, and math.
- **Insert images** with `I`, by pasting, or by dropping image files onto the canvas. Images are stored in the `.inkboard` file.
- **Manage boards** in a sidebar with search, switching, renaming, duplication, and nested pages. The desktop app can change the workspace folder, reveal files in the file manager, and move boards to the system trash.
- **Import and export** drawings as PNG, SVG with optional embedded fonts, or editable board copies. Import `.excalidraw` files, exchange compatible shapes via the clipboard, or copy a selection as an image.

Open `?` in the lower right corner for keyboard shortcuts. See the [user guide in Chinese](docs/USAGE.zh-CN.md) for more details.

## Run from source

Use **Node.js 24** and npm, or Node.js 22.12 or later in the 22.x series. The desktop app also needs stable Rust and the system build tools listed in the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

Clone the repository, install the dependencies, and start the desktop app.

```bash
git clone https://github.com/together2ai/yan-sketch.git
cd yan-sketch
npm ci
npm run tauri dev
```

To try the canvas in a browser, install the npm dependencies, run the command below, and open [localhost:1420](http://localhost:1420). The browser version does not require the desktop toolchain.

```bash
npm run dev
```

The browser stores boards in `localStorage` for the current site. Use the desktop app to work with a folder of files on disk.

## Workspaces and file compatibility

YanSketch reads the original Inkboard `.inkboard` format. The desktop workspace defaults to an `Inkboard` folder under the system Documents directory, for example `~/Documents/Inkboard` on macOS. Change it from the sidebar menu. The app remembers your choice.

YanSketch saves about 0.6 seconds after you stop editing. The desktop app writes to a temporary file before replacing the original. If it detects another edit on disk, it keeps your version in a conflict copy. If a write fails, the app shows an error and tries to retain a recovery draft.

## Formulas and Excalidraw compatibility

MathJax lays out formulas from LaTeX stored in each board, and the engine loads on first use. Common AMS math environments, matrices, colors, and selected extensions are supported. Formula input is limited to 4,000 characters, and overly large or deeply nested expressions are rejected.

Formulas copied to Excalidraw appear as images. Pasting them back into YanSketch restores editability when their formula metadata is present. Arrows copied to Excalidraw retain their shape but lose their attachment bindings. YanSketch reports unsupported elements it skips on import.

**Current limitations:** Frames, asset libraries, multiplayer collaboration, and workspace subfolders are not supported. Browser tabs share recovery draft storage, so simultaneous pending drafts can overwrite one another.

## Develop and build

```bash
npm run build                                           # TypeScript checks and frontend build
npm test                                                # Frontend unit tests
cargo test --locked --manifest-path src-tauri/Cargo.toml # Rust unit tests
npm run tauri build                                     # Desktop bundles
```

Desktop bundles are written to `src-tauri/target/release/bundle/` by default.
On macOS, `APPLE_SIGNING_IDENTITY=- npm run tauri build -- --bundles app` produces an ad-hoc signed `.app` for local use.

| Path | What it contains |
| --- | --- |
| [src/](src/) | TypeScript editor, Canvas rendering, drawing interactions, import and export |
| [src/formula.ts](src/formula.ts) | Formula layout, rendering, and caching |
| [src/workspace.ts](src/workspace.ts) | Board switching, saving, conflicts, and draft recovery |
| [src-tauri/](src-tauri/) | Rust file operations, native windows, and menus |
| [tests/](tests/) | Frontend unit tests |

Sketchy lines use [rough.js](https://roughjs.com/), and freehand strokes use [perfect-freehand](https://github.com/steveruizok/perfect-freehand). See the [bundled font notices](public/licenses/LICENSES.md) for font sources and licenses.

## Contributing and licensing

See the [contributing guide](CONTRIBUTING.md) for development checks and reporting issues and the [changelog](CHANGELOG.md) for version history. The [privacy notes](PRIVACY.md) explain how the app stores boards, images, and recovery drafts.

The project source is available under the [MIT License](LICENSE). Bundled third-party components and fonts retain their own licenses. See the [third-party notices](THIRD_PARTY_NOTICES.md).

Excalidraw inspired YanSketch's sketch-style whiteboard interactions.
