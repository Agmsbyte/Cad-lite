import { type Frame, dot3 } from '../document/looks';
import type { Vec3 } from '../geometry/mat3d';

export interface Mesh { readonly pos: readonly number[]; readonly idx: readonly number[] }

/**
 * Wysokości, na których prosta równoległa do kierunku patrzenia przecina siatki, z numerem siatki. Wszystkie promienie
 * są równoległe, więc trójkąty leżą w kratkach na płaszczyźnie rzutu i dla punktu sprawdzamy tylko jedną kratkę.
 */
function levels(meshes: readonly Mesh[], frame: Frame): (p: Vec3) => { w: number; mesh: number }[] {
  const u: number[] = []; const v: number[] = []; const w: number[] = []; const tri: number[] = []; const owner: number[] = [];
  meshes.forEach(({ pos, idx }, k) => {
    const base = u.length;
    for (let i = 0; i < pos.length; i += 3) {
      const p = { x: pos[i]!, y: pos[i + 1]!, z: pos[i + 2]! };
      u.push(dot3(p, frame.right)); v.push(dot3(p, frame.up)); w.push(dot3(p, frame.back));
    }
    for (const i of idx) tri.push(base + i);
    for (let i = 0; i < idx.length; i += 3) owner.push(k);
  });
  let [minU, maxU, minV, maxV] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < u.length; i++) { minU = Math.min(minU, u[i]!); maxU = Math.max(maxU, u[i]!); minV = Math.min(minV, v[i]!); maxV = Math.max(maxV, v[i]!); }
  const n = Math.min(256, Math.max(1, Math.ceil(Math.sqrt(tri.length / 3))));
  const [cu, cv] = [(maxU - minU) / n || 1, (maxV - minV) / n || 1];
  // Odrobinę obok: promień trafiający dokładnie we wspólną krawędź trójkątów liczyłby się dwa razy albo wcale.
  const [du, dv] = [(maxU - minU) * 1.37e-7, (maxV - minV) * 2.11e-7];
  const cell = (x: number, lo: number, size: number) => Math.min(n - 1, Math.max(0, Math.floor((x - lo) / size)));
  const grid = new Map<number, number[]>();
  for (let t = 0; t < tri.length; t += 3) {
    const [a, b, c] = [tri[t]!, tri[t + 1]!, tri[t + 2]!];
    const area = (u[b]! - u[a]!) * (v[c]! - v[a]!) - (v[b]! - v[a]!) * (u[c]! - u[a]!);
    // Ściana widziana z krawędzi niczego nie zasłania.
    if (Math.abs(area) < 1e-12 * cu * cv) continue;
    const [i0, i1] = [cell(Math.min(u[a]!, u[b]!, u[c]!), minU, cu), cell(Math.max(u[a]!, u[b]!, u[c]!), minU, cu)];
    const [j0, j1] = [cell(Math.min(v[a]!, v[b]!, v[c]!), minV, cv), cell(Math.max(v[a]!, v[b]!, v[c]!), minV, cv)];
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = i * n + j; const l = grid.get(k); if (l) l.push(t); else grid.set(k, [t]); }
  }
  return (p) => {
    const [x, y] = [dot3(p, frame.right) + du, dot3(p, frame.up) + dv];
    if (x < minU || x > maxU || y < minV || y > maxV) return [];
    return (grid.get(cell(x, minU, cu) * n + cell(y, minV, cv)) ?? []).flatMap((t) => {
      const [a, b, c] = [tri[t]!, tri[t + 1]!, tri[t + 2]!];
      const area = (u[b]! - u[a]!) * (v[c]! - v[a]!) - (v[b]! - v[a]!) * (u[c]! - u[a]!);
      const kb = ((x - u[a]!) * (v[c]! - v[a]!) - (y - v[a]!) * (u[c]! - u[a]!)) / area;
      const kc = ((u[b]! - u[a]!) * (y - v[a]!) - (v[b]! - v[a]!) * (x - u[a]!)) / area;
      return kb < 0 || kc < 0 || kb + kc > 1 ? [] : [{ w: w[a]! + (w[b]! - w[a]!) * kb + (w[c]! - w[a]!) * kc, mesh: owner[t / 3]! }];
    });
  };
}

/** Czy między punktem a patrzącym jest materiał? Na przekroju liczy się tylko to, co leży za jego płaszczyzną, a siatki z listy uncut całe. */
export function coverOf(meshes: readonly Mesh[], frame: Frame, level = Infinity, uncut: ReadonlySet<number> = new Set()): (p: Vec3) => boolean {
  const at = levels(meshes, frame);
  return (p) => {
    const z = dot3(p, frame.back);
    const all = z >= level && !uncut.size ? [] : at(p).filter((c) => c.w > z);
    if (uncut.size && all.some((c) => uncut.has(c.mesh))) return true;
    if (z >= level) return false;
    const over = uncut.size ? all.filter((c) => !uncut.has(c.mesh)) : all;
    if (over.some((c) => c.w < level)) return true;
    // Nieparzysta liczba ścian nad płaszczyzną przekroju: w tym miejscu przecina ona materiał.
    const odd = new Set<number>();
    for (const c of over) if (!odd.delete(c.mesh)) odd.add(c.mesh);
    return level < Infinity && odd.size > 0;
  };
}

// Kierunek ukośny do wszystkiego, co zwykle bywa w częściach, żeby promień nie ślizgał się po ścianach.
const SKEW: Frame = (() => {
  const l = Math.hypot(0.37139, 0.58714, 0.71922);
  const back = { x: 0.37139 / l, y: 0.58714 / l, z: 0.71922 / l };
  const k = Math.hypot(back.x, back.y);
  const right = { x: -back.y / k, y: back.x / k, z: 0 };
  return { back, right, up: { x: back.y * right.z - back.z * right.y, y: back.z * right.x - back.x * right.z, z: back.x * right.y - back.y * right.x } };
})();

/** Czy punkt leży w materiale? */
export function materialOf(mesh: Mesh): (p: Vec3) => boolean {
  const at = levels([mesh], SKEW);
  return (p) => { const z = dot3(p, SKEW.back); return at(p).filter((c) => c.w > z).length % 2 === 1; };
}
