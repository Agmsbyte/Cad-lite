import type { SolidEnt } from '../document/types';
import { apply3, det3 } from '../geometry/mat3d';

/** Binarny STL w milimetrach. toMm: ile milimetrów ma jednostka rysunku. */
export function writeStl(solids: readonly SolidEnt[], toMm: number): Uint8Array {
  const count = solids.reduce((n, e) => n + e.shape.idx.length / 3, 0);
  const out = new DataView(new ArrayBuffer(84 + count * 50));
  [...'Cad-lite, milimetry'].forEach((c, i) => out.setUint8(i, c.charCodeAt(0)));
  out.setUint32(80, count, true);
  let at = 84;
  for (const e of solids) {
    const { pos, idx } = e.shape;
    // Lustro odwraca kolejność wierzchołków, a z niej drukarka wnioskuje, gdzie jest wnętrze.
    const order = det3(e.m) < 0 ? [0, 2, 1] : [0, 1, 2];
    for (let i = 0; i < idx.length; i += 3) {
      const [a, b, c] = order.map((k) => { const j = idx[i + k]! * 3; const p = apply3(e.m, pos[j]!, pos[j + 1]!, pos[j + 2]!); return [p.x * toMm, p.y * toMm, p.z * toMm] as const; }) as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
      const [u, w] = [b.map((x, k) => x - a[k]!), c.map((x, k) => x - a[k]!)] as [number[], number[]];
      const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
      const l = Math.hypot(...n) || 1;
      for (const x of [...n.map((v) => v / l), ...a, ...b, ...c]) { out.setFloat32(at, x, true); at += 4; }
      at += 2;
    }
  }
  return new Uint8Array(out.buffer);
}
