import { type Vec, dist, mul, v } from '../geometry/vec';
import type { Drawing, Transaction } from './document';
import type { BlockDef, Draft, Entity, ImageEnt, Picture } from './types';

export const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

/** Obraz o podanej szerokości, z proporcjami pliku. */
export const imageDraft = (picture: Picture, p: Vec, width: number): Draft & ImageEnt =>
  ({ type: 'image', picture, p, u: v(width, 0), v: v(0, (width * picture.h) / picture.w) }) as Draft & ImageEnt;

/** Wszystkie obrazy rysunku, w kolejności wstawienia; ten sam plik występuje raz. */
export function picturesOf(doc: Drawing): Picture[] {
  const out = new Set<Picture>();
  const look = (list: Iterable<Entity>) => { for (const e of list) if (e.type === 'image') out.add(e.picture); };
  for (const s of doc.spaces) look(doc.entitiesOf(s).values());
  for (const b of doc.blocks.values()) look(b.entities);
  return [...out];
}

/** Nazwy plików, których rysunek potrzebuje, a nie ma. */
export const missingPictures = (doc: Drawing): string[] => [...new Set(picturesOf(doc).filter((p) => !p.data).map((p) => baseName(p.name)))];

const key = (name: string): string => baseName(name).toLowerCase();
const stem = (name: string): string => key(name).replace(/\.[^.]*$/, '');

/** Dobiera pliki do brakujących obrazów: po nazwie, a gdy się nie zgadza, po nazwie bez rozszerzenia (plan.tif zapisany jako plan.png). */
function matcher(found: readonly Picture[]): (p: Picture) => Picture {
  return (p) => (p.data ? p : found.find((f) => key(f.name) === key(p.name)) ?? found.find((f) => stem(f.name) === stem(p.name)) ?? p);
}

function mapped<T extends Entity>(e: T, change: (p: Picture) => Picture): T {
  if (e.type !== 'image') return e;
  const picture = change(e.picture);
  return picture === e.picture ? e : { ...e, picture };
}

interface Data { entities: readonly Entity[]; blocks: readonly BlockDef[]; layouts?: readonly { entities: readonly Entity[] }[] }

/** Wczytany rysunek z dołączonymi plikami obrazów, zanim trafi na ekran. */
export function withPictures<D extends Data>(data: D, found: readonly Picture[]): D {
  const change = matcher(found);
  const all = (list: readonly Entity[]) => list.map((e) => mapped(e, change));
  return { ...data, entities: all(data.entities), blocks: data.blocks.map((b) => ({ ...b, entities: all(b.entities) })), ...(data.layouts && { layouts: data.layouts.map((l) => ({ ...l, entities: all(l.entities) })) }) };
}

/** Podmienia obrazy w całym rysunku razem z blokami. Zwraca pliki, które zajęły miejsce starych. */
function changePictures(doc: Drawing, tx: Transaction, change: (e: ImageEnt) => ImageEnt): Picture[] {
  const done = new Set<Picture>();
  const next = (e: Entity): Entity => {
    if (e.type !== 'image') return e;
    const n = change(e);
    if (n !== e) done.add(n.picture);
    return n;
  };
  for (const s of doc.spaces) for (const e of [...doc.entitiesOf(s).values()]) { const n = next(e); if (n !== e) tx.replace(n); }
  for (const b of [...doc.blocks.values()]) { const entities = b.entities.map(next); if (entities.some((e, i) => e !== b.entities[i])) tx.setBlock({ ...b, entities }); }
  return [...done];
}

/** Uzupełnia brakujące obrazy. Zwraca te z podanych plików, które pasowały. */
export function fillPictures(doc: Drawing, tx: Transaction, found: readonly Picture[]): Picture[] {
  const change = matcher(found);
  return changePictures(doc, tx, (e) => mapped(e, change));
}

/** Inny plik w miejsce starego, wszędzie, gdzie był użyty. Szerokość zostaje, a wysokość dopasowuje się do nowych proporcji. */
export function swapPicture(doc: Drawing, tx: Transaction, old: Picture, next: Picture): void {
  const o = v(0, 0);
  changePictures(doc, tx, (e) => {
    if (e.picture !== old) return e;
    // Brakujący plik wraca na swoje miejsce z DXF, które ktoś już ustawił.
    const k = old.data ? (dist(o, e.u) * next.h) / next.w / (dist(o, e.v) || 1) : 1;
    return { ...e, picture: next, v: mul(e.v, k) };
  });
}
