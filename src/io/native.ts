import { stripsOf } from '../document/steps';
import { type BlockDef, DEFAULT_LAYER, DEFAULT_SETTINGS, type Entity, type Section, type Layer, type Linetype, type Settings, type Shape, type Sheet, type EntityId, type Projection, type ViewEnt, type Picture } from '../document/types';
import { settled } from '../document/blockEdit';
import { LOOKS } from '../document/looks';
import { GEO } from '../document/gtol';
import { isFit } from '../document/tolerance';
import type { Drawing } from '../document/document';

/** Format własny: JSON z numerem wersji. Każda zmiana struktury podnosi VERSION i dopisuje migrację. */
export const MAGIC = 'cad-lite';
/** Program nazywał się wcześniej Kreska; jego pliki mają tę samą budowę i nadal się otwierają. */
const OLD_MAGIC = 'kreska';
export const VERSION = 26;
/** Wydanie obliczeń rzutu. Linie zapisane przez starsze widać do czasu przeliczenia; 1: krawędzie sprawdzane na siatce. */
const DRAWN = 2;
/** Rysunek bez nowszych obiektów zapisuje się w starszej wersji, żeby otwierał się też w starszym programie. */
const [FLAT_VERSION, SOLID_VERSION, VIEW_VERSION, PICTURE_VERSION, NOTE_VERSION, PARTS_VERSION, FINISH_VERSION, FRAME_VERSION, DETAIL_VERSION, HOLE_VERSION, BREAK_VERSION, TABLE_VERSION, HALF_VERSION, PATTERN_VERSION, CUTOUT_VERSION, POCKET_VERSION, PROFILE_VERSION, SHAPE_VERSION, STEPS_VERSION, BOSS_VERSION, STILL_VERSION, RIB_VERSION, SHELL_VERSION, LID_VERSION] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25];
export const EXTENSION = '.cadlite';

export interface DrawingData { settings: Settings; layers: Layer[]; blocks: BlockDef[]; entities: Entity[]; layouts: Sheet[]; linetypes: Linetype[]; projections?: [EntityId, Projection, true?][] }

type Raw = Record<string, unknown>;
/** migrations[n] zamienia dane w wersji n na wersję n + 1. */
const migrations: Record<number, (raw: Raw) => Raw> = {
  // Wersja 2 dodała arkusze.
  1: (raw) => ({ ...raw, layouts: [] }),
  // Wersja 3 dodała bryły i wspólną listę ich kształtów.
  2: (raw) => raw,
  // Wersja 4 dodała rzuty brył na arkuszach.
  3: (raw) => raw,
  // Wersja 5 dodała obrazy.
  4: (raw) => raw,
  // Wersja 6 dodała odnośniki.
  5: (raw) => raw,
  // Wersja 7 dodała wykaz części.
  6: (raw) => raw,
  // Wersja 8 dodała tolerancje wymiarów i znaki chropowatości.
  7: (raw) => raw,
  // Wersja 9 dodała ramki tolerancji geometrycznych i bazy.
  8: (raw) => raw,
  // Wersja 10 dodała szczegóły w powiększeniu.
  9: (raw) => raw,
  // Wersja 11 dodała otwory i gwinty.
  10: (raw) => raw,
  // Wersja 12 dodała widoki przerwane.
  11: (raw) => raw,
  // Wersja 13 dodała tabele otworów.
  12: (raw) => raw,
  // Wersja 14 dodała półprzekroje i wymiary połówkowe.
  13: (raw) => raw,
  // Wersja 15 dodała szyki otworów.
  14: (raw) => raw,
  // Wersja 16 dodała przekroje cząstkowe.
  15: (raw) => raw,
  // Wersja 17 dodała kieszenie i rowki.
  16: (raw) => raw,
  // Wersja 18 dodała kłady.
  17: (raw) => raw,
  // Wersja 19 dodała kieszenie o dowolnym obrysie.
  18: (raw) => raw,
  // Wersja 20 dodała przekroje łamane.
  19: (raw) => raw,
  // Wersja 21 dodała nadlewy.
  20: (raw) => raw,
  // Wersja 22 dodała linie przekroju, które nie idą za otworami.
  21: (raw) => raw,
  // Wersja 23 dodała żebra i pochylone ściany.
  22: (raw) => raw,
  // Wersja 24 dodała wnętrze skorupy.
  23: (raw) => raw,
  // Wersja 25 dodała pamięć pokrywy: jej wymiary, śruby i skorupę, na której leży.
  24: (raw) => raw,
  // Wersja 26 dodała śruby: oznaczenie kształtu, część pod łbem i wiersze wykazu, które liczą się same.
  25: (raw) => raw,
};

