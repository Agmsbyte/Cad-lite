import { inflate } from '../geometry/bbox';
import { type Curve, closestPoint, closestT, distanceTo, endOf, isFull, pointAt, startOf, tangentPoints } from '../geometry/curves';
import { intersect } from '../geometry/intersect';
import { type Vec, TAU, add, angleOf, dist, mul, normAngle, polar, projectT, lerp, sub } from '../geometry/vec';
import type { Drawing } from '../document/document';
import { arcCurve, curvesOf, ellipsePoint, insertMatrix, transform, viewportCorners } from '../document/entity';
import { topCurves } from '../document/solid';
import type { Entity, SolidEnt } from '../document/types';

export type SnapKind = 'end' | 'mid' | 'cen' | 'int' | 'per' | 'tan' | 'qua' | 'nod' | 'nea';

/** Kolejność odpowiada priorytetowi. */
export const SNAPS: readonly { kind: SnapKind; label: string }[] = [
  { kind: 'end', label: 'Koniec' }, { kind: 'mid', label: 'Środek odcinka' }, { kind: 'int', label: 'Przecięcie' },
  { kind: 'cen', label: 'Centrum' }, { kind: 'qua', label: 'Kwadrant' }, { kind: 'per', label: 'Prostopadły' },
  { kind: 'tan', label: 'Styczny' }, { kind: 'nod', label: 'Punkt' }, { kind: 'nea', label: 'Bliski' },
];
const RANK = new Map(SNAPS.map((s, i) => [s.kind, i]));

export const SNAP_PX = 12;
export const PICK_PX = 8;
const CENTER_PX = 3;

export interface SnapHit { p: Vec; kind: SnapKind }
export interface SnapOptions { modes: ReadonlySet<SnapKind>; base?: Vec | null; exclude?: ReadonlySet<number> }

/** Punkty charakterystyczne niezależne od kursora. */
export function fixedPoints(e: Entity, doc: Drawing, depth = 0): SnapHit[] {
  const hit = (kind: SnapKind, p: Vec): SnapHit => ({ kind, p });
  const ends = (c: Curve): SnapHit[] => [hit('end', startOf(c)), hit('end', endOf(c)), hit('mid', pointAt(c, 0.5))];
  const quads = (c: Vec, r: number): SnapHit[] => [0, 1, 2, 3].map((q) => hit('qua', polar(c, (q * Math.PI) / 2, r)));
  switch (e.type) {
    case 'line': return [hit('end', e.a), hit('end', e.b), hit('mid', lerp(e.a, e.b, 0.5))];
    case 'polyline': case 'hatch': return curvesOf(e, doc).flatMap(ends);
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
      const l = e.type === 'view' ? doc.views.lines(e) : null;
      const curves = l ? [...l.visible, ...l.hidden] : topCurves(e as SolidEnt);
      if (curves.length > 3000) return [];
      return curves.flatMap((c) => (c.t === 'seg' ? ends(c) : [hit('cen', c.c), ...(isFull(c) ? quads(c.c, c.r) : ends(c))]));
    }
    case 'viewport': return [...viewportCorners(e).map((p) => hit('end', p)), hit('cen', e.p)];
    case 'point': return [hit('nod', e.p)];
    case 'text': return [hit('nod', e.p)];
    case 'dim': return [hit('nod', e.a), hit('nod', e.b)];
    case 'insert': {
      const def = doc.blocks.get(e.block);
      const out = [hit('nod', e.p)];
      if (!def || depth > 8 || def.entities.length > 2000) return out;
      const m = insertMatrix(e, def.base);
      for (const c of def.entities) out.push(...fixedPoints(transform(c, m), doc, depth + 1));
      return out;
    }
  }
}

