import { type Curve, type Path, arc, curveBox, curvesToPath, distanceTo, endOf, lengthOf, pathCurves, pointAt, seg, startOf, subCurve, tangentAt } from './curves';
import { intersect } from './intersect';
import { inflate, overlaps } from './bbox';
import { type Vec, add, angleOf, cross, dist, dot, mul, normAngle, perp, sub, tolFor } from './vec';

/** Równoległa krzywa w odległości d na lewo od kierunku ruchu; null, gdy łuk zapada się do punktu. */
export function offsetCurve(c: Curve, d: number): Curve | null {
  if (c.t === 'seg') {
    const n = mul(perp(tangentAt(c, 0)), d);
    return seg(add(c.a, n), add(c.b, n));
  }
  const r = c.r - d * Math.sign(c.sweep);
  return r > 1e-9 ? arc(c.c, r, c.a0, c.sweep) : null;
}

/**
 * Odsunięcie polilinii. Surowe odsunięcie jest cięte we wszystkich samoprzecięciach,
 * a kawałki bliższe oryginałowi niż |d| odpadają. Wynik może mieć kilka części.
 */
export function offsetPath(path: Path, d: number): Path[] {
  const src = pathCurves(path);
  if (!src.length || d === 0) return [];
  const raw = rawOffset(src, path.closed, d);
  const pieces = splitAll(raw);
  const keep = pieces.filter((c) => {
    const limit = Math.abs(d) * (1 - 1e-6);
    return [0.5, 0.08, 0.92].every((t) => {
      const p = pointAt(c, t);
      return src.every((s) => distanceTo(s, p) >= limit);
    });
  });
  // Przedłużenia sąsiednich narożników mogą się nałożyć; powtórka tworzyłaby osobny kawałek.
  const once = keep.filter((c, i) => !keep.slice(0, i).some((k) => near(startOf(k), startOf(c)) && near(endOf(k), endOf(c)) && near(pointAt(k, 0.5), pointAt(c, 0.5))));
  return stitch(once).map((chain) => {
    const closed = chain.length > 1 ? near(startOf(chain[0]!), endOf(chain[chain.length - 1]!)) : isLoop(chain[0]!);
    return curvesToPath(simplify(chain, closed), closed);
  });
}

const near = (a: Vec, b: Vec): boolean => dist(a, b) <= tolFor(Math.max(Math.abs(a.x), Math.abs(a.y), 1)) * 1000;
const isLoop = (c: Curve): boolean => c.t === 'arc' && Math.abs(c.sweep) > Math.PI && near(startOf(c), endOf(c));

function rawOffset(src: readonly Curve[], closed: boolean, d: number): Curve[] {
  const out: Curve[] = [];
  const off = src.map((c) => offsetCurve(c, d));
  const n = src.length;
  for (let i = 0; i < n; i++) {
    const cur = off[i];
    if (cur) out.push(cur);
    if (i === n - 1 && !closed) break;
    const nextSrc = src[(i + 1) % n]!;
    const next = off[(i + 1) % n];
    const corner = endOf(src[i]!);
    const from = tangentAt(src[i]!, 1);
    const to = tangentAt(nextSrc, 0);
    const turn = Math.atan2(cross(from, to), dot(from, to));
    // Narożnik wypukły względem strony odsunięcia zostawia szczelinę; wklęsły przecina się sam.
    if (Math.abs(turn) < 1e-9 || turn > 0 === d > 0) continue;
    const p = add(corner, mul(perp(from), d));
    const q = add(corner, mul(perp(to), d));
    if (cur?.t === 'seg' && next?.t === 'seg' && Math.abs(turn) < 2.6) {
      const m = add(p, mul(from, Math.abs(d) * Math.tan(Math.abs(turn) / 2)));
      out.push(seg(p, m), seg(m, q));
    } else {
      const a0 = angleOf(sub(p, corner));
      const s = normAngle((angleOf(sub(q, corner)) - a0) * Math.sign(turn)) * Math.sign(turn);
      out.push(arc(corner, Math.abs(d), a0, s));
    }
  }
  return out;
}