export function snapshot(doc: Drawing): DrawingData {
  const data = { settings: doc.modelSettings, layers: [...doc.layers.values()], linetypes: [...doc.linetypes.values()], ...settled(doc) };
  // Linie rzutów idą do pliku, żeby otwarcie arkusza nie wymagało silnika. Nieaktualne policzą się po wczytaniu.
  const views = data.layouts.flatMap((l) => l.entities.filter((e): e is ViewEnt => e.type === 'view'));
  // Szczegół i kopia rzutu mają te same linie co pierwowzór, więc wystarczy zapisać je raz.
  const done = new Set<Projection>();
  return views.length ? { ...data, projections: views.flatMap((e): [EntityId, Projection, true?][] => {
    const p = doc.views.current(e);
    if (p && done.has(p)) return [];
    if (p) done.add(p);
    // Nieaktualne linie też się przydają: z nich wiadomo, dokąd przenieść wymiary po przeliczeniu.
    const old = p ? null : doc.views.state(e).from;
    return p ? [[e.id, p]] : old ? [[e.id, old, true]] : [];
  }) } : data;
}

export function save(doc: Drawing): string {
  const data = snapshot(doc);
  // Kopie bryły mają wspólny kształt, więc plik zapisuje go raz, a bryły podają jego numer.
  const shapes = new Map<Shape, number>();
  const pictures = new Map<Picture, number>();
  const pack = (list: readonly Entity[]) => list.map((e) => {
    if (e.type === 'image') {
      if (!pictures.has(e.picture)) pictures.set(e.picture, pictures.size);
      return { ...e, picture: pictures.get(e.picture)! };
    }
    if (e.type !== 'solid') return e;
    if (!shapes.has(e.shape)) shapes.set(e.shape, shapes.size);
    return { ...e, shape: shapes.get(e.shape)! };
  });
  const packed = {
    ...data, blocks: data.blocks.map((b) => ({ ...b, entities: pack(b.entities) })),
    entities: pack(data.entities), layouts: data.layouts.map((l) => ({ ...l, entities: pack(l.entities) })),
  };
  const any = (test: (e: Entity) => boolean) => [data.entities, ...data.blocks.map((b) => b.entities), ...(data.layouts ?? []).map((l) => l.entities)].some((l) => l.some(test));
  const has = (type: Entity['type']) => any((e) => e.type === type);
  const version = [...shapes.keys()].some((s) => s.screw) || any((e) => e.type === 'parts' && !!e.screws) ? VERSION : [...shapes.keys()].some((s) => s.cover) ? LID_VERSION : [...shapes.keys()].some((s) => s.hollow) ? SHELL_VERSION : [...shapes.keys()].some((s) => s.features?.some((f) => f.slot?.draft || f.slot?.rib)) ? RIB_VERSION : any((e) => e.type === 'view' && !!e.section?.fixed) ? STILL_VERSION : [...shapes.keys()].some((s) => s.features?.some((f) => f.kind === 'boss')) ? BOSS_VERSION : any((e) => e.type === 'view' && !!e.section?.path) ? STEPS_VERSION : [...shapes.keys()].some((s) => s.features?.some((f) => f.slot?.loops)) ? SHAPE_VERSION : any((e) => e.type === 'view' && !!e.section?.profile) ? PROFILE_VERSION : [...shapes.keys()].some((s) => s.features?.some((f) => f.kind === 'pocket')) ? POCKET_VERSION : any((e) => e.type === 'view' && !!e.cutouts) ? CUTOUT_VERSION : [...shapes.keys()].some((s) => s.features?.some((f) => f.pattern || f.copy)) ? PATTERN_VERSION : any((e) => (e.type === 'view' || e.type === 'dim') && !!e.half) ? HALF_VERSION : has('holes') ? TABLE_VERSION : any((e) => (e.type === 'view' && !!e.breaks) || (e.type === 'dim' && !!e.skip)) ? BREAK_VERSION : [...shapes.keys()].some((s) => s.features) || any((e) => e.type === 'leader' && !!e.hole) ? HOLE_VERSION : any((e) => e.type === 'view' && !!e.detail) ? DETAIL_VERSION : any((e) => e.type === 'leader' && (e.look === 'frame' || e.look === 'datum')) ? FRAME_VERSION : any((e) => (e.type === 'dim' && !!e.tol) || (e.type === 'leader' && e.look === 'finish')) ? FINISH_VERSION : has('parts') ? PARTS_VERSION : has('leader') ? NOTE_VERSION : pictures.size ? PICTURE_VERSION : data.projections ? VIEW_VERSION : shapes.size ? SOLID_VERSION : FLAT_VERSION;
  return JSON.stringify({
    format: MAGIC, version, ...(data.projections && { drawn: DRAWN }), ...(shapes.size || pictures.size ? packed : data),
    ...(shapes.size && { shapes: [...shapes.keys()] }), ...(pictures.size && { pictures: [...pictures.keys()] }),
  });
}

