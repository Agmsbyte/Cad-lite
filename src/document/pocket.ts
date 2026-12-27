import { type BBox, emptyBox, union } from '../geometry/bbox';
import { ovalPath } from '../geometry/biarc';
import { insideLoops } from '../geometry/clip';
import { type Curve, type Path, arc, curveBox, distanceTo, endOf, flatten, flattenPath, pathCurves, seg, signedArea, startOf } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';
import { offsetCurve } from '../geometry/offset';
import { type Vec, add, cross, dist, dot, mul, norm, perp, polar, sub, v } from '../geometry/vec';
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
export const inPocket = (f: Feature, p: Vec3): boolean => { const { x, y, t } = inSlot(f, p); return t > 0 && t < (f.depth ?? Infinity) && toOutline(f, x, y) < -insetAt(f, t); };

// ── Pochylone ściany ────────────────────────────────────────────────────────

/** O ile obrys jest węższy w odległości t od podstawy. Kieszeń nad wejściem ma ściany proste, a nadlew pod podstawą się rozszerza. */
export const insetAt = (f: Feature, t: number): number => (f.slot?.draft ? (f.kind === 'boss' ? t : Math.max(t, 0)) * Math.tan(f.slot.draft) : 0);

/** Krawędź w poprzek kieszeni, a nie wzdłuż jej ściany. Na pochylonej ścianie krawędź idąca w głąb też trochę przesuwa się na boki. */
export function crosswise(f: Feature, line: readonly { x: number; y: number; t: number }[], tol: number): boolean {
  const slope = f.slot!.draft ? Math.tan(f.slot!.draft) * 4 : 0;
  return line.some((q) => Math.hypot(q.x - line[0]!.x, q.y - line[0]!.y) > tol * 3 + Math.abs(q.t - line[0]!.t) * slope);
}

interface Wall { readonly c: Curve; /** Czy środek obrysu leży po lewej stronie krzywej? */ readonly left: boolean }
const walled = new WeakMap<Slot, Wall[]>();
function wallsOf(f: Feature): Wall[] {
  let l = walled.get(f.slot!);
  if (!l) {
    const { loops } = f.slot!;
    // O tym, gdzie jest materiał, mówi kierunek obiegu: obrys ma go w środku, a wyspa na zewnątrz. Zaokrąglony prostokąt biegnie zawsze w lewo.
    const lists = loops ? loops.map((x, i) => { const list = pathCurves(pathOf(x)); return { list, left: signedArea(list) > 0 === (i === 0) }; }) : [{ list: roundedAt(f, v(0, 0), v(1, 0)), left: true }];
    walled.set(f.slot!, (l = lists.flatMap(({ list, left }) => list.map((c) => ({ c, left })))));
  }
  return l;
}
/**
 * Czy wszystkie punkty (wzdłuż, w poprzek i w głąb) leżą na jednej ścianie obrysu? Pochylona ściana to przedłużony odcinek albo łuk
 * odsunięty do środka tym bardziej, im dalej od podstawy.
 */
