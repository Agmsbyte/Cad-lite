import type { Color } from '../document/types';

const channels = (c: string): [number, number, number] => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16)) as [number, number, number];

function luminance(rgb: readonly number[]): number {
  const [r, g, b] = rgb.map((n) => { const s = n / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** Pole widać już przy małej różnicy jasności; cienka linia potrzebuje trzykrotnej. */
export const AREA_CONTRAST = 1.2;

/** Kolor obiektu, który podczas edycji bloku jest tylko tłem. */
export function faded(color: string, bg: string): string {
  const [a, b] = [channels(color), channels(bg)];
  return `#${a.map((n, i) => Math.round(n * 0.28 + b[i]! * 0.72).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Kolor do pokazania na danym tle. Zapisany kolor się nie zmienia, ale żółty na białej kartce
 * albo granatowy na ciemnej są przyciemniane lub rozjaśniane tylko tyle, żeby było je widać.
 */
export function legible(color: Color, bg: string, fg: string, min = 3): string {
  if (color === 'fg') return fg;
  const back = luminance(channels(bg));
  const rgb = channels(color);
  const goal = back > 0.4 ? 0 : 255;
  for (let k = 0; k <= 1; k += 0.08) {
    const mix = rgb.map((n) => Math.round(n + (goal - n) * k));
    if (contrast(luminance(mix), back) >= min) return `#${mix.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  }
  return fg;
}
