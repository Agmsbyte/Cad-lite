import type { Drawing, EntityChange, Transaction } from './document';
import { isDatum, isFrame, lettersOf } from './gtol';
import type { LeaderEnt } from './types';

const datumsOf = (doc: Drawing, space: number): LeaderEnt[] => [...doc.entitiesOf(space).values()].filter(isDatum);
const framesOf = (doc: Drawing, space: number) => [...doc.entitiesOf(space).values()].filter(isFrame);

/** Bazy użyte w ramkach, których nie ma nigdzie na rysunku. */
export function missingDatums(doc: Drawing, refs: readonly string[]): string[] {
  const known = new Set(doc.spaces.flatMap((s) => datumsOf(doc, s).map((e) => e.text)));
  return [...new Set(lettersOf(refs))].filter((l) => !known.has(l));
}

/** Zmiana litery bazy poprawia ramki w tym samym kroku cofania, a usunięcie używanej bazy daje ostrzeżenie. */
export function refreshDatums(doc: Drawing, tx: Transaction, changes: readonly EntityChange[]): string[] {
  const notes: string[] = [];
  for (const space of new Set(changes.map((c) => c.space))) {
    const mine = changes.filter((c) => c.space === space && c.before && isDatum(c.before) && (!c.after || (isDatum(c.after) && c.after.text !== c.before.text)));
    if (!mine.length) continue;
    const touched = new Set(mine.map((c) => c.key));
    // Litera, którą ma jeszcze inna, nietknięta baza, nadal coś znaczy.
    const kept = new Set(datumsOf(doc, space).filter((e) => !touched.has(e.id)).map((e) => e.text));
    const renamed = new Map(mine.flatMap((c) => { const [a, b] = [(c.before as LeaderEnt).text, (c.after as LeaderEnt | undefined)?.text]; return b && !kept.has(a) ? [[a, b] as const] : []; }));
    const frames = framesOf(doc, space);
    if (renamed.size) for (const e of frames) {
      const rows = e.frame.rows.map((r) => ({ ...r, refs: r.refs.map((x) => x.replace(/[A-Z]+[0-9]*/g, (l) => renamed.get(l) ?? l)) }));
      if (JSON.stringify(rows) !== JSON.stringify(e.frame.rows)) tx.replace({ ...e, frame: { ...e.frame, rows } });
    }
    const alive = new Set(datumsOf(doc, space).map((e) => e.text));
    for (const l of new Set(mine.flatMap((c) => (c.after ? [] : [(c.before as LeaderEnt).text])))) {
      const n = alive.has(l) ? 0 : framesOf(doc, space).filter((e) => e.frame.rows.some((r) => lettersOf(r.refs).includes(l))).length;
      if (n) notes.push(`Bazy ${l} nie ma już na rysunku, a odwołują się do niej ramki: ${n}`);
    }
  }
  return notes;
}