export const splitAll = (curves: readonly Curve[]): Curve[] => splitIndexed(curves).map((p) => p.curve);

/** Podział wszystkich krzywych w punktach wzajemnych przecięć; source to numer krzywej, z której pochodzi kawałek. */
export function splitIndexed(curves: readonly Curve[]): { curve: Curve; source: number }[] {
  const cuts = curves.map(() => [0, 1]);
  const boxes = curves.map((c) => inflate(curveBox(c), 1e-7));
  const order = curves.map((_, i) => i).sort((i, j) => boxes[i]!.minX - boxes[j]!.minX);
  for (let a = 0; a < order.length; a++) {
    const i = order[a]!;
    for (let b = a + 1; b < order.length; b++) {
      const j = order[b]!;
      if (boxes[j]!.minX > boxes[i]!.maxX) break;
      if (!overlaps(boxes[i]!, boxes[j]!)) continue;
      for (const h of intersect(curves[i]!, curves[j]!)) {
        cuts[i]!.push(h.t1);
        cuts[j]!.push(h.t2);
      }
    }
  }
  const out: { curve: Curve; source: number }[] = [];
  curves.forEach((c, i) => {
    const ts = cuts[i]!.sort((x, y) => x - y);
    const l = lengthOf(c);
    const tol = tolFor(l) * 10;
    let from = 0;
    for (const t of ts) {
      if ((t - from) * l <= tol) continue;
      const to = (1 - t) * l <= tol ? 1 : t;
      out.push({ curve: subCurve(c, from, to), source: i });
      from = to;
      if (to === 1) break;
    }
  });
  return out;
}

/** Łączy kawałki w łańcuchy, zachowując ich kierunek. */
function stitch(pieces: readonly Curve[]): Curve[][] {
  const left = new Set(pieces);
  const chains: Curve[][] = [];
  while (left.size) {
    const first = left.values().next().value as Curve;
    left.delete(first);
    const chain = [first];
    for (;;) {
      const end = endOf(chain[chain.length - 1]!);
      if (near(end, startOf(chain[0]!))) break;
      const next = [...left].find((c) => near(startOf(c), end));
      if (!next) break;
      left.delete(next);
      chain.push(next);
    }
    for (;;) {
      const start = startOf(chain[0]!);
      if (near(start, endOf(chain[chain.length - 1]!))) break;
      const prev = [...left].find((c) => near(endOf(c), start));
      if (!prev) break;
      left.delete(prev);
      chain.unshift(prev);
    }
    chains.push(chain);
  }
  return chains;
}

/** Skleja sąsiednie odcinki współliniowe i łuki tego samego okręgu. */
export function simplify(chain: readonly Curve[], closed: boolean): Curve[] {
  const out: Curve[] = [];
  const merge = (a: Curve, b: Curve): Curve | null => {
    if (a.t === 'seg' && b.t === 'seg') {
      const u = tangentAt(a, 0);
      const w = tangentAt(b, 0);
      return Math.abs(cross(u, w)) < 1e-9 && dot(u, w) > 0 ? seg(a.a, b.b) : null;
    }
    if (a.t === 'arc' && b.t === 'arc' && near(a.c, b.c) && Math.abs(a.r - b.r) < 1e-7 && a.sweep * b.sweep > 0)
      return arc(a.c, a.r, a.a0, a.sweep + b.sweep);
    return null;
  };
  for (const c of chain) {
    const m = out.length ? merge(out[out.length - 1]!, c) : null;
    if (m) out[out.length - 1] = m;
    else out.push(c);
  }
  if (closed && out.length > 2) {
    const m = merge(out[out.length - 1]!, out[0]!);
    if (m) { out[0] = m; out.pop(); }
  }
  return out;
}
