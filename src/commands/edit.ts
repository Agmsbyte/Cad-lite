import { type Curve, type PVertex, type Path, bulgeOf, closestT, curvesToPath, distanceTo, endOf, lengthOf, pathCurves, pointAt, reversed, seg, startOf, subCurve } from '../geometry/curves';
import { intersect } from '../geometry/intersect';
import { offsetPath, simplify } from '../geometry/offset';
import { type Vec, add, angleOf, cross, dist, dot, mul, norm, normAngle, sub } from '../geometry/vec';
import type { Drawing } from '../document/document';
import { arcCurve, curveToDraft, curvesOf } from '../document/entity';
import type { ArcEnt, Draft, Entity, LineEnt, PolylineEnt } from '../document/types';

/** Czyste operacje edycyjne: dostają obiekty, zwracają obiekty. Komendy tylko je wywołują. */

export type Trimmable = Extract<Entity, { type: 'line' | 'arc' | 'circle' | 'polyline' }>;
export const isTrimmable = (e: Entity): e is Trimmable => ['line', 'arc', 'circle', 'polyline'].includes(e.type);

const commonOf = ({ layer, color, linetype, weight, ltScale }: Entity) => ({ layer, color, linetype, weight, ...(ltScale && { ltScale }) });

/** Krawędzie tnące: wszystko, co widać w obrębie podanych obiektów. */
export function edgesNear(doc: Drawing, e: Entity, whole = false): Curve[] {
  const box = whole ? doc.extents() : doc.boxOf(e.id);
  if (!box) return [];
  return doc.search(box)
    .filter((o) => o.id !== e.id && doc.isVisible(o) && !['text', 'hatch', 'dim', 'leader', 'parts', 'holes', 'point', 'viewport', 'image'].includes(o.type))
    .flatMap((o) => curvesOf(o, doc, 1e-3));
}

/** Kawałek ciągu krzywych między parametrami u (numer krzywej + położenie na niej). */
function slice(curves: readonly Curve[], u0: number, u1: number): Curve[] {
  const out: Curve[] = [];
  for (let i = Math.floor(u0); i < curves.length && i < u1; i++) {
    const t0 = Math.max(0, u0 - i);
    const t1 = Math.min(1, u1 - i);
    if ((t1 - t0) * lengthOf(curves[i]!) > 1e-9) out.push(subCurve(curves[i]!, t0, t1));
  }
  return out;
}

function toDraft(e: Trimmable, chain: readonly Curve[]): Draft | null {
  if (!chain.length) return null;
  if (e.type === 'polyline') return { type: 'polyline', ...curvesToPath(chain, false), ...commonOf(e) };
  return { ...curveToDraft(simplify(chain, false)[0]!), ...commonOf(e) };
}

export interface TrimResult { keep: Draft[]; removed: Draft | null }

/** Usuwa fragment wskazany punktem, między najbliższymi przecięciami po obu jego stronach. */
export function trim(e: Trimmable, at: Vec, edges: readonly Curve[]): TrimResult | null {
  const curves = curvesOf(e, { blocks: new Map(), settings: null as never });
  const n = curves.length;
  const closed = e.type === 'circle' || (e.type === 'polyline' && e.closed);
  const cuts: number[] = [];
  curves.forEach((c, i) => {
    for (const k of edges) for (const h of intersect(c, k)) if (!h.overlap) cuts.push(i + h.t1);
  });

  let pick = 0;
  let near = Infinity;
  curves.forEach((c, i) => {
    const d = distanceTo(c, at);
    if (d < near) { near = d; pick = i + closestT(c, at); }
  });

  const eps = 1e-9;
  if (closed) {
    const us = uniq(cuts.map((u) => (u >= n - eps ? 0 : u)));
    if (us.length < 2) return null;
    const next = us.find((u) => u > pick) ?? us[0]! + n;
    const prev = [...us].reverse().find((u) => u <= pick) ?? us[us.length - 1]! - n;
    const loop = [...curves, ...curves, ...curves];
    const keep = toDraft(e, slice(loop, next, prev + n));
    const removed = toDraft(e, slice(loop, prev < 0 ? prev + n : prev, prev < 0 ? next + n : next));
    return { keep: keep ? [keep] : [], removed };
  }
  const us = uniq(cuts).filter((u) => u > eps && u < n - eps);
  if (!us.length) return null;
  const next = us.find((u) => u > pick);
  const prev = [...us].reverse().find((u) => u <= pick);
  const keep = [prev === undefined ? null : toDraft(e, slice(curves, 0, prev)), next === undefined ? null : toDraft(e, slice(curves, next, n))];
  return { keep: keep.filter((d): d is Draft => d !== null), removed: toDraft(e, slice(curves, prev ?? 0, next ?? n)) };
}

