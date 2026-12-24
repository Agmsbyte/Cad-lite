import type { Drawing } from './document';
import { insertMatrix, transform } from './entity';
import { type Box3, box3 } from './solid';
import { type Color, DEFAULT_LAYER, type Entity, type EntityId, MODEL, type SolidEnt } from './types';

/** Bryła w położeniu, w jakim ją widać. owner to obiekt rysunku, do którego należy: ona sama albo wstawienie bloku. */
export interface PlacedSolid { readonly owner: EntityId; readonly solid: SolidEnt; readonly color: Color }

/** Wszystkie widoczne bryły modelu, także te w blokach. */
export function placedSolids(doc: Drawing, only: (e: Entity) => boolean = () => true): PlacedSolid[] {
  const out: PlacedSolid[] = [];
  const holding = new Map<string, boolean>();
  const holds = (name: string, depth = 0): boolean => {
    const known = holding.get(name);
    if (known !== undefined) return known;
    holding.set(name, false);
    const yes = depth < 12 && (doc.blocks.get(name)?.entities ?? []).some((e) => e.type === 'solid' || (e.type === 'insert' && holds(e.block, depth + 1)));
    holding.set(name, yes);
    return yes;
  };
  const walk = (e: Entity, owner: EntityId, layer: string, color: Color | null, depth: number): void => {
    const name = depth && e.layer === '0' ? layer : e.layer;
    const look = doc.layers.get(name) ?? DEFAULT_LAYER;
    if (!look.visible) return;
    const paint = e.color ?? color ?? look.color;
    if (e.type === 'solid') out.push({ owner, solid: e, color: paint });
    else if (e.type === 'insert' && depth < 12 && holds(e.block)) {
      const def = doc.blocks.get(e.block)!;
      const m = insertMatrix(e, def.base);
      for (const c of def.entities) if (c.type === 'solid' || c.type === 'insert') walk(transform(c, m), owner, name, paint, depth + 1);
    }
  };
  for (const e of doc.entitiesOf(MODEL).values()) if ((e.type === 'solid' || e.type === 'insert') && only(e)) walk(e, e.id, e.layer, null, 0);
  return out;
}

/** Prostopadłościan otaczający rysunek płaski i bryły. */
export function spaceBox(doc: Drawing, solids: readonly PlacedSolid[]): Box3 | null {
  const flat = doc.extents(MODEL);
  const all: Box3[] = [...(flat ? [{ ...flat, minZ: 0, maxZ: 0 }] : []), ...solids.map((s) => box3(s.solid))];
  if (!all.length) return null;
  return all.reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY), maxZ: Math.max(a.maxZ, b.maxZ),
  }));
}
