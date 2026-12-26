import { type Curve, closestT, distanceTo, pointAt } from '../geometry/curves';
import { type Vec, add, angleOf, dist, dot, mul, norm, perp, polar, sub, v } from '../geometry/vec';
import { along } from './features';
import { sidesOf } from './holeNotes';
import { type Frame, dot3, project } from './looks';
import { acrossOf, extremes, isPocket, shapeOf, toOutline } from './pocket';
import type { ViewMap } from './projection';
import type { Feature, HoleAt, Slot } from './types';

/** Dokąd przeniosło się miejsce na otworze: undefined = to nie jest miejsce na otworze, null = tego otworu już nie ma. */
export interface HoleMoves {
  point(p: Vec): Vec | null | undefined;
  circle(c: Vec, r: number): { c: Vec; r: number } | null | undefined;
}

const RADII = ['core', 'major', 'minor', 'head'] as const;
type Which = (typeof RADII)[number];
/** Promienie, które widać na rysunku. Nowy otwór może nie mieć pogłębienia ani gwintu i wtedy liczy się sam walec. */
const radius = (f: Feature, k: Which): number | null => {
  if (k === 'core') return f.d / 2;
  if (k === 'head') return f.head ? f.head.d / 2 : null;
  return f.thread ? (k === 'major' ? f.thread.d : f.thread.core) / 2 : null;
};
export const lengthOf = (f: Feature): number => f.depth ?? Math.max(f.reach ?? 0, ...(f.walls ?? []).map((w) => w[1]));

const key = (h: HoleAt) => `${h.owner}/${h.f.id}`;
/** Otwory, które da się rozpoznać po numerze. Kilka brył w jednym bloku może mieć te same numery; takich otworów nie da się rozróżnić. */
function numbered(list: readonly HoleAt[]): HoleAt[] {
  const count = new Map<string, number>();
  for (const h of list) count.set(key(h), (count.get(key(h)) ?? 0) + 1);
  return list.filter((h) => h.f.id !== undefined && count.get(key(h)) === 1);
}
/** Otwory sprzed zmiany razem z tymi, którymi są teraz; null = tego otworu już nie ma. */
export function heirsOf(old: readonly HoleAt[] = [], now: readonly HoleAt[] = []): { f: Feature; now: Feature | null }[] {
  const next = new Map(now.map((h) => [key(h), h.f]));
  return numbered(old).map((h) => ({ f: h.f, now: next.get(key(h)) ?? null }));
}

/**
 * Otwory mają numery, więc wiadomo dokładnie, dokąd przeszedł każdy z nich, i nie trzeba zgadywać po położeniu.
 * from i to to przejścia między płaszczyzną rzutu a rysunkiem przed zmianą i po niej.
 */
