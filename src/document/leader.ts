import { type Curve, arc, seg } from '../geometry/curves';
import { type Vec, TAU, add, dist, mul, norm, perp, polar, sub, v } from '../geometry/vec';
import { finishShape } from './finish';
import { datumShape, frameShape } from './gtol';
import { LINE_SPACING, type TextGeom, textBox, textWidth } from './strokeFont';
import { type LeaderEnt, type Settings, paperUnit } from './types';

/** Odnośnik rozłożony na to, co widać. fills to groty i kropki jako wielokąty wypukłe. */
export interface LeaderShape { curves: Curve[]; fills: Vec[][]; text: (TextGeom & { type: 'text' }) | null; /** Pozostałe napisy znaku chropowatości. */ extra?: (TextGeom & { type: 'text' })[]; quad: Vec[] | null }

/** Strona, w którą idzie półka: od wskazanych miejsc na zewnątrz. */
export const leaderSide = (e: Pick<LeaderEnt, 'tips' | 'at' | 'side'>): 1 | -1 => (e.side ? (e.side === 'right' ? 1 : -1) : e.at.x >= e.tips.reduce((n, p) => n + p.x, 0) / e.tips.length - 1e-9 ? 1 : -1);

export function leaderShape(e: LeaderEnt, s: Settings): LeaderShape {
  if (e.look === 'finish' && e.finish) return finishShape({ ...e, finish: e.finish }, s);
  if (e.look === 'frame' && e.frame) return frameShape({ ...e, frame: e.frame }, s);
  if (e.look === 'datum' && e.datum) return datumShape({ ...e, datum: e.datum }, s);
  const u = paperUnit(s) * (e.size ?? 1);
  const h = s.dimText * u;
  const size = s.dimArrow * u;
  const gap = (h * 2) / 7;
  const curves: Curve[] = [];
  const fills: Vec[][] = [];
  const rows = e.text.split('\n');
  const wide = Math.max(...rows.map(textWidth)) * h;
  const ring = e.look === 'circle' ? Math.max(Math.hypot(wide, h * rows.length) / 2 + gap, h * 1.15) : 0;

  for (const tip of e.tips) {
    const reach = dist(tip, e.at);
    if (reach <= ring || reach === 0) continue;
    const u1 = norm(sub(tip, e.at));
    curves.push(seg(tip, ring ? add(e.at, mul(u1, ring)) : e.at));
    if (e.end === 'dot') fills.push(Array.from({ length: 16 }, (_, i) => polar(tip, (i * TAU) / 16, size / 4)));
    else if (e.end !== 'none' && reach - ring > size * 0.8) {
      const back = add(tip, mul(u1, -size));
      const side = mul(perp(u1), size / 6);
      fills.push([tip, add(back, side), sub(back, side)]);
    }
  }

  let text: LeaderShape['text'] = null;
  if (e.text.trim()) {
    const make = (p: Vec, ha: TextGeom['ha'], va: TextGeom['va']) => ({ type: 'text' as const, p, text: e.text, h, rot: 0, ha, va });
    if (ring) { curves.push(arc(e.at, ring, 0, TAU)); text = make(e.at, 'center', 'middle'); }
    else {
      const dir = leaderSide(e);
      const end = v(e.at.x + dir * (e.look === 'side' ? h : wide + 2 * gap), e.at.y);
      curves.push(seg(e.at, end));
      text = e.look === 'side'
        // Półka trafia w środek pierwszego wiersza, tak jak w innych programach.
        ? make(v(end.x + dir * gap, end.y - h / 2), dir > 0 ? 'left' : 'right', 'base')
        : make(v(Math.min(e.at.x, end.x) + gap, e.at.y + gap + (rows.length - 1) * LINE_SPACING * h), 'left', 'base');
    }
  }
  return { curves, fills, text, quad: text && textBox(text) };
}

/** Następny numer pozycji: o jeden większy od największego na tym arkuszu. */
export const nextNumber = (list: Iterable<{ type: string }>): number =>
  1 + Math.max(0, ...[...list].flatMap((e) => { const l = e as LeaderEnt; return l.type === 'leader' && l.look === 'circle' && /^\d+$/.test(l.text) ? [Number(l.text)] : []; }));
