import type { BBox } from '../geometry/bbox';
import { type Curve, seg } from '../geometry/curves';
import { cutCurve, cutLoop } from '../geometry/halfplane';
import { intersect } from '../geometry/intersect';
import type { Mat3D, Vec3 } from '../geometry/mat3d';
import { tidy } from '../geometry/tidy';
import { type Vec, add, cross, dist, dot, mul, norm, perp, sub, v } from '../geometry/vec';
import { type Frame, dot3, project, unproject } from './looks';
import type { Projection, Section } from './types';

/**
 * Przekrój łamany. Płaszczyzny przechodzą przez kolejne odcinki linii cięcia. Każdą z nich razem z bryłą przekłada się na wspólną
 * płaszczyznę rysunku: równoległą przesuwa się w głąb, a pochyloną obraca wokół załamania. Potem z każdego położenia bryły
 * bierze się tylko pas należący do swojego odcinka. Pozostałe części programu widzą jeden zwykły przekrój.
 */

/** Pas przekroju: położenie bryły, w którym jego płaszczyzna leży na płaszczyźnie rysunku, i zakres na niej. */
export interface Strip { readonly m: Mat3D; readonly from: number; readonly to: number }
export interface Unfold { readonly axis: 'x' | 'y'; readonly strips: readonly Strip[] }

