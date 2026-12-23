import { type BBox, containsPoint } from './bbox';
import { type Curve, seg, startOf } from './curves';
import { intersect } from './intersect';
import type { Vec } from './vec';

/** Liang–Barsky: część odcinka wewnątrz prostokąta albo null. */
export function clipSegment(ax: number, ay: number, bx: number, by: number, box: BBox): [number, number, number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const edge = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  if (!edge(-dx, ax - box.minX) || !edge(dx, box.maxX - ax) || !edge(-dy, ay - box.minY) || !edge(dy, box.maxY - ay)) return null;
  return [ax + dx * t0, ay + dy * t0, ax + dx * t1, ay + dy * t1];
}

/** Czy krzywa przechodzi przez prostokąt albo w nim leży? */
export function curveTouchesBox(c: Curve, box: BBox): boolean {
  if (c.t === 'seg') return clipSegment(c.a.x, c.a.y, c.b.x, c.b.y, box) !== null;
  if (containsPoint(box, startOf(c))) return true;
  const k = [
    { x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY },
    { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY },
  ];
  return k.some((p, i) => intersect(c, seg(p, k[(i + 1) % 4]!)).length > 0);
}

/** Parzystość przecięć dla zbioru zamkniętych łamanych; otwory działają bez dodatkowej logiki. */
export function insideLoops(p: Vec, loops: readonly (readonly Vec[])[]): boolean {
  let inside = false;
  for (const loop of loops) {
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const a = loop[i]!;
      const b = loop[j]!;
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
  }
  return inside;
}

/** Odcinki prostej y = const leżące wewnątrz pętli (reguła parzystości). */
export function scanline(y: number, loops: readonly (readonly Vec[])[]): [number, number][] {
  const xs: number[] = [];
  for (const loop of loops) {
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const a = loop[i]!;
      const b = loop[j]!;
      if (a.y > y !== b.y > y) xs.push(((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x);
    }
  }
  xs.sort((p, q) => p - q);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1]! > xs[i]!) out.push([xs[i]!, xs[i + 1]!]);
  return out;
}
