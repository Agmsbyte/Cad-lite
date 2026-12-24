import type { Draft, Picture } from '../document/types';
import { toBase64 } from '../io/base64';
import { type PdfDrawing, type PdfFile, type PdfImage, type PdfLib, type PdfPage, openPdf } from '../io/pdfRead';
import { withoutMetadata } from '../io/pictureFile';

const url = (path: string): string => new URL(`pdf/${path}`, document.baseURI).href;
let lib: Promise<PdfLib> | null = null;

/** Pobiera czytnik (ok. 0,6 MB spakowany) przy pierwszym pliku PDF. */
export function pdfLib(): Promise<PdfLib> {
  if (location.protocol === 'file:') return Promise.reject(new Error('Podkłady PDF wymagają otwarcia programu ze strony internetowej. Plik otwarty z dysku nie może wczytać czytnika'));
  lib ??= import(/* @vite-ignore */ url('pdf.js')).then((l: PdfLib) => { l.GlobalWorkerOptions.workerSrc = url('pdf.worker.js'); return l; }, () => {
    lib = null;
    throw new Error('Nie udało się wczytać czytnika PDF. Sprawdź połączenie i spróbuj ponownie');
  });
  return lib;
}

/** Otwarty plik razem z jego wątkiem. stop() działa natychmiast, także gdy uszkodzony plik zawiesi czytnik. */
export interface OpenPdf { readonly lib: PdfLib; readonly file: Promise<PdfFile>; stop(): void }

export async function startPdf(data: Uint8Array): Promise<OpenPdf> {
  const l = await pdfLib();
  const worker = new l.PDFWorker();
  return {
    lib: l,
    file: openPdf(l, data, { worker, wasmUrl: url('wasm/'), standardFontDataUrl: url('fonts/') }),
    stop: () => worker.destroy(),
  };
}

/** Rysuje stronę na płótnie o podanej szerokości w pikselach. */
export async function renderPage(page: PdfPage, canvas: HTMLCanvasElement, width: number): Promise<void> {
  const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport, background: '#ffffff' }).promise;
}

const LIMIT = 8192;

async function picture(canvas: HTMLCanvasElement, name: string): Promise<Picture> {
  const blob = (type: string) => new Promise<Blob>((ok, no) => { canvas.toBlob((b) => (b ? ok(b) : no(new Error('Zabrakło pamięci na obraz tej strony'))), type, 0.9); });
  let b = await blob('image/png');
  // Skan w PNG potrafi mieć kilkadziesiąt megabajtów.
  if (b.size > 4e6) b = await blob('image/jpeg');
  const mime = b.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  return { name, mime, data: toBase64(withoutMetadata(new Uint8Array(await b.arrayBuffer()))), w: canvas.width, h: canvas.height };
}

/** Cała strona jako obraz, 300 punktów na cal, o ile zmieści się w 8192 pikselach. */
export async function pagePicture(page: PdfPage, name: string): Promise<Picture> {
  const { width, height } = page.getViewport({ scale: 1 });
  const canvas = document.createElement('canvas');
  await renderPage(page, canvas, Math.max(1, Math.round(width * Math.min(300 / 72, LIMIT / Math.max(width, height)))));
  return picture(canvas, name);
}

interface Pixels { width: number; height: number; kind?: number; data?: Uint8Array | Uint8ClampedArray | string; bitmap?: ImageBitmap }

/** Obrazy ze strony jako obiekty w tych samych miejscach. Ten sam obraz użyty wiele razy dzieli dane. */
export async function pageImages(l: PdfLib, page: PdfPage, drawing: PdfDrawing, name: string): Promise<{ drafts: Draft[]; lost: number }> {
  const made = new Map<string, Picture | null>();
  const drafts: Draft[] = [];
  let lost = 0;
  for (const [i, image] of drawing.images.entries()) {
    const id = typeof image.source === 'string' ? image.source : (image.source as Pixels).data;
    const key = `${typeof id === 'string' ? id : `#${i}`}|${image.ink}`;
    if (!made.has(key)) made.set(key, await convert(l, page, image, `${name} ${made.size + 1}.png`).catch(() => null));
    const p = made.get(key);
    const { a, b, c, d, e, f } = image.m;
    if (p) drafts.push({ type: 'image', picture: p, p: { x: e, y: f }, u: { x: a, y: b }, v: { x: c, y: d } }); else lost++;
  }
  return { drafts, lost };
}

async function convert(l: PdfLib, page: PdfPage, { source, ink }: PdfImage, name: string): Promise<Picture | null> {
  const outer = typeof source === 'string' ? null : source as Pixels;
  const id = outer ? (typeof outer.data === 'string' ? outer.data : null) : source as string;
  const px = id ? await new Promise<Pixels | null>((done) => { (id.startsWith('g_') ? page.commonObjs : page.objs).get(id, done); }) : outer;
  if (!px) return null;
  const w = px.width || outer?.width || 0;
  const h = px.height || outer?.height || 0;
  if (!w || !h || w * h > 1e8) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d')!;
  if (px.bitmap) g.drawImage(px.bitmap, 0, 0);
  else {
    const src = px.data as Uint8Array;
    const out = g.createImageData(w, h);
    const bytes = out.data;
    const row = (w + 7) >> 3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const at = (y * w + x) * 4;
      if (ink || px.kind === l.ImageKind.GRAYSCALE_1BPP) {
        const on = (src[y * row + (x >> 3)]! >> (7 - (x & 7))) & 1;
        // W szablonie zero oznacza farbę, a jedynka przezroczyste miejsce.
        bytes.set(ink ? [0, 0, 0, on ? 0 : 255] : [on * 255, on * 255, on * 255, 255], at);
      } else if (px.kind === l.ImageKind.RGB_24BPP) bytes.set([src[(y * w + x) * 3]!, src[(y * w + x) * 3 + 1]!, src[(y * w + x) * 3 + 2]!, 255], at);
      else bytes.set(src.subarray(at, at + 4), at);
    }
    g.putImageData(out, 0, 0);
  }
  if (ink) {
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = ink === 'fg' ? '#000000' : ink;
    g.fillRect(0, 0, w, h);
  }
  return picture(canvas, name);
}