export function holeMoves(old: readonly HoleAt[] | undefined, now: readonly HoleAt[] = [], frame: Frame, from: Pick<ViewMap, 'k' | 'toPlane'>, to: Pick<ViewMap, 'k' | 'toPaper'>): HoleMoves | null {
  if (!old?.length) return null;
  const owners = new Set(now.map((h) => h.owner));
  const known = numbered(old);
  const next = new Map(now.map((h) => [key(h), h.f]));
  const unit = from.k;
  const facing = (f: Feature) => Math.abs(dot3(f.dir, frame.back)) > 1 - 1e-6;
  /** Kieszeń widać od czoła albo dokładnie z boku. */
  const seen = (f: Feature) => { const c = Math.abs(dot3(f.dir, frame.back)); return c > 1 - 1e-6 || c < 1e-6; };
  const heir = (h: HoleAt): Feature | null | undefined => { const f = next.get(key(h)); return f ?? (owners.has(h.owner) || !now.length ? null : undefined); };
  const size = (f: Feature, k: Which) => radius(f, k) ?? f.d / 2;
  /**
   * Miejsce na kieszeni o dowolnym obrysie. Ten sam obrys przenosi je razem z sobą, a nowy tylko wtedy, gdy ma tyle samo
   * boków: wtedy wierzchołek przechodzi w odpowiadający mu wierzchołek, a punkt boku zachowuje swoją część boku.
   */
  const shapePlace = (f: Feature & { slot: Slot }, q: Vec, tol: number): ((n: Feature) => Vec) | null => {
    const curves = (n: Feature) => shapeOf((n.slot?.loops ?? f.slot.loops)!).curves;
    const old = curves(f);
    const put = (n: Feature, p: Vec) => add(project(frame, n.at), add(mul(project(frame, (n.slot ?? f.slot).u), p.x), mul(project(frame, n.slot ? acrossOf(n) : acrossOf(f)), p.y)));
    const c = project(frame, f.at);
    if (dist(q, c) <= tol) return (n) => project(frame, n.at);
    /** Odpowiednik na nowym obrysie; bez odpowiednika miejsce przesuwa się razem z kieszenią. */
    const twin = (n: Feature, of: (l: readonly Curve[]) => Vec, back: Vec) => { const l = curves(n); return l.length === old.length ? of(l) : back; };
    if (facing(f)) {
      const local = v(dot(sub(q, c), project(frame, f.slot.u)), dot(sub(q, c), project(frame, acrossOf(f))));
      const centre = old.findIndex((k) => k.t === 'arc' && dist(k.c, local) <= tol);
      if (centre >= 0) return (n) => put(n, twin(n, (l) => { const k = l[centre]!; return k.t === 'arc' ? k.c : local; }, local));
      const side = old.findIndex((k) => distanceTo(k, local) <= tol);
      if (side < 0) return null;
      const t = closestT(old[side]!, local);
      return (n) => put(n, twin(n, (l) => pointAt(l[side]!, t), local));
    }
    // Z boku widać wejście, dno i ściany w miejscach, w których obrys sięga najdalej.
    const axis = (n: Feature) => norm(sub(project(frame, along(n, 1)), project(frame, n.at)));
    const wide = (n: Feature) => { const w = perp(axis(n)); const g = n.slot ? n : f; const dir = v(dot(project(frame, g.slot!.u), w), dot(project(frame, acrossOf(g)), w)); return curves(n).flatMap((k) => extremes(k, dir).map((p) => dot(p, dir))); };
    const u = axis(f);
    const [t, s] = [dot(sub(q, c), u), dot(sub(q, c), perp(u))];
    const long = lengthOf(f);
    const own = wide(f);
    const i = own.findIndex((x) => Math.abs(x - s) <= tol);
    const deep = [0, long].findIndex((x) => Math.abs(x - t) <= tol);
    if (t < -tol || t > long + tol || (i < 0 && deep < 0) || s < Math.min(...own) - tol || s > Math.max(...own) + tol) return null;
    return (n) => {
      const list = wide(n);
      const [lo, hi, a, b] = [Math.min(...list), Math.max(...list), Math.min(...own), Math.max(...own)];
      const across = i >= 0 && list.length === own.length ? list[i]! : lo + ((s - a) * (hi - lo)) / (b - a || 1);
      const e = axis(n);
      return add(project(frame, n.at), add(mul(e, deep === 0 ? 0 : deep === 1 ? lengthOf(n) : Math.min(lengthOf(n), t)), mul(perp(e), across)));
    };
  };
  /** Miejsce na kieszeni: środek, środek łuku, naroże albo dowolny punkt obrysu. Punkt na boku zachowuje swoją część boku, a punkt na łuku kąt. */
  const pocketPlace = (f: Feature & { slot: Slot }, q: Vec, tol: number): ((n: Feature) => Vec) | null => {
    if (f.slot.loops) return shapePlace(f, q, tol);
    const [c, front] = [project(frame, f.at), facing(f)];
    const axis = (n: Feature) => (front ? project(frame, (n.slot ?? f.slot).u) : norm(sub(project(frame, along(n, 1)), project(frame, n.at))));
    const u = axis(f);
    const [x, y] = [dot(sub(q, c), u), dot(sub(q, c), perp(u))];
    const [sx, sy] = [Math.sign(x) || 1, Math.sign(y) || 1];
    /** Charakterystyczne odległości od środka wzdłuż i w poprzek. Z boku są to wejście i dno oraz ściany. */
    const marks = (n: Feature): readonly [readonly number[], readonly number[]] => {
      const s = n.slot ?? f.slot;
      return front ? [[0, s.length / 2 - s.r, s.length / 2], [0, n.d / 2 - s.r, n.d / 2]] : [[0, lengthOf(n)], [0, sidesOf(n, frame, perp(axis(n)))[1]]];
    };
    const find = (l: readonly number[], v: number) => l.findIndex((m) => Math.abs(m - Math.abs(v)) <= tol);
    const [l, w] = marks(f);
    const [i, j] = [find(l, x), find(w, y)];
    const put = (n: Feature, a: number, b: number) => { const e = axis(n); return add(project(frame, n.at), add(mul(e, sx * a), mul(perp(e), sy * b))); };
    /** Ta sama część odcinka od środka do końca. */
    const part = (v: number, was: number, now: number) => (was > tol ? (Math.abs(v) * now) / was : 0);
    if (i >= 0 && j >= 0) return (n) => { const [a, b] = marks(n); return put(n, a[i]!, b[j]!); };
    if (!front) {
      if (x < -tol || x > l[1]! + tol || Math.abs(y) > w[1]! + tol || (i < 0 && j < 1)) return null;
      return (n) => { const [a, b] = marks(n); return put(n, i < 0 ? Math.min(a[1]!, Math.abs(x)) : a[i]!, j < 0 ? part(y, w[1]!, b[1]!) : b[j]!); };
    }
    if (Math.abs(toOutline(f, x, y)) > tol) return null;
    const [h, v] = [Math.abs(x) - l[1]!, Math.abs(y) - w[1]!];
    return (n) => {
      const [a, b] = marks(n);
      if (h <= 0) return put(n, part(x, l[1]!, a[1]!), b[2]!);
      if (v <= 0) return put(n, a[2]!, part(y, w[1]!, b[1]!));
      const r = (n.slot ?? f.slot).r;
      return put(n, a[1]! + (r * h) / f.slot.r, b[1]! + (r * v) / f.slot.r);
    };
  };

  return {
    point(p) {
      const q = from.toPlane(p);
      const tol = 1e-5 * (1 + Math.hypot(q.x, q.y)) + 1e-6 / (unit || 1);
      for (const h of known) {
        const { f } = h;
        const c = project(frame, f.at);
        let place: ((n: Feature) => Vec) | null = null;
        if (isPocket(f)) {
          if (seen(f)) place = pocketPlace(f, q, tol);
        } else if (facing(f)) {
          const d = dist(q, c);
          const k = RADII.find((x) => { const r = radius(f, x); return r !== null && Math.abs(r - d) <= tol; });
          if (d <= tol) place = (n) => project(frame, n.at);
          else if (k) place = (n) => add(project(frame, n.at), polar({ x: 0, y: 0 }, angleOf(sub(q, c)), size(n, k)));
        } else if (Math.abs(dot3(f.dir, frame.back)) < 1e-6) {
          const l = lengthOf(f);
          const u = norm(sub(project(frame, along(f, 1)), c));
          const [t, off] = [dot(sub(q, c), u), dot(sub(q, c), perp(u))];
          const k = Math.abs(off) <= tol ? null : RADII.find((x) => { const r = radius(f, x); return r !== null && Math.abs(r - Math.abs(off)) <= tol; });
          if (t < -tol || t > l + tol || k === undefined) continue;
          place = (n) => {
            // Otwór na wylot mógł się obrócić, bo zasłonięto mu wejście.
            const same = dot3(n.dir, f.dir) > 0;
            const [end, w] = [lengthOf(n), k ? Math.sign(off) * size(n, k) : 0];
            const s = Math.abs(t - l) <= tol ? end : Math.min(end, Math.max(0, t));
            const o = project(frame, along(n, same ? s : end - s));
            return add(o, mul(perp(u), w));
          };
        }
        if (!place) continue;
        const n = heir(h);
        if (n === undefined) return undefined;
        return n && to.toPaper(place(n));
      }
      return undefined;
    },
    circle(c, r) {
      const q = from.toPlane(c);
      const tol = 1e-5 * (1 + Math.hypot(q.x, q.y));
      for (const h of known) {
        if (isPocket(h.f) && h.f.slot.loops) {
          const [f, o] = [h.f, project(frame, h.f.at)];
          const local = v(dot(sub(q, o), project(frame, f.slot.u)), dot(sub(q, o), project(frame, acrossOf(f))));
          const i = facing(f) ? shapeOf(h.f.slot.loops).curves.findIndex((k) => k.t === 'arc' && dist(k.c, local) <= tol && Math.abs(k.r - r / unit) <= tol) : -1;
          const n = i < 0 ? undefined : heir(h);
          if (i < 0 || n === undefined) continue;
          const k = n?.slot?.loops && shapeOf(n.slot.loops).curves[i];
          return k && k.t === 'arc' ? { c: to.toPaper(add(project(frame, n!.at), add(mul(project(frame, n!.slot!.u), k.c.x), mul(project(frame, acrossOf(n!)), k.c.y)))), r: k.r * to.k } : null;
        }
        if (isPocket(h.f) && facing(h.f) && Math.abs(h.f.slot.r - r / unit) <= tol) {
          const place = pocketPlace(h.f, q, tol);
          const n = place && heir(h);
          if (place && n !== undefined) return n && n.slot ? { c: to.toPaper(place(n)), r: n.slot.r * to.k } : null;
        }
        if (!facing(h.f) || isPocket(h.f) || dist(project(frame, h.f.at), q) > tol) continue;
        const k = RADII.find((x) => { const own = radius(h.f, x); return own !== null && Math.abs(own - r / unit) <= tol; });
        if (!k) continue;
        const n = heir(h);
        if (n === undefined) return undefined;
        return n && { c: to.toPaper(project(frame, n.at)), r: size(n, k) * to.k };
      }
      return undefined;
    },
  };
}
