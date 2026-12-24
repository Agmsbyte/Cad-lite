import { type BlockDef, DEFAULT_LAYER, DEFAULT_SETTINGS, type Entity, type Layer, type Linetype, type Settings, type Shape, type Sheet } from '../document/types';
import { settled } from '../document/blockEdit';
import type { Drawing } from '../document/document';

/** Format własny: JSON z numerem wersji. Każda zmiana struktury podnosi VERSION i dopisuje migrację. */
export const MAGIC = 'cad-lite';
/** Program nazywał się wcześniej Kreska; jego pliki mają tę samą budowę i nadal się otwierają. */
const OLD_MAGIC = 'kreska';
export const VERSION = 3;
/** Rysunek bez brył zapisuje się w poprzedniej wersji, żeby otwierał się też w starszym programie. */
const FLAT_VERSION = 2;
export const EXTENSION = '.cadlite';

export interface DrawingData { settings: Settings; layers: Layer[]; blocks: BlockDef[]; entities: Entity[]; layouts: Sheet[]; linetypes: Linetype[] }

type Raw = Record<string, unknown>;
/** migrations[n] zamienia dane w wersji n na wersję n + 1. */
const migrations: Record<number, (raw: Raw) => Raw> = {
  // Wersja 2 dodała arkusze.
  1: (raw) => ({ ...raw, layouts: [] }),
  // Wersja 3 dodała bryły i wspólną listę ich kształtów.
  2: (raw) => raw,
};

export function snapshot(doc: Drawing): DrawingData {
  return { settings: doc.modelSettings, layers: [...doc.layers.values()], linetypes: [...doc.linetypes.values()], ...settled(doc) };
}

export function save(doc: Drawing): string {
  const data = snapshot(doc);
  // Kopie bryły mają wspólny kształt, więc plik zapisuje go raz, a bryły podają jego numer.
  const shapes = new Map<Shape, number>();
  const pack = (list: readonly Entity[]) => list.map((e) => {
    if (e.type !== 'solid') return e;
    if (!shapes.has(e.shape)) shapes.set(e.shape, shapes.size);
    return { ...e, shape: shapes.get(e.shape)! };
  });
  const packed = {
    ...data, blocks: data.blocks.map((b) => ({ ...b, entities: pack(b.entities) })),
    entities: pack(data.entities), layouts: data.layouts.map((l) => ({ ...l, entities: pack(l.entities) })),
  };
  return JSON.stringify(shapes.size ? { format: MAGIC, version: VERSION, ...packed, shapes: [...shapes.keys()] } : { format: MAGIC, version: FLAT_VERSION, ...data });
}

export function parse(text: string): DrawingData {
  let raw: Raw;
  try { raw = JSON.parse(text) as Raw; } catch { throw new Error('Plik jest uszkodzony: to nie jest poprawny JSON'); }
  if (raw?.['format'] !== MAGIC && raw?.['format'] !== OLD_MAGIC) throw new Error('To nie jest rysunek programu Cad-lite');
  let version = Number(raw['version']);
  if (!(version >= 1)) throw new Error('Plik nie ma numeru wersji');
  if (version > VERSION) throw new Error(`Plik zapisano w nowszej wersji formatu (${version}). Zaktualizuj program`);
  for (; version < VERSION; version++) raw = migrations[version]!(raw);

  const list = (key: string): Raw[] => (Array.isArray(raw[key]) ? (raw[key] as Raw[]) : []);
  const shapes = (list('shapes') as unknown[]).map((s) => (isShape(s) ? s : null));
  const unpack = (items: unknown): unknown[] => (items as Raw[]).map((e) => (e?.['type'] === 'solid' ? { ...e, shape: shapes[e['shape'] as number] ?? null } : e));
  const entities = unpack(list('entities')).filter(isEntity);
  const dropped = list('entities').length - entities.length;
  if (dropped) console.warn(`Pominięto uszkodzone obiekty: ${dropped}`);
  return {
    settings: { ...DEFAULT_SETTINGS, ...(raw['settings'] as Partial<Settings> | undefined) },
    layers: list('layers').filter((l) => typeof l['name'] === 'string').map((l) => ({ ...DEFAULT_LAYER, ...l }) as Layer),
    blocks: list('blocks').filter((b) => typeof b['name'] === 'string' && Array.isArray(b['entities']) && isVec(b['base']))
      .map((b) => ({ ...b, entities: unpack(b['entities']).filter(isEntity) }) as unknown as BlockDef),
    entities,
    linetypes: list('linetypes').filter((t) => typeof t['name'] === 'string' && typeof t['label'] === 'string' && Array.isArray(t['dashes']) && (t['dashes'] as unknown[]).every(num)) as unknown as Linetype[],
    layouts: list('layouts').filter(isLayout).map((l) => ({ ...l, entities: unpack(l['entities']).filter(isEntity) }) as unknown as Sheet),
  };
}