export function onWall(f: Feature, at: readonly { x: number; y: number; t: number }[], loose: number): boolean {
  if (!f.slot!.draft) return at.every((q) => Math.abs(toOutline(f, q.x, q.y)) < loose);
  return wallsOf(f).some(({ c, left }) => at.every((q) => {
    const by = insetAt(f, q.t);
    const p = v(q.x, q.y);
    const into = (c.t === 'seg' ? cross(norm(sub(c.b, c.a)), sub(p, c.a)) : (c.r - dist(p, c.c)) * Math.sign(c.sweep)) * (left ? 1 : -1);
    // Przedłużenie boku ciągnie się bez końca, więc liczy się tylko okolica obrysu.
    return Math.abs(into - by) < loose && Math.abs(toOutline(f, q.x, q.y)) < Math.abs(by) * 4 + loose;
  }));
}
/** Przecięcie przedłużonych krzywych najbliżej punktu p; styczne spotykają się tam, gdzie się stykają. */
function meet(a: Curve, b: Curve, p: Vec): Vec {
  if (a.t === 'seg' && b.t === 'seg') {
    const [u, w] = [norm(sub(a.b, a.a)), norm(sub(b.b, b.a))];
    const k = cross(u, w);
    return Math.abs(k) < 1e-9 ? add(a.a, mul(u, dot(sub(p, a.a), u))) : add(a.a, mul(u, cross(sub(b.a, a.a), w) / k));
  }
  const [o, x] = a.t === 'arc' ? [a, b] : [b as Extract<Curve, { t: 'arc' }>, a];
  // Środek cięciwy leży na prostej albo na osi obu okręgów, a jej połowa dopełnia promień.
  const w = x.t === 'seg' ? norm(sub(x.b, x.a)) : perp(norm(sub(x.c, o.c)));
  const gap = x.t === 'seg' ? 0 : dist(x.c, o.c);
  const mid = x.t === 'seg' ? add(x.a, mul(w, dot(sub(o.c, x.a), w))) : gap < 1e-12 ? null : add(o.c, mul(norm(sub(x.c, o.c)), (gap * gap + o.r * o.r - x.r * x.r) / (2 * gap)));
  if (!mid) return add(o.c, mul(norm(sub(p, o.c)), o.r));
  const half = Math.sqrt(Math.max(0, o.r * o.r - dist(mid, o.c) ** 2));
  const [q1, q2] = [add(mid, mul(w, half)), add(mid, mul(w, -half))];
  return dist(q1, p) < dist(q2, p) ? q1 : q2;
}
/** Zamknięta pętla z każdą ścianą odsuniętą o by do środka obrysu; null, gdy któraś ściana by się skurczyła do zera. */
function shrunk(walls: readonly Wall[], by: number): Path | null {
  const moved = walls.map(({ c, left }): Curve | null => offsetCurve(c, left ? by : -by));
  if (moved.some((c) => !c)) return null;
  const n = walls.length;
  const ends = walls.map((w, i) => meet(moved[i]!, moved[(i + 1) % n]!, endOf(w.c)));
  const pts: { x: number; y: number; bulge?: number }[] = [];
  for (let i = 0; i < n; i++) {
    const [c, a, b] = [walls[i]!.c, ends[(i + n - 1) % n]!, ends[i]!];
    if (c.t === 'seg') { if (!(dot(sub(b, a), sub(c.b, c.a)) > 0)) return null; pts.push({ ...a }); continue; }
    const turn = Math.sign(c.sweep) * ((((Math.atan2(b.y - c.c.y, b.x - c.c.x) - Math.atan2(a.y - c.c.y, a.x - c.c.x)) * Math.sign(c.sweep)) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI));
    // Łuk, który zaczyna obiegać okrąg w drugą stronę, już się zamknął.
    if (!(Math.abs(turn) > 1e-9) || Math.abs(turn) > Math.abs(c.sweep) + Math.PI) return null;
    pts.push({ ...a, bulge: Math.tan(turn / 4) });
  }
  return { closed: true, pts };
}
/** Ten sam kształt mierzony od miejsca odległego o t w głąb: z pochylonymi ścianami ma tam mniejszy obrys. null, gdy obrys się tam zamknął. */
export function shapeAt(f: Feature, t: number): Pick<Feature, 'd' | 'slot'> | null {
  const by = insetAt({ ...f, kind: 'boss' }, t);
  const slot = f.slot!;
  if (Math.abs(by) < 1e-12) return { d: f.d, slot };
  if (!slot.loops) { const [length, d] = [slot.length - 2 * by, f.d - 2 * by]; return length > 0 && d > 0 && (slot.r === 0 || slot.r > by) ? { d, slot: { ...slot, length, r: slot.r && slot.r - by } } : null; }
  const walls = wallsOf(f);
  let from = 0;
  const loops = shapeOf(slot.loops).counts.map((n, i): Loop | null => (isOval(slot.loops![i]!) ? null : shrunk(walls.slice(from, (from += n)), by)));
  if (loops.some((l) => !l)) return null;
  const next = { ...f, slot: { ...slot, loops: loops as Loop[] } };
  const [[x0, x1], [y0, y1]] = [spanOf(next, 1, 0), spanOf(next, 0, 1)];
  return { d: y1 - y0, slot: { ...next.slot, length: x1 - x0 } };
}
/** Kieszeń powiększona dookoła o t, licząc prostopadle do jej ścian; null, gdy obrysu nie da się tak odsunąć. */
export function widened(f: Feature, t: number): Pick<Feature, 'd' | 'slot'> | null {
  const by = t / Math.cos(f.slot!.draft ?? 0);
  // Odsunięcie na zewnątrz to zwężenie o ujemną odległość, a do niego potrzebny jest jakiś kąt.
  const next = shapeAt({ ...f, slot: { ...f.slot!, draft: Math.PI / 4 } }, -by);
  if (!next) return null;
  const { draft: _, ...slot } = next.slot!;
  return { d: next.d, slot: { ...slot, ...(f.slot!.draft && { draft: f.slot!.draft }) } };
}
const tilt = (f: Feature): string => (f.slot!.draft ? `, poch. ${String(Number(((f.slot!.draft * 180) / Math.PI).toFixed(2))).replace('.', ',')}°` : '');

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
// ── Żebra ───────────────────────────────────────────────────────────────────

/** Prostokąt żebra na podstawie. */
export const ribLoop = (length: number, d: number): Loop[] => [{ closed: true, pts: [v(-length / 2, -d / 2), v(length / 2, -d / 2), v(length / 2, d / 2), v(-length / 2, d / 2)] }];
/** Żebro grubości d i długości length; h to wysokości na początku i na końcu, draft pochylenie w radianach. */
export const ribSpec = (length: number, d: number, h: readonly [number, number], draft?: number): HoleSpec => ({ boss: true, d, depth: Math.max(...h), slot: { length, r: 0, loops: ribLoop(length, d), rib: { h }, ...(draft && { draft }) } });
/** Wysokość grzbietu żebra w odległości x od środka. */
export const ribHeight = (f: Feature, x: number): number => { const { h } = f.slot!.rib!; return h[0] + ((h[1] - h[0]) * (x + f.slot!.length / 2)) / f.slot!.length; };

export function describeBoss(f: Feature, n: (x: number) => string): string {
  const { length, loops, rib } = f.slot!;
  if (rib) return `Żebro ${n(f.d)}×${n(length)}, wys. ${n(rib.h[0]) === n(rib.h[1]) ? n(rib.h[0]) : rib.h.map(n).join('/')}${tilt(f)}`;
  const d = loops?.[0] ? roundOf(loops[0]) : null;
  return `Nadlew ${d === null ? `z obrysu ${n(length)}×${n(f.d)}` : `Ø${n(d)}`}, wys. ${n(f.depth!)}${tilt(f)}`;
}

export function describePocket(f: Feature, n: (x: number) => string): string {
  const { length, r, use, loops } = f.slot!;
  const round = Math.abs(r - f.d / 2) < f.d * 1e-6;
  const deep = f.depth === null ? '' : `, gł. ${n(f.depth)}${tilt(f)}`;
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
