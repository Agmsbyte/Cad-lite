import { type Mat, IDENTITY, inverse } from '../geometry/mat';
import type { Drawing, Transaction } from './document';
import { insertMatrix, transform } from './entity';
import { copyEntities } from './hatch';
import { type BlockDef, type Entity, type EntityId, type InsertEnt, MODEL, type Sheet } from './types';

/**
 * Trwająca edycja bloku w miejscu. Zawartość definicji leży wtedy na rysunku jako zwykłe obiekty,
 * a należy do niej wszystko, co ma identyfikator od firstId w górę: nowe obiekty zawsze dostają wyższe.
 * Sesja jest częścią stanu rysunku, więc cofanie przechodzi przez jej początek i koniec jak przez każdą zmianę.
 */
export interface BlockSession {
  readonly block: string;
  /** Model albo arkusz, na którym otwarto blok. */
  readonly space: number;
  /** Edytowane wstawienie, zdjęte z rysunku na czas edycji; null, gdy blok nie ma wstawień. */
  readonly insert: InsertEnt | null;
  readonly firstId: EntityId;
  /** Z układu bloku do układu rysunku. */
  readonly matrix: Mat;
  /** Nietknięte obiekty wracają do definicji co do bitu, bez błędów zaokrągleń. */
  readonly source: ReadonlyMap<EntityId, { readonly placed: Entity; readonly original: Entity }>;
}

/** Czy blok name zawiera (także pośrednio) blok target? */
export function dependsOn(blocks: ReadonlyMap<string, BlockDef>, name: string, target: string, seen = new Set<string>()): boolean {
  if (name === target) return true;
  if (seen.has(name)) return false;
  seen.add(name);
  return blocks.get(name)?.entities.some((e) => e.type === 'insert' && dependsOn(blocks, e.block, target, seen)) ?? false;
}

/** Bloki, które wolno teraz wstawić: edytowany blok nie może trafić sam do siebie. */
export const insertable = (doc: Drawing, name: string): boolean =>
  doc.blocks.has(name) && !(doc.session && dependsOn(doc.blocks, name, doc.session.block));

/** Czy wstawienie ma różne skale w X i Y (okręgi wyglądają wtedy jak elipsy)? */
export const isStretched = (e: InsertEnt): boolean => Math.abs(Math.abs(e.sx) - Math.abs(e.sy)) > 1e-9 * Math.abs(e.sx);

export function beginBlockEdit(doc: Drawing, tx: Transaction, block: string, insert: InsertEnt | null): void {
  const def = doc.blocks.get(block);
  if (!def) throw new Error(`Nie ma bloku „${block}”`);
  if (doc.session) throw new Error('Inny blok jest już edytowany');
  // Rozciągnięty blok edytuje się bez zniekształcenia, żeby okrąg pozostał okręgiem.
  const even = insert && isStretched(insert) ? { ...insert, sy: Math.abs(insert.sx) * Math.sign(insert.sy) } : insert;
  const matrix = even ? insertMatrix(even, def.base) : IDENTITY;
  const source = new Map<EntityId, { placed: Entity; original: Entity }>();
  tx.setSession({ block, space: doc.active, insert, firstId: doc.nextEntityId, matrix, source });
  if (insert) tx.erase(insert.id);
  copyEntities(tx, def.entities, matrix).forEach((placed, i) => source.set(placed.id, { placed, original: def.entities[i]! }));
}

const contents = (doc: Drawing, s: BlockSession): Entity[] =>
  [...doc.entitiesOf(s.space).values()].filter((e) => e.id >= s.firstId).sort((a, b) => a.id - b.id);

/** Powód, dla którego bloku nie da się teraz zapisać, albo null. */
export function blockProblem(doc: Drawing): string | null {
  const s = doc.session;
  if (!s) return 'Żaden blok nie jest edytowany';
  const list = contents(doc, s);
  if (!list.length) return 'Blok nie może być pusty. Narysuj coś albo odrzuć zmiany';
  const loop = list.find((e) => e.type === 'insert' && dependsOn(doc.blocks, e.block, s.block));
  return loop?.type === 'insert' ? `Blok „${s.block}” nie może zawierać sam siebie (przez „${loop.block}”)` : null;
}

function rebuilt(doc: Drawing, s: BlockSession): BlockDef {
  const back = inverse(s.matrix);
  return {
    ...doc.blocks.get(s.block)!,
    entities: contents(doc, s).map((e) => {
      const kept = s.source.get(e.id);
      if (kept?.placed === e) return kept.original;
      // Obiekt zachowuje swój identyfikator w bloku, żeby kreskowania nadal trafiały w swój obrys.
      const inBlock = (id: EntityId) => s.source.get(id)?.original.id ?? id;
      const next = transform(e, back);
      return { ...next, id: inBlock(e.id), ...(next.type === 'hatch' && next.assoc && { assoc: next.assoc.map(inBlock) }),
        ...((next.type === 'dim' || next.type === 'leader') && next.links && { links: Object.fromEntries(Object.entries(next.links).map(([k, id]) => [k, inBlock(id)])) }) };
    }),
  };
}

/** Kończy edycję. save zapisuje zmiany do definicji, czyli do wszystkich wstawień naraz. */
export function endBlockEdit(doc: Drawing, tx: Transaction, save: boolean): void {
  const s = doc.session;
  if (!s) return;
  const def = save ? rebuilt(doc, s) : null;
  const list = contents(doc, s);
  tx.setSession(null);
  for (const e of list) tx.erase(e.id);
  if (def) tx.setBlock(def);
  if (s.insert) tx.restore(s.insert, s.space);
}

/** Rysunek w postaci, jaką miałby po zapisaniu bloku; tak wygląda plik i kopia robocza. */
export function settled(doc: Drawing): { entities: Entity[]; blocks: BlockDef[]; layouts: Sheet[] } {
  const s = doc.session;
  const def = s && !blockProblem(doc) ? rebuilt(doc, s) : null;
  const list = (space: number): Entity[] => {
    const all = [...doc.entitiesOf(space).values()];
    const kept = s?.space === space ? [...all.filter((e) => e.id < s.firstId), ...(s.insert ? [s.insert] : [])] : all;
    // Kolejność w mapie zmienia się po undo; w pliku liczy się kolejność powstawania.
    return kept.sort((a, b) => a.id - b.id);
  };
  return {
    entities: list(MODEL),
    blocks: [...doc.blocks.values()].map((b) => (def && b.name === def.name ? def : b)),
    layouts: doc.layoutList.map((l) => ({ ...l, entities: list(l.id) })),
  };
}
