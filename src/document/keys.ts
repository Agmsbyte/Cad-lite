/** Wpusty pryzmatyczne według ISO 773 (PN-M-85005, DIN 6885-1); wymiary w milimetrach. */
export interface Key {
  /** Średnice wałka: powyżej over, do to włącznie. */
  readonly over: number; readonly to: number;
  /** Szerokość i wysokość wpustu. */
  readonly b: number; readonly h: number;
  /** Głębokość rowka w wałku i w piaście. */
  readonly t1: number; readonly t2: number;
}
export const KEYS: readonly Key[] = ([
  [6, 8, 2, 2, 1.2, 1], [8, 10, 3, 3, 1.8, 1.4], [10, 12, 4, 4, 2.5, 1.8], [12, 17, 5, 5, 3, 2.3], [17, 22, 6, 6, 3.5, 2.8], [22, 30, 8, 7, 4, 3.3],
  [30, 38, 10, 8, 5, 3.3], [38, 44, 12, 8, 5, 3.3], [44, 50, 14, 9, 5.5, 3.8], [50, 58, 16, 10, 6, 4.3], [58, 65, 18, 11, 7, 4.4], [65, 75, 20, 12, 7.5, 4.9],
  [75, 85, 22, 14, 9, 5.4], [85, 95, 25, 14, 9, 5.4], [95, 110, 28, 16, 10, 6.4], [110, 130, 32, 18, 11, 7.4],
] as const).map(([over, to, b, h, t1, t2]) => ({ over, to, b, h, t1, t2 }));

/** Znormalizowane długości wpustów. */
export const KEY_LENGTHS: readonly number[] = [6, 8, 10, 12, 14, 16, 18, 20, 22, 25, 28, 32, 36, 40, 45, 50, 56, 63, 70, 80, 90, 100, 110, 125, 140, 160, 180, 200];

/** Wpust do wałka albo otworu o średnicy d; null poza zakresem normy. */
export const keyFor = (d: number): Key | null => KEYS.find((k) => d > k.over + 1e-6 && d <= k.to + 1e-6) ?? null;

/** O ile narzędzie do rowka w piaście musi wejść w sam otwór o promieniu r, żeby rowek szerokości b był pełny do jego ściany. */
export const hubLap = (r: number, b: number): number => r - Math.sqrt(Math.max(0, r * r - (b * b) / 4)) + r * 0.02;