const uniq = (us: number[]): number[] => us.sort((a, b) => a - b).filter((u, i) => i === 0 || u - us[i - 1]! > 1e-9);

/** Wydłuża koniec bliższy wskazaniu do pierwszej napotkanej krawędzi. */
export function extend(e: Trimmable, at: Vec, edges: readonly Curve[]): Entity | null {
  if (e.type === 'circle' || (e.type === 'polyline' && e.closed)) return null;
  const curves = curvesOf(e, { blocks: new Map(), settings: null as never });
  const first = curves[0]!;
  const last = curves[curves.length - 1]!;
  const atEnd = curves.length > 1 || e.type === 'polyline'
    ? dist(at, endOf(last)) <= dist(at, startOf(first))
    : closestT(last, at) >= 0.5;
  const c = atEnd ? last : reversed(first);
  let best: number | null = null;
  for (const k of edges) for (const h of intersect(c, k, { first: true })) if (h.t1 > 1 + 1e-9 && (best === null || h.t1 < best)) best = h.t1;
  if (best === null) return null;
  const p = pointAt(c, best);
  if (e.type === 'line') return atEnd ? { ...e, b: p } : { ...e, a: p };
  if (e.type === 'arc') return atEnd ? { ...e, a1: normAngle(angleOf(sub(p, e.c))) } : { ...e, a0: normAngle(angleOf(sub(p, e.c))) };
  const pts = [...e.pts];
  const bulge = c.t === 'arc' ? bulgeOf(c.sweep * best) : 0;
  if (atEnd) {
    pts[pts.length - 1] = p;
    pts[pts.length - 2] = withBulge(pts[pts.length - 2]!, bulge);
  } else pts[0] = withBulge(p, -bulge);
  return { ...e, pts };
}

const withBulge = (p: Vec, bulge: number): PVertex => (bulge ? { x: p.x, y: p.y, bulge } : { x: p.x, y: p.y });

/** Równoległe kopie przechodzące po stronie punktu side (albo przez niego, gdy d = null). */
export function offset(e: Entity, d: number | null, side: Vec): Draft[] {
  const c = commonOf(e);
  if (e.type === 'line') {
    const u = norm(sub(e.b, e.a));
    const s = cross(u, sub(side, e.a));
    const k = d === null ? s : Math.sign(s) * d;
    const n = { x: -u.y * k, y: u.x * k };
    return [{ type: 'line', a: add(e.a, n), b: add(e.b, n), ...c }];
  }
  if (e.type === 'circle' || e.type === 'arc') {
    const far = dist(side, e.c);
    const r = d === null ? far : far > e.r ? e.r + d : e.r - d;
    if (r <= 1e-9) return [];
    return [e.type === 'circle' ? { type: 'circle', c: e.c, r, ...c } : { type: 'arc', c: e.c, r, a0: e.a0, a1: e.a1, ...c }];
  }
  if (e.type === 'polyline') {
    const curves = pathCurves(e);
    let near = curves[0]!;
    for (const k of curves) if (distanceTo(k, side) < distanceTo(near, side) - 1e-12) near = k;
    const left = sideOf(near, side, curves);
    const dd = (d ?? distanceTo(near, side)) * left;
    return offsetPath(e, dd).map((p): Draft => ({ type: 'polyline', ...p, ...c }));
  }
  return [];
}