/** Rysunek zapisany bez wyboru separatora zostaje przy kropce, z którą powstał. */
function settingsOf(raw: Partial<Settings> | undefined): Settings {
  const { comma: _, ...rest } = DEFAULT_SETTINGS;
  return { ...rest, ...raw };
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
  const pictures = (list('pictures') as unknown[]).map((p) => (isPicture(p) ? p : null));
  const unpack = (items: unknown): unknown[] => (items as Raw[]).map((e) => (e?.['type'] === 'solid' ? { ...e, shape: shapes[e['shape'] as number] ?? null }
    : e?.['type'] === 'image' ? { ...e, picture: pictures[e['picture'] as number] ?? null } : e));
  const entities = unpack(list('entities')).filter(isEntity);
  const dropped = list('entities').length - entities.length;
  if (dropped) console.warn(`Pominięto uszkodzone obiekty: ${dropped}`);
  return {
    settings: settingsOf(raw['settings'] as Partial<Settings> | undefined),
    layers: list('layers').filter((l) => typeof l['name'] === 'string').map((l) => ({ ...DEFAULT_LAYER, ...l }) as Layer),
    blocks: list('blocks').filter((b) => typeof b['name'] === 'string' && Array.isArray(b['entities']) && isVec(b['base']))
      .map((b) => ({ ...b, entities: unpack(b['entities']).filter(isEntity) }) as unknown as BlockDef),
    entities,
    linetypes: list('linetypes').filter((t) => typeof t['name'] === 'string' && typeof t['label'] === 'string' && Array.isArray(t['dashes']) && (t['dashes'] as unknown[]).every(num)) as unknown as Linetype[],
    layouts: list('layouts').filter(isLayout).map((l) => ({ ...l, entities: unpack(l['entities']).filter(isEntity) }) as unknown as Sheet),
    ...(raw['projections'] !== undefined && { projections: (list('projections') as unknown[]).filter(isProjection).map(([id, p, old]): [EntityId, Projection, true?] => (old || raw['drawn'] !== DRAWN ? [id, p, true] : [id, p])) }),
  };
}

const isLayout = (l: Raw): boolean => num(l['id']) && (l['id'] as number) > 0 && num(l['order']) && (l['width'] as number) > 0 && (l['height'] as number) > 0
  && ['name', 'title', 'author', 'date'].every((k) => typeof l[k] === 'string') && typeof l['frame'] === 'boolean' && Array.isArray(l['entities']);

const num = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
const isVec = (x: unknown): boolean => !!x && num((x as Raw)['x']) && num((x as Raw)['y']);
const isPath = (x: unknown): boolean => !!x && Array.isArray((x as Raw)['pts']) && ((x as Raw)['pts'] as unknown[]).length > 0 && ((x as Raw)['pts'] as Raw[]).every((p) => isVec(p) && (p['wide'] === undefined || (Array.isArray(p['wide']) && p['wide'].length === 2 && p['wide'].every(num))));

