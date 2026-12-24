import type { Shape } from '../src/document/types';

/** Prostopadłościan jako siatka, bez silnika: szybki obiekt do testów dokumentu. */
export function boxShape(w: number, d: number, h: number): Shape {
  const c = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]] as const;
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  return {
    brep: `box ${w} ${d} ${h}`, volume: w * d * h, area: 2 * (w * d + d * h + w * h),
    pos: faces.flatMap((f) => f.flatMap((i) => [...c[i]!])),
    idx: faces.flatMap((_, k) => [0, 1, 2, 0, 2, 3].map((i) => k * 4 + i)),
    edges: edges.map(([a, b]) => [...c[a!]!, ...c[b!]!]),
  };
}

/** Walec o osi z; n boków. */
export function cylinderShape(r: number, h: number, n = 48): Shape {
  const ring = (z: number) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), z]);
  const [low, top] = [ring(0), ring(h)];
  const idx: number[] = [];
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(i, j, n + j, i, n + j, n + i); }
  for (let i = 1; i < n - 1; i++) idx.push(2 * n, 2 * n + i + 1, 2 * n + i, 3 * n, 3 * n + i, 3 * n + i + 1);
  return { pos: [...low, ...top, ...low, ...top].flat(), idx, edges: [low, top].map((l) => [...l, l[0]!].flat()) };
}
