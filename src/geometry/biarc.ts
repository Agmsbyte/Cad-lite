import { type Path, type PVertex, tangentBulge } from './curves';
import { type Vec, add, dot, mul, norm, sub } from './vec';

/** Dwa łuki, które łączą punkty p i q i mają w nich podane kierunki. Zwraca ich początki z wybrzuszeniem. */
function biarc(p: Vec, a: Vec, q: Vec, b: Vec): [PVertex, PVertex] {
  const w = sub(q, p);
  const t = add(a, b);
  const k = 2 * (1 - dot(a, b));
  const wt = dot(w, t);
  // Przy równoległych kierunkach równanie jest liniowe.
  const d = k < 1e-12 ? dot(w, w) / (2 * wt) : (Math.sqrt(wt * wt + k * dot(w, w)) - wt) / k;
  const m = mul(add(add(p, q), mul(sub(a, b), d)), 0.5);
  return [{ ...p, bulge: tangentBulge(p, a, m) }, { ...m, bulge: -tangentBulge(q, mul(b, -1), m) }];
}

/** Pełna elipsa jako gładko połączone łuki; odchyłka jest mniejsza niż dziesięciotysięczna część półosi. */
export function ovalPath(c: Vec, major: Vec, ratio: number, parts = 32): Path {
  const minor = mul({ x: -major.y, y: major.x }, ratio);
  const at = (i: number): [Vec, Vec] => {
    const t = (i / parts) * 2 * Math.PI;
    return [add(c, add(mul(major, Math.cos(t)), mul(minor, Math.sin(t)))), norm(add(mul(major, -Math.sin(t)), mul(minor, Math.cos(t))))];
  };
  return { closed: true, pts: Array.from({ length: parts }, (_, i) => biarc(...at(i), ...at((i + 1) % parts))).flat() };
}
