import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin } from 'vite';

const root = dirname(createRequire(import.meta.url).resolve('replicad-opencascadejs/package.json'));
export const WASM = join(root, 'dist/replicad_single.wasm');
const LOADER = join(root, 'dist/replicad_single.js');

/**
 * Loader silnika w dwóch miejscach składa funkcje z tekstu (new Function), czego zabraniają strony
 * z ostrzejszą polityką bezpieczeństwa. Podmieniamy je na zwykłe funkcje robiące to samo.
 */
const SWAPS: readonly (readonly [string, string])[] = [
  ['b=(new Function(q,n+"}\\n"))(...d);', 'b=cadInvoker(d,b,k,m,c,e);'],
  ['c=(new Function(Object.keys(h),k))(...Object.values(h));', 'c=cadCaller(c,g,b.yc?null:e,gd,jd,Z);'],
];
const HELPERS = `
/* Zmiana w Cad-lite: zamiast kodu składanego w locie. */
function cadInvoker(d, types, isMethod, stack, returns, count) {
  const [, , invoker, fn, runDestructors, fromRet, toThis] = d;
  const conv = d.slice(7, 7 + count);
  const cleanup = [];
  let k = 7 + count;
  if (!stack) for (let h = isMethod ? 1 : 2; h < types.length; h++) if (types[h].lb !== null) cleanup.push([h, d[k++]]);
  return function (...args) {
    const trash = stack ? [] : null;
    const wired = [];
    if (isMethod) wired[1] = toThis(trash, this);
    for (let h = 0; h < count; h++) wired[h + 2] = conv[h](trash, args[h]);
    const rv = invoker(fn, ...wired.slice(isMethod ? 1 : 2));
    if (stack) runDestructors(trash); else for (const [h, free] of cleanup) free(wired[h]);
    if (returns) return fromRet(rv);
  };
}
function cadCaller(kind, read, toRet, wrap, symbol, value) {
  return function (handle, name, trash, at) {
    const a = read.map((f, i) => f(at + i * 8));
    const r = kind === 0 ? value(handle)(...a) : kind === 2 ? new (value(handle))(...a) : kind === 1 ? value(handle)[symbol(name)](...a) : a[a.length - 1];
    if (toRet) return wrap(toRet, trash, r);
  };
}
`;

export function patchLoader(source: string): string {
  let s = source;
  for (const [from, to] of SWAPS) {
    if (s.split(from).length !== 2) throw new Error('Nowa wersja replicad-opencascadejs nie pasuje do podmiany w scripts/occt.ts');
    s = s.replace(from, () => to);
  }
  if (/new Function|\beval\(/.test(s)) throw new Error('W loaderze silnika został kod składany w locie');
  return s + HELPERS;
}

const NOTICE = `Plik occt.wasm to Open CASCADE Technology (https://dev.opencascade.org) w wydaniu
replicad-opencascadejs (https://github.com/sgenoud/replicad), na licencji LGPL 2.1 z wyjątkiem Open CASCADE.
occt.js to jego loader z dwiema zmianami opisanymi w scripts/occt.ts repozytorium Cad-lite.
Oba pliki można podmienić na własne wydanie tej biblioteki; reszta programu ma licencję MIT.

`;
const FILES: Record<string, { type: string; body: () => string | Uint8Array }> = {
  'occt.js': { type: 'text/javascript', body: () => patchLoader(readFileSync(LOADER, 'utf8')) },
  'occt.wasm': { type: 'application/wasm', body: () => readFileSync(WASM) },
  'occt-LICENSE.txt': { type: 'text/plain; charset=utf-8', body: () => NOTICE + readFileSync(join(root, 'LICENSE'), 'utf8') },
};

/** Kładzie silnik obok index.html, zamiast wklejać go do strony. */
export const engine = (): Plugin => ({
  name: 'silnik-3d',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const name = (req.url ?? '').split('?')[0]!.slice(1);
      const file = FILES[name];
      if (!file) { next(); return; }
      res.setHeader('content-type', file.type);
      if (name === 'occt.wasm') { res.setHeader('content-length', statSync(WASM).size); createReadStream(WASM).pipe(res); } else res.end(file.body());
    });
  },
  generateBundle() {
    for (const [fileName, file] of Object.entries(FILES)) this.emitFile({ type: 'asset', fileName, source: file.body() });
  },
});

/** Ten sam, zmieniony loader w Node, dla testów. */
export async function loadForNode(): Promise<import('replicad-opencascadejs').OpenCascadeInstance> {
  const dir = join(root, '../.cache/cad-lite');
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `occt-${process.pid}.mjs`);
  writeFileSync(out, patchLoader(readFileSync(LOADER, 'utf8')));
  const { default: init } = await import(/* @vite-ignore */ pathToFileURL(out).href) as typeof import('replicad-opencascadejs');
  return init({ locateFile: () => WASM, print: () => {}, printErr: () => {} } as Parameters<typeof init>[0]);
}