const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
const unit = (a: Vec3): Vec3 => { const l = length(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };

/**
 * Które odcinki to uskoki: łączą dwie równoległe płaszczyzny prostopadle do nich i niczego nie pokazują. Pierwszy i ostatni
 * odcinek zawsze tnie, a dwa uskoki nie stoją obok siebie, bo odcinek między nimi jest właśnie płaszczyzną.
 */
function stepsIn(d: readonly Vec3[]): boolean[] {
  const out: boolean[] = [];
  d.forEach((x, i) => out.push(i > 0 && i < d.length - 1 && !out[i - 1] && dot3(d[i - 1]!, d[i + 1]!) > 1 - 1e-6 && Math.abs(dot3(x, d[i - 1]!)) < 1e-6));
  return out;
}
const ways = (path: readonly Vec3[]): Vec3[] => path.slice(1).map((p, i) => unit(minus(p, path[i]!)));
/** Odcinki linii cięcia, które tną bryłę. */
export const cuttingOf = (path: readonly Vec3[]): number[] => stepsIn(ways(path)).flatMap((step, i) => (step ? [] : [i]));

/** Odcinek, który leży w płaszczyźnie przekroju; pozostałe równoległe do niej są od niej odsunięte. */
export function mainIn({ path = [], through, back }: Pick<Section, 'path' | 'through' | 'back'>): number {
  const d = ways(path);
  const step = stepsIn(d);
  const near = Math.max(...path.map((p) => length(minus(p, path[0]!)))) * 1e-6;
  return d.findIndex((x, i) => !step[i] && Math.abs(dot3(x, back)) < 1e-6 && Math.abs(dot3(minus(path[i]!, through), back)) < near);
}

/** Płaszczyzny przekroju jako pasy na wspólnej płaszczyźnie; null, gdy linia jest prosta albo nie pasuje do przekroju. */
export function stripsOf(s: Pick<Section, 'path' | 'through' | 'right' | 'up' | 'back'>): Unfold | null {
  const { path, back } = s;
  if (!path || path.length < 3) return null;
  const d = ways(path);
  const step = stepsIn(d);
  const main = mainIn(s);
  if (main < 0) return null;
  const along = d[main]!;
  const over = unit(cross3(along, back));
  const third = cross3(over, along);
  const axis = Math.abs(dot3(along, s.right)) > 0.7 ? 'x' : 'y';
  const w = axis === 'x' ? s.right : s.up;
  const sign = Math.sign(dot3(along, w));
  // Rozwinięte wierzchołki leżą na prostej głównego odcinka, w odległościach takich jak wzdłuż tnących odcinków.
  const flat: Vec3[] = [...path];
  const long = (i: number) => (step[i] ? 0 : length(minus(path[i + 1]!, path[i]!)));
  for (let i = main + 1; i < d.length; i++) flat[i + 1] = walk(flat[i]!, along, long(i));
  for (let i = main - 1; i >= 0; i--) flat[i] = walk(flat[i + 1]!, along, -long(i));
  const strips = d.flatMap((x, i): Strip[] => {
    if (step[i]) return [];
    const side = cross3(over, x);
    // Obrót, który przenosi kierunek odcinka na główny i zostawia kierunek patrzenia na rzut macierzysty.
    const cell = (a: 'x' | 'y' | 'z', b: 'x' | 'y' | 'z') => along[a] * x[b] + over[a] * over[b] + third[a] * side[b] + 0;
    const turn = (p: Vec3): Vec3 => ({ x: cell('x', 'x') * p.x + cell('x', 'y') * p.y + cell('x', 'z') * p.z, y: cell('y', 'x') * p.x + cell('y', 'y') * p.y + cell('y', 'z') * p.z, z: cell('z', 'x') * p.x + cell('z', 'y') * p.y + cell('z', 'z') * p.z });
    const t = minus(flat[i]!, turn(path[i]!));
    const m: Mat3D = [cell('x', 'x'), cell('y', 'x'), cell('z', 'x'), cell('x', 'y'), cell('y', 'y'), cell('z', 'y'), cell('x', 'z'), cell('y', 'z'), cell('z', 'z'), t.x + 0, t.y + 0, t.z + 0];
    // Pierwszy i ostatni pas sięgają poza bryłę.
    const [a, b] = [i ? dot3(flat[i]!, w) : -Infinity * sign, i < d.length - 1 ? dot3(flat[i + 1]!, w) : Infinity * sign];
    return [{ m, from: Math.min(a, b), to: Math.max(a, b) }];
  });
  return { axis, strips };
}

/** Które z położeń bryły pokazuje współrzędną x? Na granicy wygrywa pierwszy pas. */
export const stripAt = (u: Unfold, x: number): number => { const tol = 1e-6 * (1 + Math.abs(x)); return u.strips.findIndex((s) => x >= s.from - tol && x <= s.to + tol); };

/** Pasy w jednym przekroju. Na uskoku nie rysuje się linii, więc kreski dochodzące do granicy z obu stron łączą się w jedną. */
export function joinStrips(parts: readonly Projection[], u: Unfold): Projection {
  const { axis } = u;
  const on = (c: Curve, at: number) => c.t === 'seg' && Number.isFinite(at) && [c.a, c.b].every((p) => Math.abs(p[axis] - at) < 1e-6 * (1 + Math.abs(at)));
  const curves = (get: (p: Projection) => readonly Curve[] | undefined): Curve[] => parts.flatMap((p, i) => (get(p) ?? []).flatMap((c): Curve[] => {
    const { from, to } = u.strips[i]!;
    // Kreska na samej granicy, na przykład oś piasty, w której linia się załamuje, należy do obu pasów.
    if (on(c, from) || on(c, to)) return [c];
    const right = Number.isFinite(from) ? cutCurve(c, axis, from, 1) : [c];
    return Number.isFinite(to) ? right.flatMap((x) => cutCurve(x, axis, to, -1)) : right;
  }));
  const threads = parts.some((p) => p.threads) ? tidy(curves((p) => p.threads?.visible), curves((p) => p.threads?.hidden)) : null;
  return {
    ...tidy(curves((p) => p.visible), curves((p) => p.hidden)),
    axes: tidy(curves((p) => p.axes)).visible,
    ...(parts.some((p) => p.behind) && { behind: tidy(curves((p) => p.behind)).visible }),
    cuts: parts.flatMap((p, i) => (p.cuts ?? []).map((c) => {
      const { from, to } = u.strips[i]!;
      const right = Number.isFinite(from) ? c.loops.flatMap((l) => cutLoop(l, axis, from, 1)) : c.loops;
      return { part: c.part, loops: Number.isFinite(to) ? right.flatMap((l) => cutLoop(l, axis, to, -1)) : right };
    })).filter((c) => c.loops.length),
    ...(threads && { threads }),
  };
}

// ── Linia cięcia na rzucie ──────────────────────────────────────────────────

/**
 * Linia z uskokami przez podane punkty: płaszczyzny są poziome albo pionowe, a uskoki stoją w połowie drogi między punktami.
 * null, gdy dwa punkty leżą naprzeciw siebie i żadna taka linia nie przejdzie przez oba.
 */
export function steppedPath(points: readonly Vec[], horizontal: boolean): Vec[] | null {
  const [a, b] = horizontal ? (['x', 'y'] as const) : (['y', 'x'] as const);
  const list = [...points].sort((p, q) => p[a] - q[a]);
  if (list.length < 2) return null;
  const size = Math.max(list.at(-1)![a] - list[0]![a], ...list.map((p) => Math.abs(p[b] - list[0]![b])));
  const tol = size * 1e-6;
  const at = (s: number, level: number): Vec => (horizontal ? v(s, level) : v(level, s));
  const out: Vec[] = [list[0]!];
  let level = list[0]![b];
  for (let i = 1; i < list.length; i++) {
    const [p, q] = [list[i - 1]!, list[i]!];
    if (Math.abs(q[b] - level) <= tol) continue;
    if (q[a] - p[a] <= tol) return null;
    const mid = (p[a] + q[a]) / 2;
    out.push(at(mid, level), at(mid, q[b]));
    level = q[b];
  }
  return list.at(-1)![a] - list[0]![a] > tol ? [...out, at(list.at(-1)![a], level)] : null;
}

/** Linia pod kątem przez kolejne punkty, bez tych, które leżą na prostej między sąsiadami. */
export function bentPath(points: readonly Vec[]): Vec[] {
  const own = points.filter((p, i) => !i || dist(p, points[i - 1]!) > 1e-9);
  return own.filter((p, i) => !i || i === own.length - 1 || Math.abs(cross(norm(sub(p, own[i - 1]!)), norm(sub(own[i + 1]!, p)))) > 1e-6);
}

/** Odcinek, z którym przekrój stoi równolegle: poziomy albo pionowy, a przy równych szansach najdłuższy. */
export function mainOf(path: readonly Vec[]): number {
  const flat = path.map((p) => ({ ...p, z: 0 }));
  const rank = (i: number) => { const d = norm(sub(path[i + 1]!, path[i]!)); return (Math.min(Math.abs(d.x), Math.abs(d.y)) < 1e-6 ? 1e9 : 0) + dist(path[i]!, path[i + 1]!); };
  return cuttingOf(flat).sort((a, b) => rank(b) - rank(a))[0] ?? 0;
}

/** Linia cięcia na papierze z kierunkami patrzenia na obu końcach; null, gdy rzut nie pokazuje jej jako linii. */
export function cutLine(parent: Frame, s: Section, toPaper: (p: Vec) => Vec): { pts: Vec[]; first: Vec; last: Vec } | null {
  const path = s.path!;
  const d = ways(path);
  const step = stepsIn(d);
  const main = d.findIndex((x, i) => !step[i] && Math.abs(dot3(x, s.back)) < 1e-6);
  if (main < 0 || Math.abs(dot3(cross3(d[main]!, s.back), parent.back)) < 0.999) return null;
  const flat = path.map((p) => project(parent, p));
  const way = (i: number) => norm(sub(flat[i + 1]!, flat[i]!));
  // Patrzymy zawsze na tę samą stronę linii, licząc od jej początku.
  const side = Math.sign(cross(way(main), mul(project(parent, s.back), -1)));
  const look = (i: number): Vec => mul(perp(way(i)), side);
  return { pts: flat.map(toPaper), first: look(0), last: look(d.length - 1) };
}

/** Jak daleko od q w kierunku u sięga rzut: do ostatniej kreski na tej drodze, a gdy żadnej nie ma, do prostokąta wokół niego. */
export function reachOf(q: Vec, u: Vec, lines: readonly Curve[], body: BBox): number {
  const corners = [v(body.minX, body.minY), v(body.maxX, body.minY), v(body.maxX, body.maxY), v(body.minX, body.maxY)].map((p) => dot(sub(p, q), u));
  const far = Math.max(...corners, 0) + 1;
  const hits = lines.flatMap((c) => intersect(seg(q, add(q, mul(u, far))), c)).map((h) => dot(sub(h.p, q), u));
  return hits.length ? Math.max(...hits) : Math.max(...corners, 0);
}

/**
 * Linia z odcinkiem i przesuniętym równolegle o t w lewo od jego kierunku. Sąsiednie odcinki tylko się wydłużają albo skracają,
 * więc kąty zostają. null, gdy któryś odcinek odwróciłby się albo zniknął.
 */
export function slidePath(path: readonly Vec[], i: number, t: number): Vec[] | null {
  const d = path.slice(1).map((p, k) => norm(sub(p, path[k]!)));
  const shift = mul(perp(d[i]!), t);
  const meet = (p: Vec, a: Vec, q: Vec, b: Vec): Vec => add(p, mul(a, cross(sub(q, p), b) / cross(a, b)));
  const out = [...path];
  const on = add(path[i]!, shift);
  out[i] = i ? meet(path[i - 1]!, d[i - 1]!, on, d[i]!) : on;
  out[i + 1] = i < d.length - 1 ? meet(path[i + 2]!, d[i + 1]!, on, d[i]!) : add(path[i + 1]!, shift);
  const least = Math.max(...path.map((p) => dist(p, path[0]!))) * 1e-6;
  return out.every((p, k) => k === out.length - 1 || dot(sub(out[k + 1]!, p), d[k]!) > least) ? out : null;
}
export const spaced = (parent: Frame, pts: readonly Vec[]): Vec3[] => pts.map((p) => unproject(parent, p));
