import type { Entity, Picture } from '../document/types';
import { type Vec, add } from '../geometry/vec';
import { paintBitmap } from './bitmaps';
import type { Camera } from './renderer';
import { AREA_CONTRAST, legible } from './colors';
import { type DisplayContext, type Sink, display } from './display';

/** Rysuje obiekty na zwykłym płótnie: podgląd komend i tryb awaryjny bez WebGL2. */
export function drawOnCanvas(
  g: CanvasRenderingContext2D, view: Camera & { readonly width: number; readonly height: number }, ctx: DisplayContext, entities: Iterable<Entity>,
  style: { color?: string; fg: string; bg: string; weights?: boolean; width?: number; perMm?: number; images?: (p: Picture) => ImageBitmap | null },
): void {
  let color = '';
  let width = -1;
  let open = false;
  const flush = () => { if (open) g.stroke(); open = false; };
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const x = (n: number) => (n - view.center.x) * view.scale + view.width / 2;
  const y = (n: number) => view.height / 2 - (n - view.center.y) * view.scale;
  const ink = (c: string, min?: number) => legible(c, style.bg, style.fg, min);
  const sink: Sink = {
    line(ax, ay, bx, by, s) {
      const c = style.color ?? ink(s.color);
      const w = style.width ?? (style.weights ? Math.max(1, s.weight * (style.perMm ?? 3.78)) : 1);
      if (c !== color || w !== width) { flush(); g.strokeStyle = color = c; g.lineWidth = width = w; }
      if (!open) { g.beginPath(); open = true; }
      g.moveTo(x(ax), y(ay)); g.lineTo(x(bx), y(by));
    },
    fill(coords, indices, s, faint) {
      flush();
      g.fillStyle = style.color ?? ink(s.color, AREA_CONTRAST);
      g.globalAlpha = faint ? 0.3 : 1;
      g.beginPath();
      for (let i = 0; i < indices.length; i += 3) {
        const at = (k: number) => [x(coords[indices[i + k]! * 2]!), y(coords[indices[i + k]! * 2 + 1]!)] as const;
        g.moveTo(...at(0)); g.lineTo(...at(1)); g.lineTo(...at(2)); g.closePath();
      }
      g.fill();
      g.globalAlpha = 1;
    },
  };
  const list = [...entities];
  // Obrazy leżą pod rysunkiem, więc idą w osobnym przebiegu.
  const { images } = style;
  if (images && list.some((e) => e.type === 'image' || e.type === 'insert')) {
    const at = (p: Vec): Vec => ({ x: x(p.x), y: y(p.y) });
    const under: Sink = {
      line() {}, fill() {},
      image(e) {
        const b = images(e.picture);
        const top = add(e.p, e.v);
        if (b) paintBitmap(g, b, { topLeft: at(top), topRight: at(add(top, e.u)), bottomLeft: at(e.p) }, 1 - (e.fade ?? 0));
      },
    };
    for (const e of list) display(e, ctx, { px: 1 / view.scale }, under);
  }
  for (const e of list) display(e, ctx, { px: 1 / view.scale }, sink);
  flush();
  g.restore();
}
