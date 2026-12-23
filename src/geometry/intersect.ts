import { type Arc, type Curve, type Seg, endOf, paramOf, pointAt, startOf } from './curves';
import { type Vec, add, cross, dist, dot, len, mul, norm, perp, sub, tolFor } from './vec';

export interface Hit {
  p: Vec;
  /** Parametr na pierwszej i drugiej krzywej. */
  t1: number; t2: number;
  /** Punkt jest końcem wspólnego odcinka (krzywe się pokrywają). */
  overlap?: boolean;
}

export interface Extend { first?: boolean; second?: boolean }

/** Punkty przecięcia dwóch krzywych; extend traktuje je jak nieskończoną prostą lub pełny okrąg. */
export function intersect(a: Curve, b: Curve, extend: Extend = {}): Hit[] {
  let pts: { p: Vec; overlap?: boolean }[];
  if (a.t === 'seg' && b.t === 'seg') pts = segSeg(a, b);
  else if (a.t === 'seg' && b.t === 'arc') pts = segArc(a, b);
  else if (a.t === 'arc' && b.t === 'seg') pts = segArc(b, a);
  else pts = arcArc(a as Arc, b as Arc);

  const out: Hit[] = [];
  for (const { p, overlap } of pts) {
    const t1 = place(a, p, !!extend.first);
    const t2 = place(b, p, !!extend.second);
    if (t1 === null || t2 === null) continue;
    if (out.some((h) => dist(h.p, p) < tolFor(size(p)) * 10)) continue;
    out.push(overlap ? { p, t1, t2, overlap } : { p, t1, t2 });
  }
  return out;
}

const size = (p: Vec): number => Math.max(Math.abs(p.x), Math.abs(p.y), 1);

/** Parametr punktu na krzywej albo null, gdy leży poza nią. Końce łapane z tolerancją długości. */
function place(c: Curve, p: Vec, extended: boolean): number | null {
  const tol = tolFor(size(p)) * 100;
  if (dist(p, startOf(c)) <= tol) return 0;
  if (dist(p, endOf(c)) <= tol) return 1;
  const t = paramOf(c, p);
  return extended || (t >= 0 && t <= 1) ? t : null;
}

function segSeg(s: Seg, q: Seg): { p: Vec; overlap?: boolean }[] {
  const d1 = sub(s.b, s.a);
  const d2 = sub(q.b, q.a);
  const l1 = len(d1);
  const l2 = len(d2);
  if (l1 === 0 || l2 === 0) return [];
  const k = cross(d1, d2);
  const w = sub(q.a, s.a);
  if (Math.abs(k) > 1e-12 * l1 * l2) return [{ p: add(s.a, mul(d1, cross(w, d2) / k)) }];
  // Równoległe: wspólny jest co najwyżej odcinek, więc zwracamy jego końce.
  if (Math.abs(cross(d1, w)) / l1 > tolFor(Math.max(size(s.a), size(q.a))) * 10) return [];
  const t0 = dot(w, d1) / (l1 * l1);
  const t1 = dot(sub(q.b, s.a), d1) / (l1 * l1);
  const lo = Math.max(0, Math.min(t0, t1));
  const hi = Math.min(1, Math.max(t0, t1));
  if (lo > hi + 1e-12) return [];
  const at = (t: number) => pointAt(s, t);
  return (hi - lo) * l1 < tolFor(size(s.a)) * 10 ? [{ p: at(lo) }] : [{ p: at(lo), overlap: true }, { p: at(hi), overlap: true }];
}

function segArc(s: Seg, c: Arc): { p: Vec }[] {
  const d = norm(sub(s.b, s.a));
  if (d.x === 0 && d.y === 0) return [];
  const foot = add(s.a, mul(d, dot(sub(c.c, s.a), d)));
  const h = dist(foot, c.c);
  const tol = Math.max(tolFor(size(foot)), c.r * 1e-10);
  if (h > c.r + tol) return [];
  if (h > c.r - tol) return [{ p: foot }];
  const k = Math.sqrt(c.r * c.r - h * h);
  return [{ p: add(foot, mul(d, -k)) }, { p: add(foot, mul(d, k)) }];
}

function arcArc(a: Arc, b: Arc): { p: Vec; overlap?: boolean }[] {
  const d = dist(a.c, b.c);
  const tol = Math.max(tolFor(size(a.c)), (a.r + b.r) * 1e-10);
  if (d <= tol) {
    if (Math.abs(a.r - b.r) > tol) return [];
    // Ten sam okrąg: wspólny fragment wyznaczają końce jednego łuku leżące na drugim.
    return [startOf(a), endOf(a), startOf(b), endOf(b)].map((p) => ({ p, overlap: true }));
  }
  if (d > a.r + b.r + tol || d < Math.abs(a.r - b.r) - tol) return [];
  const u = mul(sub(b.c, a.c), 1 / d);
  const x = (d * d + a.r * a.r - b.r * b.r) / (2 * d);
  const h2 = a.r * a.r - x * x;
  const base = add(a.c, mul(u, x));
  if (h2 <= tol * Math.max(a.r, b.r)) {
    // Styczność albo prawie styczność.
    if (Math.abs(d - (a.r + b.r)) <= tol || Math.abs(d - Math.abs(a.r - b.r)) <= tol) return [{ p: add(a.c, mul(u, x < 0 ? -a.r : a.r)) }];
  }
  const h = Math.sqrt(Math.max(0, h2));
  return [{ p: add(base, mul(perp(u), h)) }, { p: add(base, mul(perp(u), -h)) }];
}
