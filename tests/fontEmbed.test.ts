// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { renderToSvg } from '../src/export';
import { embeddedFontCss } from '../src/fontEmbed';

afterEach(() => {
  document.head.replaceChildren();
  vi.unstubAllGlobals();
});

test('an SVG embeds each font notice once and leaves out fonts without a notice', async () => {
  const base = document.createElement('base');
  base.href = 'http://localhost:1420/yansketch/';
  const style = document.createElement('style');
  style.textContent = `
    @font-face { font-family: 'Comic Shanns'; src: url('a.woff2'); unicode-range: U+41; }
    @font-face { font-family: 'Comic Shanns'; src: url('b.woff2'); unicode-range: U+42; }
    @font-face { font-family: 'Nunito'; src: url('c.woff2'); }
  `;
  document.head.append(base, style);

  const notice = 'MIT License\nExample & notice';
  const fetchAsset = vi.fn(async (url: string | URL) => {
    const name = new URL(url).pathname;
    if (name.endsWith('.woff2')) return new Response(new Uint8Array([0, 1, 2]));
    if (name === '/yansketch/licenses/ComicShanns-MIT.txt') return new Response(notice);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchAsset);

  const css = await embeddedFontCss([{ fontFamily: 'code', text: 'AB' }, { fontFamily: 'normal', text: 'C' }]);
  const svg = renderToSvg([], { background: null, padding: 8, scale: 1 }, css);
  const embedded = new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector('style')?.textContent;

  expect(embedded?.split(notice)).toHaveLength(2);
  expect(embedded?.match(/data:font\/woff2;base64,AAEC/g)).toHaveLength(2);
  expect(embedded).not.toContain('Nunito');
});
