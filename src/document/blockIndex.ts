import RBush from 'rbush';
import type { BBox } from '../geometry/bbox';
import { apply, inverse } from '../geometry/mat';
import type { Vec } from '../geometry/vec';
import { type Context, boundsOf, insertMatrix, transform } from './entity';
import type { BlockDef, Entity, InsertEnt } from './types';

interface Item extends BBox { e: Entity }

/** Małe bloki przeglądamy w całości; indeks opłaca się dopiero dla podkładów i wczytanych planów. */
const SMALL = 200;
const known = new WeakMap<BlockDef, RBush<Item> | null>();

function indexOf(def: BlockDef, ctx: Context): RBush<Item> | null {
  let tree = known.get(def);
  if (tree === undefined) {
    // Zasięg zagnieżdżonego bloku zależy od definicji, która może się zmienić, więc takich nie indeksujemy.
    if (def.entities.length <= SMALL || def.entities.some((e) => e.type === 'insert')) tree = null;
    else { tree = new RBush<Item>(); tree.load(def.entities.map((e) => ({ ...boundsOf(e, ctx), e }))); }
    known.set(def, tree);
  }
  return tree;
}

/** Części dużego bloku stykające się z prostokątem, już w układzie rysunku; null = blok nie ma indeksu. */
export function partsNear(e: InsertEnt, box: BBox, ctx: Context): Entity[] | null {
  const def = ctx.blocks.get(e.block);
  const tree = def && indexOf(def, ctx);
  if (!tree || !e.sx || !e.sy) return null;
  const m = insertMatrix(e, def.base);
  const back = inverse(m);
  const q = [[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]].map(([x, y]) => apply(back, { x: x!, y: y! }));
  const [xs, ys] = [q.map((p) => p.x), q.map((p) => p.y)];
  return tree.search({ minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }).map((i) => transform(i.e, m));
}

/** Rogi bloku tak dużego, że podgląd w ruchu lepiej pokazać samym obrysem; null = zwykły obiekt. */
export function heavyOutline(e: Entity, ctx: Context): Vec[] | null {
  const def = e.type === 'insert' ? ctx.blocks.get(e.block) : undefined;
  if (e.type !== 'insert' || !def || def.entities.length <= 3000) return null;
  const tree = indexOf(def, ctx);
  const b = tree ? tree.toJSON() as unknown as BBox : null;
  if (!b) return null;
  const m = insertMatrix(e, def.base);
  return [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].map(([x, y]) => apply(m, { x: x!, y: y! }));
}
