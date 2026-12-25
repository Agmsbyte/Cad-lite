import { type BBox, boxOf } from './bbox';
import { insideLoops } from './clip';
import { type Curve, type Path, curveBox, flattenPath, isFull, pathCurves, pointAt, seg } from './curves';
import { pieces, rings } from './disc';
import { intersect } from './intersect';
import type { Vec } from './vec';

/** Ucinanie dowolnym zamkniętym obrysem: krzywe i pola kreskowania, z zachowaniem prawdziwych łuków. */

const apart = (a: BBox, b: BBox): boolean => a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY;
interface Boxed { readonly c: Curve; readonly box: BBox }
const boxed = (list: readonly Curve[]): Boxed[] => list.map((c) => ({ c, box: curveBox(c) }));
const sides = (loop: readonly Vec[]): Curve[] => loop.map((p, i) => seg(p, loop[(i + 1) % loop.length]!));

/** Dzieli krzywą w miejscach przecięcia z podanymi i oddaje kawałki osobno. */
function broken({ c, box }: Boxed, by: readonly Boxed[]): Curve[] {
  const t = by.flatMap((s) => (apart(box, s.box) ? [] : intersect(c, s.c).map((h) => h.t1))).filter((x) => (c.t === 'arc' && isFull(c)) || (x > 1e-9 && x < 1 - 1e-9)).sort((a, b) => a - b);
  const at = t.filter((x, i) => i === 0 || x - t[i - 1]! > 1e-9);
  if (!at.length || (c.t === 'arc' && isFull(c) && at.length < 2)) return [c];
  return pieces(c, at, () => true);
}

/** Kawałki krzywych wewnątrz obrysu i poza nim. */
export function splitByLoop(curves: readonly Curve[], loop: readonly Vec[]): { inside: Curve[]; outside: Curve[] } {
  const out = { inside: [] as Curve[], outside: [] as Curve[] };
  const edge = boxed(sides(loop));
  const whole = boxOf(loop);
  for (const x of boxed(curves)) {
    if (apart(x.box, whole)) { out.outside.push(x.c); continue; }
    for (const k of broken(x, edge)) (insideLoops(pointAt(k, 0.5), [loop]) ? out.inside : out.outside).push(k);
  }
  return out;
}

/** Część obszaru (pętle z otworami, reguła parzystości) wewnątrz obrysu albo poza nim. */
export function trimLoops(loops: readonly Path[], loop: readonly Vec[], inside: boolean): Path[] {
  const edge = loops.flatMap((l) => pathCurves({ ...l, closed: true }));
  if (!edge.length) return [];
  const whole = boxOf(loop);
  const size = Math.max(whole.maxX - whole.minX, whole.maxY - whole.minY);
  const parts = splitByLoop(edge, loop);
  const flat = loops.map((l) => flattenPath({ ...l, closed: true }, size * 1e-5));
  const by = boxed(edge);
  // Brzegiem wyniku są też te kawałki obrysu, które leżą w obszarze.
  const own = boxed(sides(loop)).flatMap((s) => broken(s, by)).filter((k) => insideLoops(pointAt(k, 0.5), flat));
  return rings([...(inside ? parts.inside : parts.outside), ...own], size * 1e-5);
}