/** +1 gdy punkt leży po lewej stronie ciągu. Przy narożniku decyduje zwrot załamania. */
function sideOf(near: Curve, p: Vec, curves: readonly Curve[]): number {
  const t = closestT(near, p);
  const local = (c: Curve): number => {
    if (c.t === 'arc') return Math.sign(c.r - dist(p, c.c)) * Math.sign(c.sweep) || 1;
    return Math.sign(cross(sub(c.b, c.a), sub(p, c.a))) || 1;
  };
  if (t > 0 && t < 1) return local(near);
  const corner = pointAt(near, t);
  const meet = curves.filter((c) => dist(startOf(c), corner) < 1e-9 || dist(endOf(c), corner) < 1e-9);
  if (meet.length < 2) return local(near);
  const into = meet.find((c) => dist(endOf(c), corner) < 1e-9)!;
  const out = meet.find((c) => c !== into)!;
  const dirIn = sub(corner, pointAt(into, 0.99));
  const dirOut = sub(pointAt(out, 0.01), corner);
  // Najbliższy jest narożnik, więc punkt leży po jego zewnętrznej stronie.
  return cross(dirIn, dirOut) > 0 ? -1 : 1;
}

export interface CornerResult { a: LineEnt; b: LineEnt; join: Draft | null }

/** Wspólna część fazowania i zaokrąglania dwóch prostych: narożnik i kierunki zachowanych ramion. */
function corner(a: LineEnt, pa: Vec, b: LineEnt, pb: Vec): { o: Vec; ua: Vec; ub: Vec; fa: Vec; fb: Vec } | string {
  const [h] = intersect(seg(a.a, a.b), seg(b.a, b.b), { first: true, second: true });
  if (!h || h.overlap) return 'Linie są równoległe';
  const arm = (l: LineEnt, pick: Vec): { u: Vec; far: Vec } => {
    const d = norm(sub(l.b, l.a));
    const s = dot(sub(pick, h.p), d) >= 0 ? 1 : -1;
    const u = mul(d, s);
    return { u, far: dot(sub(l.a, h.p), u) > dot(sub(l.b, h.p), u) ? l.a : l.b };
  };
  const x = arm(a, pa);
  const y = arm(b, pb);
  return { o: h.p, ua: x.u, ub: y.u, fa: x.far, fb: y.far };
}

const rebuild = (l: LineEnt, from: Vec, far: Vec): LineEnt => (far === l.b ? { ...l, a: from } : { ...l, b: from });

export function filletLines(a: LineEnt, pa: Vec, b: LineEnt, pb: Vec, r: number): CornerResult | string {
  const k = corner(a, pa, b, pb);
  if (typeof k === 'string') return k;
  if (r <= 0) return { a: rebuild(a, k.o, k.fa), b: rebuild(b, k.o, k.fb), join: null };
  const theta = Math.acos(Math.max(-1, Math.min(1, dot(k.ua, k.ub))));
  const t = r / Math.tan(theta / 2);
  if (t > dot(sub(k.fa, k.o), k.ua) + 1e-9 || t > dot(sub(k.fb, k.o), k.ub) + 1e-9) return 'Promień jest za duży dla tych linii';
  const p = add(k.o, mul(k.ua, t));
  const q = add(k.o, mul(k.ub, t));
  const c = add(k.o, mul(norm(add(k.ua, k.ub)), r / Math.sin(theta / 2)));
  const ccw = cross(sub(p, c), sub(q, c)) > 0;
  const a0 = normAngle(angleOf(sub(ccw ? p : q, c)));
  const a1 = normAngle(angleOf(sub(ccw ? q : p, c)));
  return { a: rebuild(a, p, k.fa), b: rebuild(b, q, k.fb), join: { type: 'arc', c, r, a0, a1, ...commonOf(a) } };
}

export function chamferLines(a: LineEnt, pa: Vec, b: LineEnt, pb: Vec, da: number, db: number): CornerResult | string {
  const k = corner(a, pa, b, pb);
  if (typeof k === 'string') return k;
  if (da > dot(sub(k.fa, k.o), k.ua) + 1e-9 || db > dot(sub(k.fb, k.o), k.ub) + 1e-9) return 'Faza jest za duża dla tych linii';
  const p = add(k.o, mul(k.ua, da));
  const q = add(k.o, mul(k.ub, db));
  return { a: rebuild(a, p, k.fa), b: rebuild(b, q, k.fb), join: da || db ? { type: 'line', a: p, b: q, ...commonOf(a) } : null };
}

