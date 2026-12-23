import { type Vec, dist, sub } from './vec';

/** Przekształcenie afiniczne: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export interface Mat {
  readonly a: number; readonly b: number;
  readonly c: number; readonly d: number;
  readonly e: number; readonly f: number;
}

export const IDENTITY: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export const apply = (m: Mat, p: Vec): Vec => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
/** Jak apply, ale bez przesunięcia (dla kierunków). */
export const applyDir = (m: Mat, p: Vec): Vec => ({ x: m.a * p.x + m.c * p.y, y: m.b * p.x + m.d * p.y });

/** Złożenie: najpierw n, potem m. */
export const compose = (m: Mat, n: Mat): Mat => ({
  a: m.a * n.a + m.c * n.b,
  b: m.b * n.a + m.d * n.b,
  c: m.a * n.c + m.c * n.d,
  d: m.b * n.c + m.d * n.d,
  e: m.a * n.e + m.c * n.f + m.e,
  f: m.b * n.e + m.d * n.f + m.f,
});

export const translation = (d: Vec): Mat => ({ a: 1, b: 0, c: 0, d: 1, e: d.x, f: d.y });

const about = (m: Mat, p: Vec): Mat => compose(translation(p), compose(m, translation({ x: -p.x, y: -p.y })));

export function rotation(angle: number, center: Vec = { x: 0, y: 0 }): Mat {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return about({ a: c, b: s, c: -s, d: c, e: 0, f: 0 }, center);
}

export const scaling = (sx: number, sy = sx, center: Vec = { x: 0, y: 0 }): Mat =>
  about({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 }, center);

export function mirroring(p: Vec, q: Vec): Mat {
  const d = sub(q, p);
  const l2 = d.x * d.x + d.y * d.y || 1;
  const a = (d.x * d.x - d.y * d.y) / l2;
  const b = (2 * d.x * d.y) / l2;
  return about({ a, b, c: b, d: -a, e: 0, f: 0 }, p);
}

export const det = (m: Mat): number => m.a * m.d - m.b * m.c;

export function inverse(m: Mat): Mat {
  const k = 1 / det(m);
  return {
    a: m.d * k, b: -m.b * k, c: -m.c * k, d: m.a * k,
    e: (m.c * m.f - m.d * m.e) * k,
    f: (m.b * m.e - m.a * m.f) * k,
  };
}

/** Średnia skala przekształcenia. */
export const scaleOf = (m: Mat): number => Math.sqrt(Math.abs(det(m)));

/** Czy przekształcenie zachowuje kształt (okrąg pozostaje okręgiem)? */
export function isSimilarity(m: Mat): boolean {
  const u = dist({ x: m.a, y: m.b }, { x: 0, y: 0 });
  const w = dist({ x: m.c, y: m.d }, { x: 0, y: 0 });
  const k = Math.max(u, w, 1e-300);
  return Math.abs(u - w) <= 1e-9 * k && Math.abs(m.a * m.c + m.b * m.d) <= 1e-9 * k * k;
}
