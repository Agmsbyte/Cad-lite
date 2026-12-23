import { DEG } from '../geometry/vec';

/** Wzory linii: długości w mm na papierze; dodatnia = kreska, ujemna = przerwa, 0 = kropka. */
export const LINETYPES: Record<string, { label: string; dashes: readonly number[] }> = {
  CONTINUOUS: { label: 'Ciągła', dashes: [] },
  DASHED: { label: 'Kreskowa', dashes: [6, -2] },
  HIDDEN: { label: 'Kreskowa gęsta', dashes: [3, -1.5] },
  CENTER: { label: 'Punktowa (osiowa)', dashes: [12, -2, 2, -2] },
  DASHDOT: { label: 'Kreska-kropka', dashes: [8, -2, 0, -2] },
  PHANTOM: { label: 'Dwupunktowa', dashes: [12, -2, 2, -2, 2, -2] },
  DOT: { label: 'Kropkowa', dashes: [0, -1.5] },
};

/** Znormalizowany szereg grubości linii (ISO 128) z kolorami końcówek rapidografów. */
export const WEIGHTS: readonly { mm: number; pen: string }[] = [
  { mm: 0.13, pen: '#7d5aa6' }, { mm: 0.18, pen: '#d0312d' }, { mm: 0.25, pen: '#c9c9c4' },
  { mm: 0.35, pen: '#efc51e' }, { mm: 0.5, pen: '#8a5a34' }, { mm: 0.7, pen: '#2f6fb5' },
  { mm: 1, pen: '#e8792b' }, { mm: 1.4, pen: '#2f8f5b' },
];

/** Rodzina równoległych linii: kąt, punkt bazowy, przesunięcie i odstęp kolejnych linii, kreski. */
export interface HatchLine { angle: number; x: number; y: number; dx: number; dy: number; dashes: readonly number[] }

/** Wymiary wzorów w mm przy skali 1. */
export const HATCHES: Record<string, { label: string; lines: readonly HatchLine[] }> = {
  SOLID: { label: 'Wypełnienie', lines: [] },
  ANSI31: { label: 'Ukośny (metal)', lines: [{ angle: 45 * DEG, x: 0, y: 0, dx: 0, dy: 3.175, dashes: [] }] },
  ANSI32: {
    label: 'Ukośny podwójny (stal)', lines: [
      { angle: 45 * DEG, x: 0, y: 0, dx: 0, dy: 9.525, dashes: [] },
      { angle: 45 * DEG, x: 4.49, y: 0, dx: 0, dy: 9.525, dashes: [] },
    ],
  },
  ANSI37: {
    label: 'Krzyżowy (izolacja)', lines: [
      { angle: 45 * DEG, x: 0, y: 0, dx: 0, dy: 3.175, dashes: [] },
      { angle: 135 * DEG, x: 0, y: 0, dx: 0, dy: 3.175, dashes: [] },
    ],
  },
  NET: {
    label: 'Siatka', lines: [
      { angle: 0, x: 0, y: 0, dx: 0, dy: 3.175, dashes: [] },
      { angle: 90 * DEG, x: 0, y: 0, dx: 0, dy: 3.175, dashes: [] },
    ],
  },
  LINE: { label: 'Linie poziome', lines: [{ angle: 0, x: 0, y: 0, dx: 0, dy: 3.175, dashes: [] }] },
  DASH: { label: 'Kreski mijankowe', lines: [{ angle: 0, x: 0, y: 0, dx: 3.175, dy: 3.175, dashes: [3.175, -3.175] }] },
  BRICK: {
    label: 'Cegła', lines: [
      { angle: 0, x: 0, y: 0, dx: 0, dy: 6.35, dashes: [] },
      { angle: 90 * DEG, x: 0, y: 0, dx: 0, dy: 12.7, dashes: [6.35, -6.35] },
      { angle: 90 * DEG, x: 6.35, y: 0, dx: 0, dy: 12.7, dashes: [-6.35, 6.35] },
    ],
  },
};
