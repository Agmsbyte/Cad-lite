import { type Vec, add, angleOf, dist, dot, mul, norm, perp, polar, sub } from '../geometry/vec';
import { along } from './features';
import { halfAcross } from './holeNotes';
import { type Frame, dot3, project } from './looks';
import { isPocket, toOutline } from './pocket';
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
const lengthOf = (f: Feature): number => f.depth ?? Math.max(f.reach ?? 0, ...(f.walls ?? []).map((w) => w[1]));

/**
 * Otwory mają numery, więc wiadomo dokładnie, dokąd przeszedł każdy z nich, i nie trzeba zgadywać po położeniu.
 * from i to to przejścia między płaszczyzną rzutu a rysunkiem przed zmianą i po niej.
 */
export function holeMoves(old: readonly HoleAt[] | undefined, now: readonly HoleAt[] = [], frame: Frame, from: Pick<ViewMap, 'k' | 'toPlane'>, to: Pick<ViewMap, 'k' | 'toPaper'>): HoleMoves | null {
  if (!old?.length) return null;
  const owners = new Set(now.map((h) => h.owner));
  const key = (h: HoleAt) => `${h.owner}/${h.f.id}`;
  const count = new Map<string, number>();
  for (const h of old) count.set(key(h), (count.get(key(h)) ?? 0) + 1);
  // Kilka brył w jednym bloku może mieć te same numery; takich otworów nie da się rozróżnić.
  const known = old.filter((h) => h.f.id !== undefined && count.get(key(h)) === 1);
  const next = new Map(now.map((h) => [key(h), h.f]));
  const unit = from.k;
  const facing = (f: Feature) => Math.abs(dot3(f.dir, frame.back)) > 1 - 1e-6;
  /** Kieszeń widać od czoła albo dokładnie z boku. */
  const seen = (f: Feature) => { const c = Math.abs(dot3(f.dir, frame.back)); return c > 1 - 1e-6 || c < 1e-6; };
  const heir = (h: HoleAt): Feature | null | undefined => { const f = next.get(key(h)); return f ?? (owners.has(h.owner) || !now.length ? null : undefined); };
  const size = (f: Feature, k: Which) => radius(f, k) ?? f.d / 2;
  /** Miejsce na kieszeni: środek, środek łuku, naroże albo dowolny punkt obrysu. Punkt na boku zachowuje swoją część boku, a punkt na łuku kąt. */
  const pocketPlace = (f: Feature & { slot: Slot }, q: Vec, tol: number): ((n: Feature) => Vec) | null => {
    const [c, front] = [project(frame, f.at), facing(f)];
    const axis = (n: Feature) => (front ? project(frame, (n.slot ?? f.slot).u) : norm(sub(project(frame, along(n, 1)), project(frame, n.at))));
    const u = axis(f);
    const [x, y] = [dot(sub(q, c), u), dot(sub(q, c), perp(u))];
    const [sx, sy] = [Math.sign(x) || 1, Math.sign(y) || 1];
    /** Charakterystyczne odległości od środka wzdłuż i w poprzek. Z boku są to wejście i dno oraz ściany. */
    const marks = (n: Feature): readonly [readonly number[], readonly number[]] => {
      const s = n.slot ?? f.slot;
      return front ? [[0, s.length / 2 - s.r, s.length / 2], [0, n.d / 2 - s.r, n.d / 2]] : [[0, lengthOf(n)], [0, halfAcross(n, frame, perp(axis(n)))]];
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
        if (isPocket(h.f) && facing(h.f) && Math.abs(h.f.slot.r - r / unit) <= tol) {
          const place = pocketPlace(h.f, q, tol);
          const n = place && heir(h);
          if (place && n !== undefined) return n && n.slot ? { c: to.toPaper(place(n)), r: n.slot.r * to.k } : null;
        }
        if (!facing(h.f) || isPocket(h.f) || dist(project(frame, h.f.at), q) > tol) continue;
        const k = RADII.find((x) => { const v = radius(h.f, x); return v !== null && Math.abs(v - r / unit) <= tol; });
        if (!k) continue;
        const n = heir(h);
        if (n === undefined) return undefined;
        return n && { c: to.toPaper(project(frame, n.at)), r: size(n, k) * to.k };
      }
      return undefined;
    },
  };
}
