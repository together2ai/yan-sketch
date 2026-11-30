# Third-party notices

The [project license](LICENSE) covers YanSketch's own work. Third-party code and assets are distributed under their respective terms below.

| Component | Source and license |
| --- | --- |
| Excalifont, Xiaolai, Nunito, Comic Shanns | Font files redistributed from `@excalidraw/excalidraw@0.18.1`. See the [font notices](public/licenses/LICENSES.md) for individual licenses. |
| Excalidraw font metadata | `public/fonts.css` uses Excalidraw's font subsets and declaration order. `src/fonts.ts` uses its family IDs and metrics for interoperability. [Excalidraw MIT license](public/licenses/Excalidraw-MIT.txt) |
| MathJax and MathJax TeX | Apache-2.0. [MathJax source](https://github.com/mathjax/MathJax-src) · [MathJax TeX package](https://www.npmjs.com/package/@mathjax/mathjax-tex-font) |
| rough.js and perfect-freehand | MIT. [rough.js](https://github.com/rough-stuff/rough) · [perfect-freehand](https://github.com/steveruizok/perfect-freehand) |
| Tauri and its plugins | Apache-2.0 or MIT. [Tauri](https://github.com/tauri-apps/tauri) · [Tauri plugins](https://github.com/tauri-apps/plugins-workspace) |
| Serde, serde_json and base64 | MIT or Apache-2.0. [Serde](https://github.com/serde-rs/serde) · [serde_json](https://github.com/serde-rs/json) · [base64](https://github.com/marshallpierce/rust-base64) |
| trash | MIT. [trash](https://github.com/ArturKovacs/trash) |

Vite writes the JavaScript bundle's license inventory to `dist/licenses/bundled-js.md`. The individual font notices and the project MIT license also ship in `dist/licenses/`. The [npm lockfile](package-lock.json) and [Cargo lockfile](src-tauri/Cargo.lock) record dependency versions.
