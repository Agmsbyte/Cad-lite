import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { engine } from './scripts/occt';
import { pdfReader } from './scripts/pdfjs';

/** Wkleja skrypt i style do index.html. Jeden plik działa po dwukrotnym kliknięciu, bez serwera. */
const singleFile = (): Plugin => ({
  name: 'jeden-plik',
  enforce: 'post',
  generateBundle(_, bundle) {
    const html = bundle['index.html'];
    if (html?.type !== 'asset') return;
    let page = String(html.source);
    for (const [name, item] of Object.entries(bundle)) {
      const tag = new RegExp(`[ \\t]*<(script|link)[^>]*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^>]*>(</script>)?\\n?`);
      if (!tag.test(page)) continue;
      if (item.type === 'chunk') {
        const code = item.code.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
        page = page.replace(tag, '').replace('</body>', () => `<script type="module">\n${code}</script>\n</body>`);
      } else page = page.replace(tag, () => `<style>\n${String(item.source)}</style>\n`);
      delete bundle[name];
    }
    html.source = page;
  },
});

export default defineConfig({
  base: './',
  plugins: [singleFile(), engine(), pdfReader()],
  build: { target: 'es2022', minify: false, modulePreload: false },
  test: { include: ['tests/**/*.test.ts'] },
});
