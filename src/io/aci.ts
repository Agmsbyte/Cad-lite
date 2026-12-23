/** Paleta AutoCAD Color Index: 1–9 stałe, 10–249 z odcienia i jasności, 250–255 szarości. */
const BASE = ['', '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', 'fg', '#808080', '#c0c0c0'];
const GRAY = [51, 80, 105, 130, 190, 255];
const VALUE = [255, 189, 129, 104, 79];

const hex = (r: number, g: number, b: number): string => `#${[r, g, b].map((n) => Math.floor(n).toString(16).padStart(2, '0')).join('')}`;

export function aciToColor(i: number): string {
  if (i >= 1 && i <= 9) return BASE[i]!;
  if (i >= 250 && i <= 255) { const g = GRAY[i - 250]!; return hex(g, g, g); }
  if (i < 10 || i > 249) return 'fg';
  const h = (Math.floor(i / 10) - 1) / 4;
  const v = VALUE[Math.floor((i % 10) / 2)]!;
  const x = 1 - Math.abs((h % 2) - 1);
  const rgb = [[1, x, 0], [x, 1, 0], [0, 1, x], [0, x, 1], [x, 0, 1], [1, 0, x]][Math.floor(h)]!;
  const low = i % 2 ? 0.5 : 0;
  return hex(...(rgb.map((c) => (low + c * (1 - low)) * v) as [number, number, number]));
}

const parts = (c: string): [number, number, number] => [1, 3, 5].map((k) => Number.parseInt(c.slice(k, k + 2), 16)) as [number, number, number];

/** Najbliższy indeks dla programów, które nie czytają koloru 24-bitowego. */
export function colorToAci(c: string): number {
  if (c === 'fg') return 7;
  const [r, g, b] = parts(c);
  let best = 7;
  let near = Infinity;
  for (let i = 1; i < 256; i++) {
    if (i === 7) continue;
    const [x, y, z] = parts(aciToColor(i));
    const d = (r - x) ** 2 + (g - y) ** 2 + (b - z) ** 2;
    if (d < near) { near = d; best = i; }
  }
  return best;
}
