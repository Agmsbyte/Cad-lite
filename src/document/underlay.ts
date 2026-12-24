import type { Vec } from '../geometry/vec';
import type { Drawing, Transaction } from './document';
import { SCALES } from './layout';
import { imageDraft } from './pictures';
import { type Color, DEFAULT_LAYER, type Draft, type Entity, type Picture, paperUnit } from './types';

/** Warstwa podkładów. Zablokowana, żeby podkład nie przeszkadzał w rysowaniu. */
export const UNDERLAY_LAYER = 'Podkład PDF';
const UNDERLAY_COLOR = '#8c8c8c';

/** Strona PDF gotowa do wstawienia: jako linie (drafts, w milimetrach kartki) albo jako obraz. */
export interface Underlay {
  readonly name: string;
  /** Rozmiar kartki w milimetrach. */
  readonly w: number; readonly h: number;
  /** Ile jednostek rysunku ma milimetr kartki. */
  readonly factor: number;
  readonly drafts: readonly Draft[] | null;
  readonly picture?: Picture;
  readonly fade?: number;
  readonly locked: boolean;
  /** Po wstawieniu pyta o znany wymiar i dopasowuje skalę. */
  readonly calibrate: boolean;
}

/** Odcienie szarości, 45% mocy. Czerń dostaje kolor warstwy, więc całym podkładem da się sterować z panelu warstw. */
export function grayed(list: readonly Draft[]): Draft[] {
  const gray = (c: Color | null | undefined): Color | null => {
    if (!c || c === 'fg') return null;
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16)) as [number, number, number];
    const level = 0.299 * r + 0.587 * g + 0.114 * b;
    if (level < 40) return null;
    const n = Math.round(255 - (255 - level) * 0.45).toString(16).padStart(2, '0');
    return `#${n}${n}${n}`;
  };
  return list.map((d) => ({ ...d, color: gray(d.color) }));
}

const COMMON = { layer: '0', color: null, linetype: null, weight: null };

/** Kreski liczą się w milimetrach wydruku, a nie strony PDF, więc po zmianie skali podkładu trzeba je wydłużyć tak samo jak linie. */
const stretchDashes = (e: Entity, k: number): Entity => (e.linetype && Math.abs(k - 1) > 1e-6 ? { ...e, ltScale: Number(((e.ltScale ?? 1) * k).toPrecision(6)) } : e);

/** Podkład powiększony k razy: poprawia długość kresek w jego bloku. */
export function rescaleDashes(doc: Drawing, tx: Transaction, e: Entity, k: number): void {
  const def = e.type === 'insert' && e.layer === UNDERLAY_LAYER ? doc.blocks.get(e.block) : undefined;
  if (def?.entities.some((x) => x.linetype)) tx.setBlock({ ...def, entities: def.entities.map((x) => stretchDashes(x, k)) });
}

/** Wstawia stronę jako jeden obiekt z rogiem w punkcie p. */
export function placeUnderlay(doc: Drawing, tx: Transaction, u: Underlay, p: Vec): Entity {
  if (!doc.layers.has(UNDERLAY_LAYER)) tx.setLayer({ ...DEFAULT_LAYER, name: UNDERLAY_LAYER, color: UNDERLAY_COLOR, weight: 0.18, locked: u.locked });
  if (!u.drafts) return tx.add({ ...imageDraft(u.picture!, p, u.w * u.factor), v: { x: 0, y: u.h * u.factor }, ...(u.fade && { fade: u.fade }), layer: UNDERLAY_LAYER });
  let name = u.name;
  for (let n = 2; doc.blocks.has(name); n++) name = `${u.name} ${n}`;
  const dash = u.factor / paperUnit(doc.settings);
  tx.setBlock({ name, base: { x: 0, y: 0 }, entities: u.drafts.map((d) => stretchDashes({ ...COMMON, ...d, id: doc.newId() } as Entity, dash)) });
  return tx.add({ type: 'insert', block: name, p, sx: u.factor, sy: u.factor, rot: 0, layer: UNDERLAY_LAYER });
}

/** Skala z opisu na rysunku, np. „1:50”. Gdy jest ich kilka albo żadna nie jest znormalizowana, decyduje użytkownik. */
export function scaleInText(list: readonly Draft[]): number | null {
  const found = new Set<number>();
  for (const d of list) if (d.type === 'text') for (const [, n] of d.text.matchAll(/(?<![\d.,])1\s*:\s*(\d{1,5})(?![\d.,]\d|\d)/g)) if (SCALES.includes(Number(n))) found.add(Number(n));
  return found.size === 1 ? [...found][0]! : null;
}
