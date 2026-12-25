import { type Curve, type PVertex, type Path, bulgeOf, endOf, isFull, pathCurves, pointAt, seg, startOf } from './curves';
import { pieces } from './disc';
import { type Vec, dist, normAngle } from './vec';

/** Ucinanie prostą x = at albo y = at. side: 1 zostawia większe współrzędne, -1 mniejsze. */
type Axis = 'x' | 'y';
const slack = (at: number, r: number) => (1 + Math.abs(at) + r) * 1e-9;

/** Część krzywej po jednej stronie prostej. To, co leży na samej prostej, nie należy do żadnej strony. */
export function cutCurve(c: Curve, axis: Axis, at: number, side: 1 | -1): Curve[] {
  const away = (p: Vec) => (p[axis] - at) * side;
  if (c.t === 'seg') {
    const [a, b] = [away(c.a), away(c.b)];
    const tol = slack(at, dist(c.a, c.b));
    if (Math.max(a, b) <= tol) return [];
    if (Math.min(a, b) >= -tol) return [c];
    const k = a / (a - b);
    const on = { x: c.a.x + (c.b.x - c.a.x) * k, y: c.a.y + (c.b.y - c.a.y) * k, [axis]: at };
    return [a > 0 ? seg(c.a, on) : seg(on, c.b)];
  }
  const d = (at - c.c[axis]) / c.r;
  if (Math.abs(d) >= 1 - 1e-12) return away(c.c) > 0 ? [c] : [];
  const angles = axis === 'x' ? [Math.acos(d), -Math.acos(d)] : [Math.asin(d), Math.PI - Math.asin(d)];
  const t = angles.map((a) => normAngle((a - c.a0) * Math.sign(c.sweep)) / Math.abs(c.sweep)).filter((x) => x < 1 && (isFull(c) || (x > 1e-9 && x < 1 - 1e-9))).sort((x, y) => x - y);
  return pieces(c, t, (k) => away(pointAt(k, 0.5)) > 0);
}

/** Część obszaru po jednej stronie prostej; nowy brzeg biegnie po niej. */
export function cutLoop(l: Path, axis: Axis, at: number, side: 1 | -1): Path[] {
  const left = pathCurves({ ...l, closed: true }).flatMap((c) => cutCurve(c, axis, at, side));
  if (!left.length) return [];
  const pts = left.flatMap((c, i): PVertex[] => {
    const next = startOf(left[(i + 1) % left.length]!);
    const start: PVertex = c.t === 'arc' ? { ...startOf(c), bulge: bulgeOf(c.sweep) } : startOf(c);
    return dist(endOf(c), next) > slack(at, dist(startOf(c), endOf(c))) * 10 ? [start, endOf(c)] : [start];
  });
  return [{ closed: true, pts }];
}