const isSection = (x: unknown): boolean => { const s = x as Raw; return !!s && typeof s['name'] === 'string' && num(s['parent']) && ['through', 'right', 'up', 'back'].every((k) => isVec(s[k]) && num((s[k] as Raw)['z'])) && [undefined, 'beside', 'on'].includes(s['profile'] as string | undefined) && [undefined, true].includes(s['fixed'] as true | undefined) && (s['path'] === undefined || (Array.isArray(s['path']) && s['path'].length > 2 && s['path'].every(isVec3) && !!stripsOf(s as unknown as Section))); };
const isDetail = (x: unknown): boolean => { const d = x as Raw; return !!d && typeof d['name'] === 'string' && num(d['parent']) && num(d['r']) && (d['r'] as number) > 0; };
const isCurve = (x: unknown): boolean => {
  const c = x as Raw;
  return !!c && (c['t'] === 'seg' ? isVec(c['a']) && isVec(c['b']) : c['t'] === 'arc' && isVec(c['c']) && num(c['r']) && (c['r'] as number) > 0 && num(c['a0']) && num(c['sweep']));
};
const isProjection = (x: unknown): x is [EntityId, Projection, true?] => Array.isArray(x) && num(x[0]) && !!x[1]
  && ['visible', 'hidden', 'axes'].every((k) => Array.isArray((x[1] as Raw)[k]) && ((x[1] as Raw)[k] as unknown[]).every(isCurve))
  && ((x[1] as Raw)['behind'] === undefined || (Array.isArray((x[1] as Raw)['behind']) && ((x[1] as Raw)['behind'] as unknown[]).every(isCurve)))
  && ((x[1] as Raw)['threads'] === undefined || (!!(x[1] as Raw)['threads'] && ['visible', 'hidden'].every((k) => { const l = ((x[1] as Raw)['threads'] as Raw)[k]; return Array.isArray(l) && l.every(isCurve); })))
  && ((x[1] as Raw)['holes'] === undefined || (Array.isArray((x[1] as Raw)['holes']) && ((x[1] as Raw)['holes'] as Raw[]).every((h) => num(h?.['owner']) && isFeature(h['f']))))
  && ((x[1] as Raw)['half'] === undefined || (isHalf((x[1] as Raw)['half']) && ['at', 'depth'].every((k) => num(((x[1] as Raw)['half'] as Raw)[k])) && typeof ((x[1] as Raw)['half'] as Raw)['key'] === 'string'))
  && ((x[1] as Raw)['cutouts'] === undefined || (!!(x[1] as Raw)['cutouts'] && typeof ((x[1] as Raw)['cutouts'] as Raw)['key'] === 'string' && Array.isArray(((x[1] as Raw)['cutouts'] as Raw)['edges']) && (((x[1] as Raw)['cutouts'] as Raw)['edges'] as unknown[]).every(isCurve)))
  && ((x[1] as Raw)['cuts'] === undefined || (Array.isArray((x[1] as Raw)['cuts']) && ((x[1] as Raw)['cuts'] as Raw[]).every((c) => num(c?.['part']) && Array.isArray(c['loops']) && c['loops'].every(isPath))));

