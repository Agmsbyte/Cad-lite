import { type Curve, endOf, isFull, pointAt, startOf } from '../geometry/curves';
import { type Vec, TAU, angleOf, dist, lerp, normAngle, polar, sub } from '../geometry/vec';
import { type Context, arcCurve, curvesOf, ellipsePoint, imageCorners, insertMatrix, transform, viewportCorners } from './entity';
import { tableShape } from './holeTable';
import { topCurves } from './solid';
import type { Entity } from './types';

export type SnapKind = 'end' | 'mid' | 'cen' | 'int' | 'per' | 'tan' | 'qua' | 'nod' | 'nea';
export interface SnapHit { p: Vec; kind: SnapKind }

const hit = (kind: SnapKind, p: Vec): SnapHit => ({ kind, p });
const ends = (c: Curve): SnapHit[] => [hit('end', startOf(c)), hit('end', endOf(c)), hit('mid', pointAt(c, 0.5))];
const quads = (c: Vec, r: number): SnapHit[] => [0, 1, 2, 3].map((q) => hit('qua', polar(c, (q * Math.PI) / 2, r)));

/** Punkty krzywych bryły albo rzutu. */
export const pointsOf = (curves: readonly Curve[]): SnapHit[] =>
  curves.flatMap((c) => (c.t === 'seg' ? ends(c) : [hit('cen', c.c), ...(isFull(c) ? quads(c.c, c.r) : ends(c))]));

/** Punkty charakterystyczne niezależne od kursora. */
export function fixedPoints(e: Entity, ctx: Context, depth = 0): SnapHit[] {
  switch (e.type) {
    case 'line': return [hit('end', e.a), hit('end', e.b), hit('mid', lerp(e.a, e.b, 0.5))];
    case 'polyline': case 'hatch': return curvesOf(e, ctx).flatMap(ends);
    case 'circle': return [hit('cen', e.c), ...quads(e.c, e.r)];
    case 'arc': {
      const c = arcCurve(e);
      const inside = quads(e.c, e.r).filter((q) => normAngle(angleOf(sub(q.p, e.c)) - e.a0) <= c.sweep);
      return [...ends(c), hit('cen', e.c), ...inside];
    }
    case 'ellipse': {
      const full = normAngle(e.t1 - e.t0) < 1e-12;
      const out = [hit('cen', e.c)];
      if (full) for (let q = 0; q < 4; q++) out.push(hit('qua', ellipsePoint(e, (q * TAU) / 4)));
      else out.push(hit('end', ellipsePoint(e, e.t0)), hit('end', ellipsePoint(e, e.t1)));
      return out;
    }
    case 'solid': case 'view': {
      const l = e.type === 'view' ? ctx.views?.lines(e) : null;
      // Ucięcia na okręgu szczegółu nie są końcami krawędzi, więc wymiar do nich kłamałby.
      // Na widoku przerwanym liczą się prawdziwe końce i środki krawędzi, a nie miejsca ucięcia.
      if (l?.torn && l.whole) { const { torn } = l; return l.whole.length > 3000 ? [] : pointsOf([...l.whole]).filter((h) => !torn.hides(h.p)).map((h) => ({ ...h, p: torn.tear(h.p) })); }
      if (e.type === 'view' && l?.whole) { const r = (l.body.maxX - l.body.minX) / 2; return l.whole.length > 3000 ? [] : pointsOf([...l.whole]).filter((h) => dist(h.p, e.p) < r * (1 - 1e-6)); }
      const curves = e.type === 'solid' ? topCurves(e) : l ? [...l.visible, ...l.hidden] : [];
      if (curves.length > 3000) return [];
      return pointsOf(curves);
    }
    case 'viewport': return [...viewportCorners(e).map((p) => hit('end', p)), hit('cen', e.p)];
    case 'image': { const q = imageCorners(e); return [...q.map((p) => hit('end', p)), hit('cen', lerp(q[0], q[2], 0.5))]; }
    case 'point': return [hit('nod', e.p)];
    case 'text': return [hit('nod', e.p)];
    case 'parts': case 'holes': { const b = tableShape(e, ctx.settings).box; return [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].map(([x, y]) => hit('end', { x: x!, y: y! })); }
    case 'leader': return [...e.tips, e.at].map((p) => hit('nod', p));
    case 'dim': return [hit('nod', e.a), hit('nod', e.b)];
    case 'insert': {
      const def = ctx.blocks.get(e.block);
      const out = [hit('nod', e.p)];
      if (!def || depth > 8 || def.entities.length > 2000) return out;
      const m = insertMatrix(e, def.base);
      for (const c of def.entities) out.push(...fixedPoints(transform(c, m), ctx, depth + 1));
      return out;
    }
  }
}
