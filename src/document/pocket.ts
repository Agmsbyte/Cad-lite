import { type BBox, emptyBox, union } from '../geometry/bbox';
import { ovalPath } from '../geometry/biarc';
import { insideLoops } from '../geometry/clip';
import { type Curve, type Path, arc, curveBox, distanceTo, endOf, flatten, flattenPath, pathCurves, seg, startOf } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';
import { type Vec, add, dot, mul, perp, polar, v } from '../geometry/vec';
import { hubLap } from './keys';
import { type Frame, dot3, project } from './looks';
import { type HoleSpec, type Loop, isOval } from '../kernel/protocol';
import type { Feature, Slot } from './types';

/**
 * Kieszenie i rowki: prostokąt z zaokrąglonymi narożami albo dowolny obrys z wyspami, wycięty w głąb bryły.
 * Długość biegnie wzdłuż u, szerokość d w poprzek.
 */

const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Kieszeń albo nadlew: cecha, której kształt opisuje obrys, a nie średnica. */
export const isPocket = (f: Feature): f is Feature & { slot: NonNullable<Feature['slot']> } => !!f.slot;
/** Kierunek w poprzek długości kieszeni. */
export const acrossOf = (f: Feature): Vec3 => cross3(f.dir, f.slot!.u);

/** Dowolny kształt przygotowany do pytań o odległość; ten sam obrys pyta się o to tysiące razy. */
interface Outline { readonly curves: readonly Curve[]; /** Ile krzywych ma każda pętla. */ readonly counts: readonly number[]; readonly polys: readonly (readonly Vec[])[]; readonly far: number }
const known = new WeakMap<readonly Loop[], Outline>();
/** Pętla jako odcinki i łuki; elipsa zamienia się w łuki tylko do mierzenia i rysowania. */
export const pathOf = (l: Loop): Path => (isOval(l) ? ovalPath(l.c, l.major, l.ratio) : { ...l, closed: true });
export function shapeOf(loops: readonly Loop[]): Outline {
  let s = known.get(loops);
  if (!s) {
    const paths = loops.map(pathOf);
    const lists = paths.map(pathCurves);
    const curves = lists.flat();
    const b = curves.reduce((x: BBox, c) => union(x, curveBox(c)), emptyBox());
    const size = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
    known.set(loops, (s = { curves, counts: lists.map((l) => l.length), polys: paths.map((l) => flattenPath(l, size * 1e-5)), far: Math.hypot(Math.max(-b.minX, b.maxX), Math.max(-b.minY, b.maxY)) }));
  }
  return s;
}

/** Największy wymiar w poprzek kierunku frezowania. */
export const girth = (f: Feature): number => (isPocket(f) ? (f.slot.loops ? 2 * shapeOf(f.slot.loops).far : Math.hypot(f.slot.length, f.d)) : Math.max(f.d, f.thread?.d ?? 0, f.head?.d ?? 0));

/** Punkt w układzie kieszeni: wzdłuż długości, w poprzek i w głąb od wejścia. */
export function inSlot(f: Feature, p: Vec3): { x: number; y: number; t: number } {
  const w = { x: p.x - f.at.x, y: p.y - f.at.y, z: p.z - f.at.z };
  return { x: dot3(w, f.slot!.u), y: dot3(w, cross3(f.dir, f.slot!.u)), t: dot3(w, f.dir) };
}
/** Odległość punktu płaszczyzny kieszeni od jej obrysu; ujemna w środku. */
export function toOutline(f: Feature, x: number, y: number): number {
  const { length, r, loops } = f.slot!;
  if (loops) {
    const s = shapeOf(loops);
    const p = v(x, y);
    const away = s.curves.reduce((best, c) => Math.min(best, distanceTo(c, p)), Infinity);
    return insideLoops(p, s.polys) ? -away : away;
  }
  const [a, b] = [Math.abs(x) - (length / 2 - r), Math.abs(y) - (f.d / 2 - r)];
  return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r;
}
export const inPocket = (f: Feature, p: Vec3): boolean => { const { x, y, t } = inSlot(f, p); return t > 0 && t < (f.depth ?? Infinity) && toOutline(f, x, y) < 0; };

