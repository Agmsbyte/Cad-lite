import { type PVertex, circleFrom3, pathCurves } from './curves';
import { type Vec, TAU, angleOf, cross, dist, lerp, normAngle, projectT, sub } from './vec';

type Cubic = readonly [Vec, Vec, Vec, Vec];

const at = ([a, b, c, d]: Cubic, t: number): Vec => {
  const s = 1 - t;
  const [w0, w1, w2, w3] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
  return { x: w0 * a.x + w1 * b.x + w2 * c.x + w3 * d.x, y: w0 * a.y + w1 * b.y + w2 * c.y + w3 * d.y };
};

function halves([a, b, c, d]: Cubic): [Cubic, Cubic] {
  const [ab, bc, cd] = [lerp(a, b, 0.5), lerp(b, c, 0.5), lerp(c, d, 0.5)];
  const [abc, bcd] = [lerp(ab, bc, 0.5), lerp(bc, cd, 0.5)];
  const m = lerp(abc, bcd, 0.5);
  return [[a, ab, abc, m], [m, bcd, cd, d]];
}

const off = (p: Vec, a: Vec, b: Vec): number => Math.abs(cross(sub(b, a), sub(p, a))) / (dist(a, b) || 1);

/**
 * Krzywa Béziera jako łuki i odcinki. Dopisuje wierzchołki bez końcowego, więc kolejne krzywe łączą się w jedną łamaną.
 * Programy CAD zapisują w PDF okręgi czterema krzywymi, które odbiegają od okręgu o 0,03% promienia; tyle też wybaczamy.
 */
export function cubicToArcs(q: Cubic, tol: number, out: PVertex[], depth = 0): void {
  const [a, b, c, d] = q;
  const chord = dist(a, d);
  const flat = chord > 0 && [b, c].every((p) => { const t = projectT(p, a, d); return off(p, a, d) < tol && t > -0.01 && t < 1.01; });
  if (flat || depth > 8) { out.push({ x: a.x, y: a.y }); return; }
  const mid = at(q, 0.5);
  const k = chord > 0 ? circleFrom3(a, mid, d) : null;
  if (k) {
    const slack = Math.max(tol, chord * 3e-4);
    const side = cross(sub(d, a), sub(mid, a)) > 0;
    const turn = normAngle((angleOf(sub(d, k.c)) - angleOf(sub(a, k.c))) * (side ? -1 : 1));
    // Więcej niż pół okręgu w jednej krzywej to prawie zawsze coś innego niż łuk.
    if (turn < Math.PI * 1.05 && [0.12, 0.3, 0.7, 0.88].every((t) => Math.abs(dist(at(q, t), k.c) - k.r) < slack)) {
      out.push({ x: a.x, y: a.y, bulge: Math.tan(turn / 4) * (side ? -1 : 1) });
      return;
    }
  }
  for (const h of halves(q)) cubicToArcs(h, tol, out, depth + 1);
}

/** Okrąg, na którym leżą wszystkie boki; null, gdy to nie okrąg ani jego łuk. */
export function commonCircle(pts: readonly PVertex[], closed: boolean): { c: Vec; r: number; a0: number; a1: number } | null {
  const curves = pathCurves({ pts, closed });
  if (!curves.length) return null;
  let sum = 0;
  const [first] = curves;
  for (const c of curves) {
    if (c.t !== 'arc' || first!.t !== 'arc' || c.sweep * first!.sweep <= 0) return null;
    if (dist(c.c, first!.c) > first!.r * 4e-3 || Math.abs(c.r - first!.r) > first!.r * 4e-3) return null;
    sum += c.sweep;
  }
  if (first!.t !== 'arc' || Math.abs(sum) > TAU * 1.001) return null;
  const n = pts.length;
  const k = (n > 3 && circleFrom3(pts[0]!, pts[Math.floor(n / 3)]!, pts[Math.floor((2 * n) / 3)]!)) || { c: first!.c, r: first!.r };
  const [from, to] = [angleOf(sub(pts[0]!, k.c)), angleOf(sub(pts[n - 1]!, k.c))];
  return Math.abs(sum) > TAU * 0.999 ? { ...k, a0: 0, a1: TAU } : sum > 0 ? { ...k, a0: from, a1: to } : { ...k, a0: to, a1: from };
}
