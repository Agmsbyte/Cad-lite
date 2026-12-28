import { SCREWS } from '../document/screws';
import type { Entity, SolidEnt } from '../document/types';
import type { Drawing } from '../document/document';
import type { FitNote, JobResult } from '../kernel/protocol';
import type { BoltPlan } from './bolts';
import type { LidPlan } from './lid';

const sizeOf = (e: SolidEnt): number => Math.hypot(e.m[0], e.m[1], e.m[2]);
const isLid = (e: Entity | undefined): e is SolidEnt => e?.type === 'solid' && !!e.shape.brep && !!e.shape.cover;

/** Pokrywy, które leżą na tej skorupie i pamiętają, jak je zrobiono. */
export const lidsOf = (doc: Drawing, shell: SolidEnt): SolidEnt[] => [...doc.entities.values()].filter((e): e is SolidEnt => isLid(e) && e.covers === shell.id && doc.isEditable(e));
/** Skorupa, na której leży ta pokrywa; null, gdy już jej nie ma. */
export function shellOf(doc: Drawing, lid: SolidEnt): SolidEnt | null {
  const e = isLid(lid) && lid.covers !== undefined ? doc.entities.get(lid.covers) : undefined;
  return e?.type === 'solid' && !!e.shape.brep ? e : null;
}
/** Gotowa para do zmiany: zaznaczona pokrywa albo skorupa, a bez zaznaczenia jedyna w modelu. */
export function lidPair(doc: Drawing, picked: readonly Entity[]): { shell: SolidEnt; lid: SolidEnt } | null {
  const chosen = picked.filter((e): e is SolidEnt => e.type === 'solid');
  const all = [...doc.entities.values()].filter(isLid).flatMap((lid) => { const shell = shellOf(doc, lid); return shell ? [{ shell, lid }] : []; });
  const mine = chosen.length ? all.filter((p) => chosen.every((e) => e.id === p.lid.id || e.id === p.shell.id)) : all;
  // Przy innych skorupach bez pokrywy nie wiadomo, o którą chodzi.
  const others = [...doc.entities.values()].some((e) => e.type === 'solid' && !!e.shape.hollow && !all.some((p) => p.shell.id === e.id));
  return mine.length === 1 && (chosen.length > 0 || !others) ? mine[0]! : null;
}

/** Wymiary gotowej pokrywy w milimetrach; mm to milimetry w jednostce rysunku. */
export function lidNow(lid: SolidEnt, mm: number): LidPlan {
  const { plate, height, width, gap } = lid.shape.cover!;
  const k = sizeOf(lid) * mm;
  const r = (x: number) => Number((x * k).toFixed(4));
  return { plate: r(plate), height: r(height), width: r(width), gap: r(gap) };
}
/** Śruby gotowej pokrywy w milimetrach; null, gdy ich nie ma. */
export function boltsNow(lid: SolidEnt, mm: number): BoltPlan | null {
  const b = lid.shape.cover?.bolts;
  if (!b || !SCREWS.some((s) => s.name === b.tap.thread!.name)) return null;
  return { size: b.tap.thread!.name, head: b.hole.head?.kind ?? '', post: Number((b.post * sizeOf(lid) * mm).toFixed(4)), count: b.count };
}

const NOTES: Readonly<Record<FitNote, string>> = {
  hand: 'Śruby zmieniano ręcznie, więc zostały na swoich miejscach',
  rim: 'Rant powstał od nowa, więc zaokrąglenia i wycięcia w nim zrób jeszcze raz',
  plate: 'Płyta powstała od nowa, więc zaokrąglenia i wycięcia bryłą zrób na niej jeszcze raz',
};
/** Dopiski o tym, co nie przeszło na nową pokrywę. */
export const notesText = (r: JobResult): string => (r.notes ?? []).map((n) => `. ${NOTES[n]}`).join('');
/** Co stało się z pokrywami po zmianie grubości skorupy. */
export function fitText(r: JobResult, lids: readonly SolidEnt[]): string {
  const many = lids.length > 1;
  if (r.failed?.what === 'lid') return `. ${many ? 'Pokryw' : 'Pokrywy'} nie udało się dopasować: ${r.failed.why}`;
  const base = `. Dopasowano ${many ? 'pokrywy' : 'pokrywę'}`;
  if (r.failed) return `${base}, ale śruby zostały na swoich miejscach: ${r.failed.why}${notesText(r)}`;
  return `${base}${lids.some((e) => e.shape.cover!.bolts) && !r.notes?.includes('hand') ? ' i śruby' : ''}${notesText(r)}`;
}