const isCutout = (x: unknown): boolean => {
  const c = x as Raw;
  return !!c && Array.isArray(c['pts']) && c['pts'].length > 2 && c['pts'].length <= 5000 && c['pts'].every(isVec) && (c['depth'] === undefined || num(c['depth'])) && (c['from'] === undefined || isVec(c['from']))
    && (c['hole'] === undefined || (Array.isArray(c['hole']) && c['hole'].length === 2 && c['hole'].every(num)));
};
const isHalf = (x: unknown): boolean => !!x && ['x', 'y'].includes((x as Raw)['axis'] as string) && [1, -1].includes((x as Raw)['side'] as number) && ['at', 'depth'].every((k) => (x as Raw)[k] === undefined || num((x as Raw)[k]));
const isVec3 = (x: unknown): boolean => isVec(x) && num((x as Raw)['z']);
const above = (x: unknown): boolean => num(x) && (x as number) > 0;
const isFeature = (x: unknown): boolean => {
  const f = x as Raw;
  if (!f || !['hole', 'stud', 'pocket', 'boss'].includes(f['kind'] as string) || ['pocket', 'boss'].includes(f['kind'] as string) !== isSlot(f['slot']) || (f['kind'] === 'boss' && (f['depth'] === null || !(f['slot'] as Raw)['loops'])) || !(f['merged'] === undefined || f['merged'] === true) || !isVec3(f['at']) || !isVec3(f['dir']) || !above(f['d']) || !(f['depth'] === null || above(f['depth'])) || !['reach', 'lead'].every((k) => f[k] === undefined || above(f[k])) || !(f['id'] === undefined || above(f['id'])) || !(f['flat'] === undefined || f['flat'] === true) || !(f['walls'] === undefined || (Array.isArray(f['walls']) && f['walls'].every((w) => Array.isArray(w) && w.length === 2 && w.every(num))))) return false;
  const [t, h] = [f['thread'] as Raw | undefined, f['head'] as Raw | undefined];
  return (t === undefined || (!!t && typeof t['name'] === 'string' && above(t['d']) && above(t['core']) && (t['length'] === null || above(t['length']))))
    && (h === undefined || (!!h && ['bore', 'sink'].includes(h['kind'] as string) && above(h['d']) && above(h['depth'])))
    && (f['pattern'] === undefined || isPattern(f['pattern'])) && (f['copy'] === undefined || (!!f['copy'] && ['of', 'i', 'j'].every((k) => Number.isInteger((f['copy'] as Raw)[k]))));
};
const isLoop = (x: unknown): boolean => { const o = x as Raw | null; if (o && 'ratio' in o) return isVec(o['c']) && isVec(o['major']) && above(o['ratio']) && (o['ratio'] as number) <= 1; const pts = o?.['pts']; return Array.isArray(pts) && pts.length > 1 && pts.every((p) => isVec(p) && ((p as unknown as Raw)['bulge'] === undefined || num((p as unknown as Raw)['bulge']))); };
const isSlot = (x: unknown): boolean => {
  const s = x as Raw;
  return !!s && isVec3(s['u']) && above(s['length']) && num(s['r']) && (s['r'] as number) >= 0 && (s['use'] === undefined || ['key', 'hub'].includes(s['use'] as string)) && (s['bore'] === undefined || above(s['bore'])) && (s['use'] !== 'hub' || above(s['bore'])) && (s['loops'] === undefined || (Array.isArray(s['loops']) && s['loops'].length > 0 && s['loops'].every(isLoop)))
    && (s['draft'] === undefined || (above(s['draft']) && (s['draft'] as number) < 1.1)) && (s['rib'] === undefined || (!!s['loops'] && isRib(s['rib'])));
};
const isRib = (x: unknown): boolean => {
  const s = x as Raw;
  const two = (l: unknown, test: (n: unknown) => boolean) => Array.isArray(l) && l.length === 2 && l.every(test);
  const positive = (n: unknown) => num(n) && (n as number) >= 0;
  return !!s && two(s['h'], positive) && (s['h'] as number[]).some((n) => n > 0) && (s['joined'] === undefined || two(s['joined'], (b) => typeof b === 'boolean')) && (s['lap'] === undefined || two(s['lap'], positive));
};
const isPattern = (x: unknown): boolean => {
  const s = x as Raw;
  const count = (n: unknown) => Number.isInteger(n) && (n as number) > 0 && (n as number) <= 5000;
  return !!s && (s['skip'] === undefined || (Array.isArray(s['skip']) && s['skip'].every((k: unknown) => Array.isArray(k) && k.length === 2 && k.every(num))))
    && (s['kind'] === 'grid' ? isVec3(s['u']) && isVec3(s['v']) && count(s['nu']) && count(s['nv']) : s['kind'] === 'ring' && isVec3(s['c']) && isVec3(s['t']) && count(s['n']) && num(s['sweep']));
};

