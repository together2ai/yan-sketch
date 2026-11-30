import { readFile } from 'node:fs/promises';
import { defineConfig } from 'vitest/config';

// Tauri expects a fixed port and must not have its own Rust rebuilds trigger
// a frontend reload.
export default defineConfig({
  clearScreen: false,
  plugins: [{
    name: 'project-license',
    apply: 'build',
    async generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'licenses/YanSketch-MIT.txt',
        source: await readFile(new URL('./LICENSE', import.meta.url), 'utf8'),
      });
    },
  }],
  resolve: {
    // MathJax resolves its default font through this package-internal
    // specifier. Point it at the classic TeX font we ship, so the larger
    // default font is not bundled as well.
    alias: [{ find: /^#default-font\//, replacement: '@mathjax/mathjax-tex-font/mjs/' }],
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    target: 'es2022',
    license: { fileName: 'licenses/bundled-js.md' },
    // The formula engine is one large chunk, loaded only when a formula is used.
    chunkSizeWarningLimit: 2500,
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
