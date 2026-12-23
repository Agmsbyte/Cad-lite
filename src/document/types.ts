import type { Path } from '../geometry/curves';
import type { Vec } from '../geometry/vec';

/** Trwały identyfikator obiektu, niezależny od miejsca w pamięci. */
export type EntityId = number;

/** null = „jak warstwa”; 'fg' = czarny na jasnym tle, biały na ciemnym (kolor 7 w DXF). */
export type Color = string;

interface Common {
  readonly id: EntityId;
  readonly layer: string;
  readonly color: Color | null;
  readonly linetype: string | null;
  /** Grubość w milimetrach na papierze. */
  readonly weight: number | null;
}

export interface LineEnt extends Common { readonly type: 'line'; readonly a: Vec; readonly b: Vec }
export interface PolylineEnt extends Common, Path { readonly type: 'polyline' }
export interface CircleEnt extends Common { readonly type: 'circle'; readonly c: Vec; readonly r: number }
/** Łuk zawsze od a0 do a1 przeciwnie do ruchu wskazówek. */
export interface ArcEnt extends Common { readonly type: 'arc'; readonly c: Vec; readonly r: number; readonly a0: number; readonly a1: number }
export interface EllipseEnt extends Common {
  readonly type: 'ellipse'; readonly c: Vec;
  /** Wektor od środka do końca dłuższej półosi. */
  readonly major: Vec; readonly ratio: number;
  readonly t0: number; readonly t1: number;
}
export interface PointEnt extends Common { readonly type: 'point'; readonly p: Vec }
export type HAlign = 'left' | 'center' | 'right';
export type VAlign = 'base' | 'middle' | 'top';
export interface TextEnt extends Common {
  readonly type: 'text'; readonly p: Vec; readonly text: string;
  readonly h: number; readonly rot: number; readonly ha: HAlign; readonly va: VAlign;
}
export interface HatchEnt extends Common {
  readonly type: 'hatch'; readonly loops: readonly Path[];
  readonly pattern: string; readonly scale: number; readonly angle: number;
}
export type DimKind = 'linear' | 'aligned' | 'radius' | 'diameter' | 'angular';
/**
 * linear/aligned: a, b = punkty mierzone, at = położenie linii wymiarowej, angle = kierunek pomiaru (linear).
 * radius/diameter: a = środek, b = punkt na okręgu, at = położenie tekstu.
 * angular: c = wierzchołek, a, b = punkty na ramionach, at = punkt na łuku wymiarowym.
 */
export interface DimEnt extends Common {
  readonly type: 'dim'; readonly kind: DimKind;
  readonly a: Vec; readonly b: Vec; readonly at: Vec;
  readonly c?: Vec; readonly angle?: number;
  /** Tekst zamiast zmierzonej wartości; <> wstawia pomiar. */
  readonly text?: string;
}
export interface InsertEnt extends Common {
  readonly type: 'insert'; readonly block: string; readonly p: Vec;
  readonly sx: number; readonly sy: number; readonly rot: number;
}

export type Entity =
  | LineEnt | PolylineEnt | CircleEnt | ArcEnt | EllipseEnt | PointEnt
  | TextEnt | HatchEnt | DimEnt | InsertEnt;
export type EntityType = Entity['type'];

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** Obiekt bez identyfikatora; właściwości wspólne są opcjonalne i domyślnie bieżące. */
export type Draft = DistributiveOmit<Entity, keyof Common> & Partial<Omit<Common, 'id'>>;

export interface Layer {
  readonly name: string; readonly color: Color; readonly linetype: string; readonly weight: number;
  readonly visible: boolean; readonly locked: boolean; readonly print: boolean;
}

export interface BlockDef { readonly name: string; readonly base: Vec; readonly entities: readonly Entity[] }

export type Units = 'mm' | 'cm' | 'm';

export interface Settings {
  readonly units: Units;
  readonly currentLayer: string;
  /** Mianownik skali opisu: 50 oznacza rysunek 1:50. Od niej zależą wymiary i wzory linii. */
  readonly annoScale: number;
  /** Wysokość tekstu i strzałek wymiarowych w mm na papierze. */
  readonly dimText: number; readonly dimArrow: number;
  readonly decimals: number;
}

export const DEFAULT_LAYER: Layer = {
  name: '0', color: 'fg', linetype: 'CONTINUOUS', weight: 0.25, visible: true, locked: false, print: true,
};

export const DEFAULT_SETTINGS: Settings = {
  units: 'mm', currentLayer: '0', annoScale: 1, dimText: 3.5, dimArrow: 3, decimals: 1,
};

/** Ile milimetrów ma jednostka rysunku. */
export const UNIT_MM: Record<Units, number> = { mm: 1, cm: 10, m: 1000 };

/** Milimetr na papierze wyrażony w jednostkach rysunku. */
export const paperUnit = (s: Settings): number => s.annoScale / UNIT_MM[s.units];