const isLayout = (l: Raw): boolean => num(l['id']) && (l['id'] as number) > 0 && num(l['order']) && (l['width'] as number) > 0 && (l['height'] as number) > 0
  && ['name', 'title', 'author', 'date'].every((k) => typeof l[k] === 'string') && typeof l['frame'] === 'boolean' && Array.isArray(l['entities']);

const num = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
const isVec = (x: unknown): boolean => !!x && num((x as Raw)['x']) && num((x as Raw)['y']);
const isPath = (x: unknown): boolean => !!x && Array.isArray((x as Raw)['pts']) && ((x as Raw)['pts'] as unknown[]).length > 0 && ((x as Raw)['pts'] as Raw[]).every((p) => isVec(p) && (p['wide'] === undefined || (Array.isArray(p['wide']) && p['wide'].length === 2 && p['wide'].every(num))));

/** Siatka z numerem wierzchołka spoza zakresu zawiesiłaby kartę graficzną, więc sprawdzamy ją całą. */
function isShape(x: unknown): x is Shape {
  const s = x as Raw;
  const points = (a: unknown, min: number): boolean => Array.isArray(a) && a.length >= min && a.length % 3 === 0 && a.every(num);
  if (!s || !points(s['pos'], 9) || !points(s['idx'], 3) || !Array.isArray(s['edges'])) return false;
  const n = (s['pos'] as number[]).length / 3;
  return (s['idx'] as number[]).every((i) => Number.isInteger(i) && i >= 0 && i < n) && (s['edges'] as unknown[]).every((e) => points(e, 6))
    && (s['brep'] === undefined || typeof s['brep'] === 'string') && ['volume', 'area'].every((k) => s[k] === undefined || num(s[k]));
}

/** Wymagane pola każdego typu. Plik z zewnątrz nie może wprowadzić do modelu NaN ani braków. */
const SHAPE: Record<Entity['type'], (e: Raw) => boolean> = {
  solid: (e) => !!e['shape'] && typeof e['shape'] === 'object' && Array.isArray(e['m']) && e['m'].length === 12 && e['m'].every(num),
  line: (e) => isVec(e['a']) && isVec(e['b']),
  polyline: isPath,
  circle: (e) => isVec(e['c']) && num(e['r']),
  arc: (e) => isVec(e['c']) && num(e['r']) && num(e['a0']) && num(e['a1']),
  ellipse: (e) => isVec(e['c']) && isVec(e['major']) && num(e['ratio']) && num(e['t0']) && num(e['t1']),
  point: (e) => isVec(e['p']),
  text: (e) => isVec(e['p']) && typeof e['text'] === 'string' && num(e['h']) && num(e['rot']),
  hatch: (e) => (e['assoc'] === undefined || (Array.isArray(e['assoc']) && (e['assoc'] as unknown[]).every(num))) && Array.isArray(e['loops']) && (e['loops'] as unknown[]).every(isPath) && num(e['scale']) && num(e['angle']) && typeof e['pattern'] === 'string'
    && (e['lines'] === undefined || (Array.isArray(e['lines']) && (e['lines'] as Raw[]).every((l) => ['angle', 'x', 'y', 'dx', 'dy'].every((k) => num(l?.[k])) && (l['dy'] as number) > 0 && Array.isArray(l['dashes']) && (l['dashes'] as unknown[]).every(num)))),
  dim: (e) => isVec(e['a']) && isVec(e['b']) && isVec(e['at']) && ['linear', 'aligned', 'radius', 'diameter', 'angular'].includes(e['kind'] as string),
  insert: (e) => isVec(e['p']) && typeof e['block'] === 'string' && num(e['sx']) && num(e['sy']) && num(e['rot']),
  viewport: (e) => isVec(e['p']) && isVec(e['center']) && ['w', 'h', 'scale'].every((k) => num(e[k]) && (e[k] as number) > 0) && Array.isArray(e['hidden']) && typeof e['border'] === 'boolean',
};

export function isEntity(x: unknown): x is Entity {
  const e = x as Raw;
  // Pola opcjonalne: jeśli są, muszą być dodatnimi liczbami.
  const extra = !!e && ['width', 'size', 'factor', 'ltScale'].every((k) => e[k] === undefined || (num(e[k]) && (e[k] as number) > 0));
  return extra && num(e['id']) && typeof e['layer'] === 'string' && Object.hasOwn(SHAPE, e['type'] as string) && SHAPE[e['type'] as Entity['type']](e);
}
