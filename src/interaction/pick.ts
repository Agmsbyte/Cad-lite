import { type BBox, containsBox, inflate } from '../geometry/bbox';
import { curveTouchesBox, insideLoops } from '../geometry/clip';
import { distanceTo, flattenPath } from '../geometry/curves';
import type { Vec } from '../geometry/vec';
import type { Drawing } from '../document/document';
import { partsNear } from '../document/blockIndex';
import { curvesOf } from '../document/entity';
import { textBox } from '../document/strokeFont';
import { dimShape } from '../document/dimension';
import { leaderShape } from '../document/leader';
import { tableShape } from '../document/holeTable';
import type { Entity, HatchEnt } from '../document/types';

const hatchLoops = (e: HatchEnt, tol: number) => e.loops.map((l) => flattenPath({ ...l, closed: true }, tol));

/** Odległość od obiektu; wnętrze tekstu i kreskowania liczy się jako trafienie. */
export function distanceToEntity(e: Entity, p: Vec, doc: Drawing, r: number): number {
  if (e.type === 'point') return Math.hypot(e.p.x - p.x, e.p.y - p.y);
  if (e.type === 'insert') {
    const parts = partsNear(e, inflate({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, r), doc);
    if (parts) return parts.reduce((d, x) => Math.min(d, distanceToEntity(x, p, doc, r)), Infinity);
  }
  let d = Infinity;
  for (const c of curvesOf(e, doc, r * 0.05)) d = Math.min(d, distanceTo(c, p));
  if (e.type === 'text' && insideLoops(p, [textBox(e)])) return Math.min(d, r * 0.4);
  if (e.type === 'dim' && insideLoops(p, [dimShape(e, doc.settings).textQuad])) return Math.min(d, r * 0.4);
  if (e.type === 'parts' || e.type === 'holes') { const b = tableShape(e, doc.settings).box; if (p.x > b.minX && p.x < b.maxX && p.y > b.minY && p.y < b.maxY) return Math.min(d, r * 0.4); }
  if (e.type === 'leader') { const { quad } = leaderShape(e, doc.settings); if (quad && insideLoops(p, [quad])) return Math.min(d, r * 0.4); }
  // Kreskowanie zawsze przegrywa z linią leżącą pod kursorem.
  if (e.type === 'hatch') return insideLoops(p, hatchLoops(e, r * 0.1)) ? r * 0.99 : Math.max(d, r * 0.99);
  return d;
}

/** Obiekt pod kursorem: najbliższy, a przy remisie ten na wierzchu. */
export function pickAt(doc: Drawing, p: Vec, radius: number, accept: (e: Entity) => boolean = () => true): Entity | null {
  let best: Entity | null = null;
  let bestD = radius;
  for (const e of doc.search(inflate({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, radius))) {
    if (!doc.isVisible(e) || !accept(e)) continue;
    const d = distanceToEntity(e, p, doc, radius);
    if (d <= bestD) { best = e; bestD = d; }
  }
  return best;
}

/** window = tylko obiekty w całości w prostokącie, crossing = także przecinające go. */
export function pickBox(doc: Drawing, box: BBox, mode: 'window' | 'crossing'): Entity[] {
  return doc.search(box).filter((e) => {
    if (!doc.isVisible(e)) return false;
    if (containsBox(box, doc.boxOf(e.id)!)) return true;
    if (mode === 'window') return false;
    if (e.type === 'point') return true;
    const parts = e.type === 'insert' ? partsNear(e, box, doc) : null;
    if ((parts ?? [e]).some((x) => curvesOf(x, doc).some((c) => curveTouchesBox(c, box)))) return true;
    return e.type === 'hatch' && insideLoops({ x: box.minX, y: box.minY }, hatchLoops(e, 0.1));
  });
}