/** Zaokrągla (albo fazuje) proste narożniki polilinii; only ogranicza działanie do jednego wierzchołka. */
export function roundPath(path: Path, size: number, mode: 'fillet' | 'chamfer', only?: number): { path: Path; done: number } {
  const { pts, closed } = path;
  const n = pts.length;
  const out: PVertex[] = [];
  let done = 0;
  // Ile każdego boku zużyły już sąsiednie narożniki.
  const used = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const cur = pts[i]!;
    const inner = closed || (i > 0 && i < n - 1);
    const pi = (i - 1 + n) % n;
    const prev = pts[pi]!;
    const next = pts[(i + 1) % n]!;
    if (!inner || (only !== undefined && only !== i) || prev.bulge || cur.bulge || size <= 0) { out.push(cur); continue; }
    const u = norm(sub(prev, cur));
    const w = norm(sub(next, cur));
    const theta = Math.acos(Math.max(-1, Math.min(1, dot(u, w))));
    if (theta < 1e-6 || Math.PI - theta < 1e-6) { out.push(cur); continue; }
    const t = mode === 'fillet' ? size / Math.tan(theta / 2) : size;
    const free = (k: number) => dist(pts[k]!, pts[(k + 1) % n]!) - used[k]!;
    if (t > free(pi) + 1e-9 || t > free(i) + 1e-9) { out.push(cur); continue; }
    used[pi]! += t;
    used[i]! += t;
    const p = add(cur, mul(u, t));
    const q = add(cur, mul(w, t));
    const sweep = (Math.PI - theta) * (cross(sub(cur, prev), sub(next, cur)) > 0 ? 1 : -1);
    out.push(mode === 'fillet' ? { ...p, bulge: bulgeOf(sweep) } : p, q);
    done++;
  }
  return { path: { pts: out, closed }, done };
}

/** Wierzchołek wspólny dla dwóch wskazanych boków polilinii albo null. */
export function sharedVertex(e: PolylineEnt, a: Vec, b: Vec): number | null {
  const n = e.pts.length;
  const side = (p: Vec): number => {
    let best = -1;
    let d = Infinity;
    for (let i = 0; i < (e.closed ? n : n - 1); i++) {
      const [c] = pathCurves({ pts: [e.pts[i]!, e.pts[(i + 1) % n]!], closed: false });
      if (c && distanceTo(c, p) < d) { d = distanceTo(c, p); best = i; }
    }
    return best;
  };
  const i = side(a);
  const j = side(b);
  if ((i + 1) % n === j) return j;
  if ((j + 1) % n === i) return i;
  return null;
}

/** Łączy odcinki, łuki i otwarte polilinie stykające się końcami. */
export function join(entities: readonly Entity[]): { used: Entity[]; draft: Draft }[] {
  const eps = 1e-6;
  const left = entities.filter((e): e is LineEnt | ArcEnt | PolylineEnt => e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && !e.closed));
  const parts = new Map(left.map((e) => [e, e.type === 'line' ? [seg(e.a, e.b)] : e.type === 'arc' ? [arcCurve(e)] : pathCurves(e)] as const));
  const out: { used: Entity[]; draft: Draft }[] = [];
  const pool = new Set<Entity>(left);
  for (const start of left) {
    if (!pool.has(start)) continue;
    pool.delete(start);
    let chain: Curve[] = parts.get(start)!;
    const used: Entity[] = [start];
    for (let grown = true; grown;) {
      grown = false;
      for (const e of pool) {
        const c = parts.get(e as typeof start)!;
        const back = () => [...c].reverse().map(reversed);
        const head = startOf(chain[0]!);
        const tail = endOf(chain[chain.length - 1]!);
        const s = startOf(c[0]!);
        const t = endOf(c[c.length - 1]!);
        if (dist(head, tail) < eps && chain.length > 1) break;
        if (dist(tail, s) < eps) chain = [...chain, ...c];
        else if (dist(tail, t) < eps) chain = [...chain, ...back()];
        else if (dist(head, t) < eps) chain = [...c, ...chain];
        else if (dist(head, s) < eps) chain = [...back(), ...chain];
        else continue;
        pool.delete(e);
        used.push(e);
        grown = true;
      }
    }
    if (used.length < 2) continue;
    const closed = dist(startOf(chain[0]!), endOf(chain[chain.length - 1]!)) < eps;
    out.push({ used, draft: { type: 'polyline', ...curvesToPath(chain, closed), ...commonOf(start) } });
  }
  return out;
}

