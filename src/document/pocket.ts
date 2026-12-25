import { type Curve, arc, seg } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';
import { type Vec, add, mul, perp, v } from '../geometry/vec';
import { hubLap } from './keys';
import { type Frame, dot3, project } from './looks';
import type { HoleSpec } from '../kernel/protocol';
import type { Feature, Slot } from './types';

/** Kieszenie i rowki: prostokąt z zaokrąglonymi narożami wycięty w głąb bryły. Długość biegnie wzdłuż u, szerokość d w poprzek. */

const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

export const isPocket = (f: Feature): f is Feature & { slot: NonNullable<Feature['slot']> } => f.kind === 'pocket' && !!f.slot;
/** Największy wymiar w poprzek kierunku frezowania. */
export const girth = (f: Feature): number => (isPocket(f) ? Math.hypot(f.slot.length, f.d) : Math.max(f.d, f.thread?.d ?? 0, f.head?.d ?? 0));

/** Punkt w układzie kieszeni: wzdłuż długości, w poprzek i w głąb od wejścia. */
export function inSlot(f: Feature, p: Vec3): { x: number; y: number; t: number } {
  const w = { x: p.x - f.at.x, y: p.y - f.at.y, z: p.z - f.at.z };
  return { x: dot3(w, f.slot!.u), y: dot3(w, cross3(f.dir, f.slot!.u)), t: dot3(w, f.dir) };
}
/** Odległość punktu płaszczyzny kieszeni od jej obrysu; ujemna w środku. */
export function toOutline(f: Feature, x: number, y: number): number {
  const { length, r } = f.slot!;
  const [a, b] = [Math.abs(x) - (length / 2 - r), Math.abs(y) - (f.d / 2 - r)];
  return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r;
}
export const inPocket = (f: Feature, p: Vec3): boolean => { const { x, y, t } = inSlot(f, p); return t > 0 && t < (f.depth ?? Infinity) && toOutline(f, x, y) < 0; };

/** Obrys na płaszczyźnie o środku c i kierunku długości u: odcinki i łuki w kolejności. */
export function outlineAt(f: Feature, c: Vec, u: Vec): Curve[] {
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
export const pocketOutline = (f: Feature, frame?: Frame): Curve[] => (frame ? outlineAt(f, project(frame, f.at), project(frame, f.slot!.u)) : outlineAt(f, v(0, 0), v(1, 0)));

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

export function describePocket(f: Feature, n: (x: number) => string): string {
  const { length, r, use } = f.slot!;
  const round = Math.abs(r - f.d / 2) < f.d * 1e-6;
  const deep = f.depth === null ? '' : `, gł. ${n(f.depth)}`;
  if (use === 'hub') return `Rowek w piaście ${n(f.d)}×${n(hubDepth(f))}`;
  if (use === 'key') return `Rowek pod wpust ${n(f.d)}×${n(length)}${deep}`;
  if (round) return `${f.depth === null ? 'Otwór podłużny' : 'Rowek'} ${n(f.d)}×${n(length)}${deep}`;
  return `${f.depth === null ? 'Okno' : 'Kieszeń'} ${n(length)}×${n(f.d)}${r > 0 ? `, R${n(r)}` : ''}${deep}`;
}

/** Otwór albo kieszeń o podanych wymiarach w początku układu, do opisu i przeliczania jednostek. */
export function asFeature({ slot, ...spec }: HoleSpec): Feature {
  const base = { at: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 }, ...spec };
  return slot ? { ...base, kind: 'pocket', slot: { ...slot, u: { x: 1, y: 0, z: 0 } } } : { ...base, kind: 'hole' };
}
