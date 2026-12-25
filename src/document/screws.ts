/**
 * Gwinty metryczne i otwory pod śruby, w milimetrach. Skoki: ISO 261, wiertła pod gwint: ISO 2306, otwory przelotowe: ISO 273,
 * pogłębienia walcowe pod łeb z gniazdem (ISO 4762): DIN 974-1, stożkowe 90° pod łeb wpuszczany (ISO 10642).
 */
export interface Screw {
  readonly name: string; readonly d: number; readonly pitch: number; readonly drill: number;
  /** Otwór przelotowy: dokładny, średni i zgrubny. */
  readonly clear: readonly [number, number, number];
  /** Pogłębienie walcowe: średnica i głębokość. */
  readonly bore?: readonly [number, number];
  /** Średnica pogłębienia stożkowego 90°. */
  readonly sink?: number;
}

const row = (d: number, pitch: number, drill: number, clear: readonly [number, number, number], bore?: readonly [number, number], sink?: number): Screw =>
  ({ name: `M${String(d).replace('.', ',')}`, d, pitch, drill, clear, ...(bore && { bore }), ...(sink && { sink }) });

export const SCREWS: readonly Screw[] = [
  row(2, 0.4, 1.6, [2.2, 2.4, 2.6], [4.3, 2.1], 4.7), row(2.5, 0.45, 2.05, [2.7, 2.9, 3.1], [5, 3], 5.9), row(3, 0.5, 2.5, [3.2, 3.4, 3.6], [6.5, 3.4], 6.7),
  row(4, 0.7, 3.3, [4.3, 4.5, 4.8], [8, 4.4], 9), row(5, 0.8, 4.2, [5.3, 5.5, 5.8], [10, 5.4], 11.2), row(6, 1, 5, [6.4, 6.6, 7], [11, 6.4], 13.4),
  row(8, 1.25, 6.8, [8.4, 9, 10], [15, 8.6], 17.9), row(10, 1.5, 8.5, [10.5, 11, 12], [18, 10.6], 22.4), row(12, 1.75, 10.2, [13, 13.5, 14.5], [20, 12.6], 26.9),
  row(14, 2, 12, [15, 15.5, 16.5], [24, 14.6], 30.8), row(16, 2, 14, [17, 17.5, 18.5], [26, 16.6], 33.6), row(18, 2.5, 15.5, [19, 20, 21], [30, 18.6]),
  row(20, 2.5, 17.5, [21, 22, 24], [33, 20.6], 40.3), row(22, 2.5, 19.5, [23, 24, 26], [36, 22.8]), row(24, 3, 21, [25, 26, 28], [40, 24.8]),
  row(27, 3, 24, [28, 30, 32]), row(30, 3.5, 26.5, [31, 33, 35], [50, 31]), row(33, 3.5, 29.5, [34, 36, 38], [54, 34]), row(36, 4, 32, [37, 39, 42], [58, 37]),
];

/** Gwinty drobnozwojne: średnica, skok i wiertło. */
const FINE: readonly (readonly [number, number, number])[] = [
  [8, 1, 7], [10, 1, 9], [10, 1.25, 8.8], [12, 1.25, 10.8], [12, 1.5, 10.5], [14, 1.5, 12.5], [16, 1.5, 14.5], [18, 1.5, 16.5], [20, 1.5, 18.5], [22, 1.5, 20.5], [24, 2, 22], [27, 2, 25], [30, 2, 28], [33, 2, 31], [36, 3, 33],
];

export interface ThreadSize { readonly name: string; readonly d: number; readonly pitch: number; readonly drill: number; readonly fine: boolean }
export const THREADS: readonly ThreadSize[] = [
  ...SCREWS.map(({ name, d, pitch, drill }) => ({ name, d, pitch, drill, fine: false })),
  ...FINE.map(([d, pitch, drill]) => ({ name: `M${d}×${String(pitch).replace('.', ',')}`, d, pitch, drill, fine: true })),
].sort((a, b) => a.d - b.d || b.pitch - a.pitch);

/** Średnica rdzenia rysowana cienką linią na gwincie zewnętrznym. */
export const coreOf = (t: { d: number; pitch: number }): number => t.d - 1.0825 * t.pitch;
/** Otwór nieprzelotowy wierci się głębiej niż gwint: o pięć skoków na wyjście gwintownika. */
export const drillDepth = (length: number, pitch: number): number => Math.ceil(length + 5 * pitch);

/** Gwint na wałku o tej średnicy; dopuszcza toczenie z drobną odchyłką. */
export const threadsFor = (diameter: number, inner: boolean): ThreadSize[] => THREADS.filter((t) => Math.abs((inner ? t.drill : t.d) - diameter) < Math.max(0.12, t.d * 0.01));
