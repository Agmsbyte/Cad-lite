import { v } from '../geometry/vec';
import type { Change, Drawing, Transaction } from './document';
import { boundsOf } from './entity';
import { isMark } from './finish';
import { TITLE_H } from './layout';
import type { Entity, Layout, LeaderEnt } from './types';

/** Miejsce znaku zbiorczego: przy prawym brzegu, tuż nad tabelką albo nad wykazem, który na niej stoi. */
export function dockMark(doc: Drawing, l: Layout, e: LeaderEnt): LeaderEnt {
  const ctx = doc.contextOf(l.id);
  const edge = l.frame ? 10 : 5;
  const tables = [...doc.entitiesOf(l.id).values()].filter((x) => x.type === 'parts' && x.dock && x.up).map((x) => boundsOf(x, ctx).maxY);
  const top = Math.max(l.frame ? edge + TITLE_H : edge, ...tables);
  const o = v(0, 0);
  const b = boundsOf({ ...e, tips: [o], at: o } as Entity, ctx);
  const p = v(l.width - edge - 4 - b.maxX, top + 3 - b.minY);
  return Math.hypot(p.x - e.tips[0]!.x, p.y - e.tips[0]!.y) < 1e-9 ? e : { ...e, tips: [p], at: p };
}

/** Wołane przed zatwierdzeniem transakcji: znak ustępuje rosnącemu wykazowi i idzie za zmianą formatu. */
export function refreshDocked(doc: Drawing, tx: Transaction, changes: readonly Change[]): void {
  const docked = (e: Entity | undefined) => !!e && ((e.type === 'parts' && !!e.dock) || (isMark(e) && !!e.finish.dock));
  const touched = new Set(changes.flatMap((c) => (c.t === 'layout' ? [Number(c.key)] : c.t === 'entity' && (docked(c.before) || docked(c.after)) ? [c.space] : [])));
  for (const id of touched) {
    const l = doc.layouts.get(id);
    if (!l) continue;
    for (const e of [...doc.entitiesOf(id).values()]) if (isMark(e) && e.finish.dock) { const next = dockMark(doc, l, e); if (next !== e) tx.replace(next); }
  }
}