/** Zasięg kieszeni w kierunku a·u + b·w, licząc od jej punktu at. */
export function spanOf(f: Feature, a: number, b: number): [number, number] {
  const { length, r, loops } = f.slot!;
  if (!loops) { const h = (length / 2 - r) * Math.abs(a) + (f.d / 2 - r) * Math.abs(b) + r * Math.hypot(a, b); return [-h, h]; }
  const n = v(a, b);
  const all = shapeOf(loops).curves.flatMap((c) => extremes(c, n).map((p) => dot(p, n)));
  return [Math.min(...all), Math.max(...all)];
}
/** Końce krzywej i miejsca, w których łuk sięga najdalej w kierunku n i przeciwnym; zawsze w tej samej kolejności. */
export function extremes(c: Curve, n: Vec): Vec[] {
  const ends = [startOf(c), endOf(c)];
  if (c.t === 'seg') return ends;
  const turn = Math.atan2(n.y, n.x);
  return [...ends, ...[turn, turn + Math.PI].map((a) => {
    const on = ((((a - c.a0) * Math.sign(c.sweep)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) <= Math.abs(c.sweep);
    return on ? polar(c.c, a, c.r) : ends[0]!;
  })];
}

/** Obrys na płaszczyźnie: at trafia w c, długość biegnie wzdłuż u, a szerokość wzdłuż w. Odcinki i łuki w kolejności, w skali k. */
export function outlineAt(f: Feature, c: Vec, u: Vec, w: Vec = perp(u), k = 1): Curve[] {
  const { loops } = f.slot!;
  const plain = loops ? shapeOf(loops).curves : roundedAt(f, v(0, 0), v(1, 0));
  // Patrząc od spodu, kształt widać w odbiciu.
  const flip = u.x * w.y - u.y * w.x < 0 ? -1 : 1;
  const turn = Math.atan2(u.y, u.x);
  const at = (p: Vec): Vec => add(c, mul(add(mul(u, p.x), mul(w, p.y)), k));
  return plain.map((q) => (q.t === 'seg' ? seg(at(q.a), at(q.b)) : arc(at(q.c), q.r * k, turn + flip * q.a0, flip * q.sweep)));
}
/** Osobne zamknięte linie: obrys, a za nim wyspy. */
export function outlineLoops(f: Feature, c: Vec, u: Vec, w?: Vec, k = 1): Vec[][] {
  const tol = f.d * k * 1e-3;
  const all = outlineAt(f, c, u, w, k);
  const counts = f.slot!.loops ? shapeOf(f.slot!.loops).counts : [all.length];
  let from = 0;
  return counts.map((n) => all.slice(from, (from += n)).flatMap((q) => flatten(q, tol, true)));
}

/** Prostokąt z zaokrąglonymi narożami o środku c i kierunku długości u. */
function roundedAt(f: Feature, c: Vec, u: Vec): Curve[] {
  const { length, r } = f.slot!;
  const w = perp(u);
  const at = (x: number, y: number): Vec => add(c, add(mul(u, x), mul(w, y)));
  const [a, b] = [length / 2, f.d / 2];
  const turn = Math.atan2(u.y, u.x);
  const out: Curve[] = [];
  // Cztery boki przeciwnie do wskazówek zegara, a po każdym naroże; przy pełnym zaokrągleniu dwa boki znikają.
  for (const [p, q, o, a0] of [[[-a + r, -b], [a - r, -b], [a - r, -b + r], -Math.PI / 2], [[a, -b + r], [a, b - r], [a - r, b - r], 0], [[a - r, b], [-a + r, b], [-a + r, b - r], Math.PI / 2], [[-a, b - r], [-a, -b + r], [-a + r, -b + r], Math.PI]] as const) {
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9 * (a + b)) out.push(seg(at(p[0], p[1]), at(q[0], q[1])));
    if (r > 0) out.push(arc(at(o[0], o[1]), r, turn + a0, Math.PI / 2));
  }
  // Dwie ćwiartki o wspólnym środku to jeden łuk.
  return out.reduce<Curve[]>((l, k) => {
    const last = l.at(-1);
    if (k.t === 'arc' && last?.t === 'arc' && Math.hypot(k.c.x - last.c.x, k.c.y - last.c.y) < 1e-9 * (a + b)) l[l.length - 1] = arc(last.c, last.r, last.a0, last.sweep + k.sweep); else l.push(k);
    return l;
  }, []);
}
/** Obrys na rzucie, który patrzy wzdłuż kierunku frezowania; bez rzutu w układzie samej kieszeni. */
export const pocketOutline = (f: Feature, frame?: Frame): Curve[] => (frame ? outlineAt(f, project(frame, f.at), project(frame, f.slot!.u), project(frame, acrossOf(f))) : outlineAt(f, v(0, 0), v(1, 0)));
export const pocketLoops = (f: Feature, frame: Frame): Vec[][] => outlineLoops(f, project(frame, f.at), project(frame, f.slot!.u), project(frame, acrossOf(f)));

/** Jak głęboko rowek w piaście wchodzi w materiał, licząc od ściany otworu. */
export const hubDepth = (f: Feature): number => f.slot!.length - hubLap(f.slot!.bore!, f.d);

/** Odległość środka rowka od osi piasty. */
export const hubReach = (f: Feature): number => f.slot!.bore! + (hubDepth(f) - hubLap(f.slot!.bore!, f.d)) / 2;
/** Rowek szerokości b i głębokości t od ściany otworu o promieniu r, na osi przechodzącej przez axis. */
export function hubAt(axis: Vec3, u: Vec3, r: number, b: number, t: number): { at: Vec3; slot: Slot } {
  const lap = hubLap(r, b);
  const d = r + (t - lap) / 2;
  return { at: { x: axis.x + u.x * d, y: axis.y + u.y * d, z: axis.z + u.z * d }, slot: { u, length: t + lap, r: 0, use: 'hub', bore: r } };
}

/** Średnica, gdy cały obrys to jeden okrąg; inaczej null. */
function roundOf(loop: Loop): number | null {
  if (isOval(loop)) return null;
  const l = pathCurves({ ...loop, closed: true });
  const [a] = l;
  return a?.t === 'arc' && l.every((c) => c.t === 'arc' && Math.hypot(c.c.x - a.c.x, c.c.y - a.c.y) < a.r * 1e-6 && Math.abs(c.r - a.r) < a.r * 1e-6) ? a.r * 2 : null;
}
export function describeBoss(f: Feature, n: (x: number) => string): string {
  const { length, loops } = f.slot!;
  const d = loops?.[0] ? roundOf(loops[0]) : null;
  return `Nadlew ${d === null ? `z obrysu ${n(length)}×${n(f.d)}` : `Ø${n(d)}`}, wys. ${n(f.depth!)}`;
}

export function describePocket(f: Feature, n: (x: number) => string): string {
  const { length, r, use, loops } = f.slot!;
  const round = Math.abs(r - f.d / 2) < f.d * 1e-6;
  const deep = f.depth === null ? '' : `, gł. ${n(f.depth)}`;
  if (loops) return `${f.depth === null ? 'Okno' : 'Kieszeń'} z obrysu ${n(length)}×${n(f.d)}${deep}`;
  if (use === 'hub') return `Rowek w piaście ${n(f.d)}×${n(hubDepth(f))}`;
  if (use === 'key') return `Rowek pod wpust ${n(f.d)}×${n(length)}${deep}`;
  if (round) return `${f.depth === null ? 'Otwór podłużny' : 'Rowek'} ${n(f.d)}×${n(length)}${deep}`;
  return `${f.depth === null ? 'Okno' : 'Kieszeń'} ${n(length)}×${n(f.d)}${r > 0 ? `, R${n(r)}` : ''}${deep}`;
}

/** Otwór albo kieszeń o podanych wymiarach w początku układu, do opisu i przeliczania jednostek. */
export function asFeature({ slot, boss, ...spec }: HoleSpec): Feature {
  const base = { at: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 }, ...spec };
  return slot ? { ...base, kind: boss ? 'boss' : 'pocket', slot: { ...slot, u: { x: 1, y: 0, z: 0 } } } : { ...base, kind: 'hole' };
}