const isHollow = (x: unknown): boolean => {
  const s = x as Raw;
  if (!s || !above(s['t'])) return false;
  return s['fixed'] !== undefined ? ['rim', 'draft'].includes(s['fixed'] as string)
    : typeof s['core'] === 'string' && Array.isArray(s['gates']) && s['gates'].length > 0 && s['gates'].every(isVec3) && Array.isArray(s['around']) && s['around'].every((n: unknown) => Number.isInteger(n)) && (s['soft'] === undefined || s['soft'] === true);
};

const isScrew = (x: unknown): boolean => { const s = x as Raw; return !!s && ['ISO 4762', 'ISO 10642', 'ISO 4017'].includes(s['norm'] as string) && typeof s['size'] === 'string' && above(s['length']); };
const isCover = (x: unknown): boolean => {
  const s = x as Raw;
  const ids = (l: unknown) => Array.isArray(l) && l.every((n: unknown) => Number.isInteger(n));
  if (!s || !above(s['plate']) || !above(s['area']) || !isVec3(s['at']) || !isVec3(s['n']) || !(s['ring'] === undefined || typeof s['ring'] === 'string')) return false;
  if (!['height', 'width', 'gap'].every((k) => num(s[k]) && (s[k] as number) >= 0)) return false;
  if (s['bolts'] === undefined) return true;
  const b = s['bolts'] as Raw;
  const [tap, hole] = [b?.['tap'], b?.['hole']] as [Raw, Raw];
  const thread = tap?.['thread'] as Raw | undefined;
  const head = hole?.['head'] as Raw | undefined;
  return !!b && above(b['post']) && above(b['run']) && (b['count'] === null || (Number.isInteger(b['count']) && above(b['count']))) && ids(b['posts']) && ids(b['holes'])
    && !!tap && above(tap['d']) && above(tap['depth']) && !!thread && typeof thread['name'] === 'string' && above(thread['d']) && above(thread['core']) && above(thread['length'])
    && !!hole && above(hole['d']) && hole['depth'] === null && (head === undefined || (['bore', 'sink'].includes(head['kind'] as string) && above(head['d']) && above(head['depth'])));
};

/** Siatka z numerem wierzchołka spoza zakresu zawiesiłaby kartę graficzną, więc sprawdzamy ją całą. */
function isShape(x: unknown): x is Shape {
  const s = x as Raw;
  const points = (a: unknown, min: number): boolean => Array.isArray(a) && a.length >= min && a.length % 3 === 0 && a.every(num);
  if (!s || !points(s['pos'], 9) || !points(s['idx'], 3) || !Array.isArray(s['edges'])) return false;
  const n = (s['pos'] as number[]).length / 3;
  return (s['idx'] as number[]).every((i) => Number.isInteger(i) && i >= 0 && i < n) && (s['edges'] as unknown[]).every((e) => points(e, 6))
    && (s['features'] === undefined || (Array.isArray(s['features']) && s['features'].every(isFeature)))
    && (s['hollow'] === undefined || (typeof s['brep'] === 'string' && isHollow(s['hollow'])))
    && (s['cover'] === undefined || (typeof s['brep'] === 'string' && isCover(s['cover'])))
    && (s['screw'] === undefined || isScrew(s['screw']))
    && (s['brep'] === undefined || typeof s['brep'] === 'string') && ['volume', 'area'].every((k) => s[k] === undefined || num(s[k]));
}

const isPicture = (x: unknown): x is Picture => {
  const p = x as Raw;
  return !!p && typeof p['name'] === 'string' && ['image/png', 'image/jpeg'].includes(p['mime'] as string) && (p['data'] === null || (typeof p['data'] === 'string' && /^[A-Za-z0-9+/]+=*$/.test(p['data'])))
    && ['w', 'h'].every((k) => num(p[k]) && (p[k] as number) > 0);
};

