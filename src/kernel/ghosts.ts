import { type Frame, dot3 } from '../document/looks';
import { type Curve, lengthOf, pointAt, subCurve, tangentAt } from '../geometry/curves';
import type { Vec3 } from '../geometry/mat3d';
import { type Vec, dist, norm, perp } from '../geometry/vec';

/**
 * Silnik gubi się przy krzywych, w których otwór przecina powierzchnię walca: wylot z tyłu wałka potrafi wyjść jako widoczny.
 * Dlatego każdą widoczną krawędź sprawdzamy jeszcze na siatce. Zmieniamy zdanie silnika tylko wtedy, gdy materiał wyraźnie
 * zasłania wszystkie krawędzie bryły, które rzutują się w to miejsce; w razie wątpliwości zostaje jego wynik.
 */
export function withoutGhosts(visible: readonly Curve[], edges: readonly (readonly number[])[], covered: (p: Vec3) => boolean, frame: Frame, sag: number): { visible: Curve[]; hidden: Curve[] } {
  // Krawędzie jako łamane na płaszczyźnie rzutu, z głębokością w, ułożone w kratkach.
  const pts: number[] = [];
  const links: number[] = [];
  for (const line of edges) for (let i = 0; i < line.length; i += 3) {
    const p = { x: line[i]!, y: line[i + 1]!, z: line[i + 2]! };
    if (i) links.push(pts.length / 3 - 1);
    pts.push(dot3(p, frame.right), dot3(p, frame.up), dot3(p, frame.back));
  }
  let [minU, maxU, minV, maxV] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < pts.length; i += 3) { minU = Math.min(minU, pts[i]!); maxU = Math.max(maxU, pts[i]!); minV = Math.min(minV, pts[i + 1]!); maxV = Math.max(maxV, pts[i + 1]!); }
  const size = Math.max(maxU - minU, maxV - minV);
  if (!(size > 0)) return { visible: [...visible], hidden: [] };
  // Łamana odbiega od krawędzi najwyżej o strzałkę siatki.
  const [near, deep] = [2 * sag, 4 * sag];
  const cell = Math.max(size / 96, near * 2);
  const spot = (x: number, lo: number) => Math.floor((x - lo) / cell);
  const grid = new Map<number, number[]>();
  for (const k of links) {
    const [a, b] = [k * 3, k * 3 + 3];
    const [i0, i1] = [spot(Math.min(pts[a]!, pts[b]!) - near, minU), spot(Math.max(pts[a]!, pts[b]!) + near, minU)];
    const [j0, j1] = [spot(Math.min(pts[a + 1]!, pts[b + 1]!) - near, minV), spot(Math.max(pts[a + 1]!, pts[b + 1]!) + near, minV)];
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const id = i * 4096 + j; const l = grid.get(id); if (l) l.push(k); else grid.set(id, [k]); }
  }
  /** Głębokości krawędzi, które rzutują się w punkt p. */
  const depths = (p: Vec): number[] => (grid.get(spot(p.x, minU) * 4096 + spot(p.y, minV)) ?? []).flatMap((k) => {
    const [a, b] = [k * 3, k * 3 + 3];
    const [du, dv] = [pts[b]! - pts[a]!, pts[b + 1]! - pts[a + 1]!];
    const l = du * du + dv * dv;
    const t = l > 0 ? Math.min(1, Math.max(0, ((p.x - pts[a]!) * du + (p.y - pts[a + 1]!) * dv) / l)) : 0;
    if (Math.hypot(pts[a]! + du * t - p.x, pts[a + 1]! + dv * t - p.y) > near) return [];
    // Krawędź widziana z końca ma w jednym miejscu wszystkie głębokości; liczy się ta najbliżej patrzącego.
    return [l > near * near ? pts[a + 2]! + (pts[b + 2]! - pts[a + 2]!) * t : Math.max(pts[a + 2]!, pts[b + 2]!)];
  });
  const at = (p: Vec, w: number): Vec3 => ({
    x: frame.right.x * p.x + frame.up.x * p.y + frame.back.x * w, y: frame.right.y * p.x + frame.up.y * p.y + frame.back.y * w, z: frame.right.z * p.x + frame.up.z * p.y + frame.back.z * w,
  });
  /** Zasłonięte jest dopiero to, co zasłania się razem z najbliższym otoczeniem z obu stron kreski. */
  const buried = (c: Curve, t: number): boolean => {
    const p = pointAt(c, t);
    const list = depths(p);
    if (!list.length) return false;
    const n = perp(norm(tangentAt(c, t)));
    const w = Math.max(...list) + deep;
    return [0, near, -near].every((k) => covered(at({ x: p.x + n.x * k, y: p.y + n.y * k }, w)));
  };

  const out = { visible: [] as Curve[], hidden: [] as Curve[] };
  for (const c of visible) {
    const long = lengthOf(c);
    const n = Math.min(64, Math.max(1, Math.ceil(long / (size / 120))));
    const marks = Array.from({ length: n }, (_, i) => buried(c, (i + 0.5) / n));
    if (marks.every((m) => m === marks[0])) { (marks[0] ? out.hidden : out.visible).push(c); continue; }
    let from = 0;
    marks.forEach((m, i) => {
      if (i + 1 < n && marks[i + 1] === m) return;
      let [t0, t1] = [(i + 0.5) / n, i + 1 < n ? (i + 1.5) / n : 1];
      if (i + 1 < n) for (let k = 0; k < 24; k++) { const mid = (t0 + t1) / 2; if (buried(c, mid) === m) t0 = mid; else t1 = mid; }
      const piece = subCurve(c, from, t1);
      if (dist(pointAt(c, from), pointAt(c, t1)) > 1e-9 || lengthOf(piece) > 1e-9) (m ? out.hidden : out.visible).push(piece);
      from = t1;
    });
  }
  return out;
}
