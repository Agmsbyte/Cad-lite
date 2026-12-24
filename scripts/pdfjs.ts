import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';
import type { PdfLib } from '../src/io/pdfRead';

const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const read = (path: string) => readFileSync(join(root, path));

const NOTICE = `Pliki w tym folderze to pdf.js (https://mozilla.github.io/pdf.js), czytnik PDF fundacji Mozilla,
na licencji Apache 2.0, bez zmian. Zawiera dekodery OpenJPEG, JBIG2 (PDFium) i qcms oraz czcionki
Liberation i Foxit; ich licencje są niżej. Reszta programu ma licencję MIT.

`;

/** Wydanie „legacy” działa też w przeglądarkach sprzed kilku lat. */
const FILES: Record<string, () => string | Uint8Array> = {
  'pdf/pdf.js': () => read('legacy/build/pdf.min.mjs'),
  'pdf/pdf.worker.js': () => read('legacy/build/pdf.worker.min.mjs'),
  ...Object.fromEntries(['openjpeg.wasm', 'jbig2.wasm', 'qcms_bg.wasm'].map((n) => [`pdf/wasm/${n}`, () => read(`wasm/${n}`)])),
  ...Object.fromEntries(readdirSync(join(root, 'standard_fonts')).filter((n) => /\.(ttf|pfb)$/.test(n)).map((n) => [`pdf/fonts/${n}`, () => read(`standard_fonts/${n}`)])),
  'pdf/LICENSE.txt': () => NOTICE + ['LICENSE', ...readdirSync(join(root, 'wasm')).filter((n) => /^LICENSE/.test(n) && !/QUICKJS/.test(n)).map((n) => `wasm/${n}`), 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION']
    .map((n) => `===== ${n} =====\n\n${read(n).toString('utf8')}`).join('\n\n'),
};
const TYPES: Record<string, string> = { js: 'text/javascript', wasm: 'application/wasm', txt: 'text/plain; charset=utf-8', ttf: 'font/ttf', pfb: 'application/octet-stream' };

/** Kładzie czytnik PDF obok index.html. Strona pobiera go dopiero przy pierwszym pliku PDF. */
export const pdfReader = (): Plugin => ({
  name: 'czytnik-pdf',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const name = (req.url ?? '').split('?')[0]!.slice(1);
      const body = FILES[name];
      if (!body) { next(); return; }
      res.setHeader('content-type', TYPES[name.split('.').pop()!]!);
      res.end(body());
    });
  },
  generateBundle() {
    for (const [fileName, body] of Object.entries(FILES)) this.emitFile({ type: 'asset', fileName, source: body() });
  },
});

/** To samo wydanie w Node, dla testów. */
export const loadPdfLib = async (): Promise<PdfLib> => await import('pdfjs-dist/legacy/build/pdf.mjs') as unknown as PdfLib;