const isFinish = (x: unknown): boolean => { const f = x as Raw; return !!f && typeof f === 'object' && ['any', 'cut', 'keep'].includes(f['kind'] as string) && (f['n'] === undefined || num(f['n'])) && (f['method'] === undefined || typeof f['method'] === 'string') && ['all', 'dock'].every((k) => f[k] === undefined || f[k] === true); };
const isTurn = (x: unknown): boolean => { const f = x as Raw; return !!f && typeof f === 'object' && (f['n'] === undefined || num(f['n'])); };
const isFrameData = (x: unknown): boolean => isTurn(x) && Array.isArray((x as Raw)['rows']) && ((x as Raw)['rows'] as Raw[]).length > 0
  && ((x as Raw)['rows'] as Raw[]).every((r) => !!r && Object.hasOwn(GEO, r['kind'] as string) && typeof r['value'] === 'string' && Array.isArray(r['refs']) && r['refs'].every((c) => typeof c === 'string'));
const isTol = (x: unknown): boolean => { const t = x as Raw; return !!t && (t['t'] === 'fit' ? typeof t['code'] === 'string' && isFit(t['code']) : t['t'] === 'sym' ? num(t['v']) && (t['v'] as number) > 0 : (t['t'] === 'dev' || t['t'] === 'lim') && num(t['up']) && num(t['low'])); };