/** Najlepszy punkt w promieniu przyciągania. Promień liczony w pikselach, więc działa tak samo przy każdym powiększeniu. */
export function findSnap(doc: Drawing, cursor: Vec, scale: number, opt: SnapOptions): SnapHit | null {
  const { modes, base } = opt;
  if (!modes.size) return null;
  const r = SNAP_PX / scale;
  const near = doc
    .search(inflate({ minX: cursor.x, minY: cursor.y, maxX: cursor.x, maxY: cursor.y }, r))
    .filter((e) => doc.isVisible(e) && !opt.exclude?.has(e.id))
    .slice(-150);

  let best: SnapHit | null = null;
  let bestScore = Infinity;
  const offer = (kind: SnapKind, p: Vec, reach = dist(p, cursor)): void => {
    if (!modes.has(kind) || reach > r) return;
    // Bliżej wygrywa, ale ważniejszy tryb dostaje przewagę; „bliski” dopiero, gdy nie ma niczego innego.
    const score = reach * scale + RANK.get(kind)! * 1.2 + (kind === 'nea' ? 100 : 0);
    if (score < bestScore) { bestScore = score; best = { p, kind }; }
  };

  const curves: Curve[] = [];
  for (const e of near) {
    for (const h of fixedPoints(e, doc)) offer(h.kind, h.p);
    if (e.type === 'text' || e.type === 'hatch') continue;
    for (const c of curvesOf(e, doc, r * 0.02)) {
      const d = distanceTo(c, cursor);
      if (d > r) continue;
      curves.push(c);
      // Najechanie dokładnie na okrąg też proponuje jego środek; z daleka taki skok by przeszkadzał.
      if (c.t === 'arc' && d * scale <= CENTER_PX) offer('cen', c.c, Math.min(dist(c.c, cursor), r * 0.75));
    }
  }

  if (modes.has('int')) {
    const list = curves.slice(0, 40);
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++)
        for (const h of intersect(list[i]!, list[j]!)) offer('int', h.p);
  }
  for (const c of curves) {
    if (base && c.t === 'seg') {
      const t = projectT(base, c.a, c.b);
      if (t >= -1e-9 && t <= 1 + 1e-9 && dist(lerp(c.a, c.b, t), base) > 1e-9) offer('per', lerp(c.a, c.b, t));
    } else if (base && c.t === 'arc') {
      const on = (p: Vec) => isFull(c) || distanceTo(c, p) < c.r * 1e-9 + 1e-9;
      if (dist(base, c.c) > 1e-9) {
        const a = angleOf(sub(base, c.c));
        for (const p of [polar(c.c, a, c.r), polar(c.c, a + Math.PI, c.r)]) if (on(p)) offer('per', p);
      }
      for (const p of tangentPoints(base, c.c, c.r)) if (on(p)) offer('tan', p);
    }
    const t = closestT(c, cursor);
    if (t > 0 && t < 1) offer('nea', closestPoint(c, cursor));
  }
  return best;
}

export interface Guide { p: Vec; angle: number | null }

/** Ortho i śledzenie biegunowe: ograniczają kierunek względem punktu bazowego. */
export function constrain(base: Vec, cursor: Vec, scale: number, mode: { ortho: boolean; polar: boolean; step: number }): Guide {
  const d = sub(cursor, base);
  if (d.x === 0 && d.y === 0) return { p: cursor, angle: null };
  if (mode.ortho) {
    return Math.abs(d.x) >= Math.abs(d.y)
      ? { p: { x: cursor.x, y: base.y }, angle: d.x >= 0 ? 0 : Math.PI }
      : { p: { x: base.x, y: cursor.y }, angle: d.y >= 0 ? Math.PI / 2 : (3 * Math.PI) / 2 };
  }
  if (mode.polar) {
    const a = Math.round(angleOf(d) / mode.step) * mode.step;
    const u = { x: Math.cos(a), y: Math.sin(a) };
    const along = d.x * u.x + d.y * u.y;
    const p = add(base, mul(u, along));
    if (along > 0 && dist(p, cursor) * scale < 7) return { p, angle: normAngle(a) };
  }
  return { p: cursor, angle: null };
}

export const toGrid = (p: Vec, step: number): Vec => ({ x: Math.round(p.x / step) * step, y: Math.round(p.y / step) * step });
