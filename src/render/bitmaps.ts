import type { Picture } from '../document/types';
import type { Vec } from '../geometry/vec';
import { fromBase64 } from '../io/base64';

/** Najdłuższy bok obrazu na ekranie. Plik i wydruk zachowują pełną rozdzielczość. */
const SCREEN_LIMIT = 4096;

/** Piksele obrazu do pokazania; null, gdy nie ma pliku albo jest uszkodzony. */
export async function decodePicture(p: Picture, limit = SCREEN_LIMIT): Promise<ImageBitmap | null> {
  if (!p.data) return null;
  const k = Math.min(1, limit / Math.max(p.w, p.h));
  try {
    return await createImageBitmap(new Blob([fromBase64(p.data)], { type: p.mime }), {
      premultiplyAlpha: 'premultiply', ...(k < 1 && { resizeWidth: Math.max(1, Math.round(p.w * k)), resizeHeight: Math.max(1, Math.round(p.h * k)), resizeQuality: 'high' }),
    });
  } catch { return null; }
}

/** Obrazy dla zwykłego płótna: podgląd wydruku i tryb bez WebGL2. get zwraca null, dopóki obraz się nie wczyta. */
export class Bitmaps {
  private readonly known = new Map<Picture, ImageBitmap | null>();
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  constructor(private readonly ready: () => void) {}

  get(p: Picture): ImageBitmap | null {
    if (!this.known.has(p)) {
      this.known.set(p, null);
      this.queue = this.queue.then(async () => {
        const b = this.closed ? null : await decodePicture(p);
        if (!b) return;
        if (this.closed) { b.close(); return; }
        this.known.set(p, b);
        this.ready();
      });
    }
    return this.known.get(p) ?? null;
  }

  close(): void {
    this.closed = true;
    for (const b of this.known.values()) b?.close();
    this.known.clear();
  }
}

/** Rysuje obraz rozpięty na trzech rogach podanych w pikselach płótna. */
export function paintBitmap(g: CanvasRenderingContext2D, b: ImageBitmap, corner: { topLeft: Vec; topRight: Vec; bottomLeft: Vec }, alpha: number): void {
  const { topLeft: o, topRight: r, bottomLeft: d } = corner;
  g.save();
  g.globalAlpha *= alpha;
  g.transform((r.x - o.x) / b.width, (r.y - o.y) / b.width, (d.x - o.x) / b.height, (d.y - o.y) / b.height, o.x, o.y);
  g.drawImage(b, 0, 0);
  g.restore();
}