/** Wymagane pola każdego typu. Plik z zewnątrz nie może wprowadzić do modelu NaN ani braków. */
const SHAPE: Record<Entity['type'], (e: Raw) => boolean> = {
  image: (e) => !!e['picture'] && typeof e['picture'] === 'object' && isVec(e['p']) && isVec(e['u']) && isVec(e['v']) && (e['fade'] === undefined || (num(e['fade']) && (e['fade'] as number) >= 0 && (e['fade'] as number) < 1)),
  leader: (e) => Array.isArray(e['tips']) && e['tips'].length > 0 && e['tips'].every(isVec) && isVec(e['at']) && typeof e['text'] === 'string'
    && ['dot', 'none', undefined].includes(e['end'] as string) && ['side', 'circle', 'finish', 'frame', 'datum', undefined].includes(e['look'] as string) && (e['look'] === 'finish') === isFinish(e['finish'])
    && (e['look'] === 'frame') === isFrameData(e['frame']) && (e['look'] === 'datum') === (!!e['datum'] && isTurn(e['datum'])) && ['left', 'right', undefined].includes(e['side'] as string) && (e['hole'] === undefined || e['hole'] === true) && (e['size'] === undefined || (num(e['size']) && (e['size'] as number) > 0))
    && (e['links'] === undefined || (!!e['links'] && typeof e['links'] === 'object' && Object.entries(e['links']).every(([k, id]) => /^\d+$/.test(k) && num(id)))),
  parts: (e) => isVec(e['p']) && typeof e['up'] === 'boolean' && (e['screws'] === undefined || (Array.isArray(e['screws']) && e['screws'].every((x: Raw) => !!x && typeof x['mark'] === 'string' && (x['pos'] === null || typeof x['pos'] === 'string')))) && (e['dock'] === undefined || e['dock'] === true) && (e['size'] === undefined || (num(e['size']) && (e['size'] as number) > 0))
    && Array.isArray(e['cols']) && e['cols'].length > 2 && e['cols'].every((c: Raw) => !!c && typeof c['title'] === 'string' && num(c['w']) && (c['w'] as number) > 3 && (c['ha'] === undefined || c['ha'] === 'center'))
    && Array.isArray(e['rows']) && e['rows'].every((r: unknown) => Array.isArray(r) && r.length === (e['cols'] as unknown[]).length && r.every((c) => typeof c === 'string')),
  holes: (e) => isVec(e['p']) && isVec(e['zero']) && num(e['view']) && (e['corner'] === undefined || e['corner'] === true) && (e['size'] === undefined || (num(e['size']) && (e['size'] as number) > 0))
    && (e['split'] === undefined || (Number.isInteger(e['split']) && (e['split'] as number) > 0)) && Array.isArray(e['rows']) && e['rows'].every((r: Raw) => !!r && /^[A-Z]+\d+$/.test(String(r['name'])) && typeof r['name'] === 'string' && typeof r['text'] === 'string'
      && num(r['x']) && num(r['y']) && num(r['r']) && Array.isArray(r['of']) && r['of'].every((k: unknown) => Array.isArray(k) && k.length === 2 && k.every(num))),
  view: (e) => isVec(e['p']) && isVec(e['o']) && num((e['o'] as Raw)['z']) && num(e['scale']) && (e['scale'] as number) > 0 && Object.hasOwn(LOOKS, e['look'] as string)
    && (e['sources'] === null || (Array.isArray(e['sources']) && e['sources'].every(num))) && typeof e['hidden'] === 'boolean' && typeof e['axes'] === 'boolean' && (e['section'] === undefined || isSection(e['section'])) && (e['detail'] === undefined || isDetail(e['detail'])) && (e['tear'] === undefined || e['tear'] === 'zigzag') && (e['half'] === undefined || isHalf(e['half'])) && (e['cutouts'] === undefined || (Array.isArray(e['cutouts']) && e['cutouts'].length > 0 && e['cutouts'].every(isCutout)))
    && (e['breaks'] === undefined || (Array.isArray(e['breaks']) && e['breaks'].every((z: Raw) => !!z && ['x', 'y'].includes(z['axis'] as string) && num(z['a']) && num(z['b']) && (z['a'] as number) < (z['b'] as number)))),
  solid: (e) => !!e['shape'] && typeof e['shape'] === 'object' && Array.isArray(e['m']) && e['m'].length === 12 && e['m'].every(num) && (e['covers'] === undefined || Number.isInteger(e['covers']))
    && (e['fastens'] === undefined || (Number.isInteger((e['fastens'] as Raw | null)?.['part']) && ((e['fastens'] as Raw)['length'] === undefined || above((e['fastens'] as Raw)['length'])))),
  line: (e) => isVec(e['a']) && isVec(e['b']),
  polyline: isPath,
  circle: (e) => isVec(e['c']) && num(e['r']),
  arc: (e) => isVec(e['c']) && num(e['r']) && num(e['a0']) && num(e['a1']),
  ellipse: (e) => isVec(e['c']) && isVec(e['major']) && num(e['ratio']) && num(e['t0']) && num(e['t1']),
  point: (e) => isVec(e['p']),
  text: (e) => isVec(e['p']) && typeof e['text'] === 'string' && num(e['h']) && num(e['rot']),
  hatch: (e) => (e['assoc'] === undefined || (Array.isArray(e['assoc']) && (e['assoc'] as unknown[]).every(num))) && Array.isArray(e['loops']) && (e['loops'] as unknown[]).every(isPath) && num(e['scale']) && num(e['angle']) && typeof e['pattern'] === 'string'
    && (e['lines'] === undefined || (Array.isArray(e['lines']) && (e['lines'] as Raw[]).every((l) => ['angle', 'x', 'y', 'dx', 'dy'].every((k) => num(l?.[k])) && (l['dy'] as number) > 0 && Array.isArray(l['dashes']) && (l['dashes'] as unknown[]).every(num)))),
  dim: (e) => (e['half'] === undefined || e['half'] === true) && (e['skip'] === undefined || isVec(e['skip'])) && (e['tol'] === undefined || isTol(e['tol'])) && isVec(e['a']) && isVec(e['b']) && isVec(e['at']) && ['linear', 'aligned', 'radius', 'diameter', 'angular'].includes(e['kind'] as string)
    && (e['links'] === undefined || (!!e['links'] && typeof e['links'] === 'object' && Object.entries(e['links']).every(([k, id]) => ['a', 'b', 'c'].includes(k) && num(id)))),
  insert: (e) => isVec(e['p']) && typeof e['block'] === 'string' && num(e['sx']) && num(e['sy']) && num(e['rot']),
  viewport: (e) => isVec(e['p']) && isVec(e['center']) && ['w', 'h', 'scale'].every((k) => num(e[k]) && (e[k] as number) > 0) && Array.isArray(e['hidden']) && typeof e['border'] === 'boolean',
};

export function isEntity(x: unknown): x is Entity {
  const e = x as Raw;
  // Pola opcjonalne: jeśli są, muszą być dodatnimi liczbami.
  const extra = !!e && ['width', 'size', 'factor', 'ltScale'].every((k) => e[k] === undefined || (num(e[k]) && (e[k] as number) > 0));
  return extra && num(e['id']) && typeof e['layer'] === 'string' && Object.hasOwn(SHAPE, e['type'] as string) && SHAPE[e['type'] as Entity['type']](e);
}
