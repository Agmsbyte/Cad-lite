import { type Mat, apply, inverse } from '../geometry/mat';
import { type Vec, add, angleOf, dist, dot, mul, norm, perp, polar, sub } from '../geometry/vec';
import { along } from './features';
import { type Frame, dot3, project } from './looks';
import type { Feature, HoleAt } from './types';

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
 * m0 i m1 przeprowadzają płaszczyznę rzutu na rysunek przed zmianą i po niej.
 */
export function holeMoves(old: readonly HoleAt[] | undefined, now: readonly HoleAt[] = [], frame: Frame, m0: Mat, m1: Mat): HoleMoves | null {
  if (!old?.length) return null;
  const owners = new Set(now.map((h) => h.owner));
  const key = (h: HoleAt) => `${h.owner}/${h.f.id}`;
  const count = new Map<string, number>();
  for (const h of old) count.set(key(h), (count.get(key(h)) ?? 0) + 1);
  // Kilka brył w jednym bloku może mieć te same numery; takich otworów nie da się rozróżnić.
  const known = old.filter((h) => h.f.id !== undefined && count.get(key(h)) === 1);
  const next = new Map(now.map((h) => [key(h), h.f]));
  const back = inverse(m0);
  const unit = Math.hypot(m0.a, m0.b);
  const facing = (f: Feature) => Math.abs(dot3(f.dir, frame.back)) > 1 - 1e-6;
  const heir = (h: HoleAt): Feature | null | undefined => { const f = next.get(key(h)); return f ?? (owners.has(h.owner) || !now.length ? null : undefined); };
  const size = (f: Feature, k: Which) => radius(f, k) ?? f.d / 2;

  return {
    point(p) {
      const q = apply(back, p);
      const tol = 1e-5 * (1 + Math.hypot(q.x, q.y)) + 1e-6 / (unit || 1);
      for (const h of known) {
        const { f } = h;
        const c = project(frame, f.at);
        let place: ((n: Feature) => Vec) | null = null;
        if (facing(f)) {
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
        return n && apply(m1, place(n));
      }
      return undefined;
    },
    circle(c, r) {
      const q = apply(back, c);
      const tol = 1e-5 * (1 + Math.hypot(q.x, q.y));
      for (const h of known) {
        if (!facing(h.f) || dist(project(frame, h.f.at), q) > tol) continue;
        const k = RADII.find((x) => { const v = radius(h.f, x); return v !== null && Math.abs(v - r / unit) <= tol; });
        if (!k) continue;
        const n = heir(h);
        if (n === undefined) return undefined;
        return n && { c: apply(m1, project(frame, n.at)), r: size(n, k) * Math.hypot(m1.a, m1.b) };
      }
      return undefined;
    },
  };
}
